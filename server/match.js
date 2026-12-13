// ============================================================================
// SERVER-SIDE MATCH
// The real battle engine (tactics/js/battle.js) runs here, on the server.
// Clients send intents; the engine validates them and the server sends each
// player a filtered view: your own hand, the opponent's board, both shield
// totals and hand counts. An opponent's hand is never sent to the wire.
// ============================================================================

import { BattleEngine } from '../tactics/js/battle.js';
import { buildStarterDeck, effectiveRank, SUITS } from '../tactics/js/cards.js';
import { ABILITY_INFO } from '../tactics/js/abilities.js';

const ROWS = ['top', 'mid', 'bottom'];
const DIRECTIONS = new Set(['left', 'right', 'forward', 'backward']);

function cardView(card, engine, side, withCost) {
  if (!card) return null;
  return {
    uid: card.uid,
    defId: card.defId,
    name: card.name,
    type: card.type,
    suit: card.suit,
    rank: card.rank,
    rankNow: Math.max(1, effectiveRank(card)),
    abilities: card.abilities || [],
    statuses: card.statuses || {},
    equipment: card.equipment
      ? { name: card.equipment.name, suit: card.equipment.suit, rank: card.equipment.rank }
      : null,
    owner: card.owner || null,
    attacksUsed: card.attacksUsed || 0,
    moved: !!card.movedThisTurn,
    cost: withCost ? (card.type === 'creature' ? engine.computeCreatureCost(side, card) : card.baseCost) : undefined,
  };
}

function translateLog(line, mySide) {
  const youWord = mySide === 'player' ? 'player' : 'enemy';
  const foeWord = mySide === 'player' ? 'enemy' : 'player';
  // Replace the engine's internal side names with "You"/"Opponent".
  return String(line)
    .replace(new RegExp(`\\b${youWord}\\b`, 'g'), 'You')
    .replace(new RegExp(`\\b${foeWord}\\b`, 'g'), 'Opponent')
    // Keep the engine's third-person verbs reading correctly for "You".
    .replace(/\bYou summons\b/g, 'You summon')
    .replace(/\bYou draws\b/g, 'You draw')
    .replace(/\bYou gains\b/g, 'You gain')
    .replace(/\bYou equips\b/g, 'You equip')
    .replace(/\bYou advances\b/g, 'You advance')
    .replace(/\bYou takes\b/g, 'You take')
    .replace(/\bYou returns\b/g, 'You return')
    .replace(/\bYou regenerates\b/g, 'You regenerate')
    .replace(/\bYou succumbs\b/g, 'You succumb');
}

export class Match {
  constructor(hostId) {
    this.hostId = hostId;
    this.engine = new BattleEngine(buildStarterDeck(), buildStarterDeck());
    this.startedAt = Date.now();
  }

  sideOf(userId) {
    return userId === this.hostId ? 'player' : 'enemy';
  }

  other(side) {
    return side === 'player' ? 'enemy' : 'player';
  }

  /* ---------------------------------------------------------------- view */

  viewFor(userId) {
    const engine = this.engine;
    const side = this.sideOf(userId);
    const foe = this.other(side);
    const me = engine.sides[side];
    const them = engine.sides[foe];

    const board = [];
    for (const row of ROWS) {
      for (let index = 0; index < 3; index++) {
        board.push({ row, index, card: cardView(engine.rows[row][index], engine, side, false) });
      }
    }

    let pending = null;
    const pa = engine.pendingAction;
    if (pa && pa.side === side) {
      if (pa.type === 'place') {
        const slots = pa.kind === 'creature'
          ? engine.emptyHomeSlots(side)
          : engine.ownedCreatures(side).map((t) => ({ row: t.row, index: t.index }));
        pending = { type: 'place', kind: pa.kind, slots };
      } else if (pa.type === 'target') {
        const targetType = pa.targetType || ABILITY_INFO[pa.abilityKey]?.targetType || 'none';
        const targets = engine.getValidTargets(side, targetType).map((t) => (
          t.kind === 'creature'
            ? { kind: 'creature', row: t.row, index: t.index }
            : {
              kind: 'discard',
              side: t.side,
              uid: t.uid,
              label: `${t.card.name} (${t.card.rank}${SUITS[t.card.suit].symbol})`,
            }
        ));
        pending = { type: 'target', targetType, abilityKey: pa.abilityKey, targets };
      }
    }

    return {
      you: side,
      turn: engine.active,
      winner: engine.winner, // 'player' | 'enemy' | null (these are seats, not "you")
      mana: me.mana,
      foeMana: them.mana,
      shields: me.shields.length,
      foeShields: them.shields.length,
      deckCount: me.deck.length,
      discardCount: me.discard.length,
      foeHandCount: them.hand.length,
      foeDeckCount: them.deck.length,
      hand: me.hand.map((c) => cardView(c, engine, side, true)),
      board,
      pending,
      log: engine.log_.slice(-8).map((l) => translateLog(l, side)),
      turnNumber: me.turnsTaken,
    };
  }

