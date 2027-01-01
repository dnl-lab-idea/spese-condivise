// Speseuro – dati sul telefono o online, scelta d'uso, invito, sblocco Google Play
import { firebaseConfig, appInfo } from "./firebase-config.js";

const $ = id => document.getElementById(id);
const tr = (s, p) => (window.__T ? window.__T(s, p) : s);
const ALPH = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const newCode = () => { const a = new Uint32Array(12); crypto.getRandomValues(a); return Array.from(a, n => ALPH[n % ALPH.length]).join(''); };
const fmt = c => { c = String(c || ''); return c.length === 12 ? c.replace(/(.{4})(.{4})(.{4})/, '$1-$2-$3') : c; };
const norm = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const ls = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) {} } };
const uidGen = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const MIN_CODE = 8, MAX_CODE = 40;

// Aperta dall'app del Play Store? (solo la prima pagina riceve il referrer android-app://)
if (document.referrer.startsWith('android-app://')) { try { sessionStorage.setItem('twa', '1'); } catch (e) {} }
const isTWA = () => { try { return sessionStorage.getItem('twa') === '1'; } catch (e) { return false; } };

// ---- stato: modo (personal | shared) e dove si salva (local | online) ----
let mode = ls.get('mode'), store = ls.get('store'), code = ls.get('registro');
if (!mode && code) { mode = 'shared'; store = 'online'; ls.set('mode', mode); ls.set('store', store); }   // chi usava già la versione precedente
const setState = (m, s, c) => { mode = m; store = s; if (c !== undefined) code = c; ls.set('mode', m); ls.set('store', s); ls.set('registro', code || null); };

// ---- sezioni: Personale / Famiglia / Separati, ognuna con i suoi dati ----
let skipPush = false;
const curSlot = () => mode === 'personal' ? 'personal' : (ls.get('slotProfile') || (window.__getProfile && window.__getProfile()) || 'separated');
window.__importProfile = () => window.__impProf || (mode && curSlot() === 'separated' ? 'separated' : 'family');
window.__curSlot = () => (mode ? curSlot() : '');
const saveCurSlot = () => { if (mode) ls.set('slot_' + curSlot(), JSON.stringify({ mode, store, code: code || null })); };
function switchTo(target) {
  saveCurSlot();
  if (mode && curSlot() === target) { $('setupX').style.display = 'none'; return; }
  const sv = ls.get('slot_' + target);
  if (sv) {
    const o = JSON.parse(sv); setState(o.mode, o.store, o.code); ls.set('slotProfile', target === 'personal' ? null : target); location.reload(); return;
  }
  if (target === 'personal') { ls.set('profile', 'family'); ls.set('slotProfile', null); setState('personal', 'local', null); $('persNoteX').classList.add('on'); return; }
  skipPush = true; goSharedHome(target);
}

// ---------- file (ricevute e documenti), piccoli e compressi ----------
const fileUrls = {};
const colListeners = [];
function dataUrlToBlob(d) { const [h, b] = d.split(','); const t = (h.match(/data:([^;]+)/) || [])[1] || 'application/octet-stream'; const bin = atob(b); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Blob([u], { type: t }); }
window.__blobUrl = id => fileUrls[id] || '#';
function readAsDataURL(blob) { return new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = ko; r.readAsDataURL(blob); }); }
async function shrinkImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = url; });
    let w = img.naturalWidth, h = img.naturalHeight; const max = 1600; if (Math.max(w, h) > max) { const k = max / Math.max(w, h); w = Math.round(w * k); h = Math.round(h * k); }
    const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').drawImage(img, 0, 0, w, h);
    for (const q of [0.8, 0.65, 0.5, 0.4]) { const d = c.toDataURL('image/jpeg', q); if (d.length < 900000) return d; }
    return c.toDataURL('image/jpeg', 0.3);
  } finally { URL.revokeObjectURL(url); }
}
async function fileToDataUrl(file) {
  if (String(file.type).startsWith('image/')) return shrinkImage(file);
  if (file.size > 650000) throw { code: 'too_large', message: tr('Il PDF è troppo grande (massimo circa 600 KB). Prova con una foto o uno screenshot.') };
  return readAsDataURL(file);
}
// App impacchettata con Capacitor: salva/condivide con i plugin nativi (il WebView non scarica file blob)
const isNative = () => { try { return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()); } catch (e) { return false; } };
async function nativeShare(file, title, text) {
  const P = window.Capacitor.Plugins || {}; if (!P.Filesystem || !P.Share) return false;
  const b64 = (await readAsDataURL(file)).split(',')[1];
  const r = await P.Filesystem.writeFile({ path: file.name, data: b64, directory: 'CACHE' });
  try { await P.Share.share({ title, text, url: r.uri, dialogTitle: title }); } catch (e) { if (/cancel/i.test(String(e && (e.message || e)))) throw { code: 'declined' }; throw e; }
  return true;
}
const downloads = {
  save: async ({ filename, data }) => {
    const mime = filename.endsWith('.pdf') ? 'application/pdf' : filename.endsWith('.dnl') || filename.endsWith('.json') ? 'application/octet-stream' : 'application/octet-stream';
    const f = new File([data], filename, { type: mime });
    window.__savedWhere = '';
    if (isNative() && /\.(dnl|json)$/.test(filename)) {
      try {
        const P = window.Capacitor.Plugins || {};
        if (P.Filesystem) {
          try { await P.Filesystem.requestPermissions(); } catch (e) {}
          const b64 = (await readAsDataURL(f)).split(',')[1];
          await P.Filesystem.writeFile({ path: 'Speseuro/' + filename, data: b64, directory: 'DOCUMENTS', recursive: true });
          window.__savedWhere = 'Documenti › Speseuro';
          return { status: 'saved' };
        }
      } catch (e) { console.error('salvataggio in Documenti non riuscito', e); }
    }
    if (isNative()) { if (await nativeShare(f, filename)) return { status: 'saved' }; }
    try { if (navigator.canShare && navigator.canShare({ files: [f] })) { await navigator.share({ files: [f], title: filename }); return { status: 'saved' }; } }
    catch (e) { if (e && e.name === 'AbortError') throw { code: 'declined' }; }
    const u = URL.createObjectURL(f); const a = document.createElement('a'); a.href = u; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 5000);
    return { status: 'saved' };
  }
};

