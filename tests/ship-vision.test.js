'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const SRC = path.join(__dirname, '..', 'src');
require(path.join(SRC, 'core', 'util.js'));
require(path.join(SRC, 'world', 'ship.js'));
const VP = globalThis.VP;
const ship = VP.ship;

test('открытая гермодверь не мешает линии взгляда', () => {
  const door = ship.doors.find((d) => d.id === 'd-caf');
  const y = door.y + door.h / 2;
  const left = door.x - 8, right = door.x + door.w + 8;
  assert.strictEqual(ship.hasLineOfSight(left, y, right, y), true);
  assert.strictEqual(ship.hasLineOfSight(left, y, right, y, { closedDoors: {} }), true);
});

test('запертая гермодверь перекрывает линию взгляда', () => {
  const door = ship.doors.find((d) => d.id === 'd-caf');
  const y = door.y + door.h / 2;
  const left = door.x - 8, right = door.x + door.w + 8;
  const closed = {};
  closed[door.id] = true;
  assert.strictEqual(ship.hasLineOfSight(left, y, right, y, { closedDoors: closed }), false);
});

test('ignoreBlockers не отменяет проверку дверей по умолчанию', () => {
  const door = ship.doors[0];
  const y = door.y + door.h / 2;
  const closed = {};
  closed[door.id] = true;
  // ignoreBlockers пропускает мебель, но без closedDoors двери тоже не проверяются.
  assert.strictEqual(ship.hasLineOfSight(door.x - 8, y, door.x + door.w + 8, y, { ignoreBlockers: true }), true);
  assert.strictEqual(ship.hasLineOfSight(door.x - 8, y, door.x + door.w + 8, y, { ignoreBlockers: true, closedDoors: closed }), true);
});

test('мебель по-прежнему перекрывает взгляд', () => {
  const b = ship.blockers[0];
  const y = b.y + b.h / 2;
  assert.strictEqual(ship.hasLineOfSight(b.x - 20, y, b.x + b.w + 20, y), false);
});
