'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const DS = require(path.join(__dirname, '..', 'deep-signal', 'core.js'));

function targetOf(state) {
  return state.contacts.find((c) => c.isTarget);
}

test('Deep Signal: генерация детерминирована seed и раундом', () => {
  const a = DS.generateContacts(12345, 1, 7);
  const b = DS.generateContacts(12345, 1, 7);
  const c = DS.generateContacts(12345, 2, 7);
  assert.deepStrictEqual(a.contacts.map((x) => [x.id, x.freq, x.shape]), b.contacts.map((x) => [x.id, x.freq, x.shape]));
  assert.notDeepStrictEqual(a.contacts.map((x) => x.freq), c.contacts.map((x) => x.freq));
});

test('Deep Signal: ровно одна цель, деколи вне допуска', () => {
  for (let seed = 1; seed <= 50; seed++) {
    const g = DS.generateContacts(seed, 1, 7);
    const target = g.contacts.find((c) => c.id === g.targetId);
    assert.ok(target, 'цель существует');
    assert.strictEqual(target.freq, g.targetFreq);
    assert.strictEqual(target.shape, g.targetShape);
    assert.strictEqual(g.contacts.filter((c) => c.isTarget).length, 1, 'одна цель');
    const inTolerance = g.contacts.filter((c) => Math.abs(c.freq - target.freq) <= DS.TOLERANCE);
    assert.strictEqual(inTolerance.length, 1, 'seed ' + seed + ': только цель в допуске');
  }
});

test('Deep Signal: точная настройка и усиление дают захват цели', () => {
  const state = DS.createGame({ seed: 7, rounds: 3 });
  const target = targetOf(state);
  DS.setTuning(state, target.freq);
  DS.setGain(state, 0.75);
  const res = DS.lock(state);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(state.status, 'hit');
  assert.strictEqual(state.combo, 1);
  assert.ok(state.score >= 100);
  assert.strictEqual(state.history[0].ok, true);
});

test('Deep Signal: слабый сигнал не тратит жизнь, ложная цель тратит', () => {
  const state = DS.createGame({ seed: 11, rounds: 3 });
  const target = targetOf(state);
  DS.setTuning(state, target.freq);
  DS.setGain(state, 0.05);
  const weak = DS.lock(state);
  assert.strictEqual(weak.ok, false);
  assert.strictEqual(weak.reason, 'weak');
  assert.strictEqual(state.lives, DS.START_LIVES);

  const decoy = state.contacts.find((c) => !c.isTarget && Math.abs(c.freq - target.freq) > DS.TOLERANCE);
  DS.setTuning(state, decoy.freq);
  DS.setGain(state, 0.75);
  const wrong = DS.lock(state);
  assert.strictEqual(wrong.ok, false);
  assert.strictEqual(state.lives, DS.START_LIVES - 1);
  assert.strictEqual(state.combo, 0);
});

test('Deep Signal: таймаут снимает жизнь и раунд можно закрыть', () => {
  const state = DS.createGame({ seed: 3, rounds: 2 });
  DS.tick(state, DS.ROUND_TIME + 1);
  assert.strictEqual(state.status, 'timeout');
  assert.strictEqual(state.lives, DS.START_LIVES - 1);
  const round = state.round;
  DS.advance(state);
  assert.strictEqual(state.round, round + 1);
  assert.strictEqual(state.status, 'playing');
});

test('Deep Signal: таймаут последнего раунда не даёт победу', () => {
  const state = DS.createGame({ seed: 13, rounds: 1 });
  DS.tick(state, DS.ROUND_TIME + 1);
  DS.advance(state);
  assert.strictEqual(state.status, 'lost', 'таймаут не считается победой');
});

test('Deep Signal: после всех раундов статус won', () => {
  const state = DS.createGame({ seed: 5, rounds: 2 });
  for (let i = 0; i < 2; i++) {
    const target = targetOf(state);
    DS.setTuning(state, target.freq);
    DS.setGain(state, 0.8);
    assert.strictEqual(DS.lock(state).ok, true);
    DS.advance(state);
  }
  assert.strictEqual(state.status, 'won');
  assert.strictEqual(state.round, 2);
});

test('Deep Signal: три промаха по таймауту дают lost', () => {
  const state = DS.createGame({ seed: 9, rounds: 5 });
  for (let i = 0; i < DS.START_LIVES; i++) {
    DS.tick(state, DS.ROUND_TIME + 1);
    if (state.status !== 'lost') DS.advance(state);
  }
  assert.strictEqual(state.status, 'lost');
  assert.strictEqual(state.lives, 0);
});

test('Deep Signal: настройки зажаты, форма и осциллограмма валидны', () => {
  const state = DS.createGame({ seed: 1 });
  assert.strictEqual(DS.setTuning(state, -50), 0);
  assert.strictEqual(DS.setTuning(state, 500), 100);
  assert.strictEqual(DS.setGain(state, -2), 0);
  assert.strictEqual(DS.setGain(state, 3), 1);
  const wave = DS.waveform(targetOf(state), 64, 0.5);
  assert.strictEqual(wave.length, 64);
  assert.ok(wave.every((v) => Number.isFinite(v) && Math.abs(v) <= 1));
  assert.strictEqual(DS.shape('nope').id, 'pulse');
});
