// ============================================================================
// WYRD DECK SERVER
// Express + WebSocket host for the two games, the accounts API and the lobby.
// The game engine is the same tactics/ code the browser runs, imported here
// and executed server-side so a client cannot rewrite the rules.
// ============================================================================

import './env.js';

import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

import { authRouter, currentUser, requireUser } from './auth.js';
import { lobbyRoutes, attachWebSockets, roomCount } from './rooms.js';
import { purgeExpiredSessions, dbPath } from './db.js';
import { CARD_DB, SUITS } from '../tactics/js/cards.js';
import { ABILITY_INFO } from '../tactics/js/abilities.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
app.use(express.json({ limit: '64kb' }));
app.use(express.urlencoded({ extended: false, limit: '64kb' }));
app.use(currentUser);

/* -------------------------------------------------------------------- api */

app.get('/api/health', (req, res) => {
  res.json({ ok: true, rooms: roomCount(), cards: CARD_DB.length, uptime: Math.round(process.uptime()) });
});

app.use('/api/auth', authRouter);
lobbyRoutes(app, requireUser);

// Real card data for the marketing showcase. Read from tactics/js/cards.js,
// so the page can never drift from the game.
app.get('/api/cards', (req, res) => {
  res.json({
    total: CARD_DB.length,
    suits: Object.entries(SUITS).map(([key, s]) => ({ key, name: s.name, symbol: s.symbol, theme: s.theme })),
    cards: CARD_DB.map((card) => ({
      id: card.id,
      name: card.name,
      type: card.type,
      suit: card.suit,
      suitName: SUITS[card.suit].name,
      symbol: SUITS[card.suit].symbol,
      rank: card.rank,
      cost: card.baseCost,
      flavor: card.flavor,
      abilities: card.abilities.map((key) => ({ key, label: ABILITY_INFO[key]?.label || key })),
    })),
  });
});

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Unknown API route.' });
});

/* ------------------------------------------------------------------ pages */

app.use(express.static(path.join(ROOT, 'public'), { extensions: ['html'] }));
app.use('/js', express.static(path.join(ROOT, 'js')));
app.use('/tactics', express.static(path.join(ROOT, 'tactics')));
app.get('/style.css', (req, res) => res.sendFile(path.join(ROOT, 'style.css')));

app.get('/', (req, res) => res.sendFile(path.join(ROOT, 'public', 'home.html')));
app.get('/home', (req, res) => res.sendFile(path.join(ROOT, 'public', 'home.html')));
app.get(['/signin', '/signup'], (req, res) => res.sendFile(path.join(ROOT, 'public', 'auth.html')));
app.get('/lobby', (req, res) => res.sendFile(path.join(ROOT, 'public', 'lobby.html')));
app.get('/play', (req, res) => res.sendFile(path.join(ROOT, 'public', 'play.html')));
app.get('/game', (req, res) => res.sendFile(path.join(ROOT, 'index.html')));

app.get('/favicon.ico', (req, res) => res.status(204).end());

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Not found.' });
  res.status(404).sendFile(path.join(ROOT, 'public', 'home.html'));
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error('[server]', err);
  if (req.path.startsWith('/api/')) return res.status(500).json({ error: 'Server error.' });
  res.status(500).send('Server error.');
});

/* ----------------------------------------------------------------- server */

const server = http.createServer(app);
attachWebSockets(server);

purgeExpiredSessions();
const purge = setInterval(purgeExpiredSessions, 60 * 60 * 1000);
purge.unref?.();

server.listen(PORT, HOST, () => {
  console.log(`Wyrd Deck server listening on http://localhost:${PORT}`);
  console.log(`  database: ${dbPath()}`);
  console.log(`  cards:    ${CARD_DB.length}`);
  if (!process.env.SESSION_SECRET) {
    console.warn('  warning:  SESSION_SECRET is not set. Sessions use a temporary key.');
  }
});

function shutdown(signal) {
  console.log(`\n[server] ${signal} received, closing.`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 4000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
