// Live table client. All rules run on the server (server/match.js); this file
// only sends intents and draws the filtered state the server sends back.

import { SUITS } from '/tactics/js/cards.js';
import { ABILITY_INFO } from '/tactics/js/abilities.js';

const $ = (id) => document.getElementById(id);
const code = (new URLSearchParams(location.search).get('room') || '').toUpperCase();

const ROWS = ['top', 'mid', 'bottom'];
const STATUS_ICONS = {
  protected: '🛡',
  fortified: '⚓',
  rooted: '🌿',
  cannotAttack: '😨',
  silenced: '🔇',
  stealth: '👻',
  berserk: '😡',
  enrage: '🔥',
  multiAttack: '⚔⚔',
  counterattack: '↩',
  lifesteal: '♥',
  regen: '💫',
};

let ws = null;
let retries = 0;
let state = null;
let room = null;
let selectedUid = null;
let lastErrorTimer = null;
let gameOverShown = false;

/* ------------------------------------------------------------------ helpers */

function myTurn() {
  return !!(state && state.turn === state.you && !state.winner);
}

function homeRowOf(side) {
  return side === 'player' ? 'bottom' : 'top';
}

function viewRows() {
  return state.you === 'player' ? ['top', 'mid', 'bottom'] : ['bottom', 'mid', 'top'];
}

function viewCols() {
  return state.you === 'player' ? [0, 1, 2] : [2, 1, 0];
}

function cardAt(row, index) {
  const cell = state.board.find((c) => c.row === row && c.index === index);
  return cell ? cell.card : null;
}

function statusIcons(card) {
  const bits = [];
  for (const [key, icon] of Object.entries(STATUS_ICONS)) {
    if (card.statuses[key]) bits.push(icon);
  }
  if (card.statuses.poison) bits.push(`☠${card.statuses.poison}`);
  return bits.join(' ');
}

function send(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
}

function act(action) {
  send({ type: 'action', action });
}

function showError(message) {
  const el = $('prompt');
  el.textContent = message;
  el.className = 'prompt error';
  clearTimeout(lastErrorTimer);
  lastErrorTimer = setTimeout(() => renderPrompt(), 2600);
}

/* ---------------------------------------------------------------- connection */

function connect() {
  if (!code) {
    showError('No room code in the address.');
    return;
  }
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${scheme}://${location.host}/ws?room=${encodeURIComponent(code)}`);

  ws.addEventListener('open', () => {
    retries = 0;
    $('turn-indicator').textContent = 'Connected';
  });

  ws.addEventListener('message', (event) => {
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }

    if (msg.type === 'state') {
      const previousCards = state ? state.board.map((c) => c.card && c.card.uid) : [];
      state = msg.state;
      room = msg.room;
      if (selectedUid && !state.board.some((c) => c.card && c.card.uid === selectedUid)) selectedUid = null;
      if (previousCards.length === 0) selectedUid = null;
      renderAll();
    } else if (msg.type === 'room') {
      room = msg.room;
      renderRoom();
    } else if (msg.type === 'error') {
      showError(msg.message);
    } else if (msg.type === 'opponentLeft') {
      showError(msg.message || 'Your opponent left the table.');
      $('waiting-hint').textContent = msg.message || 'Your opponent left the table.';
    }
  });

  ws.addEventListener('close', () => {
    if (gameOverShown) return;
    $('turn-indicator').textContent = 'Disconnected';
    if (retries < 3) {
      retries += 1;
      setTimeout(connect, 1500 * retries);
    } else {
      showError('Connection lost. Reload the page to rejoin.');
    }
  });

  ws.addEventListener('error', () => {
    $('turn-indicator').textContent = 'Connection error';
  });
}

/* ------------------------------------------------------------------- render */

function renderRoom() {
  if (!room) return;
  $('room-chip').textContent = room.code;
  $('waiting-code').textContent = room.code || '······';
  if (room.status === 'open') {
    $('waiting').hidden = false;
    $('waiting-hint').textContent = 'The match starts as soon as the second player joins.';
  } else if (room.status === 'playing' || room.status === 'done') {
    $('waiting').hidden = true;
  }
}

function renderAll() {
  if (!state) return;
  renderRoom();
  renderSeats();
  renderBoard();
  renderActionPanel();
  renderHand();
  renderPrompt();
  renderLog();
  renderButtons();
  renderOver();
}

function renderSeats() {
  const you = state;
  $('you-name').textContent = room && room.you === 'host' ? room.host : (room ? room.guest || 'You' : 'You');
  $('foe-name').textContent = room
    ? (room.you === 'host' ? (room.guest || 'Waiting…') : room.host)
    : 'Opponent';
  $('you-stats').textContent = `${you.mana} mana · ${you.shields} shields · ${you.deckCount} deck`;
  $('foe-stats').textContent = `${you.foeMana} mana · ${you.foeShields} shields · ${you.foeHandCount} cards`;

  const indicator = $('turn-indicator');
  indicator.classList.remove('you', 'foe');
  if (state.winner) {
    indicator.textContent = 'Match over';
  } else if (state.turn === state.you) {
    indicator.textContent = 'Your turn';
    indicator.classList.add('you');
  } else {
    indicator.textContent = "Opponent's turn";
    indicator.classList.add('foe');
  }
}