// ---------- database sul telefono (IndexedDB) ----------
const LDB = { m: new Map(), L: [], idb: null };
function idbOpen() { return new Promise((ok, ko) => { const r = indexedDB.open('dnl-spese', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); }); }
async function ldbInit() {
  try { LDB.idb = await idbOpen(); } catch (e) { LDB.idb = null; return; }
  await new Promise(ok => { try { const rq = LDB.idb.transaction('kv').objectStore('kv').openCursor(); rq.onsuccess = () => { const c = rq.result; if (c) { LDB.m.set(c.key, c.value); c.continue(); } else ok(); }; rq.onerror = () => ok(); } catch (e) { ok(); } });
  for (const [k, v] of LDB.m) if (k.startsWith('files/') && v && v.data) fileUrls[k.slice(6)] = URL.createObjectURL(dataUrlToBlob(v.data));
}
function idbPut(k, v) { if (!LDB.idb) return; try { const st = LDB.idb.transaction('kv', 'readwrite').objectStore('kv'); v === undefined ? st.delete(k) : st.put(v, k); } catch (e) {} }
window.__copyToPersonal = async p => {
  try {
    const db = await idbOpen(); const st = db.transaction('kv', 'readwrite').objectStore('kv');
    st.put(p, 'data/users/local/lists/personali/' + p.id);
  } catch (e) { console.error(e); }
};
const clone = v => JSON.parse(JSON.stringify(v));
const parentOf = p => p.split('/').slice(0, -1).join('/');
const snapDoc = p => { const has = LDB.m.has(p); return { exists: has, data: () => (has ? clone(LDB.m.get(p)) : undefined), metadata: { fromCache: false, hasPendingWrites: false }, id: p.split('/').pop() }; };
const snapCol = p => ({ docs: [...LDB.m.keys()].filter(k => k.startsWith(p + '/') && !k.slice(p.length + 1).includes('/')).map(k => ({ id: k.slice(p.length + 1), data: () => clone(LDB.m.get(k)) })), metadata: { fromCache: false } });
function lNotify(p) { for (const L of LDB.L) { try { if (L.kind === 'doc' && L.path === p) L.f(snapDoc(p)); else if (L.kind === 'col' && L.path === parentOf(p)) L.f(snapCol(L.path)); } catch (e) { console.error(e); } } }
function lSet(p, v, silent) { LDB.m.set(p, clone(v)); idbPut(p, clone(v)); if (!silent) lNotify(p); }
function lDel(p) { LDB.m.delete(p); idbPut(p, undefined); lNotify(p); }
function makeLocalApi() {
  const db = {
    doc: p => ({ set: async v => lSet(p, v), delete: async () => lDel(p), get: async () => snapDoc(p),
      onSnapshot: (f) => { const L = { kind: 'doc', path: p, f }; LDB.L.push(L); setTimeout(() => f(snapDoc(p)), 0); return () => { LDB.L = LDB.L.filter(x => x !== L); }; } }),
    collection: p => ({ onSnapshot: (f) => { const L = { kind: 'col', path: p, f }; LDB.L.push(L); setTimeout(() => f(snapCol(p)), 0); return () => { LDB.L = LDB.L.filter(x => x !== L); }; } })
  };
  const user = { id: async () => 'local', can: async () => true, isOwner: async () => true, canEdit: async () => true };
  const assets = { upload: async file => {
    const dataUrl = await fileToDataUrl(file); const id = uidGen(); const type = dataUrl.slice(5, dataUrl.indexOf(';'));
    lSet('files/' + id, { name: file.name || 'file', type, data: dataUrl, ts: Date.now() }, true);
    fileUrls[id] = URL.createObjectURL(dataUrlToBlob(dataUrl));
    return { id, contentType: type, url: '#' }; } };
  return { db, user, assets, downloads };
}

// ---------- Firebase (caricato solo quando serve) ----------
let FB = null, fs = null, auth = null, authUid = null;
async function loadFB() {
  if (FB) return FB;
  if (String(firebaseConfig.apiKey).includes('INCOLLA')) throw { code: 'noconfig' };
  const V = '10.12.2', base = `https://www.gstatic.com/firebasejs/${V}/`;
  const [a, b, c] = await Promise.all([import(base + 'firebase-app.js'), import(base + 'firebase-auth.js'), import(base + 'firebase-firestore.js')]);
  const app = a.initializeApp(firebaseConfig);
  fs = c.initializeFirestore(app, { localCache: c.persistentLocalCache() });
  auth = b.getAuth(app);
  await new Promise((ok, ko) => { const un = b.onAuthStateChanged(auth, u => { if (u) { un(); authUid = u.uid; ok(); } }); b.signInAnonymously(auth).catch(ko); });
  FB = { ...a, ...b, ...c };
  return FB;
}
function mapPath(p) {
  const parts = String(p).split('/').filter(Boolean);
  if (parts[0] === 'data' && parts[1] === 'users') { const uid = parts[2], rest = parts.slice(3); return ['users', uid, ...(rest[0] === 'lists' ? rest.slice(1) : rest)]; }
  return ['registri', code, ...parts];
}
function makeOnlineApi() {
  const { doc, collection, setDoc, deleteDoc, getDoc, onSnapshot } = FB;
  const wrapDoc = s => ({ exists: s.exists(), data: () => s.data(), metadata: s.metadata, id: s.id });
  const db = {
    doc: p => { const r = doc(fs, ...mapPath(p)); return { set: v => setDoc(r, v), delete: () => deleteDoc(r), get: async () => wrapDoc(await getDoc(r)), onSnapshot: (f, e) => onSnapshot(r, s => f(wrapDoc(s)), e) }; },
    collection: p => { const r = collection(fs, ...mapPath(p)); return { onSnapshot: (f, e) => { const L = { f, last: null }; colListeners.push(L);
      return onSnapshot(r, s => { const snap = { docs: s.docs.map(d => ({ id: d.id, data: () => d.data() })), metadata: s.metadata }; L.last = snap; f(snap); }, e); } }; }
  };
  const user = { id: async () => authUid, can: async () => true, isOwner: async () => true, canEdit: async () => true };
  const assets = { upload: async file => {
    const dataUrl = await fileToDataUrl(file); const id = uidGen(); const type = dataUrl.slice(5, dataUrl.indexOf(';'));
    await setDoc(doc(fs, 'registri', code, 'files', id), { name: file.name || 'file', type, data: dataUrl, ts: Date.now() });
    return { id, contentType: type, url: '#' }; } };
  onSnapshot(collection(fs, 'registri', code, 'files'), s => {
    let changed = false;
    for (const d of s.docs) { if (!fileUrls[d.id]) { const x = d.data(); if (x && x.data) { fileUrls[d.id] = URL.createObjectURL(dataUrlToBlob(x.data)); changed = true; } } }
    if (changed) for (const L of colListeners) if (L.last) L.f(L.last);
  }, () => {});
  return { db, user, assets, downloads };
}

