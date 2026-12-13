// ============================================================================
// LOBBY + LIVE MATCHES
// Rooms live in memory (they are live tables, not records). Accounts and
// sessions live in SQLite. Every game action is applied by the server-side
// engine in match.js; the sockets only carry intents and filtered state.
// ============================================================================

import { WebSocket, WebSocketServer } from 'ws';
import { Match } from './match.js';
import { userFromCookieHeader, onlinePlayers } from './auth.js';

const rooms = new Map();
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_ROOMS_PER_USER = 3;

function makeCode() {
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = '';
    for (let i = 0; i < 6; i++) code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    if (!rooms.has(code)) return code;
  }
  throw new Error('Could not allocate a room code.');
}

function isMember(room, userId) {
  return room.host.id === userId || (room.guest && room.guest.id === userId);
}

function roomSummary(room) {
  return {
    code: room.code,
    name: room.name,
    host: room.host.username,
    guest: room.guest ? room.guest.username : null,
    players: room.guest ? 2 : 1,
    status: room.status,
    createdAt: room.createdAt,
  };
}

function roomFor(user, room) {
  return {
    ...roomSummary(room),
    you: room.host.id === user.id ? 'host' : 'guest',
  };
}

function send(ws, payload) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
}

function broadcastState(room) {
  if (!room.game) return;
  for (const [userId, ws] of room.sockets) {
    send(ws, {
      type: 'state',
      room: roomFor({ id: userId }, room),
      state: room.game.viewFor(userId),
    });
  }
}

function notify(room, payload) {
  for (const ws of room.sockets.values()) send(ws, payload);
}

export function lobbyRoutes(app, requireUser) {
  app.get('/api/players', requireUser, (req, res) => {
    res.json({ players: onlinePlayers(req.user.id) });
  });

  app.get('/api/rooms', requireUser, (req, res) => {
    const open = [...rooms.values()]
      .filter((r) => r.status === 'open')
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(roomSummary);
    const mine = [...rooms.values()]
      .filter((r) => r.status !== 'done' && isMember(r, req.user.id))
      .map((r) => roomFor(req.user, r));
    res.json({ rooms: open, mine });
  });

  app.post('/api/rooms', requireUser, (req, res) => {
    const name = String(req.body.name || '').trim().slice(0, 40);
    const openByUser = [...rooms.values()].filter((r) => isMember(r, req.user.id) && r.status !== 'done');
    if (openByUser.length >= MAX_ROOMS_PER_USER) {
      return res.status(429).json({ error: 'You are already in too many rooms. Close one first.', room: roomFor(req.user, openByUser[0]) });
    }
    const room = {
      code: makeCode(),
      name: name || `${req.user.username}'s room`,
      host: { id: req.user.id, username: req.user.username },
      guest: null,
      status: 'open',
      game: null,
      sockets: new Map(),
      createdAt: Date.now(),
    };
    rooms.set(room.code, room);
    res.status(201).json({ room: roomFor(req.user, room) });
  });

  app.post('/api/rooms/join', requireUser, (req, res) => {
    const code = String(req.body.code || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{4,8}$/.test(code)) return res.status(400).json({ error: 'Enter a valid room code.' });
    const room = rooms.get(code);
    if (!room) return res.status(404).json({ error: 'No room with that code.' });
    if (room.status === 'done') return res.status(410).json({ error: 'That match is over.' });
    if (isMember(room, req.user.id)) return res.json({ room: roomFor(req.user, room) });
    if (room.guest) return res.status(409).json({ error: 'That room is full.' });

    room.guest = { id: req.user.id, username: req.user.username };
    room.status = 'playing';
    room.game = new Match(room.host.id);
    res.json({ room: roomFor(req.user, room) });
    // Tell the host that the table is ready, then push both players a state.
    broadcastState(room);
    notify(room, { type: 'room', room: roomSummary(room) });
  });

  app.get('/api/rooms/:code', requireUser, (req, res) => {
    const room = rooms.get(String(req.params.code || '').toUpperCase());
    if (!room) return res.status(404).json({ error: 'No room with that code.' });
    if (!isMember(room, req.user.id)) return res.status(403).json({ error: 'You are not at this table.' });
    res.json({ room: roomFor(req.user, room) });
  });
}

/* --------------------------------------------------------------- websocket */

export function attachWebSockets(server) {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { socket.destroy(); return; }
    if (url.pathname !== '/ws') { socket.destroy(); return; }

    const user = userFromCookieHeader(req.headers.cookie);
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    const room = rooms.get(String(url.searchParams.get('room') || '').toUpperCase());
    if (!room || !isMember(room, user.id)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.user = user;
      ws.room = room;
      wss.emit('connection', ws);
    });
  });

  wss.on('connection', (ws) => {
    const { user, room } = ws;

    // One live socket per player per room: a reconnect replaces the old one.
    const previous = room.sockets.get(user.id);
    if (previous && previous !== ws) {
      try { previous.close(4000, 'Reconnected elsewhere.'); } catch { /* ignore */ }
    }
    room.sockets.set(user.id, ws);
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    send(ws, { type: 'room', room: roomSummary(room) });
    if (room.game) broadcastState(room);

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (msg.type !== 'action' || !room.game) return;

      const result = room.game.act(user.id, msg.action);
      if (!result.ok) {
        send(ws, { type: 'error', message: result.error || 'That move is not valid.' });
        // Re-sync the sender so a rejected move cannot leave the UI ahead.
        send(ws, { type: 'state', room: roomFor(user, room), state: room.game.viewFor(user.id) });
        return;
      }
      if (room.game.engine.winner && room.status !== 'done') room.status = 'done';
      broadcastState(room);
    });

    ws.on('close', () => {
      if (room.sockets.get(user.id) === ws) room.sockets.delete(user.id);
      if (room.status === 'playing') {
        room.status = 'done';
        for (const [otherId, other] of room.sockets) {
          if (otherId !== user.id) send(other, { type: 'opponentLeft', message: 'Your opponent left the table.' });
        }
      }
    });

    ws.on('error', () => { try { ws.close(); } catch { /* ignore */ } });
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { try { ws.terminate(); } catch { /* ignore */ } continue; }
      ws.isAlive = false;
      try { ws.ping(); } catch { /* ignore */ }
    }
  }, 30_000);
  heartbeat.unref?.();

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [code, room] of rooms) {
      const stale = now - room.createdAt > 3 * 60 * 60 * 1000;
      const emptyDone = room.status === 'done' && room.sockets.size === 0;
      const emptyOpen = room.status === 'open' && room.sockets.size === 0 && now - room.createdAt > 30 * 60 * 1000;
      if (stale || emptyDone || emptyOpen) rooms.delete(code);
    }
  }, 60_000);
  sweep.unref?.();

  return wss;
}

export function roomCount() {
  return rooms.size;
}
