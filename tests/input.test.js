'use strict';
/* ============================================================
 *  Виртуальный джойстик: до края стика герой должен идти на
 *  полной скорости, иначе на телефоне он ползёт медленнее, чем
 *  на клавиатуре.
 * ============================================================ */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
let JSDOM = null;
try { JSDOM = require('jsdom').JSDOM; } catch (e) { JSDOM = null; }
const SKIP = JSDOM ? false : 'jsdom не установлен';

function boot(t) {
  const dom = new JSDOM('<html><body><div id="joystick"><div class="knob"></div></div></body></html>',
    { runScripts: 'outside-only' });
  const w = dom.window;
  t.after(() => w.close());
  Object.defineProperty(w, 'innerWidth', { value: 1000, configurable: true });
  // preventDefault на touch/keydown jsdom поддерживает, но requestAnimationFrame не нужен.
  w.eval(fs.readFileSync(path.join(ROOT, 'public/js/input.js'), 'utf8'));
  w.VP.input.setEnabled(true);
  return { w, input: w.VP.input };
}

test('джойстик: полное отклонение даёт полную скорость', { skip: SKIP }, (t) => {
  const { input } = boot(t);
  const joy = input.joystick;
  Object.assign(joy, { active: true, id: 1, cx: 200, cy: 200, x: 252, y: 200, mag: 1 });
  const v = input.getVector();
  assert.ok(Math.abs(v.mx - 1) < 0.001, 'стик в край даёт mx=1, а не ' + v.mx);
  assert.ok(Math.abs(v.my) < 0.001);
});

test('джойстик: половина отклонения — половина скорости', { skip: SKIP }, (t) => {
  const { input } = boot(t);
  const joy = input.joystick;
  Object.assign(joy, { active: true, id: 1, cx: 200, cy: 200, x: 226, y: 200, mag: 0.5 });
  const v = input.getVector();
  assert.ok(v.mx > 0.6 && v.mx < 0.75, 'половина стика даёт ~0.675: ' + v.mx);
});

test('джойстик: диагональ не быстрее прямой', { skip: SKIP }, (t) => {
  const { input } = boot(t);
  const joy = input.joystick;
  Object.assign(joy, { active: true, id: 1, cx: 200, cy: 200, x: 252, y: 252, mag: 1 });
  const v = input.getVector();
  assert.ok(Math.hypot(v.mx, v.my) <= 1.0001, 'вектор нормализован: ' + Math.hypot(v.mx, v.my));
});

test('джойстик: отпускание возвращает нулевой вектор', { skip: SKIP }, (t) => {
  const { input } = boot(t);
  const joy = input.joystick;
  Object.assign(joy, { active: false, mag: 0 });
  const v = input.getVector();
  assert.strictEqual(v.mx, 0);
  assert.strictEqual(v.my, 0);
});

test('consumePress забирает одно нажатие и не повторяет его', { skip: SKIP }, (t) => {
  const { w, input } = boot(t);
  w.dispatchEvent(new w.KeyboardEvent('keydown', { code: 'KeyE' }));
  w.dispatchEvent(new w.KeyboardEvent('keyup', { code: 'KeyE' }));
  assert.strictEqual(input.consumePress('KeyE'), true, 'нажатие было');
  assert.strictEqual(input.consumePress('KeyE'), false, 'повторно не отдаётся');
  assert.strictEqual(input.consumePresses().length, 0, 'очередь пуста');
});
