// Lobby: online players, open rooms, create/join.

const $ = (id) => document.getElementById(id);

function setMsg(id, text, kind) {
  const el = $(id);
  if (!el) return;
  el.textContent = text;
  el.className = `form-msg show ${kind}`;
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    ...options,
  });
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) {
    const err = new Error(data.error || 'Something went wrong.');
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function empty(text) {
  const el = document.createElement('div');
  el.className = 'empty';
  el.textContent = text;
  return el;
}

function roomRow(room, actionLabel, onAction) {
  const row = document.createElement('div');
  row.className = 'room';

  const main = document.createElement('div');
  main.className = 'room-main';

  const name = document.createElement('div');
  name.className = 'room-name';
  name.textContent = room.name;

  const meta = document.createElement('div');
  meta.className = 'room-meta';
  meta.textContent = `${room.host} · ${room.players}/2 players${room.status !== 'open' ? ` · ${room.status}` : ''}`;

  main.append(name, meta);

  const code = document.createElement('span');
  code.className = 'room-code';
  code.textContent = room.code;

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn btn-sm';
  btn.textContent = actionLabel;
  btn.addEventListener('click', onAction);

  row.append(main, code, btn);
  return row;
}

function goToRoom(code) {
  location.href = `/play?room=${encodeURIComponent(code)}`;
}

function renderRooms(rooms, mine) {
  const list = $('room-list');
  list.textContent = '';
  if (!rooms.length) {
    list.append(empty('No open rooms yet. Create one and share the code.'));
  } else {
    rooms.forEach((room) => {
      list.append(roomRow(room, 'Join', async () => {
        try {
          const data = await api('/api/rooms/join', { method: 'POST', body: JSON.stringify({ code: room.code }) });
          goToRoom(data.room.code);
        } catch (err) {
          setMsg('join-msg', err.message, 'error');
        }
      }));
    });
  }

  const mineList = $('mine-list');
  mineList.textContent = '';
  if (!mine || !mine.length) {
    mineList.append(empty('You are not in a room yet.'));
  } else {
    mine.forEach((room) => {
      mineList.append(roomRow(room, room.status === 'open' ? 'Open' : 'Resume', () => goToRoom(room.code)));
    });
  }
}

function renderPlayers(players) {
  const list = $('player-list');
  list.textContent = '';
  if (!players.length) {
    list.append(empty('Nobody else is online right now.'));
    return;
  }
  players.forEach((player) => {
    const row = document.createElement('div');
    row.className = 'player';
    const avatar = document.createElement('span');
    avatar.className = 'avatar';
    avatar.textContent = player.username.slice(0, 1).toUpperCase();
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = player.username;
    const status = document.createElement('span');
    status.className = 'status';
    status.innerHTML = '<span class="dot-live"></span>online';
    row.append(avatar, name, status);
    list.append(row);
  });
}

async function refresh() {
  try {
    const [rooms, players] = await Promise.all([
      api('/api/rooms'),
      api('/api/players'),
    ]);
    renderRooms(rooms.rooms || [], rooms.mine || []);
    renderPlayers(players.players || []);
  } catch (err) {
    if (err.status === 401) location.href = '/signin?next=/lobby';
  }
}

async function boot() {
  let me;
  try {
    const data = await api('/api/auth/me');
    me = data.user;
  } catch {
    location.href = '/signin?next=/lobby';
    return;
  }

  $('who-name').textContent = me.username;
  $('avatar').textContent = me.username.slice(0, 1).toUpperCase();
  $('lobby-root').hidden = false;

  $('create-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const data = await api('/api/rooms', {
        method: 'POST',
        body: JSON.stringify({ name: $('room-name').value.trim() }),
      });
      goToRoom(data.room.code);
    } catch (err) {
      setMsg('create-msg', err.message, 'error');
      button.disabled = false;
      if (err.data && err.data.room) {
        setTimeout(() => goToRoom(err.data.room.code), 900);
      }
    }
  });

  $('join-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const data = await api('/api/rooms/join', {
        method: 'POST',
        body: JSON.stringify({ code: $('join-code').value.trim() }),
      });
      goToRoom(data.room.code);
    } catch (err) {
      setMsg('join-msg', err.message, 'error');
      button.disabled = false;
    }
  });

  $('btn-signout').addEventListener('click', async () => {
    try { await api('/api/auth/signout', { method: 'POST' }); } catch { /* ignore */ }
    location.href = '/';
  });

  await refresh();
  setInterval(refresh, 4000);
}

boot();
