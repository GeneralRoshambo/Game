// Home page: card showcase, built from the real card data at /api/cards.

const grid = document.getElementById('card-grid');
const filters = document.getElementById('suit-filters');
const note = document.getElementById('card-note');
const stack = document.getElementById('hero-stack');

let cards = [];

function cardEl(card) {
  const el = document.createElement('article');
  el.className = `tcg-card suit-${card.suit}`;
  el.innerHTML = `
    <div class="tcg-top">
      <span class="tcg-tag">${card.type}</span>
      <span class="tcg-badge">${card.rank}<small>rank</small></span>
    </div>
    <div class="tcg-art">
      <span class="glyph">${card.symbol}</span>
      <span class="cost">${card.cost} mana</span>
    </div>
    <div class="tcg-name">${card.name}</div>
    <div class="tcg-meta"><span class="dot"></span>${card.suitName}</div>
    <div class="tcg-abil">${card.abilities.length ? card.abilities.map((a) => `<b>${a.label}</b>`).join(' · ') : 'No keyword'}</div>`;
  return el;
}

function render(filter) {
  if (!grid) return;
  grid.textContent = '';
  const list = filter === 'all' ? cards : cards.filter((c) => c.suit === filter);
  const frag = document.createDocumentFragment();
  list.forEach((card) => frag.appendChild(cardEl(card)));
  grid.appendChild(frag);
}

function renderFilters(suits, total) {
  if (!filters) return;
  const all = document.createElement('button');
  all.className = 'filter active';
  all.type = 'button';
  all.textContent = `All ${total}`;
  all.addEventListener('click', () => select('all', all));
  filters.appendChild(all);

  suits.forEach((suit) => {
    const b = document.createElement('button');
    b.className = 'filter';
    b.type = 'button';
    b.innerHTML = `<span class="dot" style="background:var(--suit-${suit.key})"></span>${suit.name}`;
    b.addEventListener('click', () => select(suit.key, b));
    filters.appendChild(b);
  });
}

function select(filter, button) {
  document.querySelectorAll('.filter').forEach((b) => b.classList.remove('active'));
  button.classList.add('active');
  render(filter);
}

function renderHero(list) {
  if (!stack) return;
  const wanted = ['h_maiden', 's_reaper'];
  const picks = wanted.map((id) => list.find((c) => c.id === id)).filter(Boolean);
  while (picks.length < 2 && list.length) picks.push(list[picks.length]);
  stack.textContent = '';
  picks.slice(0, 2).forEach((card) => stack.appendChild(cardEl(card)));
}

fetch('/api/cards')
  .then((r) => r.json())
  .then((data) => {
    cards = data.cards || [];
    if (note) note.textContent = `${data.total} cards · ${data.suits.length} suits · every card is playable in Rank & Ruin`;
    const cardsStat = document.getElementById('stat-cards');
    const suitsStat = document.getElementById('stat-suits');
    if (cardsStat) cardsStat.textContent = data.total;
    if (suitsStat) suitsStat.textContent = data.suits.length;
    renderFilters(data.suits, data.total);
    render('all');
    renderHero(cards);
  })
  .catch(() => {
    if (note) note.textContent = 'The card data could not load. Start the server and reload.';
  });
