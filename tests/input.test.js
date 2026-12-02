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

function boot(t, width) {
  const dom = new JSDOM('<html><body><div id="joystick"><div class="knob"></div></div></body></html>',
    { runScripts: 'outside-only' });
  const w = dom.window;
  t.after(() => w.close());
  Object.defineProperty(w, 'innerWidth', { value: width || 1000, configurable: true });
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

test('клавиатура: одно нажатие не дублируется в очереди', { skip: SKIP }, (t) => {
  const { w, input } = boot(t);
  const fire = (type, code, repeat) => w.dispatchEvent(new w.KeyboardEvent(type, { code, repeat: !!repeat, bubbles: true }));
  fire('keydown', 'KeyE');
  const first = Array.from(input.consumePresses());
  assert.deepStrictEqual(first, ['KeyE'], 'ровно одно нажатие: ' + JSON.stringify(first));

  // Автоповтор удерживаемой клавиши не должен порождать новые нажатия.
  fire('keydown', 'KeyE', true);
  fire('keydown', 'KeyE', true);
  assert.strictEqual(Array.from(input.consumePresses()).length, 0, 'автоповтор не ставит нажатий');
  fire('keyup', 'KeyE');
  fire('keydown', 'KeyE');
  assert.deepStrictEqual(Array.from(input.consumePresses()), ['KeyE'], 'новое физическое нажатие снова работает');
});

test('consumePress забирает одно конкретное нажатие', { skip: SKIP }, (t) => {
  const { w, input } = boot(t);
  const fire = (code) => w.dispatchEvent(new w.KeyboardEvent('keydown', { code, bubbles: true }));
  fire('KeyE'); fire('KeyM');
  assert.strictEqual(input.consumePress('KeyE'), true, 'нажатие найдено');
  assert.strictEqual(input.consumePress('KeyE'), false, 'повторно не забирается');
  assert.deepStrictEqual(Array.from(input.consumePresses()), ['KeyM'], 'остальные нажатия не тронуты');
});


function touch(w, type, x, y, id) {
  const e = new w.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'changedTouches', { value: [{ clientX: x, clientY: y, identifier: id || 1 }] });
  w.dispatchEvent(e);
}

test('жест: свайп вверх справа — действие, обычный тап — нет', { skip: SKIP }, (t) => {
  const { w, input } = boot(t);
  touch(w, 'touchstart', 800, 300);
  touch(w, 'touchend', 805, 220);
  assert.strictEqual(input.consumePress('KeyE'), true, 'свайп вверх дал действие');
  assert.strictEqual(input.consumePress('KeyE'), false, 'действие не дублируется');

  touch(w, 'touchstart', 800, 300);
  touch(w, 'touchend', 800, 300);
  assert.strictEqual(input.consumePress('KeyE'), false, 'тап не даёт действия');
});

test('узкий экран: зона джойстика не заходит под правые кнопки', { skip: SKIP }, (t) => {
  const { w, input } = boot(t, 360);
  touch(w, 'touchstart', 300, 500, 7);
  assert.strictEqual(input.joystick.active, false, 'правая зона не начинает джойстик');
  touch(w, 'touchend', 300, 500, 7);
  touch(w, 'touchstart', 100, 500, 8);
  assert.strictEqual(input.joystick.active, true, 'левая зона начинает джойстик');
  touch(w, 'touchend', 100, 500, 8);
});
