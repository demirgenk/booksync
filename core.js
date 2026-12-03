// Ortak eşitleme çekirdeği: eklenti ve web uygulaması aynı dosyayı kullanır.
// Veri modeli: items[id] = {id, type:'bm'|'folder', title, url, parent, pos, del, t, d}
// Çakışma kuralı: her kayıt için en yeni (t, d) kazanır.

export const ROOTS = ['toolbar', 'other', 'menu', 'mobile'];
const API = 'https://api.github.com';
const PREFIX = 'device-';

export const uid = () => crypto.randomUUID();

export function newer(a, b) {
  return a.t !== b.t ? a.t > b.t : a.d > b.d;
}

export function merge(target, incoming) {
  for (const [id, it] of Object.entries(incoming)) {
    if (!target[id] || newer(it, target[id])) target[id] = { ...it };
  }
  return target;
}

export function makeClock(items) {
  let last = 0;
  for (const it of Object.values(items)) if (it.t > last) last = it.t;
  return () => (last = Math.max(Date.now(), last + 1));
}

export function stable(items) {
  return JSON.stringify(Object.keys(items).sort().map(id => {
    const i = items[id];
    return [i.id, i.type, i.title, i.url, i.parent, i.pos, !!i.del, i.t, i.d];
  }));
}

// Silinmiş/eksik klasörde kalan veya döngüye giren kayıtlar 'other' altında gösterilir.
export function effectiveParent(items, it) {
  const parent = it.parent;
  if (ROOTS.includes(parent)) return parent;
  const seen = new Set([it.id]);
  let p = parent;
  while (!ROOTS.includes(p)) {
    const f = items[p];
    if (!f || f.del || f.type !== 'folder' || seen.has(p)) return 'other';
    seen.add(p);
    p = f.parent;
  }
  return parent;
}

export const byPos = (a, b) => a.pos - b.pos || (a.id < b.id ? -1 : 1);

export function childrenMap(items, rootAlias = {}) {
  const map = new Map();
  for (const it of Object.values(items)) {
    if (it.del) continue;
    let p = effectiveParent(items, it);
    p = rootAlias[p] || p;
    if (!map.has(p)) map.set(p, []);
    map.get(p).push(it);
  }
  for (const list of map.values()) list.sort(byPos);
  return map;
}

// ---------- şifreleme (PBKDF2 + AES-GCM, gzip) ----------
const enc = new TextEncoder();
const dec = new TextDecoder();
const keyCache = new Map();

function toB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function deriveKey(pass, salt) {
  const cacheId = pass + '\0' + toB64(salt);
  if (!keyCache.has(cacheId)) {
    const base = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveKey']);
    keyCache.set(cacheId, await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
  }
  return keyCache.get(cacheId);
}

async function pipe(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}

export async function encrypt(obj, pass) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const zipped = await pipe(enc.encode(JSON.stringify(obj)), new CompressionStream('gzip'));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await deriveKey(pass, salt), zipped));
  return JSON.stringify({ v: 1, salt: toB64(salt), iv: toB64(iv), data: toB64(data) });
}

export async function decrypt(text, pass) {
  const box = JSON.parse(text);
  if (box.v !== 1) throw new Error('Bilinmeyen dosya sürümü; programı güncelleyin.');
  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(box.iv) },
      await deriveKey(pass, fromB64(box.salt)), fromB64(box.data));
  } catch {
    throw new Error('Şifre çözülemedi: parola yanlış olabilir.');
  }
  return JSON.parse(dec.decode(await pipe(new Uint8Array(plain), new DecompressionStream('gzip'))));
}

// ---------- GitHub Gist deposu ----------
// Her cihaz yalnızca KENDİ dosyasına yazar; böylece cihazlar birbirinin yazdığını ezmez.
export function gistStore(cfg) {
  async function call(path, method = 'GET', body) {
    const res = await fetch(API + path, {
      method, cache: 'no-store',
      headers: { Authorization: `Bearer ${cfg.token}`, Accept: 'application/vnd.github+json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const hint = res.status === 401 ? 'Token geçersiz.' : res.status === 404 ? 'Gist bulunamadı.' : '';
      throw new Error(`GitHub hatası ${res.status}. ${hint}`);
    }
    return res.json();
  }
  return {
    async create() {
      const g = await call('/gists', 'POST', {
        public: false, description: 'Yer imi eşitleme verisi (şifreli)',
        files: { 'README.txt': { content: 'Sifreli yer imi esitleme verisi.' } },
      });
      return g.id;
    },
    async readAll() {
      const g = await call(`/gists/${cfg.gistId}`);
      const out = {};
      for (const [name, f] of Object.entries(g.files)) {
        if (!name.startsWith(PREFIX)) continue;
        if (f.truncated) {
          const r = await fetch(f.raw_url, { cache: 'no-store' });
          if (!r.ok) throw new Error(`Büyük dosya indirilemedi (${r.status}).`);
          out[name] = await r.text();
        } else out[name] = f.content;
      }
      return out;
    },
    async write(deviceId, content) {
      await call(`/gists/${cfg.gistId}`, 'PATCH', { files: { [PREFIX + deviceId + '.json']: { content } } });
    },
  };
}

export async function pull(store, pass, items) {
  for (const text of Object.values(await store.readAll())) {
    merge(items, (await decrypt(text, pass)).items);
  }
  return items;
}
