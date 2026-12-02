/* ============================================================
 *  VOID PROTOCOL — nav.js
 *  Сетка проходимости + A* с прореживанием пути.
 *  Используется ботами-экипажем и ИИ-саботажником.
 * ============================================================ */
(function (root) {
  'use strict';
  const VP = (root.VP = root.VP || {});
  const util = VP.util;

  const CELL = 16;
  const AGENT_R = 14; // чуть больше радиуса персонажа — путь не липнет к стенам

  let grid = null;
  let cols = 0, rows = 0;
  let walk = null; // Uint8Array

  function build() {
    const ship = VP.ship;
    cols = Math.ceil((ship.data.width + CELL) / CELL);
    rows = Math.ceil((ship.data.height + CELL) / CELL);
    walk = new Uint8Array(cols * rows);
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const x = gx * CELL + CELL / 2;
        const y = gy * CELL + CELL / 2;
        walk[gy * cols + gx] = ship.isFree(x, y, AGENT_R) ? 1 : 0;
      }
    }
    grid = { cols, rows, cell: CELL };
  }

  const idx = (gx, gy) => gy * cols + gx;
  const inBounds = (gx, gy) => gx >= 0 && gy >= 0 && gx < cols && gy < rows;
  const isWalkable = (gx, gy) => inBounds(gx, gy) && walk[idx(gx, gy)] === 1;

  function toCell(x, y) {
    return { gx: util.clamp(Math.floor(x / CELL), 0, cols - 1), gy: util.clamp(Math.floor(y / CELL), 0, rows - 1) };
  }

  /** Ближайшая проходимая клетка (поиск по расширяющемуся кольцу). */
  function nearestWalkableCell(x, y) {
    const c = toCell(x, y);
    if (isWalkable(c.gx, c.gy)) return c;
    for (let ring = 1; ring < 30; ring++) {
      for (let dy = -ring; dy <= ring; dy++) {
        for (let dx = -ring; dx <= ring; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
          if (isWalkable(c.gx + dx, c.gy + dy)) return { gx: c.gx + dx, gy: c.gy + dy };
        }
      }
    }
    return null;
  }

  /** Проверка прямой проходимости по сетке (суперобложка + проверка шага). */
  function lineWalkable(x1, y1, x2, y2) {
    const d = Math.hypot(x2 - x1, y2 - y1);
    const steps = Math.max(1, Math.ceil(d / (CELL * 0.75)));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = x1 + (x2 - x1) * t, y = y1 + (y2 - y1) * t;
      const c = toCell(x, y);
      if (!isWalkable(c.gx, c.gy)) return false;
    }
    return true;
  }

  /* --- A* (бинарная куча) --- */
  class Heap {
    constructor() { this.a = []; }
    get size() { return this.a.length; }
    push(node) {
      const a = this.a;
      a.push(node);
      let i = a.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (a[p].f <= a[i].f) break;
        const t = a[p]; a[p] = a[i]; a[i] = t; i = p;
      }
    }
    pop() {
      const a = this.a;
      const top = a[0];
      const last = a.pop();
      if (a.length) {
        a[0] = last;
        let i = 0;
        for (;;) {
          const l = i * 2 + 1, r = l + 1;
          let m = i;
          if (l < a.length && a[l].f < a[m].f) m = l;
          if (r < a.length && a[r].f < a[m].f) m = r;
          if (m === i) break;
          const t = a[m]; a[m] = a[i]; a[i] = t; i = m;
        }
      }
      return top;
    }
  }

  /**
   * Поиск пути. Возвращает массив точек {x,y} (без стартовой) или null.
   * maxNodes — ограничение на число раскрытых узлов (для дешёвых вызовов).
   */
  function findPath(startX, startY, goalX, goalY, maxNodes) {
    if (!grid) build();
    const s = nearestWalkableCell(startX, startY);
    const g = nearestWalkableCell(goalX, goalY);
    if (!s || !g) return null;
    if (s.gx === g.gx && s.gy === g.gy) return [{ x: goalX, y: goalY }];

    const total = cols * rows;
    const gScore = new Float32Array(total).fill(Infinity);
    const came = new Int32Array(total).fill(-1);
    const closed = new Uint8Array(total);
    const startId = idx(s.gx, s.gy);
    const goalId = idx(g.gx, g.gy);
    const h = (gx, gy) => {
      const dx = Math.abs(gx - g.gx), dy = Math.abs(gy - g.gy);
      return (dx + dy) - 0.4142 * Math.min(dx, dy);
    };
    const heap = new Heap();
    gScore[startId] = 0;
    heap.push({ id: startId, gx: s.gx, gy: s.gy, f: h(s.gx, s.gy) });

    const limit = maxNodes || 9000;
    let expanded = 0;
    let found = false;
    const DIRS = [
      [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
      [1, 1, 1.4142], [1, -1, 1.4142], [-1, 1, 1.4142], [-1, -1, 1.4142],
    ];
    while (heap.size) {
      const cur = heap.pop();
      if (closed[cur.id]) continue;
      closed[cur.id] = 1;
      if (cur.id === goalId) { found = true; break; }
      if (++expanded > limit) break;
      for (const d of DIRS) {
        const nx = cur.gx + d[0], ny = cur.gy + d[1];
        if (!isWalkable(nx, ny)) continue;
        // без «срезания углов»
        if (d[0] && d[1]) {
          if (!isWalkable(cur.gx + d[0], cur.gy) || !isWalkable(cur.gx, cur.gy + d[1])) continue;
        }
        const nid = idx(nx, ny);
        if (closed[nid]) continue;
        const ng = gScore[cur.id] + d[2];
        if (ng < gScore[nid]) {
          gScore[nid] = ng;
          came[nid] = cur.id;
          heap.push({ id: nid, gx: nx, gy: ny, f: ng + h(nx, ny) });
        }
      }
    }
    if (!found) return null;

    // Восстанавливаем путь по клеткам.
    const cells = [];
    let id = goalId;
    while (id !== -1 && id !== startId) {
      cells.push({ gx: id % cols, gy: Math.floor(id / cols) });
      id = came[id];
    }
    cells.reverse();
    if (!cells.length) return [{ x: goalX, y: goalY }];

    // Прореживаем: тянем прямые там, где сетка позволяет.
    const pts = [{ x: startX, y: startY }];
    let i = 0;
    while (i < cells.length) {
      let best = i;
      for (let j = cells.length - 1; j > i; j--) {
        const p = { x: cells[j].gx * CELL + CELL / 2, y: cells[j].gy * CELL + CELL / 2 };
        if (lineWalkable(pts[pts.length - 1].x, pts[pts.length - 1].y, p.x, p.y)) { best = j; break; }
      }
      if (best === i) {
        pts.push({ x: cells[i].gx * CELL + CELL / 2, y: cells[i].gy * CELL + CELL / 2 });
        i++;
      } else {
        pts.push({ x: cells[best].gx * CELL + CELL / 2, y: cells[best].gy * CELL + CELL / 2 });
        i = best + 1;
      }
    }
    pts.shift(); // стартовая точка не нужна
    if (pts.length) {
      // Финальную точку отдаём как есть только если до неё реально можно
      // дойти: цель внутри мебели/запертой двери иначе «притягивала» бота
      // к преграде, он упирался в неё и осциллировал до конца матча.
      const last = pts[pts.length - 1];
      if (lineWalkable(last.x, last.y, goalX, goalY)) pts[pts.length - 1] = { x: goalX, y: goalY };
    }
    return pts;
  }

  /** Проходима ли клетка под точкой (без поиска ближайшей). */
  function isWalkableAt(x, y) {
    if (!grid) build();
    const c = toCell(x, y);
    return isWalkable(c.gx, c.gy);
  }

  VP.nav = {
    CELL, build, findPath, lineWalkable, nearestWalkableCell, isWalkableAt,
    get ready() { return !!grid; },
    get grid() { return grid; },
  };
})(typeof window !== 'undefined' ? window : globalThis);
