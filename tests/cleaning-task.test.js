'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const SRC = path.join(__dirname, '..', 'src');
require(path.join(SRC, 'core', 'util.js'));
require(path.join(SRC, 'game', 'data.js'));
require(path.join(SRC, 'game', 'minigames.js'));
require(path.join(SRC, 'world', 'ship.js'));
const VP = globalThis.VP;
const U = VP.util;
const MG = VP.minigames;

test('уборка: клик по каждому пятну решает задание', () => {
  const mg = MG.createCleaning(U.makeRng(21));
  assert.strictEqual(mg.type, 'cleaning');
  assert.strictEqual(mg.spots.length, 5);
  assert.strictEqual(mg.solved, false);
  for (const s of mg.spots) {
    assert.ok(mg.click(s.x, s.y), 'пятно должно очищаться по клику');
  }
  assert.strictEqual(mg.cleaned, 5);
  assert.strictEqual(mg.solved, true);
});

test('уборка: клик мимо не засчитывается и не решает задание', () => {
  const mg = MG.createCleaning(U.makeRng(22));
  assert.strictEqual(mg.click(0.01, 0.01), false);
  assert.strictEqual(mg.cleaned, 0);
  assert.strictEqual(mg.solved, false);
});

test('уборка: повторный клик по очищенному пятну не считается', () => {
  const mg = MG.createCleaning(U.makeRng(23));
  const s = mg.spots[0];
  assert.strictEqual(mg.click(s.x, s.y), true);
  assert.strictEqual(mg.click(s.x, s.y), false);
  assert.strictEqual(mg.cleaned, 1);
});

test('фабрика умеет создавать уборку по имени типа', () => {
  const mg = MG.create('cleaning', U.makeRng(24));
  assert.strictEqual(mg.type, 'cleaning');
  assert.ok(mg.spots.length > 0);
});

test('botSolveTime знает уборку', () => {
  const t = MG.botSolveTime('cleaning', U.makeRng(25));
  assert.ok(t >= 2 && t <= 4, 'cleaning: ' + t);
});

test('у уборки есть метаданные задания', () => {
  assert.ok(VP.data.TASK_META.cleaning);
  assert.strictEqual(VP.data.TASK_META.cleaning.name, 'Уборка вентиляции');
});

test('на карте есть точки заданий уборки и они на полу', () => {
  const points = VP.ship.data.taskPoints.filter((p) => p.type === 'cleaning');
  assert.ok(points.length >= 2, 'ожидали минимум две точки уборки');
  for (const p of points) {
    assert.ok(VP.ship.onFloor(p.x, p.y), p.id + ' должен быть на полу');
    assert.ok(!VP.ship.inBlocker(p.x, p.y), p.id + ' не должен стоять в мебели');
    const room = VP.ship.roomAt(p.x, p.y);
    assert.ok(room, p.id + ' должен находиться в комнате');
    assert.strictEqual(room.id, p.room, p.id + ' должен быть в своей комнате');
  }
});
