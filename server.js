// GTA277 online sunucusu — bağımlılık yok, sadece Node.js (18+) gerekir.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const PORT = process.env.PORT || 3000, MAXP = Number(process.env.MAX_PLAYERS) || 16;
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const server = http.createServer((req, res) => {
  if (req.url === '/health') return res.end('ok');
  if (req.url === '/' || req.url.startsWith('/?') || req.url === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  }
  res.writeHead(404); res.end('404');
});

const clients = new Map(); let nextId = 1;

function frame(str) {
  const b = Buffer.from(str), l = b.length; let h;
  if (l < 126) h = Buffer.from([0x81, l]);
  else if (l < 65536) { h = Buffer.alloc(4); h[0] = 0x81; h[1] = 126; h.writeUInt16BE(l, 2); }
  else { h = Buffer.alloc(10); h[0] = 0x81; h[1] = 127; h.writeBigUInt64BE(BigInt(l), 2); }
  return Buffer.concat([h, b]);
}
function drop(c) {
  if (c.dead) return; c.dead = true; clients.delete(c.id); c.buf = Buffer.alloc(0); c.sock.destroy();
}
function send(c, obj) {
  if (c.dead || !c.sock.writable) return;
  if (c.sock.writableLength > 1e6) return drop(c);
  c.sock.write(frame(JSON.stringify(obj)));
}

server.on('upgrade', (req, sock) => {
  const key = req.headers['sec-websocket-key'];
  if (req.url !== '/ws' || !key || String(req.headers.upgrade).toLowerCase() !== 'websocket' || clients.size >= MAXP) {
    sock.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return;
  }
  const acc = crypto.createHash('sha1').update(key + GUID).digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + acc + '\r\n\r\n');
  sock.setNoDelay(true);
  const c = { id: 'p' + nextId++, sock, d: {}, buf: Buffer.alloc(0), alive: true, dead: false, t0: 0, n: 0 };
  clients.set(c.id, c);
  send(c, { t: 'w', id: c.id });
  sock.on('data', chunk => { c.buf = Buffer.concat([c.buf, chunk]); if (c.buf.length > 16384) return drop(c); parse(c); });
  sock.on('close', () => drop(c)); sock.on('error', () => drop(c));
});

function parse(c) {
  while (!c.dead && c.buf.length >= 2) {
    const b0 = c.buf[0], b1 = c.buf[1], op = b0 & 15; let len = b1 & 127, off = 2;
    if (!(b0 & 128) || !(b1 & 128) || len === 127) return drop(c);
    if (len === 126) { if (c.buf.length < 4) return; len = c.buf.readUInt16BE(2); off = 4; }
    if (len > 4096) return drop(c);
    if (c.buf.length < off + 4 + len) return;
    const mask = c.buf.subarray(off, off + 4), data = Buffer.from(c.buf.subarray(off + 4, off + 4 + len));
    for (let i = 0; i < len; i++) data[i] ^= mask[i & 3];
    c.buf = c.buf.subarray(off + 4 + len);
    if (op === 8) return drop(c);
    if (op === 9 && len < 126) c.sock.write(Buffer.concat([Buffer.from([0x8a, len]), data]));
    else if (op === 10) c.alive = true;
    else if (op === 1) onMsg(c, data.toString());
  }
}

const NUM = ['x', 'y', 'z', 'f', 's', 'ly', 'lp', 'k', 'dd', 'fin', 'm', 'cr'];
function onMsg(c, s) {
  let m; try { m = JSON.parse(s); } catch { return; }
  if (!m || m.t !== 'p' || !m.d || typeof m.d !== 'object') return;
  const now = Date.now(); if (now - c.t0 > 1000) { c.t0 = now; c.n = 0; } if (++c.n > 40) return;
  const d = m.d, o = c.d;
  for (const k of NUM) if (k in d) { const v = d[k]; if (v === null) o[k] = null; else if (typeof v === 'number' && isFinite(v)) o[k] = v; }
  for (const k of ['g', 'st', 'ar']) if (k in d) o[k] = d[k] ? 1 : 0;
  if ('n' in d) o.n = String(d.n).slice(0, 14);
  if (Array.isArray(d.o) && d.o.length === 4) o.o = d.o.map(v => Math.max(0, Math.min(7, v | 0)));
  if (d.ch && typeof d.ch === 'object') o.ch = { n: Number(d.ch.n) || 0, m: String(d.ch.m).slice(0, 80) };
  if (d.sh && typeof d.sh === 'object') {
    const s2 = d.sh, t = {};
    for (const k of ['n', 'ox', 'oy', 'oz', 'tx', 'ty', 'tz']) t[k] = Number(s2[k]) || 0;
    t.sd = Math.max(1, Math.min(10, Number(s2.sd) || 4));
    t.to = typeof s2.to === 'string' ? s2.to.slice(0, 12) : null;
    t.nn = Array.isArray(s2.nn) ? s2.nn.slice(0, 3).map(Number) : null;
    o.sh = t;
  }
}

setInterval(() => {            // saniyede ~15 kez herkese durum gönder
  if (clients.size < 2) return;
  const snap = { t: 's', p: [...clients.values()].map(c => ({ id: c.id, d: c.d })) };
  for (const c of clients.values()) send(c, snap);
}, 66);
setInterval(() => {            // kopan bağlantıları temizle
  for (const c of clients.values()) {
    if (!c.alive) { drop(c); continue; }
    c.alive = false; if (c.sock.writable) c.sock.write(Buffer.from([0x89, 0]));
  }
}, 30000);

server.listen(PORT, () => console.log('GTA277 sunucusu çalışıyor: http://localhost:' + PORT));
