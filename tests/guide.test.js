'use strict';
/* Тесты подсказки курса (src/world/guide.js): маршрут по коридорам,
 * гермодвери, стоимость в пикселях, направление и кэш сетки. */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');
require(path.join(SRC, 'core', 'util.js'));
require(path.join(SRC, 'world', 'ship.js'));
require(path.join(SRC, 'world', 'nav.js'));
require(path.join(SRC, 'world', 'guide.js'));
const VP = globalThis.VP;
const ship = VP.ship;
const G = VP.guide;

function roomCenter(id) {
  const room = ship.roomById(id);
  return G.roomCenter(ship, room);
}

function lengthOf(from, route) {
  let total = 0;
  let prev = from;
  for (const p of route) { total += Math.hypot(p.x - prev.x, p.y - prev.y); prev = p; }
  return total;
}

test('Guide: любая комната достижима из любой другой', () => {
  G.reset();
  const ids = ship.rooms.map((r) => r.id);
  for (const a of ids) {
    for (const b of ids) {
      if (a === b) continue;
      const route = G.routeTo(roomCenter(a), roomCenter(b));
      assert.ok(route && route.length, a + ' → ' + b + ': маршрута нет');
    }
  }
});

test('Guide: маршрут начинается у игрока и заканчивается у цели', () => {
  G.reset();
  const from = { x: 335, y: 380 };              // спавн в оранжерее
  const to = ship.sabotagePoints.lights;        // щиток в электрощите
  const route = G.routeTo(from, to);
  assert.ok(route, 'маршрут есть');
  assert.ok(Math.hypot(route[0].x - from.x, route[0].y - from.y) < 1, 'старт — позиция игрока');
  const last = route[route.length - 1];
  assert.ok(Math.hypot(last.x - to.x, last.y - to.y) < 1, 'финиш — цель');
  assert.ok(route.length <= G.MAX_POINTS, 'точек не больше лимита: ' + route.length);
});

test('Guide: каждая точка маршрута — на полу и не в мебели', () => {
  G.reset();
  const from = roomCenter('engine');
  const to = roomCenter('navigation');
  const route = G.routeTo(from, to);
  assert.ok(route);
  for (const p of route) {
    assert.ok(ship.onFloor(p.x, p.y), 'точка на полу: ' + p.x.toFixed(0) + ',' + p.y.toFixed(0));
    assert.ok(!ship.inBlocker(p.x, p.y), 'точка не в мебели');
  }
});

test('Guide: маршрут короче прямого пути не бывает, но не длиннее обхода втрое', () => {
  G.reset();
  const from = roomCenter('cafeteria');
  const to = roomCenter('reactor');
  const route = G.routeTo(from, to);
  const straight = Math.hypot(to.x - from.x, to.y - from.y);
  const len = lengthOf(from, route);
  assert.ok(len >= straight - 1, 'короче прямой линии невозможно');
  assert.ok(len < straight * 3, 'нет абсурдных петель: ' + len.toFixed(0) + ' против ' + straight.toFixed(0));
});

test('Guide: закрытая гермодверь закрывает прямую, но маршрут ищется в обход', () => {
  G.reset();
  const from = roomCenter('electrical');
  const to = roomCenter('storage');
  const door = ship.doors.find((d) => d.id === 'd-str');
  assert.ok(door, 'дверь трюма существует');
  // Запираем дверь трюма: в трюм теперь только через электрощит/коридор.
  const closed = { [door.id]: true };
  const route = G.routeTo(from, to, { closedDoors: closed });
  assert.ok(route, 'обход существует');
  for (const p of route) {
    const inside = p.x >= door.x - 6 && p.x <= door.x + door.w + 6
      && p.y >= door.y - 6 && p.y <= door.y + door.h + 6;
    assert.ok(!inside, 'маршрут не проходит сквозь запертую дверь');
  }
});

