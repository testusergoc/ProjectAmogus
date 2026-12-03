'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const SRC = path.join(__dirname, '..', 'src');
require(path.join(SRC, 'core', 'util.js'));
require(path.join(SRC, 'game', 'data.js'));
require(path.join(SRC, 'game', 'minigames.js'));
const VP = globalThis.VP;
const U = VP.util;
const MG = VP.minigames;

/** Прокручиваем показ последовательности до фазы ввода. */
function toInput(mg) {
  for (let i = 0; i < 400 && mg.state === 'watch'; i++) mg.update(0.05);
  return mg;
}

test('саймон: нажатая кнопка гаснет через мгновение', () => {
  const mg = toInput(MG.createSimon(U.makeRng(31), 4));
  assert.strictEqual(mg.state, 'input');
  const i = mg.seq[0];
  assert.strictEqual(mg.press(i), true);
  assert.strictEqual(mg.flashIndex, i, 'кнопка подсвечивается сразу после нажатия');
  mg.update(0.1);
  assert.strictEqual(mg.flashIndex, i, 'подсветка ещё горит');
  mg.update(0.2);
  assert.strictEqual(mg.flashIndex, -1, 'подсветка гаснет, а не остаётся навсегда');
});

test('саймон: подсветка гаснет и при ошибке, и показ начинается заново', () => {
  const mg = toInput(MG.createSimon(U.makeRng(32), 4));
  const wrong = (mg.seq[0] + 1) % 4;
  assert.strictEqual(mg.press(wrong), false);
  assert.strictEqual(mg.state, 'watch');
  assert.strictEqual(mg.flashHold, 0);
  for (let i = 0; i < 400 && mg.state === 'watch'; i++) mg.update(0.05);
  assert.strictEqual(mg.flashIndex, -1);
});

test('саймон: серия запоминается после погасшей подсветки', () => {
  const mg = toInput(MG.createSimon(U.makeRng(33), 3));
  for (const i of mg.seq) {
    mg.update(0.25);
    assert.strictEqual(mg.press(i), true);
  }
  mg.update(0.3);
  assert.strictEqual(mg.solved, true);
});
