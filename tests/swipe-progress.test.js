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

test('сканер: длины сегментов предвычислены и суммарно дают totalLen', () => {
  const mg = MG.createSwipe(U.makeRng(41));
  assert.strictEqual(mg.segLens.length, mg.nodes.length - 1);
  let sum = 0;
  for (let i = 0; i < mg.segLens.length; i++) {
    const a = mg.nodes[i], b = mg.nodes[i + 1];
    const want = U.dist(a.x, a.y, b.x, b.y);
    assert.ok(Math.abs(mg.segLens[i] - want) < 1e-12, 'сегмент ' + i);
    sum += want;
  }
  assert.ok(Math.abs(mg.totalLen - sum) < 1e-12);
});

test('сканер: проекция узлов даёт накопленную долю пути', () => {
  const mg = MG.createSwipe(U.makeRng(42));
  let acc = 0;
  for (let i = 0; i < mg.nodes.length; i++) {
    const n = mg.nodes[i];
    const p = mg.project(n.x, n.y);
    assert.ok(p.dist < 1e-12, 'узел ' + i + ' проецируется сам в себя');
    assert.ok(Math.abs(p.t - acc / mg.totalLen) < 1e-9, 'узел ' + i + ': ' + p.t);
    if (i < mg.segLens.length) acc += mg.segLens[i];
  }
});

test('сканер: прогресс доходит до 1 и решает задание', () => {
  const mg = MG.createSwipe(U.makeRng(43));
  const start = mg.nodes[0];
  assert.ok(mg.start(start.x, start.y));
  for (let i = 1; i < mg.nodes.length; i++) {
    const a = mg.nodes[i - 1], b = mg.nodes[i];
    for (let k = 0; k <= 10; k++) {
      const t = k / 10;
      mg.move(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
    }
  }
  assert.ok(mg.progress >= 0.995);
  assert.strictEqual(mg.solved, true);
});
