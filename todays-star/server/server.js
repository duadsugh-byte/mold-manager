'use strict';
// 오늘의 별 서버 — 의존성 없는 Node.js (Termux에서 `pkg install nodejs`만 있으면 돼요)
const http = require('http'), fs = require('fs'), path = require('path'), { execFile } = require('child_process');
const PORT = +process.env.PORT || 8787;
const PUB = path.join(__dirname, '..', 'public');
const DATA = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const MEDIA = path.join(DATA, 'media');
fs.mkdirSync(MEDIA, { recursive: true });
const FILE = path.join(DATA, 'state.json');

let db = { keys: {}, auth: { pin: '1234' }, tvcfg: { host: '', enabled: false } };
try { db = Object.assign(db, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (e) { /* 처음 실행 */ }
let saveT = null;
function save() {
  clearTimeout(saveT);
  saveT = setTimeout(() => { const tmp = FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(db)); fs.renameSync(tmp, FILE); }, 400);
}

// ---- 권한 ----
const PARENT_KEYS = new Set(['tasks', 'price', 'bi', 'bc', 'active', 'launch', 'town', 'arc', 'custom', 'cp']);
const KID_KEYS = new Set(['st', 'al', 'kids', 'hi', 'yt', 'mis', 'audio', 'date']);
const fails = new Map();
function checkPin(req, pin) {
  const ip = req.socket.remoteAddress, f = fails.get(ip) || { n: 0, until: 0 };
  if (Date.now() < f.until) return { ok: false, locked: true };
  if (pin && pin === db.auth.pin) { fails.delete(ip); return { ok: true }; }
  if (pin !== undefined && pin !== '') { f.n++; if (f.n >= 5) { f.until = Date.now() + 60000; f.n = 0; } fails.set(ip, f); }
  return { ok: false, locked: Date.now() < f.until };
}
const isParent = req => checkPin(req, req.headers['x-parent-pin'] || '').ok;

// ---- 실시간(SSE) ----
const clients = new Set();
function broadcast(ev, data) {
  const m = `event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) { try { c.write(m); } catch (e) { clients.delete(c); } }
}
setInterval(() => { for (const c of clients) { try { c.write(': ping\n\n'); } catch (e) { clients.delete(c); } } }, 20000);

// ---- 거실 TV (안드로이드 셋탑, ADB) ----
const TVPKG = { 'com.google.android.youtube.tv': 'YouTube', 'com.google.android.youtube.tvkids': 'YouTube', 'com.google.android.apps.youtube.tvkids': 'YouTube', 'com.netflix.ninja': '넷플릭스', 'net.cj.cjhv.gs.tving': '티빙', 'com.disney.disneyplus': '디즈니+', 'com.ebs.kids': 'EBS 키즈' };
const POLL = 20; // 초
const today = () => { const d = new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); };
const hhmm = () => { const d = new Date(); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
function tvState() {
  let t = db.keys.tv && JSON.parse(JSON.stringify(db.keys.tv.v));
  if (!t) t = { online: false, on: false, locked: false, app: null, pkg: '', title: '', limit: 90, allowed: ['YouTube', 'EBS 키즈', '디즈니+'], used: {}, log: [], date: today(), host: '', enabled: false };
  if (t.date !== today()) { t.used = {}; t.date = today(); }
  return t;
}
function setTv(patch) {
  const t = Object.assign(tvState(), patch);
  t.host = db.tvcfg.host; t.enabled = db.tvcfg.enabled;
  const same = db.keys.tv && JSON.stringify(db.keys.tv.v) === JSON.stringify(t);
  if (same) return t;
  db.keys.tv = { v: t, ts: Date.now() };
  broadcast('state', { keys: { tv: db.keys.tv } }); save();
  return t;
}
function tvLog(t, text) { t.log = [{ at: hhmm(), t: text }].concat(t.log || []).slice(0, 8); }
function adb(args, cb) { execFile('adb', ['-s', db.tvcfg.host].concat(args), { timeout: 8000 }, cb); }
let polling = false;
function tvPoll() {
  if (polling) return;
  if (!db.tvcfg.enabled || !db.tvcfg.host) { setTv({ online: false }); return; }
  polling = true;
  execFile('adb', ['connect', db.tvcfg.host], { timeout: 6000 }, () => {
    adb(['shell', 'dumpsys window | grep mCurrentFocus; dumpsys power | grep mWakefulness='], (err, out) => {
      polling = false;
      if (err) { setTv({ online: false }); return; }
      const on = /mWakefulness=Awake/.test(out);
      const m = /mCurrentFocus=Window\{\S+ \S+ ([\w.]+)\//.exec(out);
      const pkg = m ? m[1] : '';
      const launcher = !pkg || /launcher|leanback|systemui/i.test(pkg);
      const app = on && !launcher ? (TVPKG[pkg] || pkg.split('.').pop()) : null;
      const t = tvState(); t.online = true;
      if (t.app !== app) tvLog(t, app ? app + ' 시작' : (t.app + ' 종료'));
      t.on = on; t.app = app; t.pkg = app ? pkg : '';
      if (app) {
        t.used[app] = Math.round(((t.used[app] || 0) + POLL / 60) * 100) / 100;
        const total = Object.values(t.used).reduce((a, b) => a + b, 0);
        let why = '';
        if (t.locked) why = '시청 잠금'; else if (!t.allowed.includes(app)) why = '허용 앱 아님'; else if (total >= t.limit) why = '오늘 시간 끝';
        if (why) {
          adb(['shell', 'input keyevent 3'], () => { });
          tvLog(t, app + ' 바로 닫음 · ' + why);
          if (why === '오늘 시간 끝') { adb(['shell', 'input keyevent 223'], () => { }); tvLog(t, 'TV 화면 끔 · 오늘 시간 끝'); }
        }
      }
      setTv(t);
    });
  });
}
setInterval(tvPoll, POLL * 1000); setTimeout(tvPoll, 2000);

// ---- HTTP 도구 ----
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.mov': 'video/quicktime' };
function readBody(req, limit) {
  return new Promise((res, rej) => {
    let n = 0; const ch = [];
    req.on('data', d => { n += d.length; if (n > limit) { rej(new Error('too large')); req.destroy(); } else ch.push(d); });
    req.on('end', () => res(Buffer.concat(ch).toString('utf8')));
    req.on('error', rej);
  });
}
const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };
function serveFile(req, res, file) {
  fs.stat(file, (e, st) => {
    if (e || !st.isFile()) { res.writeHead(404); res.end('not found'); return; }
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (range) {
      let s = range[1] ? +range[1] : 0, en = range[2] ? +range[2] : st.size - 1;
      if (!range[1] && range[2]) { s = Math.max(0, st.size - +range[2]); en = st.size - 1; }
      en = Math.min(en, st.size - 1);
      if (s > en) { res.writeHead(416, { 'content-range': 'bytes */' + st.size }); res.end(); return; }
      res.writeHead(206, { 'content-type': type, 'accept-ranges': 'bytes', 'content-range': `bytes ${s}-${en}/${st.size}`, 'content-length': en - s + 1 });
      fs.createReadStream(file, { start: s, end: en }).pipe(res);
    } else {
      res.writeHead(200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': st.size, 'cache-control': file.endsWith('.html') || file.endsWith('sw.js') ? 'no-cache' : 'public, max-age=3600' });
      fs.createReadStream(file).pipe(res);
    }
  });
}
const safeName = n => String(n || 'file').replace(/[^\w.\-가-힣]+/g, '_').slice(-80);

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), p = u.pathname;
  try {
    if (p === '/api/state' && req.method === 'GET') {
      const keys = Object.assign({}, db.keys); keys.tv = { v: tvState(), ts: (db.keys.tv && db.keys.tv.ts) || 0 };
      return json(res, 200, { keys });
    }
    if (p === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      res.write('retry: 3000\n\n'); clients.add(res); req.on('close', () => clients.delete(res)); return;
    }
    if (p === '/api/sync' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req, 15e6) || '{}'), parent = isParent(req);
      const changed = {}, rejected = [];
      for (const [k, v] of Object.entries(body.keys || {})) {
        if (PARENT_KEYS.has(k)) { if (!parent) { rejected.push(k); continue; } }
        else if (!KID_KEYS.has(k)) { rejected.push(k); continue; }
        db.keys[k] = { v, ts: Date.now() }; changed[k] = db.keys[k];
      }
      if (Object.keys(changed).length) { broadcast('state', { keys: changed }); save(); }
      return json(res, 200, { ok: true, rejected });
    }
    if (p === '/api/auth' && req.method === 'POST') {
      const b = JSON.parse(await readBody(req, 1e4) || '{}'); return json(res, 200, checkPin(req, String(b.pin || '')));
    }
    if (p === '/api/pin' && req.method === 'POST') {
      if (!isParent(req)) return json(res, 403, { ok: false });
      const b = JSON.parse(await readBody(req, 1e4) || '{}');
      if (!/^\d{4}$/.test(b.new || '')) return json(res, 400, { ok: false });
      db.auth.pin = b.new; save(); return json(res, 200, { ok: true });
    }
    if (p === '/api/say' && req.method === 'POST') {
      if (!isParent(req)) return json(res, 403, { ok: false });
      const b = JSON.parse(await readBody(req, 1e4) || '{}'); const text = String(b.text || '').slice(0, 80);
      if (text) broadcast('say', { text }); return json(res, 200, { ok: true });
    }
    if (p === '/api/media' && req.method === 'POST') {
      if (!isParent(req)) return json(res, 403, { ok: false });
      const name = Date.now() + '_' + safeName(u.searchParams.get('name')), file = path.join(MEDIA, name);
      let n = 0; const ws = fs.createWriteStream(file);
      req.on('data', d => { n += d.length; if (n > 800e6) { req.destroy(); ws.destroy(); fs.unlink(file, () => { }); } });
      req.pipe(ws); ws.on('finish', () => json(res, 200, { ok: true, url: '/media/' + name })); ws.on('error', () => json(res, 500, { ok: false }));
      return;
    }
    if (p === '/api/tv' && req.method === 'POST') {
      if (!isParent(req)) return json(res, 403, { ok: false });
      const b = JSON.parse(await readBody(req, 1e4) || '{}'), t = tvState();
      if (b.a === 'stop') { if (t.pkg) adb(['shell', 'am force-stop ' + t.pkg], () => { }); adb(['shell', 'input keyevent 3'], () => { }); tvLog(t, (t.app || 'TV') + ' 종료 · 부모 폰에서 종료'); t.app = null; }
      else if (b.a === 'off') { adb(['shell', 'input keyevent 223'], () => { }); tvLog(t, 'TV 화면 끔 · 부모 폰'); t.on = false; t.app = null; }
      else if (b.a === 'config') {
        if (typeof b.limit === 'number') t.limit = Math.max(10, Math.min(300, b.limit));
        if (typeof b.locked === 'boolean') { t.locked = b.locked; tvLog(t, b.locked ? '시청 잠금 켬' : '시청 잠금 끔'); }
        if (Array.isArray(b.allowed)) t.allowed = b.allowed.map(String).slice(0, 20);
      } else if (b.a === 'host') { db.tvcfg = { host: String(b.host || '').slice(0, 60), enabled: !!b.enabled }; save(); setTimeout(tvPoll, 100); }
      setTv(t); return json(res, 200, { ok: true });
    }
    if (p.startsWith('/media/')) return serveFile(req, res, path.join(MEDIA, path.basename(decodeURIComponent(p))));
    let rel = p === '/' ? '/index.html' : p;
    const f = path.normalize(path.join(PUB, rel));
    if (!f.startsWith(PUB)) { res.writeHead(403); return res.end(); }
    return serveFile(req, res, f);
  } catch (e) { return json(res, 500, { ok: false, error: String(e.message || e) }); }
});
server.listen(PORT, '0.0.0.0', () => console.log('오늘의 별 서버: http://0.0.0.0:' + PORT));
process.on('SIGTERM', () => { try { fs.writeFileSync(FILE, JSON.stringify(db)); } catch (e) { } process.exit(0); });
