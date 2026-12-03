import { ROOTS, uid, makeClock, childrenMap, gistStore, pull, encrypt } from './core.js';

const $ = id => document.getElementById(id);
const NAMES = { toolbar: 'Yer imi çubuğu', other: 'Diğer yer imleri', menu: 'Yer imleri menüsü', mobile: 'Mobil' };
const read = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const write = (k, v) => localStorage.setItem(k, JSON.stringify(v));

let cfg = read('cfg');
let state = read('state') || { items: {}, deviceId: uid() };
let chain = Promise.resolve();

function sync() {
  chain = chain.then(async () => {
    $('msg').textContent = 'Eşitleniyor…';
    try {
      const store = gistStore(cfg);
      await pull(store, cfg.pass, state.items);
      // Bu cihaz yalnızca kendisi değişiklik yaptıysa yazar.
      if (state.dirty) {
        // Bayrak yazmadan önce iner: yazma sürerken yapılan değişiklik kaybolmaz.
        state.dirty = false;
        try {
          await store.write(state.deviceId, await encrypt({ items: state.items }, cfg.pass));
        } catch (e) {
          state.dirty = true;
          throw e;
        }
      }
      write('state', state);
      $('msg').textContent = 'Güncel: ' + new Date().toLocaleTimeString('tr-TR');
    } catch (e) {
      $('msg').textContent = 'Hata: ' + e.message + ' (değişiklikler telefonda saklanıyor)';
    }
    render();
  });
  return chain;
}

function change(item) {
  const now = makeClock(state.items);
  state.items[item.id] = { ...item, t: now(), d: state.deviceId };
  state.dirty = true;
  write('state', state);
  render();
  sync();
}

const safe = url => !/^\s*(javascript|data|vbscript):/i.test(url);

function row(it) {
  const div = document.createElement('div');
  div.className = 'row';
  const a = document.createElement('a');
  if (safe(it.url)) a.href = it.url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.textContent = it.title || it.url;
  const small = document.createElement('small');
  small.textContent = it.url.slice(0, 80);
  a.append(small);
  const edit = document.createElement('button');
  edit.textContent = '✎';
  edit.ariaLabel = 'Başlığı düzenle';
  edit.onclick = () => { const t = prompt('Başlık', it.title); if (t !== null) change({ ...it, title: t }); };
  const del = document.createElement('button');
  del.textContent = '✕';
  del.ariaLabel = 'Sil';
  del.onclick = () => { if (confirm(`"${it.title || it.url}" tüm cihazlardan silinsin mi?`)) change({ ...it, del: true }); };
  div.append(a, edit, del);
  return div;
}

function render() {
  const kids = childrenMap(state.items);
  const q = $('q').value.toLocaleLowerCase('tr');
  const list = $('list');
  const open = new Set([...list.querySelectorAll('details[open]')].map(d => d.dataset.id));
  list.replaceChildren();
  const selected = $('folder').value || 'mobile';
  $('folder').replaceChildren();

  const folder = (id, name, depth) => {
    $('folder').add(new Option('— '.repeat(depth) + name, id));
    const d = document.createElement('details');
    d.dataset.id = id;
    d.open = open.has(id);
    const s = document.createElement('summary');
    s.textContent = name;
    const body = document.createElement('div');
    for (const it of kids.get(id) || []) body.append(it.type === 'folder' ? folder(it.id, it.title, depth + 1) : row(it));
    d.append(s, body);
    return d;
  };
  const tree = ROOTS.map(r => folder(r, NAMES[r], 0));
  $('folder').value = selected;

  if (!q) return list.append(...tree);
  const hits = Object.values(state.items).filter(i => !i.del && i.type === 'bm' && (i.title + ' ' + i.url).toLocaleLowerCase('tr').includes(q));
  list.append(...hits.slice(0, 200).map(row));
}

function start() {
  $('setup').hidden = !!cfg;
  $('main').hidden = !cfg;
  if (!cfg) return;
  // Android "Paylaş" menüsünden gelen bağlantı
  const p = new URLSearchParams(location.search);
  const shared = p.get('url') || p.get('text')?.match(/https?:\/\/\S+/)?.[0];
  if (shared) {
    $('url').value = shared;
    $('title').value = p.get('title') || '';
    $('addBox').open = true;
    history.replaceState(null, '', location.pathname);
  }
  render();
  sync();
}

$('connect').onclick = async () => {
  const next = { token: $('token').value.trim(), pass: $('pass').value, gistId: $('gistId').value.trim() };
  if (!next.token || !next.pass || !next.gistId) return ($('msg').textContent = 'Üç alan da gerekli.');
  try {
    await pull(gistStore(next), next.pass, {});   // bilgileri doğrula
  } catch (e) { return ($('msg').textContent = 'Hata: ' + e.message); }
  cfg = next;
  write('cfg', cfg);
  start();
};
$('add').onclick = () => {
  const url = $('url').value.trim();
  if (!url || !safe(url)) return ($('msg').textContent = 'Geçerli bir adres girin.');
  const parent = $('folder').value;
  const last = Math.max(0, ...(childrenMap(state.items).get(parent) || []).map(i => i.pos));
  change({ id: uid(), type: 'bm', title: $('title').value.trim() || url, url, parent, pos: last + 1024, del: false });
  $('url').value = $('title').value = '';
  $('addBox').open = false;
};
$('q').oninput = render;
$('refresh').onclick = sync;
$('logout').onclick = () => {
  if (!confirm('Bu telefondaki ayarlar ve yerel kopya silinsin mi?')) return;
  localStorage.removeItem('cfg');
  localStorage.removeItem('state');
  location.reload();
};
document.addEventListener('visibilitychange', () => { if (cfg && !document.hidden) sync(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
start();
