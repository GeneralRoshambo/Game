// ============================================================================
// ACCOUNTS & SESSIONS
// - Passwords hashed with bcrypt (never stored or logged in plain text).
// - Session id in an httpOnly, SameSite=Lax cookie, HMAC-signed, stored in
//   SQLite so sign-out and expiry actually revoke it.
// ============================================================================

import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { db } from './db.js';

const PROD = process.env.NODE_ENV === 'production';
const SECRET = process.env.SESSION_SECRET || '';
const COOKIE = 'wyrd_sid';
const DAY = 24 * 60 * 60 * 1000;
const REMEMBER_MS = 30 * DAY;
const SESSION_MS = 12 * 60 * 60 * 1000;
const BCRYPT_ROUNDS = Number(process.env.BCRYPT_ROUNDS || 12);

if (PROD && SECRET.length < 32) {
  console.error('Refusing to start: set SESSION_SECRET to at least 32 random characters.');
  process.exit(1);
}
if (!PROD && SECRET.length < 32) {
  console.warn('[auth] SESSION_SECRET is missing or short. Set it in .env before deploying.');
}

const effectiveSecret = SECRET || crypto.randomBytes(48).toString('hex');

/* ----------------------------------------------------------------- cookies */

function signSid(sid) {
  return crypto.createHmac('sha256', effectiveSecret).update(sid).digest('base64url');
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i === -1) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function safeEqual(a, b) {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function verifyCookieValue(raw) {
  if (!raw) return null;
  const dot = raw.lastIndexOf('.');
  if (dot <= 0) return null;
  const sid = raw.slice(0, dot);
  const mac = raw.slice(dot + 1);
  if (!/^[a-f0-9]{48}$/.test(sid)) return null;
  return safeEqual(mac, signSid(sid)) ? sid : null;
}

function sessionCookie(sid, remember) {
  let c = `${COOKIE}=${sid}.${signSid(sid)}; Path=/; HttpOnly; SameSite=Lax`;
  if (remember) c += `; Max-Age=${Math.floor(REMEMBER_MS / 1000)}`;
  if (PROD) c += '; Secure';
  return c;
}

function clearedCookie() {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${PROD ? '; Secure' : ''}`;
}

/* ---------------------------------------------------------------- sessions */

function createSession(userId, remember) {
  const sid = crypto.randomBytes(24).toString('hex');
  const now = Date.now();
  const ttl = remember ? REMEMBER_MS : SESSION_MS;
  db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(sid, userId, now, now + ttl);
  return sid;
}

function deleteSession(sid) {
  db.prepare('DELETE FROM sessions WHERE id = ?').run(sid);
}

/** Resolves the signed session cookie to a user, or null. */
export function userFromCookieHeader(header) {
  const sid = verifyCookieValue(parseCookies(header)[COOKIE]);
  if (!sid) return null;
  const row = db
    .prepare(`SELECT s.expires_at AS exp, u.id, u.username FROM sessions s
              JOIN users u ON u.id = s.user_id WHERE s.id = ?`)
    .get(sid);
  if (!row) return null;
  if (Number(row.exp) < Date.now()) {
    deleteSession(sid);
    return null;
  }
  return { id: Number(row.id), username: row.username, sid };
}

/** Middleware: attach req.user, and refresh last_seen for the online list. */
export function currentUser(req, res, next) {
  const user = userFromCookieHeader(req.headers.cookie);
  req.user = user;
  if (user) {
    const now = Date.now();
    const last = lastSeen.get(user.id) || 0;
    if (now - last > 30_000) {
      lastSeen.set(user.id, now);
      db.prepare('UPDATE users SET last_seen = ? WHERE id = ?').run(now, user.id);
    }
  }
  next();
}

const lastSeen = new Map();

export function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Sign in first.' });
  next();
}

/* ------------------------------------------------------------- validation */

const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function bad(res, message) {
  return res.status(400).json({ error: message });
}

/* --------------------------------------------------------- attempt limiter */

const attempts = new Map(); // ip -> { count, reset }
function limited(ip) {
  const now = Date.now();
  const rec = attempts.get(ip);
  if (!rec || rec.reset < now) return false;
  return rec.count >= 8;
}
function noteFailure(ip) {
  const now = Date.now();
  const rec = attempts.get(ip);
  if (!rec || rec.reset < now) attempts.set(ip, { count: 1, reset: now + 15 * 60 * 1000 });
  else rec.count += 1;
}
function clearFailures(ip) {
  attempts.delete(ip);
}

/* ------------------------------------------------------------------- routes */

export const authRouter = Router();

authRouter.get('/me', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not signed in.' });
  res.json({ user: { id: req.user.id, username: req.user.username } });
});

authRouter.post('/signup', async (req, res, next) => {
  try {
    const username = String(req.body.username || '').trim();
    const email = String(req.body.email || '').trim();
    const password = String(req.body.password || '');
    const remember = Boolean(req.body.remember);

    if (!USERNAME_RE.test(username)) {
      return bad(res, 'Username: 3-20 characters, letters, numbers or underscore.');
    }
    if (!EMAIL_RE.test(email) || email.length > 254) return bad(res, 'Enter a valid email address.');
    if (password.length < 8) return bad(res, 'Password must be at least 8 characters.');
    if (password.length > 200) return bad(res, 'Password is too long.');

    const taken = db
      .prepare('SELECT username_key, email_key FROM users WHERE username_key = ? OR email_key = ?')
      .get(username.toLowerCase(), email.toLowerCase());
    if (taken) {
      return res.status(409).json({
        error: taken.username_key === username.toLowerCase()
          ? 'That username is taken.'
          : 'That email is already registered.',
      });
    }

    const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const now = Date.now();
    const info = db
      .prepare(`INSERT INTO users (username, username_key, email, email_key, password_hash, created_at, last_seen)
                VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(username, username.toLowerCase(), email, email.toLowerCase(), hash, now, now);

    const userId = Number(info.lastInsertRowid);
    const sid = createSession(userId, remember);
    res.setHeader('Set-Cookie', sessionCookie(sid, remember));
    res.status(201).json({ user: { id: userId, username } });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/signin', async (req, res, next) => {
  try {
    const identifier = String(req.body.identifier || req.body.username || '').trim();
    const password = String(req.body.password || '');
    const remember = Boolean(req.body.remember);
    const ip = req.ip;

    if (limited(ip)) {
      return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
    }
    if (!identifier || !password) return bad(res, 'Enter your username or email and your password.');

    const key = identifier.toLowerCase();
    const row = db
      .prepare('SELECT id, username, password_hash FROM users WHERE username_key = ? OR email_key = ?')
      .get(key, key);

    // Always run a comparison so a missing account and a wrong password take
    // about the same time.
    const hash = row ? row.password_hash : '$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidi';
    const ok = await bcrypt.compare(password, hash);
    if (!row || !ok) {
      noteFailure(ip);
      return res.status(401).json({ error: 'Wrong username/email or password.' });
    }

    clearFailures(ip);
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND expires_at < ?').run(Number(row.id), Date.now());
    const sid = createSession(Number(row.id), remember);
    db.prepare('UPDATE users SET last_seen = ? WHERE id = ?').run(Date.now(), Number(row.id));
    lastSeen.set(Number(row.id), Date.now());
    res.setHeader('Set-Cookie', sessionCookie(sid, remember));
    res.json({ user: { id: Number(row.id), username: row.username } });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/signout', (req, res) => {
  if (req.user) deleteSession(req.user.sid);
  res.setHeader('Set-Cookie', clearedCookie());
  res.json({ ok: true });
});

/* ------------------------------------------------------------------- users */

export function onlinePlayers(excludeId, withinMs = 2 * 60 * 1000) {
  return db
    .prepare('SELECT id, username FROM users WHERE last_seen > ? AND id != ? ORDER BY username COLLATE NOCASE')
    .all(Date.now() - withinMs, excludeId)
    .map((r) => ({ id: Number(r.id), username: r.username }));
}

export function publicUser(id) {
  const row = db.prepare('SELECT id, username FROM users WHERE id = ?').get(id);
  return row ? { id: Number(row.id), username: row.username } : null;
}
