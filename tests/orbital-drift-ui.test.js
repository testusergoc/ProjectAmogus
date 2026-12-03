'use strict';
/* UI-тесты ORBITAL DRIFT в jsdom: старт смены, HUD, стыковка через баннер,
 * рекорд в localStorage. Без jsdom тесты пропускаются (как у deep-signal). */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

let JSDOM = null;
try { JSDOM = require('jsdom').JSDOM; } catch (e) { JSDOM = null; }
const SKIP = JSDOM ? false : 'jsdom не установлен';
const ROOT = path.join(__dirname, '..');

function boot(t) {
  const html = fs.readFileSync(path.join(ROOT, 'orbital-drift', 'index.html'), 'utf8')
    .replace(/<script[^>]*><\/script>/g, '');
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/orbital-drift/' });
  const w = dom.window;
  t.after(() => w.close());
  w.requestAnimationFrame = () => 0;
  w.cancelAnimationFrame = () => {};
  const ctx = {
    clearRect() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
    stroke() {}, fill() {}, arc() {}, closePath() {}, setLineDash() {},
    fillText() {}, save() {}, restore() {}, translate() {}, rotate() {},
    createLinearGradient() { return { addColorStop() {} }; },
    createRadialGradient() { return { addColorStop() {} }; },
  };
  w.HTMLCanvasElement.prototype.getContext = () => ctx;
  w.HTMLElement.prototype.getBoundingClientRect = () => ({
    left: 0, top: 0, width: 900, height: 620, right: 900, bottom: 620, x: 0, y: 0,
  });
  w.eval(fs.readFileSync(path.join(ROOT, 'orbital-drift', 'core.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(ROOT, 'orbital-drift', 'game.js'), 'utf8'));
  return { w, doc: w.document };
}

test('Orbital UI: стартовый экран скрывает интро и заполняет HUD', { skip: SKIP }, (t) => {
  const { doc } = boot(t);
  assert.strictEqual(doc.getElementById('intro').hidden, false, 'интро показано');
  assert.strictEqual(doc.getElementById('shell').hidden, true, 'корпус скрыт до старта');
  doc.getElementById('startBtn').click();
  assert.strictEqual(doc.getElementById('intro').hidden, true, 'интро закрыто');
  assert.strictEqual(doc.getElementById('shell').hidden, false, 'корпус показан');
  assert.match(doc.getElementById('hudLevel').textContent, /1 \/ 5/);
  assert.strictEqual(doc.getElementById('hudLives').textContent, '3');
  assert.strictEqual(doc.getElementById('hudScore').textContent, '0');
  assert.strictEqual(doc.getElementById('hudFuel').textContent, '100%');
  assert.match(doc.getElementById('hudTime').textContent, /^0:4[12]$/, 'таймер уровня');
  assert.ok(doc.getElementById('log').textContent.includes('Смена открыта'));
});

test('Orbital UI: баннер итога переводит на следующий док и обновляет счёт', { skip: SKIP }, (t) => {
  const { doc, w } = boot(t);
  doc.getElementById('startBtn').click();
  const g = w.OD_debug.game;
  assert.ok(g, 'игра доступна для проверки');
  g.status = 'docked';
  g.lastEvent = { status: 'docked', points: 812 };
  w.OD_debug.onLevelEnd();
  assert.strictEqual(doc.getElementById('banner').hidden, false, 'баннер показан');
  assert.match(doc.getElementById('bannerTitle').textContent, /СТЫКОВКА/);
  doc.getElementById('bannerBtn').click();
  assert.strictEqual(doc.getElementById('banner').hidden, true, 'баннер скрыт');
  assert.match(doc.getElementById('hudLevel').textContent, /2 \/ 5/, 'следующий док');
  assert.strictEqual(doc.getElementById('hudLives').textContent, '3');
});

test('Orbital UI: провал списывает жизнь, а конец смены пишет рекорд', { skip: SKIP }, (t) => {
  const { doc, w } = boot(t);
  doc.getElementById('startBtn').click();
  const g = w.OD_debug.game;
  g.score = 900;
  g.lives = 2;
  g.status = 'crashed';
  g.lastEvent = { status: 'crashed', points: 0 };
  w.OD_debug.onLevelEnd();
  assert.match(doc.getElementById('bannerTitle').textContent, /УДАР/, 'баннер удара');
  assert.strictEqual(w.localStorage.getItem('orbital-drift.best'), '900', 'рекорд сохранён');
  doc.getElementById('bannerBtn').click();
  assert.match(doc.getElementById('hudLevel').textContent, /1 \/ 5/, 'та же попытка заново');

  // Конец смены: жизни кончились в ядре, клиент показывает итог и начинает заново.
  const g2 = w.OD_debug.game;
  g2.score = 1500;
  g2.lives = 0;
  g2.status = 'lost';
  w.OD_debug.onLevelEnd();
  assert.match(doc.getElementById('bannerTitle').textContent, /СМЕНА ЗАКРЫТА/);
  assert.strictEqual(w.localStorage.getItem('orbital-drift.best'), '1500', 'рекорд обновлён');
  doc.getElementById('bannerBtn').click();
  assert.strictEqual(doc.getElementById('hudLives').textContent, '3', 'новая смена с тремя зондами');
  assert.strictEqual(doc.getElementById('hudScore').textContent, '0', 'счёт сброшен');
});

test('Orbital UI: клавиша R начинает новую смену и не падает', { skip: SKIP }, (t) => {
  const { doc, w } = boot(t);
  doc.getElementById('startBtn').click();
  const first = w.OD_debug.game.seed;
  const ev = new w.KeyboardEvent('keydown', { code: 'KeyR', bubbles: true });
  w.dispatchEvent(ev);
  assert.notStrictEqual(w.OD_debug.game.seed, first, 'seed сменился');
  assert.strictEqual(doc.getElementById('hudLives').textContent, '3');
});

test('Orbital UI: последний док показывает победу, затем новая смена', { skip: SKIP }, (t) => {
  const { doc, w } = boot(t);
  doc.getElementById('startBtn').click();
  const g = w.OD_debug.game;
  g.level = g.levels;
  g.status = 'docked';
  g.lastEvent = { status: 'docked', points: 700 };
  w.OD_debug.onLevelEnd();
  doc.getElementById('bannerBtn').click();
  assert.strictEqual(g.status, 'won', 'пятый док закрывает кольцо');
  assert.strictEqual(doc.getElementById('banner').hidden, false, 'баннер победы виден');
  assert.match(doc.getElementById('bannerTitle').textContent, /ВСЕ ДОКИ/);
  doc.getElementById('bannerBtn').click();
  assert.strictEqual(doc.getElementById('hudLevel').textContent, '1 / 5', 'новая смена');
  assert.strictEqual(doc.getElementById('hudLives').textContent, '3');
});


test('Orbital UI: нулевой stage не оставляет canvas нулевого размера', { skip: SKIP }, (t) => {
  const { doc, w } = boot(t);
  w.HTMLElement.prototype.getBoundingClientRect = () => ({
    left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0,
  });
  doc.getElementById('startBtn').click();
  const canvas = doc.getElementById('space');
  assert.notStrictEqual(canvas.style.width, '0px', 'ширина не схлопнулась');
  assert.notStrictEqual(canvas.style.height, '0px', 'высота не схлопнулась');
});


test('Orbital UI: игровой цикл действительно двигает время и физику', { skip: SKIP }, (t) => {
  const { doc, w } = boot(t);
  const frames = [];
  w.requestAnimationFrame = (cb) => { frames.push(cb); return frames.length; };
  doc.getElementById('startBtn').click();
  assert.ok(frames.length > 0, 'цикл запланирован');
  const g = w.OD_debug.game;
  const t0 = g.time;
  const x0 = g.probe.x;
  frames.shift()(1000);
  frames.shift()(2000);
  assert.ok(g.time < t0, 'время уровня уменьшилось');
  assert.notStrictEqual(g.probe.x, x0, 'зонд сдвинулся');
});
