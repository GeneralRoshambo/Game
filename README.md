# Wyrd Deck

Two card games, one light shell and a small Node server:

- **Wyrd Deck** (`/game`) — a 52-card poker-hand roguelite.
- **Rank & Ruin** (`/tactics/`) — a 40-card tactical duel on a 3×3 board.

Around them sits a public home page, real accounts, a lobby and live
head-to-head play. The rules of both games are unchanged; the server runs the
same engine the solo game runs in the browser.

## Layout

```
index.html, style.css, js/game.js   Wyrd Deck (solo, client-side)
tactics/                            Rank & Ruin (solo, client-side)
server/                             Express + WebSocket server, auth, matches
public/                             Home, sign in, lobby, live table
```

## Run it locally

Requirements: **Node.js 22.5 or newer** (the server uses the built-in
`node:sqlite` driver and `require('node:sqlite')` must resolve).

```bash
npm install
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"   # generate a secret
# put that value in .env as SESSION_SECRET
npm start
```

Open <http://localhost:3000>.

The database file is created on first start (`data/app.db` by default) with the
`users` and `sessions` tables. There is no separate migration step. Delete the
file to reset all accounts.

### Environment variables

| Name | Purpose |
| --- | --- |
| `PORT` | HTTP + WebSocket port (default `3000`). |
| `HOST` | Bind address (default `0.0.0.0`). |
| `SESSION_SECRET` | Signs the session cookie. 32+ random characters. Required in production. |
| `NODE_ENV` | `development` or `production`. Production adds `Secure` to the cookie. |
| `DB_PATH` | SQLite file path (default `./data/app.db`). |
| `BCRYPT_ROUNDS` | Password hash cost (default `12`). |

`.env` is git-ignored. Commit only `.env.example`.

## Accounts and sessions

- Sign up with username, email and password. Passwords are hashed with bcrypt;
  no plain-text password is written to the database or to a log.
- Sign in with username **or** email.
- The session is a random id in an `HttpOnly`, `SameSite=Lax`, HMAC-signed
  cookie. The id is stored in SQLite, so sign-out and expiry revoke it.
- "Remember me" sets a 30-day cookie; without it the cookie lives for the
  browser session and the server row expires after 12 hours.
- Sign-in failures are rate-limited per IP (8 failures in 15 minutes).

## Multiplayer: what is live today

Rooms live in memory. Accounts and sessions are in SQLite.

Working now:

- Lobby with online players (active in the last two minutes), open rooms,
  create a room, join by code, and resume your own table.
- A match starts automatically when the second player joins.
- Both players get a fresh canonical 40-card Rank & Ruin starter deck.
- **The whole duel is server-authoritative.** The client sends intents
  (`play`, `place`, `target`, `move`, `attack`, `endTurn`, `cancel`); the server
  runs `tactics/js/battle.js` and validates every one, including turn order,
  mana, slot occupancy, valid targets and adjacency.
- Each player only receives their own hand. The opponent's side is sent as
  board cards, hand count, mana, shield count and deck count — never hand
  cards. Both life totals (shields) are visible.
- The board is mirrored for the guest, so "your home row" is always at the
  bottom of the screen.
- Disconnects are detected. The remaining player is told the opponent left.
  The client reconnects up to three times.

Not done yet:

- **Deck choice in multiplayer.** Both players use the canonical starter deck;
  decks saved in the solo game are not sent to the server.
- **Solo games are not server-authoritative.** Wyrd Deck and the Rank & Ruin
  roguelite still run entirely in the browser (they save to localStorage), so
  their progress is not tied to the account.
- **No ranked play, match history, spectators, rematch or turn timers.**
- **Rooms are in memory**, so a server restart drops open rooms. A single
  server instance only; adding a second instance needs a shared store and a
  WebSocket fan-out.

## API

| Method | Path | Notes |
| --- | --- | --- |
| `POST` | `/api/auth/signup` | `{ username, email, password, remember }` |
| `POST` | `/api/auth/signin` | `{ identifier, password, remember }` |
| `POST` | `/api/auth/signout` | Clears the session. |
| `GET` | `/api/auth/me` | Current user or `401`. |
| `GET` | `/api/cards` | Real card data read from `tactics/js/cards.js`. |
| `GET` | `/api/players` | Online players, excluding you. |
| `GET` | `/api/rooms` | Open rooms plus your tables. |
| `POST` | `/api/rooms` | `{ name }` → `{ room }`. |
| `POST` | `/api/rooms/join` | `{ code }` → `{ room }`. |
| `GET` | `/api/rooms/:code` | Room you are a member of. |
| `WS` | `/ws?room=CODE` | Session cookie required. |

## Deploy

The app is a single Node process with a SQLite file. Any host that runs Node and
gives you a persistent disk works (Render, Railway, Fly.io, a VPS).

1. Push the repo and create a Node service. Build command: `npm install`.
   Start command: `npm start`.
2. Set the environment variables: `SESSION_SECRET` (32+ random characters),
   `NODE_ENV=production`, and `PORT` if the platform needs it.
3. Serve over HTTPS. In production the session cookie is `Secure`, so plain
   HTTP will not keep a login.
4. Mount a persistent disk at `data/` (or point `DB_PATH` at a persistent
   path). Without it, accounts are lost when the instance restarts.
5. Keep the service at **one instance**. Rooms and sockets are in memory.

Health check: `GET /api/health`.

## Front-end notes

No build step and no framework. Styles live in `style.css`, `tactics/style.css`
and `public/site.css`, all driven by CSS custom properties. The marketing page
reads `/api/cards`, which imports the same `CARD_DB` the game uses.