test('Guide: цель вне корабля и отрезанная цель дают null, а не ложный маршрут', () => {
  G.reset();
  // Точка за корпусом: на полу её нет, ближайших свободных клеток рядом тоже.
  assert.strictEqual(G.routeTo(roomCenter('cafeteria'), { x: -400, y: -400 }), null, 'вне корабля — пути нет');
  // Запертая дверь не пробивается: маршрут не проходит сквозь её прямоугольник.
  const door = ship.doors.find((d) => d.id === 'd-rct');
  const closed = { [door.id]: true };
  const room = ship.roomById('reactor');
  const route = G.routeTo(roomCenter('cafeteria'), { x: room.x + room.w / 2, y: room.y + room.h / 2 }, { closedDoors: closed });
  if (route) {
    for (const p of route) {
      const inside = p.x >= door.x - 4 && p.x <= door.x + door.w + 4
        && p.y >= door.y - 4 && p.y <= door.y + door.h + 4;
      assert.ok(!inside, 'точка маршрута не в запертой двери');
    }
  }
  G.reset();
});

test('Guide: routeLength считает по маршруту, а не по прямой, и растёт с расстоянием', () => {
  G.reset();
  const cafe = roomCenter('cafeteria');
  const near = roomCenter('medbay');
  const far = roomCenter('reactor');
  const lNear = G.routeLength(cafe, near);
  const lFar = G.routeLength(cafe, far);
  assert.ok(Number.isFinite(lNear) && Number.isFinite(lFar));
  assert.ok(lNear < lFar, 'ближняя комната ближе: ' + lNear.toFixed(0) + ' < ' + lFar.toFixed(0));
  assert.ok(lFar > Math.hypot(far.x - cafe.x, far.y - cafe.y), 'длина пути учитывает обход');
});

test('Guide: heading смотрит на первую точку и нормирован', () => {
  G.reset();
  const from = { x: 335, y: 380 };
  const route = G.routeTo(from, { x: 1000, y: 700 });
  const h = G.heading(from, route);
  assert.ok(h, 'направление есть');
  assert.ok(Math.abs(Math.hypot(h.dx, h.dy) - 1) < 1e-9, 'вектор единичной длины');
  // Первая точка маршрута — сам игрок, поэтому heading берёт следующую значимую.
  const p = route.find((q) => Math.hypot(q.x - from.x, q.y - from.y) >= G.MIN_STEP) || route[route.length - 1];
  assert.ok(Math.abs(h.dx - (p.x - from.x) / h.dist) < 1e-6, 'совпадает с ближайшей значимой точкой');
  assert.strictEqual(G.heading(from, null), null);
});

test('Guide: сетка кэшируется по состоянию дверей и пересобирается при их смене', () => {
  G.reset();
  const t0 = Date.now();
  const grid = G.gridFor(null);
  const first = Date.now() - t0;
  const t1 = Date.now();
  const again = G.gridFor(null);
  const second = Date.now() - t1;
  assert.strictEqual(grid, again, 'тот же объект из кэша');
  assert.ok(first <= 400, 'первая сборка не дольше 400 мс: ' + first);
  assert.ok(second <= 5, 'повторное обращение мгновенно: ' + second);

  const doors = { 'd-rct': true };
  const blockedGrid = G.gridFor(doors);
  assert.notStrictEqual(blockedGrid, grid, 'другое состояние дверей — другая сетка');
  // Под запертой дверью прохода нет.
  const d = ship.doors.find((x) => x.id === 'd-rct');
  const cx = Math.floor((d.x + d.w / 2) / G.FINE);
  const cy = Math.floor((d.y + d.h / 2) / G.FINE);
  assert.strictEqual(blockedGrid.walk[cy * blockedGrid.cols + cx], 0, 'клетка двери закрыта');
  G.reset();
});

test('Guide: цель вне комнаты (у стены) — маршрут всё равно строится', () => {
  G.reset();
  const from = roomCenter('cafeteria');
  const room = ship.roomById('reactor');
  const wall = { x: room.x + 6, y: room.y + room.h - 6 }; // у самой стены
  const route = G.routeTo(from, wall);
  assert.ok(route && route.length, 'до стены есть путь');
  const last = route[route.length - 1];
  assert.ok(ship.onFloor(last.x, last.y), 'финальная точка на полу');
});

test('Guide: цели рядом — прямой короткий маршрут без похода через весь корабль', () => {
  G.reset();
  const from = { x: 335, y: 380 };
  const to = { x: 400, y: 340 }; // пара шагов в той же комнате
  const route = G.routeTo(from, to);
  assert.ok(route && route.length >= 1);
  const len = lengthOf(from, route);
  assert.ok(len < 140, 'не гоняем игрока по всему кораблю: ' + len.toFixed(0));
});
