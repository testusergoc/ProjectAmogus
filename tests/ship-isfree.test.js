'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const SRC = path.join(__dirname, '..', 'src');
require(path.join(SRC, 'core', 'util.js'));
require(path.join(SRC, 'world', 'ship.js'));
const VP = globalThis.VP;
const ship = VP.ship;

/** Эталон: та же проверка, но с тригонометрией на каждой точке. */
function referenceFree(x, y, radius, closedDoors) {
  const r = radius || 0;
  if (r <= 0) return ship.onFloor(x, y) && !ship.inBlocker(x, y, closedDoors);
  if (!ship.onFloor(x, y) || ship.inBlocker(x, y, closedDoors)) return false;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const px = x + Math.cos(a) * r, py = y + Math.sin(a) * r;
    if (!ship.onFloor(px, py) || ship.inBlocker(px, py, closedDoors)) return false;
  }
  return true;
}

test('isFree совпадает с эталонной проверкой по всей карте', () => {
  const closed = { 'd-caf': true, 'd-med': true };
  for (let x = 0; x <= ship.data.width; x += 17) {
    for (let y = 0; y <= ship.data.height; y += 17) {
      for (const r of [0, 11, 13, 26]) {
        for (const doors of [null, closed]) {
          assert.strictEqual(
            ship.isFree(x, y, r, doors),
            referenceFree(x, y, r, doors),
            'расхождение в точке ' + x + ',' + y + ' r=' + r
          );
        }
      }
    }
  }
});

test('isFree не пускает тело в мебель и сквозь запертую дверь', () => {
  const blocker = ship.blockers[0];
  const bx = blocker.x + blocker.w / 2;
  const by = blocker.y + blocker.h / 2;
  assert.strictEqual(ship.isFree(bx, by, 0), false, 'центр мебели непроходим');
  assert.strictEqual(ship.isFree(24, 24, 13), false, 'за картой пусто');

  const door = ship.doors[0];
  const cx = door.x + door.w / 2;
  const cy = door.y + door.h / 2;
  const closed = {};
  closed[door.id] = true;
  assert.strictEqual(ship.isFree(cx, cy, 10), true, 'открытая дверь проходима');
  assert.strictEqual(ship.isFree(cx, cy, 10, closed), false, 'запертая дверь непроходима');
});

test('nearestFree находит свободную точку рядом с занятой', () => {
  const blocker = ship.blockers[0];
  const spot = ship.nearestFree(blocker.x + blocker.w / 2, blocker.y + blocker.h / 2, 13);
  assert.ok(Number.isFinite(spot.x) && Number.isFinite(spot.y));
  assert.ok(ship.isFree(spot.x, spot.y, 13), 'найденная точка свободна');
  assert.ok(VP.util.dist(spot.x, spot.y, blocker.x, blocker.y) < 400, 'точка не за тридевять земель');
});
