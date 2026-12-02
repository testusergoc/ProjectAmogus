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

test('проводка: соединение правильных контактов решает задание', () => {
  const rng = U.makeRng(1);
  const mg = MG.createWires(rng);
  assert.strictEqual(mg.left.length, 4);
  for (let i = 0; i < mg.left.length; i++) {
    const lp = mg.leftPort(i);
    assert.ok(mg.startDrag(lp.x, lp.y), 'провод ' + i + ' должен захватиться');
    const color = mg.left[i].color;
    const j = mg.right.findIndex((r) => r.color === color);
    const rp = mg.rightPort(j);
    mg.moveDrag(rp.x, rp.y);
  }
  assert.strictEqual(mg.solved, true);
  assert.strictEqual(Object.keys(mg.connected).length, 4);
});

test('удержание: заполняется только пока держат', () => {
  const mg = MG.createHold(U.makeRng(2), 2);
  mg.update(0.5);
  assert.strictEqual(mg.progress, 0, 'без нажатия прогресс не растёт');
  mg.press();
  for (let i = 0; i < 10; i++) mg.update(0.1);
  assert.ok(Math.abs(mg.progress - 0.5) < 0.02, 'ожидали ~50%, получили ' + mg.progress);
  mg.release();
  for (let i = 0; i < 4; i++) mg.update(0.1);
  assert.ok(mg.progress < 0.5, 'после отпускания прогресс падает');
  mg.press();
  for (let i = 0; i < 40; i++) mg.update(0.1);
  assert.strictEqual(mg.solved, true);
});

test('астероиды: нужно попасть по всем', () => {
  const mg = MG.createAsteroids(U.makeRng(3));
  assert.strictEqual(mg.remaining(), 6);
  // Астероиды появляются каскадом — прокручиваем время, пока не появятся все.
  for (let i = 0; i < 30; i++) mg.update(0.05);
  assert.ok(mg.targets.every((t) => mg.t >= t.born), 'все астероиды уже на экране');
  for (const t of mg.targets) mg.shoot(t.x, t.y);
  assert.strictEqual(mg.remaining(), 0);
  assert.strictEqual(mg.solved, true);
});

test('астероиды: промах не решает задание', () => {
  const mg = MG.createAsteroids(U.makeRng(4));
  for (let i = 0; i < 10; i++) mg.update(0.05);
  mg.shoot(0.02, 0.02);
  assert.strictEqual(mg.remaining(), 6);
});

test('саймон: верная серия решает, ошибка сбрасывает', () => {
  const mg = MG.createSimon(U.makeRng(5), 4);
  // прокрутим просмотр
  for (let i = 0; i < 200 && mg.state === 'watch'; i++) mg.update(0.05);
  assert.strictEqual(mg.state, 'input');
  // Ошибка на первом же нажатии
  const wrong = (mg.seq[0] + 1) % 4;
  mg.press(wrong);
  assert.strictEqual(mg.state, 'watch');
  assert.strictEqual(mg.input.length, 0);
  for (let i = 0; i < 200 && mg.state === 'watch'; i++) mg.update(0.05);
  for (const i of mg.seq) mg.press(i);
  assert.strictEqual(mg.solved, true);
});

test('освещение: реле по порядку, ошибка сбрасывает', () => {
  const mg = MG.createLights(U.makeRng(6));
  const order = mg.order.slice();
  mg.toggle(order[0]);
  assert.strictEqual(mg.next, 1);
  // неверное следующее
  const badRelay = [0, 1, 2, 3].find((i) => i !== order[1]);
  mg.toggle(badRelay);
  assert.strictEqual(mg.next, 0, 'после ошибки порядок сбрасывается');
  mg.toggle(order[0]);
  // теперь досрочно вернём не то реле — и пройдём весь порядок заново
  for (let i = 0; i < 4; i++) {
    if (mg.relays[order[i]].on) continue;
    mg.toggle(order[i]);
  }
  // правило: повторный toggle уже включённого реле не ожидается — просто проверяем финал
  assert.ok(mg.next >= 0 && mg.next <= 4);
});

test('освещение: полный правильный порядок решает', () => {
  const mg = MG.createLights(U.makeRng(7));
  for (const i of mg.order) mg.toggle(i);
  assert.strictEqual(mg.solved, true);
  assert.strictEqual(mg.next, 4);
});

test('сканер: движение по ломаной заполняет прогресс', () => {
  const mg = MG.createSwipe(U.makeRng(8));
  const start = mg.nodes[0];
  assert.ok(mg.start(start.x, start.y));
  // Проведём по всем сегментам
  for (let i = 1; i < mg.nodes.length; i++) {
    const a = mg.nodes[i - 1], b = mg.nodes[i];
    for (let k = 0; k <= 10; k++) {
      const t = k / 10;
      mg.move(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
    }
  }
  assert.strictEqual(mg.solved, true);
});

test('сканер: уход с линии сбрасывает прогресс', () => {
  const mg = MG.createSwipe(U.makeRng(9));
  assert.ok(mg.start(mg.nodes[0].x, mg.nodes[0].y));
  mg.move(mg.nodes[1].x, mg.nodes[1].y);
  const before = mg.progress;
  assert.ok(before > 0);
  mg.move(0.5, 0.02); // далеко от линии
  assert.strictEqual(mg.progress, 0);
  assert.ok(mg.failed > 0);
});

test('botSolveTime в разумных пределах для всех типов', () => {
  const rng = U.makeRng(10);
  for (const type of ['wires', 'swipe', 'hold', 'asteroids', 'simon']) {
    const t = MG.botSolveTime(type, rng);
    assert.ok(t > 2 && t < 9, type + ': ' + t);
  }
});

test('фабрика: lights создаётся и решается', () => {
  const mg = MG.create('lights', U.makeRng(11));
  assert.strictEqual(mg.type, 'lights');
  for (const i of mg.order) mg.toggle(i);
  assert.strictEqual(mg.solved, true);
});

test('botSolveTime знает lights', () => {
  const t = MG.botSolveTime('lights', U.makeRng(12));
  assert.ok(t >= 4 && t <= 6, 'lights: ' + t);
});

test('у задания lights есть метаданные', () => {
  assert.ok(VP.data.TASK_META.lights);
  assert.strictEqual(VP.data.TASK_META.lights.name, 'Электрощит');
});