function renderBoard() {
  const rows = viewRows();
  const cols = viewCols();
  const me = state.you;
  const pending = state.pending || null;

  rows.forEach((row, displayIndex) => {
    const container = $(`view-row-${displayIndex}`);
    container.textContent = '';
    cols.forEach((col) => {
      const card = cardAt(row, col);
      const slot = document.createElement('div');
      slot.className = 'slot';
      slot.dataset.row = row;
      slot.dataset.index = String(col);

      if (pending && pending.type === 'place' && pending.slots.some((s) => s.row === row && s.index === col)) {
        slot.classList.add('pending');
      }
      if (pending && pending.type === 'target' && pending.targets.some((t) => t.kind === 'creature' && t.row === row && t.index === col)) {
        slot.classList.add('targetable');
      }
      if (card && card.owner === me && !card.statuses.protected) slot.classList.add('mine');

      if (card) {
        const rank = card.rankNow;
        const mini = document.createElement('div');
        mini.className = `mini-card suit-${card.suit}`;
        mini.innerHTML = `
          ${card.equipment ? '<div class="mc-equip">🗡</div>' : ''}
          <div class="mc-top"><span>${card.owner === me ? '🧍' : '👹'}</span><span>${SUITS[card.suit].symbol}</span></div>
          <div class="mc-rank">${rank}</div>
          <div class="mc-name">${card.name}</div>
          <div class="mc-status">${statusIcons(card)}</div>`;
        if (card.uid === selectedUid) slot.classList.add('selected');
        slot.appendChild(mini);
      }

      slot.addEventListener('click', () => onSlotClick(row, col, card));
      container.appendChild(slot);
    });
  });
}

function renderHand() {
  const hand = $('hand');
  hand.textContent = '';
  if (!state.hand.length) {
    hand.classList.add('empty');
    hand.textContent = 'No cards in hand.';
    return;
  }
  hand.classList.remove('empty');

  state.hand.forEach((card, index) => {
    const affordable = state.mana >= card.cost;
    const el = document.createElement('div');
    el.className = `card suit-${card.suit} ${affordable ? 'affordable' : 'unaffordable'}`;
    el.dataset.index = String(index);
    const ability = card.abilities && card.abilities[0] ? ABILITY_INFO[card.abilities[0]]?.label : '';
    el.innerHTML = `
      <div class="c-top"><span>${card.cost} mana</span><span>${SUITS[card.suit].symbol}</span></div>
      <div class="c-rank">${card.rank}</div>
      <div class="c-name">${card.name}</div>
      <div class="c-type">${card.type}${ability ? ' · ' + ability : ''}</div>`;
    el.addEventListener('click', () => onHandClick(index));
    hand.appendChild(el);
  });
}

function renderActionPanel() {
  const panel = $('action-panel');
  panel.textContent = '';

  // Abilities that target a discard pile use buttons, not board slots.
  if (state && state.pending && state.pending.type === 'target') {
    const pileTargets = state.pending.targets.filter((t) => t.kind === 'discard');
    pileTargets.forEach((target) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn';
      b.textContent = target.label || 'Pick card';
      b.addEventListener('click', () => act({ type: 'target', target: { kind: 'discard', uid: target.uid } }));
      panel.appendChild(b);
    });
    return;
  }

  if (!state || !selectedUid || !myTurn() || state.pending) return;

  const cell = state.board.find((c) => c.card && c.card.uid === selectedUid);
  if (!cell || cell.card.owner !== state.you) return;
  const card = cell.card;
  const { row, index } = cell;

  const canMove = !card.moved && !card.statuses.fortified && !card.statuses.rooted;
  const empty = (r, i) => !cardAt(r, i);
  const seq = state.you === 'player' ? ['bottom', 'mid', 'top'] : ['top', 'mid', 'bottom'];
  const at = seq.indexOf(row);
  const forwardRow = at >= 0 && at < seq.length - 1 ? seq[at + 1] : null;
  const backRow = at > 0 ? seq[at - 1] : null;

  const neighbourRows = row === 'mid' ? ['top', 'bottom'] : ['mid'];
  const adjacentFoe = neighbourRows.some((r) => {
    const c = cardAt(r, index);
    return c && c.owner !== state.you;
  });
  const fullyAdvanced = row === seq[seq.length - 1] && index === 1;
  const attacksAllowed = card.statuses.multiAttack ? 2 : 1;
  const canAttack = !card.statuses.cannotAttack && card.attacksUsed < attacksAllowed && (adjacentFoe || fullyAdvanced);

  const add = (label, enabled, action, extraClass) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `btn ${extraClass || ''}`.trim();
    b.textContent = label;
    b.disabled = !enabled;
    b.addEventListener('click', () => act(action));
    panel.appendChild(b);
  };

  add('◀ Left', canMove && index > 0 && empty(row, index - 1), { type: 'move', row, index, direction: 'left' });
  add('Right ▶', canMove && index < 2 && empty(row, index + 1), { type: 'move', row, index, direction: 'right' });
  add('▲ Advance', canMove && forwardRow && empty(forwardRow, index), { type: 'move', row, index, direction: 'forward' });
  add('▼ Retreat', canMove && backRow && empty(backRow, index), { type: 'move', row, index, direction: 'backward' });
  add(
    fullyAdvanced && !adjacentFoe ? 'Attack (direct!)' : 'Attack',
    canAttack,
    { type: 'attack', row, index },
    canAttack ? 'btn-primary' : ''
  );
}

