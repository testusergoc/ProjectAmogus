/* ============================================================
 *  DEEP SIGNAL · ECHO-9
 *  Детерминированное ядро без DOM: генерация сигналов,
 *  настройка, захват и счёт. Работает в браузере и Node.
 * ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DeepSignal = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SHAPES = [
    { id: 'pulse', name: 'ИМПУЛЬС', glyph: '▮▮▮' },
    { id: 'sine', name: 'СИНУС', glyph: '∿∿∿' },
    { id: 'square', name: 'МЕАНДР', glyph: '⌐¬⌐' },
  ];

  const SHAPE_BY_ID = {};
  for (const s of SHAPES) SHAPE_BY_ID[s.id] = s;

  const DEFAULT_ROUNDS = 5;
  const DEFAULT_CONTACTS = 7;
  const ROUND_TIME = 45;
  const TOLERANCE = 5;
  const SCAN_RANGE = 11;
  const MIN_SIGNAL = 0.62;
  const START_LIVES = 3;

  function makeRng(seed) {
    let a = (seed >>> 0) || 0x9e3779b9;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function roundRng(seed, round) {
    return makeRng(((seed >>> 0) ^ Math.imul(round + 1, 0x9E3779B1)) >>> 0);
  }

  function pick(rng, list) { return list[Math.floor(rng() * list.length) % list.length]; }
  function clamp(v, min, max) { return v < min ? min : (v > max ? max : v); }

  const CALL_A = ['КИЛЬ', 'ОРБ', 'НЕБ', 'ВАК', 'ЛУН', 'ТЕН', 'АРК', 'ЗОВ', 'ПУЛ', 'ДРЕ'];
  const CALL_B = ['-7', '-9', '-12', '-4', '-21', '-3', '-8', '-17', '-5', '-33'];

  function callsign(rng) { return pick(rng, CALL_A) + pick(rng, CALL_B); }

  /** Контакты раунда. Ровно один контакт — цель и он единственный в допуске. */
  function generateContacts(seed, round, count) {
    const rng = roundRng(seed, round);
    const total = Math.max(4, count || DEFAULT_CONTACTS);
    const targetFreq = 18 + Math.round(rng() * 64);
    const targetShape = pick(rng, SHAPES).id;
    const contacts = [];
    const used = [];

    function freeFreq(minGap) {
      for (let tries = 0; tries < 40; tries++) {
        const f = 8 + Math.round(rng() * 84);
        if (Math.abs(f - targetFreq) <= minGap) continue;
        if (used.some((u) => Math.abs(u - f) <= minGap)) continue;
        used.push(f);
        return f;
      }
      const f = 8 + Math.round(rng() * 84);
      used.push(f);
      return f;
    }

    // Деколь рядом с целью: другой формы, но в зоне слышимости.
    const nearShape = pick(rng, SHAPES.filter((s) => s.id !== targetShape)).id;
    const nearFreq = targetFreq + (rng() < 0.5 ? -1 : 1) * (TOLERANCE + 3);
    used.push(nearFreq);
    contacts.push({ id: 'C' + round + '-near', name: callsign(rng), freq: clamp(nearFreq, 2, 98), shape: nearShape, amp: 0.55 + rng() * 0.35, phase: rng() * 6.28, isTarget: false });

    while (contacts.length < total - 1) {
      contacts.push({ id: 'C' + round + '-' + contacts.length, name: callsign(rng), freq: freeFreq(TOLERANCE), shape: pick(rng, SHAPES).id, amp: 0.4 + rng() * 0.5, phase: rng() * 6.28, isTarget: false });
    }

    const target = {
      id: 'C' + round + '-target', name: callsign(rng), freq: targetFreq,
      shape: targetShape, amp: 0.75 + rng() * 0.25, phase: rng() * 6.28, isTarget: true,
    };
    contacts.push(target);
    for (let i = contacts.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = contacts[i]; contacts[i] = contacts[j]; contacts[j] = tmp;
    }
    return { contacts, targetId: target.id, targetFreq, targetShape };
  }

  function createGame(opts) {
    const options = opts || {};
    const seed = options.seed == null ? (Date.now() >>> 0) : (options.seed >>> 0);
    const state = {
      seed,
      rounds: Math.max(1, options.rounds || DEFAULT_ROUNDS),
      contactCount: Math.max(4, options.contacts || DEFAULT_CONTACTS),
      round: 0,
      score: 0,
      best: 0,
      lives: START_LIVES,
      combo: 0,
      maxCombo: 0,
      tuning: 50,
      gain: 0.55,
      time: ROUND_TIME,
      status: 'playing',
      message: 'Настройте частоту и усиление, затем захватите цель.',
      contacts: [],
      targetId: null,
      objective: null,
      history: [],
      lastLock: null,
    };
    beginRound(state);
    return state;
  }

  function beginRound(state) {
    state.round += 1;
    const generated = generateContacts(state.seed, state.round, state.contactCount);
    state.contacts = generated.contacts;
    state.targetId = generated.targetId;
    state.objective = {
      shape: generated.targetShape,
      freq: generated.targetFreq,
      tolerance: TOLERANCE,
      band: [Math.max(0, generated.targetFreq - 8), Math.min(100, generated.targetFreq + 8)],
    };
    state.tuning = clamp(generated.targetFreq + (generated.targetFreq > 50 ? -13 : 13), 0, 100);
    state.gain = 0.55;
    state.time = ROUND_TIME;
    state.status = 'playing';
    state.message = 'Смена ' + state.round + ': ищите несущую в указанном пеленге.';
    state.lastLock = null;
  }

  function nearestContact(state, range) {
    const r = range == null ? SCAN_RANGE : range;
    let best = null;
    for (const c of state.contacts) {
      const d = Math.abs(c.freq - state.tuning);
      if (!best || d < best.dist) best = { contact: c, dist: d };
    }
    if (!best || best.dist > r) return null;
    best.quality = Math.max(0, 1 - best.dist / (TOLERANCE * 2));
    best.signal = best.quality * (0.3 + 0.7 * state.gain);
    return best;
  }

  function readout(state) {
    const near = nearestContact(state);
    return {
      contact: near ? near.contact : null,
      distance: near ? near.dist : null,
      quality: near ? near.quality : 0,
      signal: near ? near.signal : 0,
      tuning: state.tuning,
      gain: state.gain,
    };
  }

  function setTuning(state, value) {
    state.tuning = clamp(Number(value) || 0, 0, 100);
    return state.tuning;
  }

  function nudgeTuning(state, delta) {
    return setTuning(state, state.tuning + (Number(delta) || 0));
  }

  function setGain(state, value) {
    state.gain = clamp(Number(value) || 0, 0, 1);
    return state.gain;
  }

  function miss(state, reason) {
    state.lives -= 1;
    state.combo = 0;
    state.status = state.lives <= 0 ? 'lost' : 'playing';
    state.message = reason;
    if (state.lives <= 0) state.message = 'Связь потеряна. Пост уходит в тишину.';
    state.lastLock = { ok: false, reason };
    return state.lastLock;
  }

  function lock(state) {
    if (state.status !== 'playing') return { ok: false, reason: 'phase' };
    const near = nearestContact(state);
    if (!near) {
      state.message = 'В этом секторе нет несущей.';
      state.lastLock = { ok: false, reason: 'empty' };
      return state.lastLock;
    }
    if (near.signal < MIN_SIGNAL) {
      state.message = 'Сигнал слабый: точнее частота или больше усиление.';
      state.lastLock = { ok: false, reason: 'weak', signal: near.signal };
      return state.lastLock;
    }
    if (!near.contact.isTarget) {
      return miss(state, 'Это не цель. Ложный контакт: ' + near.contact.name + '.');
    }
    const points = 100 + state.combo * 25 + Math.round(state.time) * 2;
    state.score += points;
    state.combo += 1;
    state.maxCombo = Math.max(state.maxCombo, state.combo);
    state.status = 'hit';
    state.message = 'ЗАХВАТ: ' + near.contact.name + ' · +' + points;
    state.lastLock = { ok: true, contact: near.contact, points, signal: near.signal };
    state.history.push({ round: state.round, ok: true, points, name: near.contact.name });
    return state.lastLock;
  }

  function timeout(state) {
    if (state.status !== 'playing') return;
    state.lives -= 1;
    state.combo = 0;
    state.status = state.lives <= 0 ? 'lost' : 'timeout';
    state.message = state.lives <= 0 ? 'Связь потеряна. Пост уходит в тишину.' : 'Время вышло. Цель ушла в шум.';
    state.history.push({ round: state.round, ok: false, points: 0, name: null });
  }

  function tick(state, dt) {
    if (state.status !== 'playing') return state;
    state.time = Math.max(0, state.time - Math.max(0, Number(dt) || 0));
    if (state.time <= 0) timeout(state);
    return state;
  }

  function advance(state) {
    if (state.status === 'hit') {
      if (state.round >= state.rounds) {
        state.status = 'won';
        state.message = 'Смена закрыта. Все цели опознаны.';
        return state;
      }
      beginRound(state);
    } else if (state.status === 'timeout') {
      if (state.round >= state.rounds) {
        state.status = 'lost';
        state.message = 'Смена закрыта без цели. Последняя несущая ушла в шум.';
        return state;
      }
      beginRound(state);
    }
    return state;
  }

  function shape(id) { return SHAPE_BY_ID[id] || SHAPE_BY_ID.pulse; }

  function waveform(contact, samples, t) {
    const n = Math.max(8, samples || 96);
    const time = t == null ? 0 : t;
    const out = [];
    for (let i = 0; i < n; i++) {
      const x = i / (n - 1);
      let v;
      if (!contact) {
        v = Math.sin(x * 60 + time * 8) * 0.12 + (Math.sin(x * 137 + time * 3) * 0.08);
      } else if (contact.shape === 'sine') {
        v = Math.sin(x * Math.PI * 8 + contact.phase + time) * contact.amp;
      } else if (contact.shape === 'square') {
        v = (Math.sin(x * Math.PI * 10 + contact.phase + time) >= 0 ? 1 : -1) * contact.amp * 0.8;
      } else {
        v = (Math.sin(x * Math.PI * 24 + contact.phase + time) > 0.72 ? 1 : -0.25) * contact.amp;
      }
      out.push(v);
    }
    return out;
  }

  return {
    SHAPES, TOLERANCE, ROUND_TIME, MIN_SIGNAL, START_LIVES,
    createGame, generateContacts, readout, setTuning, nudgeTuning, setGain,
    lock, tick, advance, waveform, shape, nearestContact,
  };
});
