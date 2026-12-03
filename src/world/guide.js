/* ============================================================
 *  VOID PROTOCOL — guide.js
 *  Подсказка курса: путь по коридорам корабли и направление к цели.
 *
 *  Зачем отдельный модуль, если есть nav.js с A*:
 *  A* в nav.js — проход в обход мебели для ботов, с кучей и эвристикой,
 *  до 9000 раскрытых узлов. Для стрелки на HUD и линии на мини-карте
 *  нужен дешёвый и предсказуемый ответ: волна по мелкой сетке (BFS),
 *  один проход, кэш сетки на состояние гермодверей.
 *
 *  Сетка строится лениво и пересобирается только когда меняется набор
 *  закрытых дверей: в обычном матче двери открыты, так что пересборка
 *  случается лишь во время саботажа.
 * ============================================================ */
(function (root) {
  'use strict';
  const VP = (root.VP = root.VP || {});

  const FINE = 8;       // шаг вспомогательной сетки
  const NODE_R = 12;    // радиус, которым проверяем «здесь можно стоять»
  const MAX_POINTS = 24; // сколько точек отдаём наружу (мини-карте хватает)

  // Кэш сеток по подписи закрытых дверей: в матче их состояние меняется редко.
  const grids = new Map();
  let shipRef = null;

  const clamp = (v, a, b) => (v < a ? a : (v > b ? b : v));

  function doorSignature(closedDoors) {
    if (!closedDoors) return '';
    return Object.keys(closedDoors).filter((id) => closedDoors[id]).sort().join('|');
  }

  /** Сетка проходимости под текущее состояние гермодверей. */
  function gridFor(closedDoors) {
    const ship = VP.ship;
    if (shipRef !== ship) { grids.clear(); shipRef = ship; }
    const sig = doorSignature(closedDoors);
    if (grids.has(sig)) return grids.get(sig);

    const cols = Math.ceil(ship.data.width / FINE);
    const rows = Math.ceil(ship.data.height / FINE);
    const walk = new Uint8Array(cols * rows);
    const closed = [];
    if (closedDoors) {
      for (const d of ship.doors) if (closedDoors[d.id]) closed.push(d);
    }
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const x = gx * FINE + FINE / 2;
        const y = gy * FINE + FINE / 2;
        if (!ship.isFree(x, y, NODE_R)) continue;
        let blocked = false;
        for (const d of closed) {
          if (x >= d.x - NODE_R && x <= d.x + d.w + NODE_R
            && y >= d.y - NODE_R && y <= d.y + d.h + NODE_R) { blocked = true; break; }
        }
        if (!blocked) walk[gy * cols + gx] = 1;
      }
    }
    // Кэш не должен расти бесконечно: в матче реально живут 2–3 состояния.
    if (grids.size > 6) grids.clear();
    const grid = { cols, rows, walk, sig };
    grids.set(sig, grid);
    return grid;
  }

  function cellAt(grid, x, y) {
    return {
      gx: clamp(Math.floor(x / FINE), 0, grid.cols - 1),
      gy: clamp(Math.floor(y / FINE), 0, grid.rows - 1),
    };
  }

  function isWalk(grid, gx, gy) {
    return gx >= 0 && gy >= 0 && gx < grid.cols && gy < grid.rows
      && grid.walk[gy * grid.cols + gx] === 1;
  }

  function pointOf(cell) {
    return { x: cell.gx * FINE + FINE / 2, y: cell.gy * FINE + FINE / 2 };
  }

  /**
   * Ближайшая проходимая клетка (кольцами наружу).
   * room — необязательная комната: искать можно только внутри неё.
   * Это важно для целей у стены: без ограничения «ближайшая свободная
   * клетка» могла оказаться за запертой дверью, и маршрут вёл к чужой
   * комнате, выдавая отрезанную цель за достижимую.
   */
  function nearestWalk(grid, x, y, maxRing, room) {
    const c = cellAt(grid, x, y);
    const inRoom = (gx, gy) => {
      if (!room) return true;
      const p = pointOf({ gx, gy });
      return p.x >= room.x && p.x <= room.x + room.w && p.y >= room.y && p.y <= room.y + room.h;
    };
    if (isWalk(grid, c.gx, c.gy) && inRoom(c.gx, c.gy)) return c;
    const limit = maxRing || 20;
    for (let ring = 1; ring <= limit; ring++) {
      for (let dy = -ring; dy <= ring; dy++) {
        for (let dx = -ring; dx <= ring; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
          const gx = c.gx + dx;
          const gy = c.gy + dy;
          if (!isWalk(grid, gx, gy)) continue;
          if (!inRoom(gx, gy)) continue;
          return { gx, gy };
        }
      }
    }
    return null;
  }

  /** Прямая видимость по сетке: между клетками нет стен. */
  function clearCells(grid, a, b) {
    const ax = a.gx, ay = a.gy, bx = b.gx, by = b.gy;
    let dx = Math.abs(bx - ax), dy = Math.abs(by - ay);
    const sx = ax < bx ? 1 : -1, sy = ay < by ? 1 : -1;
    let err = dx - dy;
    let x = ax, y = ay;
    let guard = 0;
    while (guard++ < 4096) {
      if (!isWalk(grid, x, y)) return false;
      if (x === bx && y === by) return true;
      const e2 = err * 2;
      if (e2 > -dy) { err -= dy; x += sx; }
      if (e2 < dx) { err += dx; y += sy; }
    }
    return false;
  }

  /** BFS с восстановлением пути; возвращает массив клеток или null. */
  function bfs(grid, start, goal) {
    const total = grid.cols * grid.rows;
    const prev = new Int32Array(total).fill(-2); // -2 — не посещено, -1 — старт
    const startId = start.gy * grid.cols + start.gx;
    const goalId = goal.gy * grid.cols + goal.gx;
    const queue = [startId];
    prev[startId] = -1;
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
    let found = false;
    for (let head = 0; head < queue.length; head++) {
      const id = queue[head];
      if (id === goalId) { found = true; break; }
      const gx = id % grid.cols;
      const gy = Math.floor(id / grid.cols);
      for (const [dx, dy] of dirs) {
        const nx = gx + dx, ny = gy + dy;
        if (!isWalk(grid, nx, ny)) continue;
        // без срезания углов между двумя стенами
        if (dx && dy && (!isWalk(grid, gx + dx, gy) || !isWalk(grid, gx, gy + dy))) continue;
        const nid = ny * grid.cols + nx;
        if (prev[nid] !== -2) continue;
        prev[nid] = id;
        queue.push(nid);
      }
    }
    if (!found) return null;
    const cells = [];
    let id = goalId;
    let guard = 0;
    while (id !== -1 && guard++ < 200000) {
      cells.push({ gx: id % grid.cols, gy: Math.floor(id / grid.cols) });
      if (id === startId) break;
      id = prev[id];
    }
    cells.reverse();
    return cells;
  }

  /** Прореживание: тянем прямые, где сетка позволяет — линия на карте не «дрожит». */
  function simplify(grid, cells) {
    if (!cells || cells.length < 3) return cells || [];
    const out = [cells[0]];
    let i = 0;
    while (i < cells.length - 1) {
      let j = cells.length - 1;
      while (j > i + 1 && !clearCells(grid, cells[i], cells[j])) j--;
      out.push(cells[j]);
      i = j;
    }
    return out;
  }

  /**
   * Маршрут к цели: массив точек от старта до цели включительно.
   * null — если цели нет на проходимой карте или она отрезана дверями.
   */
  function routeTo(from, to, opts) {
    const options = opts || {};
    if (!from || !to) return null;
    const ship = VP.ship;
    const grid = gridFor(options.closedDoors);
    const start = nearestWalk(grid, from.x, from.y, 24, ship.roomAt(from.x, from.y));
    const goalRoom = ship.roomAt(to.x, to.y);
    const goal = nearestWalk(grid, to.x, to.y, 12, goalRoom);
    if (!start || !goal) return null;

    // Точка-старт и точка-цель: рисуем от реальной позиции игрока, но
    // только если от неё есть свободный выход в сетку.
    const begin = isWalk(grid, cellAt(grid, from.x, from.y).gx, cellAt(grid, from.x, from.y).gy)
      ? { x: from.x, y: from.y } : pointOf(start);
    const cells = bfs(grid, start, goal);
    if (!cells) return null;
    const simplified = simplify(grid, cells);
    const points = simplified.map(pointOf);
    points[0] = begin;
    const last = points[points.length - 1];
    const goalCell = cellAt(grid, to.x, to.y);
    if (isWalk(grid, goalCell.gx, goalCell.gy)) points[points.length - 1] = { x: to.x, y: to.y };
    else if (!last) points.push(pointOf(goal));
    if (points.length > MAX_POINTS) {
      // Режем равномерно, но всегда сохраняем первую и последнюю точки.
      const step = (points.length - 1) / (MAX_POINTS - 1);
      const thinned = [];
      for (let k = 0; k < MAX_POINTS; k++) thinned.push(points[Math.round(k * step)]);
      return thinned;
    }
    return points;
  }

  /** Длина маршрута в пикселях (для «до дока» и сортировки заданий). */
  function routeLength(from, to, opts) {
    const route = routeTo(from, to, opts);
    if (!route) return Infinity;
    let total = 0;
    let prev = from;
    for (const p of route) { total += Math.hypot(p.x - prev.x, p.y - prev.y); prev = p; }
    return total;
  }

  /**
   * Направление на ближайшую значимую точку маршрута: {angle, dx, dy, dist}.
   * Первая точка маршрута — позиция самого игрока, поэтому точки ближе
   * MIN_STEP пропускаются: иначе стрелка на HUD дёргалась бы на месте.
   */
  const MIN_STEP = 8;

  function heading(from, route) {
    if (!route || !route.length) return null;
    let p = null;
    for (const q of route) {
      if (Math.hypot(q.x - from.x, q.y - from.y) >= MIN_STEP) { p = q; break; }
    }
    if (!p) p = route[route.length - 1];
    const dx = p.x - from.x;
    const dy = p.y - from.y;
    const d = Math.hypot(dx, dy) || 1;
    return { angle: Math.atan2(dy, dx), dx: dx / d, dy: dy / d, dist: d };
  }

  /**
   * Связность комнат: для каждой пары — есть ли путь без закрытых дверей.
   * Нужна тестам и проверке карты: «все комнаты достижимы» — свойство уровня,
   * а не случайность.
   */
  function graph(opts) {
    const options = opts || {};
    const ship = VP.ship;
    const grid = gridFor(options.closedDoors);
    const nodes = new Map();
    for (const room of ship.rooms) {
      const spot = roomCenter(ship, room);
      const cell = spot ? nearestWalk(grid, spot.x, spot.y, 20) : null;
      if (cell) nodes.set(room.id, spot);
    }
    const edges = new Map();
    for (const id of nodes.keys()) edges.set(id, []);
    const ids = Array.from(nodes.keys());
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = nodes.get(ids[i]);
        const b = nodes.get(ids[j]);
        const path = routeTo(a, b, { closedDoors: options.closedDoors });
        if (!path) continue;
        let len = 0;
        let prev = a;
        for (const p of path) { len += Math.hypot(p.x - prev.x, p.y - prev.y); prev = p; }
        edges.get(ids[i]).push({ id: ids[j], w: len });
        edges.get(ids[j]).push({ id: ids[i], w: len });
      }
    }
    return { nodes, edges };
  }

  function roomCenter(ship, room) {
    const cx = room.x + room.w / 2;
    const cy = room.y + room.h / 2;
    if (ship.onFloor(cx, cy) && !ship.inBlocker(cx, cy)) return { x: cx, y: cy };
    return ship.nearestFree(cx, cy, NODE_R) || null;
  }

  /** Сброс кэша (смена карты в тестах). */
  function reset() { grids.clear(); shipRef = null; }

  VP.guide = {
    FINE, NODE_R, MAX_POINTS, MIN_STEP,
    gridFor, routeTo, routeLength, heading, graph, roomCenter, reset,
  };
})(typeof window !== 'undefined' ? window : globalThis);