function renderPrompt() {
  const el = $('prompt');
  el.className = 'prompt';
  if (!state) {
    el.textContent = 'Connecting…';
    return;
  }
  if (state.winner) {
    el.textContent = 'The match is over.';
    return;
  }
  if (state.pending) {
    el.innerHTML = state.pending.type === 'place'
      ? '<strong>Choose a slot</strong> for the card you played.'
      : '<strong>Choose a target</strong> for that ability.';
    return;
  }
  if (state.turn !== state.you) {
    el.textContent = 'Waiting for your opponent to finish their turn.';
    return;
  }
  if (room && room.status === 'open') {
    el.textContent = 'Waiting for an opponent to join.';
    return;
  }
  el.textContent = 'Your turn. Play a card, or pick one of your creatures to move or attack.';
}

function renderLog() {
  const log = $('log');
  log.textContent = '';
  const lines = state.log || [];
  if (!lines.length) {
    const div = document.createElement('div');
    div.textContent = 'The table is quiet. Play a card to start the match.';
    log.appendChild(div);
    return;
  }
  lines.forEach((line) => {
    const div = document.createElement('div');
    div.textContent = line;
    log.appendChild(div);
  });
  log.scrollTop = log.scrollHeight;
}

function renderButtons() {
  const pendingMine = !!(state.pending && state.pending.type);
  $('btn-cancel').disabled = !(state && pendingMine && myTurn());
  $('btn-end').disabled = !(myTurn() && !state.pending);
}

function renderOver() {
  if (!state || !state.winner || gameOverShown) return;
  gameOverShown = true;
  const won = state.winner === state.you;
  $('over-title').textContent = won ? 'You win.' : 'You lose.';
  $('over-text').textContent = won
    ? 'Your opponent is out of shields. Take the table again?'
    : 'Your shields are gone. Open a new room and try again.';
  $('gameover').hidden = false;
  $('waiting').hidden = true;
}

/* ------------------------------------------------------------------ actions */

function onHandClick(index) {
  if (!state || !myTurn() || state.pending) return;
  selectedUid = null;
  act({ type: 'play', handIndex: index });
}

function onSlotClick(row, index, card) {
  if (!state || !myTurn()) return;

  if (state.pending && state.pending.type === 'place') {
    if (state.pending.slots.some((s) => s.row === row && s.index === index)) {
      act({ type: 'place', row, index });
    }
    return;
  }
  if (state.pending && state.pending.type === 'target') {
    if (state.pending.targets.some((t) => t.kind === 'creature' && t.row === row && t.index === index)) {
      act({ type: 'target', target: { kind: 'creature', row, index } });
    }
    return;
  }
  if (card && card.owner === state.you) {
    selectedUid = selectedUid === card.uid ? null : card.uid;
    renderAll();
  }
}

/* --------------------------------------------------------------------- boot */

async function boot() {
  try {
    const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
    if (!res.ok) {
      location.href = `/signin?next=${encodeURIComponent(`/play?room=${code}`)}`;
      return;
    }
  } catch {
    showError('Cannot reach the server.');
    return;
  }

  if (!code) {
    location.href = '/lobby';
    return;
  }

  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(code)}`, { credentials: 'same-origin' });
    if (!res.ok) throw new Error('room');
    const data = await res.json();
    room = data.room;
    renderRoom();
  } catch {
    document.body.innerHTML = '<p style="padding:40px;font-family:Inter,sans-serif">This table does not exist. <a href="/lobby">Back to the lobby</a></p>';
    return;
  }

  $('btn-end').addEventListener('click', () => act({ type: 'endTurn' }));
  $('btn-cancel').addEventListener('click', () => {
    selectedUid = null;
    act({ type: 'cancel' });
  });

  connect();
}

boot();