// ---------- registro online: creare, entrare, copiare i dati ----------
const codeOk = c => c.length >= MIN_CODE && c.length <= MAX_CODE;
async function regExists(c) { const s = await FB.getDoc(FB.doc(fs, 'registri', c)); return s.exists(); }
async function regCreate(c) { await FB.setDoc(FB.doc(fs, 'registri', c), { created: Date.now() }); }
const COLS = ['config', 'expenses', 'fixed', 'paid', 'settled', 'notes', 'receipts', 'files', 'meta'];
async function pushLocalToOnline(c) {
  for (const [k, v] of LDB.m) {
    let path;
    if (k.startsWith('data/users/local/')) { const rest = k.slice('data/users/local/'.length).split('/'); path = ['users', authUid, ...(rest[0] === 'lists' ? rest.slice(1) : rest)]; }
    else if (COLS.includes(k.split('/')[0])) path = ['registri', c, ...k.split('/')];
    else continue;
    await FB.setDoc(FB.doc(fs, ...path), v);
  }
}
async function pullOnlineToLocal(c) {
  for (const col of COLS) {
    const s = await FB.getDocs(FB.collection(fs, 'registri', c, col));
    s.docs.forEach(d => lSet(col + '/' + d.id, d.data(), true));
  }
  const st = await FB.getDoc(FB.doc(fs, 'users', authUid, 'settings', 'main')); if (st.exists()) lSet('data/users/local/settings/main', st.data(), true);
  for (const l of ['personali', 'fisse', 'fissepagate']) {
    const s = await FB.getDocs(FB.collection(fs, 'users', authUid, l));
    s.docs.forEach(d => lSet('data/users/local/lists/' + l + '/' + d.id, d.data(), true));
  }
}

