const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.get('/', (_, res) => res.sendFile(__dirname + '/index.html'));
app.get('/ice', async (_, res) => {
  const id = process.env.CF_TURN_KEY_ID, tok = process.env.CF_TURN_API_TOKEN;
  if (!id || !tok) return res.json({});
  try {
    const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${id}/credentials/generate-ice-servers`, {
      method: 'POST', headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: 86400 })
    });
    res.json(await r.json());
  } catch { res.json({}); }
});
app.get('/terms', (_, res) => res.sendFile(__dirname + '/terms.html'));
app.get('/config', (_, res) => res.json({ siteKey: process.env.TURNSTILE_SITE_KEY || '' }));

const LOCK_MS = 15000, IDLE_MS = 90000, MAX_PER_IP = 2, BAN_MS = 3600000;
const queue = [];                 // sockets waiting
const partner = new Map();        // socket.id -> partner socket
const matchedAt = new Map();      // socket.id -> time
const reports = new Map();        // ip -> {n, bannedUntil}
const ipCount = new Map();

async function humanOk(token) {
  const secret = process.env.TURNSTILE_SECRET;
  if (!secret) return true; // dev mode: no key set
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret, response: token || '' })
    });
    return (await r.json()).success === true;
  } catch { return false; }
}
const removeFromQueue = s => { const i = queue.indexOf(s); if (i > -1) queue.splice(i, 1); };
function pair() {
  while (queue.length >= 2) {
    const a = queue.shift(), b = queue.shift();
    partner.set(a.id, b); partner.set(b.id, a);
    const t = Date.now(); matchedAt.set(a.id, t); matchedAt.set(b.id, t);
    a.emit('matched', { initiator: true, lockMs: LOCK_MS });
    b.emit('matched', { initiator: false, lockMs: LOCK_MS });
  }
}
function unpair(s, notify = true) {
  const p = partner.get(s.id);
  partner.delete(s.id); matchedAt.delete(s.id);
  if (p) { partner.delete(p.id); matchedAt.delete(p.id); if (notify) p.emit('partner-left'); }
  return p;
}
function enqueue(s) {
  if (queue.includes(s)) return;
  s.lastActive = Date.now(); queue.push(s); s.emit('waiting'); pair();
}

io.on('connection', socket => {
  const ip = (socket.handshake.headers['x-forwarded-for'] || socket.handshake.address || '').split(',')[0].trim();
  socket.ip = ip;
  const rep = reports.get(ip);
  if (rep && rep.bannedUntil > Date.now()) { socket.emit('banned'); return socket.disconnect(true); }
  if ((ipCount.get(ip) || 0) >= MAX_PER_IP) { socket.emit('error-msg', 'Too many tabs open.'); return socket.disconnect(true); }
  ipCount.set(ip, (ipCount.get(ip) || 0) + 1);
  socket.verified = false;

  socket.on('start', async ({ token, adult }) => {
    if (!adult) return socket.emit('error-msg', 'You must confirm you are 18+.');
    if (!socket.verified) {
      if (!(await humanOk(token))) return socket.emit('error-msg', 'Human check failed. Try again.');
      socket.verified = true;
    }
    if (!partner.has(socket.id)) enqueue(socket);
  });
  socket.on('active', () => { socket.lastActive = Date.now(); });
  socket.on('signal', d => { const p = partner.get(socket.id); if (p) p.emit('signal', d); });
  socket.on('chat', text => {
    const p = partner.get(socket.id);
    if (!p || typeof text !== 'string') return;
    const clean = text.slice(0, 500).replace(/https?:\/\/\S+|www\.\S+/gi, '[link removed]');
    p.emit('chat', clean);
  });
  socket.on('next', () => {
    if (!partner.has(socket.id)) return enqueue(socket);
    const left = LOCK_MS - (Date.now() - matchedAt.get(socket.id));
    if (left > 0) return socket.emit('locked', left); // server-side 15s lock
    unpair(socket); enqueue(socket);
  });
  socket.on('report', () => {
    const p = partner.get(socket.id);
    if (!p) return;
    const r = reports.get(p.ip) || { n: 0, bannedUntil: 0 };
    r.n++; if (r.n >= 3) { r.bannedUntil = Date.now() + BAN_MS; r.n = 0; }
    reports.set(p.ip, r);
    console.log('REPORT', new Date().toISOString(), 'reported_ip=' + p.ip);
    unpair(socket); socket.emit('reported'); // works even inside the 15s lock
  });
  socket.on('disconnect', () => {
    removeFromQueue(socket); unpair(socket);
    const n = (ipCount.get(ip) || 1) - 1; n ? ipCount.set(ip, n) : ipCount.delete(ip);
  });
});

// remove inactive users from queue
setInterval(() => {
  for (const s of [...queue]) if (Date.now() - s.lastActive > IDLE_MS) { removeFromQueue(s); s.emit('idle-kicked'); }
}, 15000);

server.listen(process.env.PORT || 3000, () => console.log('running'));
