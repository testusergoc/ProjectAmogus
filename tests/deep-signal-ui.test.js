'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

let JSDOM = null;
try { JSDOM = require('jsdom').JSDOM; } catch (e) { JSDOM = null; }
const SKIP = JSDOM ? false : 'jsdom не установлен';
const ROOT = path.join(__dirname, '..');

function boot(t) {
  const html = fs.readFileSync(path.join(ROOT, 'deep-signal', 'index.html'), 'utf8')
    .replace(/<script[^>]*><\/script>/g, '');
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/deep-signal/' });
  const w = dom.window;
  t.after(() => w.close());
  w.requestAnimationFrame = () => 0;
  w.cancelAnimationFrame = () => {};
  const ctx = {
    clearRect() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
    stroke() {}, fill() {}, arc() {}, closePath() {}, setLineDash() {},
    fillText() {}, save() {}, restore() {},
    createLinearGradient() { return { addColorStop() {} }; },
  };
  w.HTMLCanvasElement.prototype.getContext = () => ctx;
  w.eval(fs.readFileSync(path.join(ROOT, 'deep-signal', 'core.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(ROOT, 'deep-signal', 'game.js'), 'utf8'));
  return { w, doc: w.document };
}

test('Deep Signal UI: стартовый экран открывает терминал и заполняет HUD', { skip: SKIP }, (t) => {
  const { doc } = boot(t);
  assert.strictEqual(doc.getElementById('shell').hidden, true, 'терминал скрыт до старта');
  doc.getElementById('startBtn').click();
  assert.strictEqual(doc.getElementById('boot').hidden, true, 'загрузка закрыта');
  assert.strictEqual(doc.getElementById('shell').hidden, false, 'терминал показан');
  assert.match(doc.getElementById('roundLabel').textContent, /СМЕНА 1 \/ 5/);
  assert.ok(doc.getElementById('targetShape').textContent.length > 2, 'форма цели заполнена');
  assert.ok(doc.getElementById('targetBand').textContent.includes('—'), 'пеленг заполнен');
  assert.strictEqual(doc.getElementById('lockLabel').textContent, 'ЗАХВАТИТЬ');
});

test('Deep Signal UI: кнопка захвата не падает и меняет лог', { skip: SKIP }, (t) => {
  const { doc } = boot(t);
  doc.getElementById('startBtn').click();
  doc.getElementById('lockBtn').click();
  const log = doc.getElementById('log');
  assert.ok(log.textContent.length > 0, 'в логе есть реакция на захват');
});


test('Deep Signal UI: стрелки настраивают несущую, R до старта не открывает смену', { skip: SKIP }, (t) => {
  const { w, doc } = boot(t);
  w.dispatchEvent(new w.KeyboardEvent('keydown', { code: 'KeyR', bubbles: true }));
  assert.strictEqual(doc.getElementById('shell').hidden, true, 'R не обходит стартовый экран');
  doc.getElementById('startBtn').click();
  const before = Number(doc.getElementById('freqBig').textContent);
  w.dispatchEvent(new w.KeyboardEvent('keydown', { code: 'ArrowRight', bubbles: true }));
  const after = Number(doc.getElementById('freqBig').textContent);
  assert.ok(after > before, 'частота выросла');
  assert.strictEqual(Math.round((after - before) * 10) / 10, 1);
});