  /* -------------------------------------------------------------- actions */

  act(userId, action) {
    const engine = this.engine;
    const side = this.sideOf(userId);
    const type = action && action.type;

    if (!type) return { ok: false, error: 'Missing action.' };
    if (engine.winner) return { ok: false, error: 'The match is over.' };
    if (type !== 'endTurn' && type !== 'cancel' && engine.active !== side) {
      return { ok: false, error: 'Wait for your turn.' };
    }
    const pa = engine.pendingAction;

    if (type === 'play') {
      if (pa) return { ok: false, error: 'Finish or cancel the current action first.' };
      const idx = Number(action.handIndex);
      if (!Number.isInteger(idx) || idx < 0 || idx >= engine.sides[side].hand.length) {
        return { ok: false, error: 'That card is not in your hand.' };
      }
      const result = engine.requestPlayCard(side, idx);
      return result.ok ? { ok: true } : { ok: false, error: result.reason };
    }

    if (type === 'place') {
      if (!pa || pa.type !== 'place' || pa.side !== side) {
        return { ok: false, error: 'No card is waiting for a slot.' };
      }
      const row = String(action.row);
      const index = Number(action.index);
      if (!ROWS.includes(row) || !Number.isInteger(index) || index < 0 || index > 2) {
        return { ok: false, error: 'Bad slot.' };
      }
      const result = engine.provideSlot(row, index);
      return result.ok ? { ok: true } : { ok: false, error: result.reason };
    }

    if (type === 'target') {
      if (!pa || pa.type !== 'target' || pa.side !== side) {
        return { ok: false, error: 'No ability is waiting for a target.' };
      }
      const targetType = pa.targetType || ABILITY_INFO[pa.abilityKey]?.targetType || 'none';
      const wanted = action.target || {};
      const valid = engine.getValidTargets(side, targetType);
      const match = valid.find((t) => {
        if (t.kind === 'creature') {
          return wanted.kind === 'creature' && wanted.row === t.row && Number(wanted.index) === t.index;
        }
        return wanted.kind === 'discard' && Number(wanted.uid) === t.uid;
      });
      if (!match) return { ok: false, error: 'That is not a valid target.' };
      const result = engine.provideTarget(match);
      return result.ok ? { ok: true } : { ok: false, error: result.reason };
    }

    if (type === 'move') {
      const row = String(action.row);
      const index = Number(action.index);
      if (!ROWS.includes(row) || !Number.isInteger(index)) return { ok: false, error: 'Bad slot.' };
      if (!DIRECTIONS.has(action.direction)) return { ok: false, error: 'Bad direction.' };
      if (pa) return { ok: false, error: 'Finish or cancel the current action first.' };
      const result = engine.moveCreature(row, index, action.direction);
      return result.ok ? { ok: true } : { ok: false, error: result.reason };
    }

    if (type === 'attack') {
      if (pa) return { ok: false, error: 'Finish or cancel the current action first.' };
      const row = String(action.row);
      const index = Number(action.index);
      if (!ROWS.includes(row) || !Number.isInteger(index)) return { ok: false, error: 'Bad slot.' };
      const card = engine.rows[row][index];
      if (!card || card.owner !== side) return { ok: false, error: 'That is not your creature.' };
      const result = engine.attackCreature(row, index);
      return result.ok ? { ok: true } : { ok: false, error: result.reason };
    }

    if (type === 'cancel') {
      engine.cancelPending();
      return { ok: true };
    }

    if (type === 'endTurn') {
      if (engine.active !== side) return { ok: false, error: 'It is not your turn.' };
      if (pa && pa.side === side) return { ok: false, error: 'Resolve or cancel your pending action first.' };
      engine.endTurn();
      return { ok: true };
    }

    return { ok: false, error: 'Unknown action.' };
  }
}
