const express = require('express');
const http    = require('http');
const WebSocket = require('ws');
const path    = require('path');

const app    = express();
const server = http.createServer(app);
const wss    = new WebSocket.Server({ server });

// ── Static files ─────────────────────────────────────────
app.use(express.static(path.join(__dirname, 'public')));

// ── Room store:  roomId → Set<{ ws, peerId, displayName }> ──
const rooms = new Map();

function getRoom(id) { return rooms.get(id) || new Set(); }

function broadcast(roomId, msg, excludeWs = null) {
  const json = JSON.stringify(msg);
  getRoom(roomId).forEach(p => {
    if (p.ws !== excludeWs && p.ws.readyState === WebSocket.OPEN)
      p.ws.send(json);
  });
}

function send(ws, msg) {
  if (ws.readyState === WebSocket.OPEN)
    ws.send(JSON.stringify(msg));
}

// ── WebSocket handler ─────────────────────────────────────
wss.on('connection', ws => {
  let roomId = null, peerId = null, displayName = null;

  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    switch (msg.type) {

      case 'join': {
        roomId      = msg.roomId;
        peerId      = msg.peerId;
        displayName = msg.displayName || 'User';

        if (!rooms.has(roomId)) rooms.set(roomId, new Set());
        const room = rooms.get(roomId);

        // Tell joiner who is already here
        const existing = [...room].map(p => ({ peerId: p.peerId, displayName: p.displayName }));
        room.add({ ws, peerId, displayName });

        send(ws, { type: 'room-info', roomId, peers: existing, peerCount: room.size });

        // Tell existing peers
        broadcast(roomId, { type: 'peer-joined', peerId, displayName, peerCount: room.size }, ws);

        console.log(`[JOIN]  ${displayName} → ${roomId}  (${room.size} peers)`);
        break;
      }

      case 'offer':
      case 'answer':
      case 'ice-candidate': {
        const target = [...getRoom(roomId)].find(p => p.peerId === msg.targetPeerId);
        if (target) send(target.ws, { ...msg, fromPeerId: peerId });
        break;
      }

      case 'ping':
        send(ws, { type: 'pong', timestamp: msg.timestamp });
        break;

      case 'chat':
        broadcast(roomId, { type: 'chat', fromPeerId: peerId, displayName, message: msg.message, ts: Date.now() }, ws);
        break;
    }
  });

  ws.on('close', () => {
    if (!roomId || !peerId) return;
    const room = getRoom(roomId);
    room.forEach(p => { if (p.ws === ws) room.delete(p); });

    if (room.size === 0) { rooms.delete(roomId); }
    else broadcast(roomId, { type: 'peer-left', peerId, displayName, peerCount: room.size });

    console.log(`[LEAVE] ${displayName} ← ${roomId}  (${room.size} peers left)`);
  });

  ws.on('error', err => console.error('[WS ERR]', err.message));
});

// ── Health check ──────────────────────────────────────────
app.get('/health', (_req, res) => res.json({
  status: 'ok',
  rooms: rooms.size,
  peers: [...rooms.values()].reduce((s, r) => s + r.size, 0),
  uptime: Math.floor(process.uptime())
}));

// ── Start ─────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, () =>
  console.log(`\n🟠 MEETN5  →  http://localhost:${PORT}\n`));