// ---------- apertura dell'app in uno dei modi ----------
window.__profileDone = () => ls.set('profile', null);
Object.defineProperty(window, '__profile', { get: () => ls.get('profile') || undefined, configurable: true });
window.__syncMsg = () => store === 'local' ? tr('Dati salvati sul telefono') : mode === 'shared' ? tr('Sincronizzato · i dati sono condivisi con chi ha il codice') : tr('Sincronizzato · copia online privata');
function refreshModeUI() {
  const sh = mode === 'shared';
  if ($('sPers')) $('sPers').hidden = sh; if ($('sShared')) $('sShared').hidden = !sh;
  if ($('inviteBtn2')) $('inviteBtn2').hidden = !sh;
  if ($('sCodeX')) $('sCodeX').textContent = fmt(code);
  if ($('sStore')) { $('sStore').value = store; $('sStore').disabled = sh; }
  if ($('sStoreNote')) $('sStoreNote').textContent = sh ? tr('Nell\'uso condiviso i dati stanno online, così li vedete tutti e due.') : store === 'local' ? tr('I dati restano nel telefono: funziona anche senza internet.') : tr('I dati sono anche online, come copia di sicurezza privata.');
  if ($('sync') && $('sync').dataset.ok) $('sync').textContent = window.__syncMsg();
}
async function openApp() {
  $('setupX').style.display = 'none';
  let api;
  if (store === 'local') { await ldbInit(); api = makeLocalApi(); }
  else { await loadFB(); api = makeOnlineApi(); }
  refreshModeUI();
  window.__apiResolve(api);
  checkTrial(); checkPlatforms();
}
// ---- regola Android/iPhone: la condivisione funziona se almeno una persona usa Android ----
const devType = () => { try { if (window.Capacitor && window.Capacitor.getPlatform) { const p = window.Capacitor.getPlatform(); if (p === 'ios') return 'ios'; if (p === 'android') return 'android'; } } catch (e) {} const ua = navigator.userAgent || ''; if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return 'ios'; return 'android'; };
function devId() { let d = ls.get('devId'); if (!d) { d = 'd' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36); ls.set('devId', d); } return d; }
// codice di sblocco: lo genera solo Dnl. Lab (uno per registro) e permette la condivisione anche tra soli iPhone
const UNLOCK_SECRET = '066fb6ffa0d89b72f393e2c8';
function sha256hex(msg) {
  const K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
  const b = new TextEncoder().encode(msg), l = b.length, n = ((l + 9 + 63) >> 6) << 6, w = new Uint8Array(n); w.set(b); w[l] = 0x80;
  const dv = new DataView(w.buffer); dv.setUint32(n - 4, (l * 8) >>> 0); dv.setUint32(n - 8, Math.floor(l * 8 / 4294967296));
  let h = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const rr = (x, k) => (x >>> k) | (x << (32 - k)), W = new Array(64);
  for (let o = 0; o < n; o += 64) {
    for (let i = 0; i < 16; i++) W[i] = dv.getUint32(o + i * 4);
    for (let i = 16; i < 64; i++) { const a = rr(W[i-15],7) ^ rr(W[i-15],18) ^ (W[i-15] >>> 3), c = rr(W[i-2],17) ^ rr(W[i-2],19) ^ (W[i-2] >>> 10); W[i] = (W[i-16] + a + W[i-7] + c) | 0; }
    let [a,b2,c,d,e,f,g,hh] = h;
    for (let i = 0; i < 64; i++) { const t1 = (hh + (rr(e,6) ^ rr(e,11) ^ rr(e,25)) + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0, t2 = ((rr(a,2) ^ rr(a,13) ^ rr(a,22)) + ((a & b2) ^ (a & c) ^ (b2 & c))) | 0; hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b2; b2 = a; a = (t1 + t2) | 0; }
    h = [h[0]+a|0,h[1]+b2|0,h[2]+c|0,h[3]+d|0,h[4]+e|0,h[5]+f|0,h[6]+g|0,h[7]+hh|0];
  }
  return h.map(v => (v >>> 0).toString(16).padStart(8, '0')).join('');
}
async function unlockCodeFor(c) { const x = sha256hex(UNLOCK_SECRET + ':' + c).slice(0, 8).toUpperCase(); return x.slice(0, 4) + '-' + x.slice(4); }
async function applyUnlockCode() {
  const v = ($('iosCode').value || '').toUpperCase().replace(/[^0-9A-F]/g, '');
  const ok = v.length === 8 && v === (await unlockCodeFor(code)).replace('-', '');
  if (!ok) { $('iosErr').textContent = tr('Codice non valido.'); return; }
  try { await FB.setDoc(FB.doc(fs, 'registri', code, 'meta', 'platforms'), { sblocco: 'android' }, { merge: true }); } catch (e) { $('iosErr').textContent = tr('Collegamento non riuscito: controlla la connessione e riapri l\'app.'); return; }
  $('iosErr').textContent = ''; $('iosCode').value = ''; checkPlatforms();
}
async function checkPlatforms() {
  if (mode !== 'shared' || store !== 'online' || !FB || !fs || !code) return;
  try {
    const ref = FB.doc(fs, 'registri', code, 'meta', 'platforms');
    await FB.setDoc(ref, { [devId()]: devType() }, { merge: true });
    const snap = await FB.getDoc(ref); const v = snap.exists() ? Object.values(snap.data()) : [];
    const blocked = v.length > 0 && !v.some(x => x !== 'ios');
    $('iosX').style.display = blocked ? 'block' : 'none';
  } catch (e) { console.error(e); }   // senza collegamento non si blocca
}

// ---------- scelta di dove importare e controllo del tipo di backup ----------
let bypassImp = false;
const modeName = k => k === 'family' ? tr('Famiglia') : k === 'separated' ? tr('Separati') : tr('Uso personale');
function askDlg(title, text, buttons) {
  return new Promise(ok => {
    $('askT').textContent = title; $('askP').textContent = text; const w = $('askB'); w.innerHTML = '';
    buttons.forEach(b => { const el = document.createElement('button'); el.type = 'button'; el.textContent = b.label; el.style.cssText = 'width:100%;min-height:52px;margin-top:8px;border:2.5px solid #111;border-radius:14px;font-weight:700;background:' + (b.bg || '#fff'); el.onclick = () => { $('askX').style.display = 'none'; ok(b.value); }; w.appendChild(el); });
    $('askX').style.display = 'flex';
  });
}
const askMode = () => askDlg(tr('Dove vuoi importare questi dati?'), tr('Questo file non dice a quale modalità appartiene. Scegli dove metterlo.'), [
  { label: tr('Uso personale'), value: 'personal', bg: '#a8e0b8' }, { label: tr('Famiglia'), value: 'family', bg: '#a9cdf5' }, { label: tr('Separati'), value: 'separated', bg: '#fcc7a0' }, { label: tr('Annulla'), value: null }]);
function guardImport() {
  const inp = $('sImpFile'); if (!inp || !inp.onchange || inp.__guard) return; inp.__guard = true; const orig = inp.onchange;
  inp.onchange = async ev => {
    if (!bypassImp) {
      const f = ev.target.files && ev.target.files[0]; let d = null;
      if (f) { try { d = JSON.parse(await f.text()); } catch (e) {} }
      const dProf = d && d.config && d.config.profile;
      if (d && curSlot() === 'personal' && !['personal', 'family', 'separated'].includes(d.modo) && dProf === 'separated') {
        ev.target.value = '';
        await askDlg(tr('File non riconosciuto'), tr('Questo file è di Separati e non può entrare in Personale: aprilo da Separati.'), [{ label: tr('Chiudi'), value: 1 }]); return;
      }
      if (d && ['personal', 'family', 'separated'].includes(d.modo) && d.modo !== curSlot()) {
        ev.target.value = '';
        await askDlg(tr('File non riconosciuto'), tr('Questo backup è di {m}. Aprilo dalla Home e importalo lì.', { m: modeName(d.modo) }), [{ label: tr('Chiudi'), value: 1 }]); return;
      }
    }
    return orig.call(inp, ev);
  };
}
const SEC_FRAME = { personal: '#a8e0b8', family: '#a9cdf5', separated: '#fcc7a0' };
// cornice intorno allo schermo: in Home nessuna; nella schermata del registro, quella della sezione scelta
function paintFrame() {
  const fr = $('secFrame'), su = $('setupX'); if (!fr) return;
  const home = su.style.display === 'block', shared = home && !$('suShared').hidden;
  const k = shared ? $('suProf').value : (!home && mode ? curSlot() : '');
  fr.style.display = k ? 'block' : 'none'; if (k) fr.style.borderColor = SEC_FRAME[k] || SEC_FRAME.separated;
  su.style.background = shared ? '#fff' : '#d6ecd8';
}
function applySection() {
  if (!mode) return;
  const k = curSlot(), t = $('secTitle'); if (t) t.textContent = modeName(k);
  document.body.classList.toggle('pslot', k === 'personal'); document.body.dataset.slot = k;
  try {
    if (k === 'personal') { sessionStorage.setItem('fh', '1'); if (location.hash !== '#personali') { history.replaceState(history.state, '', '#personali'); if (window.route) window.route(); } }
    else if (sessionStorage.getItem('fh')) { sessionStorage.removeItem('fh'); if (location.hash === '#personali') { history.replaceState(history.state, '', location.pathname + location.search); if (window.route) window.route(); } }
  } catch (e) {}
  const hs = $('hSec'); if (hs) hs.textContent = tr('Impostazioni · {n}', { n: modeName(k) });
  paintFrame();
}
async function startApp() {
  try { await openApp(); guardImport(); applySection(); }
  catch (e) {
    console.error(e);
    if (e && e.code === 'noconfig') { showSetup('choose'); setErr(tr('Configurazione mancante: inserisci i dati Firebase nel file firebase-config.js (vedi la guida).')); }
    else { showSetup('choose'); setErr(tr('Collegamento non riuscito: controlla la connessione e riapri l\'app.')); }
  }
}
window.__onLang = () => { refreshModeUI(); fillLangSel(); applySection(); paint(); };

// ---------- schermata iniziale ----------
let goSharedHome = () => {};
let fromSettings = false, pendingCode = null, hasExisting = false, inviteOpen = false;
const setErr = m => { if ($('suErr')) $('suErr').textContent = m || ''; };
function showSetup(step) {
  $('setupX').style.display = 'block'; setErr('');
  $('suChoose').hidden = step !== 'choose'; $('suShared').hidden = step !== 'shared';
  $('suBack').hidden = step === 'choose';
  $('suImport').hidden = step !== 'choose'; $('suGear').hidden = !mode || step !== 'choose';
  if (step === 'choose') { const c = mode ? curSlot() : ''; ['Pers:personal', 'Fam:family', 'Sep:separated'].forEach(x => { const [i, k] = x.split(':'); $('su' + i).classList.toggle('cur', c === k); }); }
}
function resetShared() {
  pendingCode = null; $('suCodeBox').hidden = true; $('suGen').hidden = false; $('suCustom').value = '';
  $('suGenW').hidden = hasExisting; $('suJoinW').hidden = hasExisting;
  if (hasExisting) { pendingCode = code; $('suCodeShow').textContent = fmt(code); $('suCodeBox').hidden = false; $('suCustomW').hidden = true; }
  else $('suCustomW').hidden = false;
}
function genCode() { pendingCode = newCode(); $('suCodeShow').textContent = fmt(pendingCode); $('suCodeBox').hidden = false; $('suGen').hidden = true; setErr(''); }
// attiva il registro scelto e (se serve) porta su i dati già scritti
async function activateShared(c, create) {
  await loadFB();
  if (create) {
    if (await regExists(c)) { setErr(tr('Questo codice è già in uso. Scegline un altro.')); return false; }
    await regCreate(c);
  }
  const wasLocal = store === 'local' && !skipPush;
  if (wasLocal) { await ldbInit(); code = c; await pushLocalToOnline(c); }
  setState('shared', 'online', c);
  return true;
}
async function useCustom() {
  const c = norm($('suCustom').value);
  if (c.length < MIN_CODE) { setErr(tr('Il codice deve avere almeno {n} caratteri (lettere e numeri).', { n: MIN_CODE })); return; }
  if (c.length > MAX_CODE) { setErr(tr('Il codice può avere al massimo {n} caratteri.', { n: MAX_CODE })); return; }
  pendingCode = c; $('suCodeShow').textContent = fmt(c); $('suCustom').value = ''; $('suCodeBox').hidden = false; $('suGen').hidden = true; setErr('');
  flashX(tr('Codice impostato. Ora tocca «Invia l\'invito».'));
}
function flashX(m) { const el = $('suOk'); if (el) { el.textContent = m; setTimeout(() => { el.textContent = ''; }, 4000); } }
async function finishShared(sendInvite) {
  if (!pendingCode) { genCode(); }
  ls.set('profile', $('suProf').value); if (skipPush) ls.set('slotProfile', $('suProf').value);
  const c = pendingCode; setErr(''); $('suSend').disabled = $('suNoSend').disabled = true;
  try {
    const isNew = !hasExisting;
    if (hasExisting) { setState('shared', 'online', c); }
    else if (!(await activateShared(c, isNew))) { $('suSend').disabled = $('suNoSend').disabled = false; return; }
    if (sendInvite) { await openApp(); await invite(); location.reload(); return; }
    location.reload();
  } catch (e) {
    console.error(e); $('suSend').disabled = $('suNoSend').disabled = false;
    setErr(e && e.code === 'noconfig' ? tr('Configurazione mancante: inserisci i dati Firebase nel file firebase-config.js (vedi la guida).') : tr('Impossibile creare il registro: controlla la connessione.'));
  }
}
async function joinCode() {
  const c = norm($('suCode').value);
  if (c.length < MIN_CODE) { setErr(tr('Il codice deve avere almeno {n} caratteri (lettere e numeri).', { n: MIN_CODE })); return; }
  $('suJoin').disabled = true;
  try {
    await loadFB();
    if (!(await regExists(c))) { setErr(tr('Nessun registro con questo codice: controlla di averlo scritto bene.')); $('suJoin').disabled = false; return; }
    if (store === 'local' && !skipPush) { await ldbInit(); code = c; await pushLocalToOnline(c); }
    ls.set('profile', null); if (skipPush) ls.set('slotProfile', ls.get('homeTarget')); setState('shared', 'online', c); location.reload();
  } catch (e) { console.error(e); setErr(tr('Impossibile verificare il codice: controlla la connessione.')); $('suJoin').disabled = false; }
}
function setupHandlers() {
  $('suPers').onclick = () => { if (mode) return switchTo('personal'); ls.set('profile', 'family'); setState('personal', 'local', null); $('persNoteX').classList.add('on'); };
  $('homeBtn').onclick = () => goBack();
  $('menuBtn').onclick = () => { DIALOGS().forEach(o => o.classList.remove('on')); fromSettings = false; skipPush = false; showSetup('choose'); };
  $('pinBtn').onclick = () => {
    if (!mode) return;
    const k = curSlot(), on = ls.get('pin') !== k;
    if (on && k !== 'personal') ls.set('slotProfile', k);
    saveCurSlot(); ls.set('pin', on ? k : null); paint();
    if (window.flash) window.flash(tr(on ? "Puntina attaccata: l'app si apre qui." : "Puntina staccata: l'app si apre dal menu principale."));
  };
  $('persNoteOk').onclick = () => { $('persNoteX').classList.remove('on'); startApp(); };
  const goShared = p => { ls.set('profile', p); ls.set('homeTarget', p); fromSettings = false; hasExisting = false; resetShared(); $('suProf').value = p; showSetup('shared'); };
  goSharedHome = goShared;
  $('suFam').onclick = () => mode ? switchTo('family') : goShared('family');
  $('suSep').onclick = () => mode ? switchTo('separated') : goShared('separated');
  $('suImport').onclick = () => $('suImpFile').click();
  $('suImpFile').onchange = async ev => {
    const f = ev.target.files && ev.target.files[0]; ev.target.value = ''; if (!f) return;
    let d = null; try { d = JSON.parse(await f.text()); } catch (e) {}
    let target = d && ['personal', 'family', 'separated'].includes(d.modo) ? d.modo : null;
    if (!target) {
      if (d && typeof d === 'object' && d.config && d.config.profile === 'separated') target = 'separated';
      else if (d && typeof d === 'object') target = await askMode();
      else target = 'personal';   // il vecchio controllo del file mostrerà l'errore
      if (!target) return;
    }
    if (d && typeof d === 'object' && (mode || ls.get('slot_' + target))) {
      const pend = JSON.stringify({ target, text: JSON.stringify({ ...d, modo: target }) });
      if (mode && curSlot() === target) { $('setupX').style.display = 'none'; runImport('sImpFile', JSON.parse(pend).text); return; }
      try { sessionStorage.setItem('pendImp', pend); } catch (e) { return; }
      saveCurSlot();
      if (ls.get('slot_' + target)) { switchTo(target); return; }
      setState(null, null, null); ls.set('mode', null); ls.set('store', null); ls.set('registro', null); location.reload(); return;
    }
    $('setupX').style.display = 'none';
    ls.set('profile', target === 'separated' ? 'separated' : 'family');
    window.__impProf = target === 'separated' ? 'separated' : 'family';
    // le altre sezioni restano pulite: per Famiglia/Separati i dati passano da una zona di appoggio
    let saved = null;
    if (target !== 'personal') { await ldbInit(); saved = new Map(LDB.m); for (const k of saved.keys()) idbPut(k, undefined); LDB.m.clear(); }
    setState('personal', 'local', null);
    await startApp(); bypassImp = true;
    window.__afterImport = async () => {
      window.__afterImport = null; window.__impProf = null;
      if (target === 'personal') return;
      try {
        await loadFB(); const c = newCode(); await regCreate(c); await pushLocalToOnline(c);
        for (const k of [...LDB.m.keys()]) idbPut(k, undefined); LDB.m = new Map(saved); for (const [k, v] of saved) idbPut(k, v);
        ls.set('profile', null); ls.set('slotProfile', target); setState('shared', 'online', c); saveCurSlot(); location.reload();
      } catch (e) {
        console.error(e);
        for (const k of [...LDB.m.keys()]) idbPut(k, undefined); LDB.m = new Map(saved); for (const [k, v] of saved) idbPut(k, v);
        ls.set('mode', null);
        await askDlg(tr('Impossibile creare il registro: controlla la connessione.'), '', [{ label: 'OK', value: 1 }]); location.reload();
      }
    };
    const h = $('sImpFile') && $('sImpFile').onchange; if (h) await h({ target: { files: [f], value: '' } });
    bypassImp = false;
  };
  $('suGear').onclick = () => { $('setupX').style.display = 'none'; $('setBtn').click(); };
  $('suBack').onclick = () => { if (fromSettings) { $('setupX').style.display = 'none'; } else showSetup('choose'); };
  $('suGen').onclick = genCode;
  $('suUseCustom').onclick = useCustom;
  $('suSend').onclick = () => finishShared(true);
  $('suNoSend').onclick = () => finishShared(false);
  $('suJoin').onclick = joinCode;
  $('suCode').onkeydown = e => { if (e.key === 'Enter') $('suJoin').click(); };
  $('suGuide').onclick = () => { const b = $('sGuide'); if (b) b.click(); };
  const m = location.hash.match(/registro=([A-Z0-9-]+)/i); if (m) { $('suCode').value = fmt(norm(m[1])); history.replaceState(null, '', location.pathname); if (!mode) { fromSettings = false; hasExisting = false; resetShared(); showSetup('shared'); inviteOpen = true; } }
}
function fillLangSel() {
  const sel = $('suLang'); if (!sel) return; const cur = window.__LANG ? window.__LANG() : 'it';
  sel.innerHTML = Object.entries(window.__LANGS || { it: 'Italiano' }).map(([k, v]) => `<option value="${k}"${k === cur ? ' selected' : ''}>${v}</option>`).join('');
}

// ---------- impostazioni: uso condiviso, salvataggio, esci ----------
function settingsHandlers() {
  $('sToShared').onclick = () => {
    $('ov').classList.remove('on'); fromSettings = true; hasExisting = store === 'online' && !!code; resetShared(); $('suProf').value = (window.__getProfile && window.__getProfile()) || 'family'; showSetup('shared');
  };
  $('sStore').onchange = async () => {
    const want = $('sStore').value; if (want === store || mode === 'shared') { $('sStore').value = store; return; }
    $('sStore').disabled = true; $('sStoreNote').textContent = tr('Un attimo: sto copiando i dati…');
    try {
      await loadFB();
      if (want === 'online') { const c = code || newCode(); if (!code) await regCreate(c); code = c; await pushLocalToOnline(c); setState('personal', 'online', c); }
      else { await pullOnlineToLocal(code); setState('personal', 'local', code); }
      location.reload();
    } catch (e) {
      console.error(e); $('sStore').value = store; $('sStore').disabled = false;
      $('sStoreNote').textContent = e && e.code === 'noconfig' ? tr('Configurazione mancante: inserisci i dati Firebase nel file firebase-config.js (vedi la guida).') : tr('Operazione non riuscita: controlla la connessione e riprova.');
    }
  };
  $('sCopyX').onclick = async () => { try { await navigator.clipboard.writeText(fmt(code)); $('sCopyX').textContent = tr('Copiato ✓'); } catch (e) {} };
  $('sLeaveX').onclick = () => { setState(null, null, null); ls.set('mode', null); ls.set('store', null); ls.set('registro', null); location.reload(); };
  $('inviteBtn').onclick = invite; $('inviteBtn2').onclick = invite;
}

// ---------- invito: messaggio + PDF istruzioni iPhone ----------
const webBase = () => (appInfo.webUrl && /^https?:/.test(appInfo.webUrl) ? appInfo.webUrl.replace(/\/?$/, '/') : location.origin + location.pathname);
function inviteText() {
  const web = webBase();
  const play = appInfo.playPackage && !appInfo.playPackage.includes('INCOLLA') ? `https://play.google.com/store/apps/details?id=${appInfo.playPackage}` : '';
  return tr('Ciao! Usiamo Speseuro per le spese.') + '\n\n' +
    (play ? tr('📱 Android: scaricala dal Play Store') + `\n${play}\n\n` : '') +
    tr('🍏 iPhone: apri questo link con Safari e aggiungilo alla schermata Home (istruzioni nel PDF)') + `\n${web}#registro=${code}\n\n` +
    tr('🔑 Codice del registro: {c}', { c: fmt(code) });
}
async function invite() {
  if (!code || mode !== 'shared') return;
  const text = inviteText(), lang = window.__LANG ? window.__LANG() : 'it';
  const name = tr('Come installare Speseuro su iPhone') + '.pdf';
  try {
    const r = await fetch(`istruzioni-iphone-${lang}.pdf`); if (!r.ok) throw 0;
    const pdf = new File([await r.blob()], name, { type: 'application/pdf' });
    if (isNative()) { try { if (await nativeShare(pdf, tr('Invito a Speseuro'), text)) return; } catch (e) { if (e && e.code === 'declined') return; } }
    if (navigator.canShare && navigator.canShare({ files: [pdf], text })) { await navigator.share({ files: [pdf], text, title: tr('Invito a Speseuro') }); return; }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  location.href = 'https://wa.me/?text=' + encodeURIComponent(text + '\n\n' + tr('Istruzioni per iPhone: {u}', { u: webBase().replace(/[^/]*$/, '') + `istruzioni-iphone-${lang}.pdf` }));
}
window.__guideExtra = () => [
  ['Primo avvio: Personale, Famiglia, Separati', 'Al primo avvio scegli «Personale» (da solo, i dati restano nel telefono), «Famiglia» (per chi vive insieme) oppure «Separati» (separati o divorziati). Famiglia e Separati si usano in due: puoi cambiare profilo in Impostazioni senza perdere le spese.'],
  ['Invitare l\'altra persona', 'Con Famiglia o Separati tocca «Genera codice» e poi «Invia l\'invito»: l\'altra persona riceve su WhatsApp il codice, il link e le istruzioni per iPhone. Puoi anche scrivere un codice tuo, di almeno 8 caratteri.'],
  ['Dove salvare i dati', 'In Impostazioni scegli se salvare i dati sul telefono o anche online (copia di sicurezza). Nell\'uso condiviso i dati stanno online, così li vedete tutti e due.']
];

// ---------- prova di 3 mesi e sblocco da 1 € (solo nell'app del Play Store) ----------
async function playService() { try { if ('getDigitalGoodsService' in window) return await window.getDigitalGoodsService('https://play.google.com/billing'); } catch (e) {} return null; }
// App impacchettata (GitHub/Capacitor): acquisto con il plugin cordova-plugin-purchase (Google Play Billing)
let nsPromise = null;
function nativeStore() {
  if (nsPromise) return nsPromise;
  nsPromise = (async () => {
    if (!isNative()) return null;
    for (let i = 0; i < 40 && !(window.CdvPurchase && window.CdvPurchase.store); i++) await new Promise(r => setTimeout(r, 250));
    const C = window.CdvPurchase; if (!C || !C.store) return null;
    const st = C.store, plat = C.Platform.GOOGLE_PLAY;
    st.register([{ id: appInfo.unlockSku, type: C.ProductType.NON_CONSUMABLE, platform: plat }]);
    st.when().approved(t => t.finish()).finished(() => { ls.set('unlocked', '1'); });   // finish = conferma l'acquisto a Google
    await st.initialize([plat]);
    try { await st.restorePurchases(); } catch (e) {}
    return st;
  })().catch(e => { console.error(e); return null; });
  return nsPromise;
}
const nativeProduct = st => st && st.get(appInfo.unlockSku, window.CdvPurchase.Platform.GOOGLE_PLAY);
async function isUnlocked() {
  if (ls.get('unlocked') === '1') return true;
  if (isNative()) { const st = await nativeStore(); const p = nativeProduct(st); if (p && (p.owned || (st.owned && st.owned(appInfo.unlockSku)))) { ls.set('unlocked', '1'); return true; } }
  if (FB && fs && code && store === 'online') { try { const s = await FB.getDoc(FB.doc(fs, 'registri', code, 'meta', 'unlock')); if (s.exists() && s.data().paid) { ls.set('unlocked', '1'); return true; } } catch (e) {} }
  return false;
}
async function checkTrial() {
  if (!ls.get('firstUse')) ls.set('firstUse', String(Date.now()));
  if (!isTWA() && !isNative()) return;       // iPhone e browser: gratis
  const days = (Date.now() - +ls.get('firstUse')) / 864e5, left = Math.ceil(appInfo.trialDays - days);
  if (await isUnlocked()) return;
  let svc = null, price = '1,25 €';
  if (isNative()) {
    const st = await nativeStore(); const p = nativeProduct(st); if (!st || !p) return;   // pagamento non disponibile: niente blocco
    try { const o = p.getOffer && p.getOffer(); const pr = (p.pricing && p.pricing.price) || (o && o.pricingPhases && o.pricingPhases[0] && o.pricingPhases[0].price); if (pr) price = pr; } catch (e) {}
  } else {
    svc = await playService(); if (!svc) return;
    try { const d = (await svc.getDetails([appInfo.unlockSku]))[0]; if (d && d.price) price = new Intl.NumberFormat(window.__LOC ? window.__LOC() : 'it-IT', { style: 'currency', currency: d.price.currency }).format(+d.price.value); } catch (e) {}
  }
  $('lkPrice').textContent = price;
  if (left > 0) { if (left <= 7) { $('trialBar').hidden = false; $('trialBar').querySelector('span').textContent = tr('Prova gratuita: mancano {n} giorni.', { n: left }); } return; }
  $('lockX').style.display = 'flex';
}
async function buy() {
  $('lkErr').textContent = ''; $('lkBuy').disabled = true;
  try {
    if (isNative()) {
      const st = await nativeStore(); const p = nativeProduct(st); if (!st || !p) throw new Error('nosvc');
      const err = await st.order(p.getOffer());
      if (err) { const C = window.CdvPurchase; $('lkErr').textContent = err.code === (C.ErrorCode && C.ErrorCode.PAYMENT_CANCELLED) ? tr('Acquisto annullato.') : tr('Acquisto non riuscito: controlla la connessione e riprova.'); $('lkBuy').disabled = false; return; }
      for (let i = 0; i < 90 && ls.get('unlocked') !== '1'; i++) await new Promise(r => setTimeout(r, 1000));
      if (ls.get('unlocked') !== '1') throw new Error('timeout');
      try { if (FB && fs && code) await FB.setDoc(FB.doc(fs, 'registri', code, 'meta', 'unlock'), { paid: true, ts: Date.now() }); } catch (e) {}
      $('lockX').style.display = 'none'; $('trialBar').hidden = true; $('lkBuy').disabled = false; return;
    }
    const svc = await playService(); if (!svc) throw new Error('nosvc');
    let value = '1.25', currency = 'EUR';
    try { const d = (await svc.getDetails([appInfo.unlockSku]))[0]; if (d && d.price) { value = d.price.value; currency = d.price.currency; } } catch (e) {}
    const req = new PaymentRequest([{ supportedMethods: 'https://play.google.com/billing', data: { sku: appInfo.unlockSku } }], { total: { label: tr('Totale'), amount: { currency, value } } });
    const res = await req.show(); const token = res.details && res.details.purchaseToken;
    await res.complete('success');
    try { if (token) await svc.consume(token); } catch (e) {}   // conferma l'acquisto a Google
    ls.set('unlocked', '1');
    try { if (FB && fs && code) await FB.setDoc(FB.doc(fs, 'registri', code, 'meta', 'unlock'), { paid: true, ts: Date.now() }); } catch (e) {}
    $('lockX').style.display = 'none'; $('trialBar').hidden = true;
  } catch (e) {
    if (e && e.name === 'AbortError') $('lkErr').textContent = tr('Acquisto annullato.');
    else $('lkErr').textContent = tr('Acquisto non riuscito: controlla la connessione e riprova.');
  }
  $('lkBuy').disabled = false;
}
// ---------- indietro: un tocco, un passo ----------
function runImport(id, text) {
  const h = $(id) && $(id).onchange; if (h) h({ target: { files: [new File([text], 'import.dnl')], value: '' } });
}
const DIALOGS = () => [...document.querySelectorAll('.ov')].filter(o => o.id && o.id !== 'persNoteX');
let navStack = [], navNow = null, navBusy = false, navReady = false;
const navSave = () => { try { sessionStorage.setItem('nav', JSON.stringify({ s: navStack, n: navNow })); } catch (e) {} };
function snap() {
  const home = $('setupX').style.display === 'block';
  return { home, shared: home && !$('suShared').hidden, slot: mode ? curSlot() : '', tab: location.hash === '#personali' ? 'p' : '', ov: DIALOGS().filter(o => o.classList.contains('on')).map(o => o.id) };
}
const key = x => JSON.stringify(x.home ? [1, x.shared, x.ov] : [0, x.slot, x.tab, x.ov]);
const isRoot = x => x.home && !x.shared && !x.ov.length;
function canBack() { return navReady && (navStack.length > 0 || !isRoot(snap()) || $('askX').style.display === 'flex'); }
function guard() { if (canBack() && !(history.state && history.state.nav)) history.pushState({ nav: 1 }, ''); }
function paint() {
  paintFrame();
  const b = $('homeBtn'); if (!b) return;
  b.setAttribute('aria-label', tr('‹ Indietro').replace('‹ ', ''));
  $('topIcons').style.display = $('setupX').style.display !== 'block' && mode ? 'flex' : 'none';
  $('pinBtn').setAttribute('aria-pressed', String(!!mode && ls.get('pin') === curSlot()));
}
function track() {
  if (!navReady || navBusy) return;
  const x = snap();
  if (navNow && key(x) !== key(navNow)) {
    const top = navStack[navStack.length - 1];
    if (top && key(top) === key(x)) navStack.pop(); else navStack.push(navNow);
  }
  navNow = x; navSave(); paint(); guard();
}
function apply(t) {
  if (t.home) { showSetup(t.shared ? 'shared' : 'choose'); }
  else {
    if (t.slot && mode && t.slot !== curSlot()) { navNow = t; navSave(); switchTo(t.slot); }
    $('setupX').style.display = 'none';
    if ((location.hash === '#personali') !== (t.tab === 'p')) { history.replaceState(history.state, '', t.tab ? '#personali' : location.pathname + location.search); window.dispatchEvent(new Event('hashchange')); }
  }
  DIALOGS().forEach(o => o.classList.toggle('on', t.ov.includes(o.id)));
}
function goBack() {
  const ax = $('askX'); if (ax && ax.style.display === 'flex') { ax.style.display = 'none'; return; }
  const x = snap();
  let t = navStack.pop();
  while (t && key(t) === key(x)) t = navStack.pop();
  if (!t) {
    if (x.ov.length) t = { ...x, ov: x.ov.slice(0, -1) };
    else if (x.tab && !x.home) t = { ...x, tab: '' };
    else if (!isRoot(x)) t = { home: true, shared: false, slot: x.slot, tab: '', ov: [] };
    else return;
  }
  navBusy = true; apply(t); navNow = snap(); navSave();
  setTimeout(() => { navBusy = false; navNow = snap(); paint(); navSave(); }, 0);
}
function initNav() {
  try { const v = JSON.parse(sessionStorage.getItem('nav')); if (v) { navStack = v.s || []; navNow = v.n; } } catch (e) {}
  navReady = true; track();
  const o = new MutationObserver(() => track());
  [$('setupX'), $('suShared'), ...DIALOGS()].forEach(el => o.observe(el, { attributes: true, attributeFilter: ['style', 'class', 'hidden'] }));
  window.addEventListener('hashchange', () => track());
  $('suProf').addEventListener('change', paintFrame);
  // le schede non aggiungono voci alla cronologia del browser
  document.addEventListener('click', ev => {
    const a = ev.target.closest && ev.target.closest('.tabs a'); if (!a) return;
    ev.preventDefault(); history.replaceState(history.state, '', a.getAttribute('href') === '#personali' ? '#personali' : location.pathname + location.search); window.dispatchEvent(new Event('hashchange'));
  });
  document.addEventListener('pointerdown', guard, true);
  window.addEventListener('popstate', () => { if (canBack()) { goBack(); setTimeout(guard, 0); } });
}


function openExt(u) { try { if (isNative() && window.Capacitor.Plugins && window.Capacitor.Plugins.Browser && u.startsWith('http')) return window.Capacitor.Plugins.Browser.open({ url: u }); } catch (e) {} if (u.startsWith('mailto:')) location.href = u; else window.open(u, '_blank'); }
// ---------- avvio ----------
(async function start() {
  setupHandlers(); settingsHandlers(); fillLangSel();
  $('lkBuy').onclick = buy;
  $('iosPers').onclick = () => { $('iosX').style.display = 'none'; switchTo('personal'); };
  $('iosAgain').onclick = () => checkPlatforms();
  $('iosApply').onclick = applyUnlockCode;
  $('iosPay').onclick = () => openExt('https://www.paypal.com/qrcodes/managed/bf6dc6d8-dfee-4e2b-83a9-54bdbbb276a8?utm_source=consweb_more');
  $('iosMail').onclick = () => openExt('mailto:dnl.lab.idea@gmail.com?subject=' + encodeURIComponent('Richiesta sblocco - Speseuro') + '&body=' + encodeURIComponent('Richiesta sblocco della condivisione.\nCodice del registro: ' + (code || '') + '\n\nGrazie.'));
  if ($('sCorner')) $('sCorner').onclick = () => openExt(appInfo.cornerUrl || 'https://dnl-lab-idea.github.io/dnl-lab-corner/');
  if ($('sMail')) $('sMail').onclick = () => openExt('mailto:dnl.lab.idea@gmail.com?subject=' + encodeURIComponent('Speseuro'));
  // tasto indietro del telefono nell'app Android
  try {
    const AppP = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
    if (isNative() && AppP && AppP.addListener) AppP.addListener('backButton', () => { if (canBack()) goBack(); else AppP.exitApp(); });
  } catch (e) {}
  // avvio nuovo (non un ricaricamento): con la puntina si apre quella sezione, senza si apre il menu
  let fresh = false; try { fresh = !sessionStorage.getItem('run'); sessionStorage.setItem('run', '1'); } catch (e) {}
  if (fresh && mode && ls.get('pin') && !inviteOpen) {
    const sp = document.createElement('div'); sp.id = 'splashX';
    sp.style.cssText = 'position:fixed;inset:0;z-index:99;background:#2563d6;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;color:#fff';
    sp.innerHTML = '<img src="icons/icon-192.png" width="112" height="112" alt="" style="border-radius:26px"><div style="font-size:34px;font-weight:800">Speseuro</div>';
    document.body.appendChild(sp);
    await new Promise(r => setTimeout(r, 1100)); sp.remove();
  }
  if (!mode) { if (!inviteOpen) showSetup('choose'); }
  else {
    const pin = ls.get('pin');
    if (fresh && !inviteOpen && pin && pin !== curSlot() && ls.get('slot_' + pin)) { saveCurSlot(); switchTo(pin); return; }
    await startApp();
    if (fresh && !inviteOpen && pin !== curSlot()) showSetup('choose');
  }
  initNav();
  let pend = null; try { pend = JSON.parse(sessionStorage.getItem('pendImp')); sessionStorage.removeItem('pendImp'); } catch (e) {}
  if (pend) { if (mode && curSlot() === pend.target) { $('setupX').style.display = 'none'; runImport('sImpFile', pend.text); } else if (!mode) runImport('suImpFile', pend.text); }
})();
if ('serviceWorker' in navigator && !window.Capacitor) window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
