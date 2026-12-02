'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
require(path.join(__dirname, '..', 'src', 'core', 'util.js'));
const U = globalThis.VP.util;

test('clamp / lerp / smoothstep работают в границах', () => {
  assert.strictEqual(U.clamp(5, 0, 3), 3);
  assert.strictEqual(U.clamp(-1, 0, 3), 0);
  assert.strictEqual(U.lerp(10, 20, 0.5), 15);
  assert.strictEqual(U.smoothstep(0), 0);
  assert.strictEqual(U.smoothstep(1), 1);
});

test('angleDiff даёт кратчайшую разницу', () => {
  const d = U.angleDiff(0.1, Math.PI * 2 - 0.1);
  assert.ok(Math.abs(d + 0.2) < 1e-9, 'ожидали -0.2, получили ' + d);
});

test('makeRng детерминирован по сиду', () => {
  const a = U.makeRng(42), b = U.makeRng(42);
  for (let i = 0; i < 20; i++) assert.strictEqual(a(), b());
  const c = U.makeRng(43);
  assert.notStrictEqual(a(), c());
});

test('rng.int включительно и в диапазоне', () => {
  const r = U.makeRng(7);
  const seen = new Set();
  for (let i = 0; i < 400; i++) {
    const v = r.int(1, 3);
    assert.ok(v >= 1 && v <= 3);
    seen.add(v);
  }
  assert.strictEqual(seen.size, 3);
});

test('segmentIntersectsRect находит пересечения', () => {
  const rect = { x: 10, y: 10, w: 20, h: 20 };
  assert.ok(U.segmentIntersectsRect(0, 20, 40, 20, rect));
  assert.ok(!U.segmentIntersectsRect(0, 0, 5, 5, rect));
  assert.ok(U.segmentIntersectsRect(15, 0, 15, 40, rect));
});

test('hashString стабилен и различает строки', () => {
  assert.strictEqual(U.hashString('void'), U.hashString('void'));
  assert.notStrictEqual(U.hashString('void'), U.hashString('protokol'));
});

test('коды комнат 4 символа из разрешённого алфавита', () => {
  const r = U.makeRng(99);
  for (let i = 0; i < 50; i++) {
    const code = U.makeRoomCode(r);
    assert.strictEqual(code.length, 4);
    assert.ok(/^[A-Z0-9]{4}$/.test(code));
    assert.ok(U.isValidRoomCode(code));
  }
  assert.ok(!U.isValidRoomCode('abc'));
  assert.ok(!U.isValidRoomCode('ABCDE'));
});

test('formatTime форматирует минуты и секунды', () => {
  assert.strictEqual(U.formatTime(0), '0:00');
  assert.strictEqual(U.formatTime(67), '1:07');
  assert.strictEqual(U.formatTime(59.2), '1:00');
});

test('formatNumber разделяет тысячи разрядов', () => {
  assert.strictEqual(U.formatNumber(0), '0');
  assert.strictEqual(U.formatNumber(999), '999');
  assert.strictEqual(U.formatNumber(1000), '1 000');
  assert.strictEqual(U.formatNumber(1234567), '1 234 567');
  assert.strictEqual(U.formatNumber(-9876.4), '−9 876');
  assert.strictEqual(U.formatNumber('abc'), '0', 'мусор не ломает форматтер');
});
