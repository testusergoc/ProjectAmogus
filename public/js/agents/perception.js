/* ============================================================
 *  agents/perception.js
 *  Зрение и память агента. Агент видит только то, что видит:
 *  луч зрения в радиусе, темнота при саботаже света сужает его,
 *  а всё остальное попадает в память с временем наблюдения.
 * ============================================================ */
(function (root) {
  'use strict';
  const VP = (root.VP = root.VP || {});
  const ship = VP.ship;

  const DEFAULT_EYE = { range: 380, cone: 0.55, darkRange: 120 };

  /**
   * Собирает наблюдения за один кадр.
   * view — то, что реально на экране (все игроки, трупы, саботаж).
   * Возвращает массив фактов, которые агент «увидел».
   */
  function observe(view, self, opts) {
    const eye = Object.assign({}, DEFAULT_EYE, opts || {});
    const facts = [];
    if (!self || !self.alive) return facts;
    const lightsOut = !!view.lightsOut;
    const range = lightsOut ? eye.darkRange : eye.range;
    const fx = self.faceX || 0, fy = self.faceY || 1;
    const flen = Math.hypot(fx, fy) || 1;
    const fdx = fx / flen, fdy = fy / flen;

    for (const p of view.players) {
      if (p.id === self.id) continue;
      if (!p.alive) continue;
      if (p.hidden) continue;
      const dx = p.x - self.x, dy = p.y - self.y;
      const d = Math.hypot(dx, dy);
      if (d > range) continue;
      if (lightsOut && d > eye.darkRange) continue;
      // конус зрения (в темноте — совсем узкий)
      const coneCos = lightsOut ? Math.cos(0.42) : Math.cos(eye.cone);
      const dot = d > 1 ? (dx * fdx + dy * fdy) / d : 1;
      if (dot < coneCos) continue;
      // преграды и стены
      if (!ship.hasLineOfSight(self.x, self.y, p.x, p.y, { step: 20 })) continue;
      facts.push({ kind: 'player', id: p.id, name: p.name, x: p.x, y: p.y, dist: d, role: p.role, venting: p.venting });
    }

    // Трупы
    for (const p of view.players) {
      if (p.alive || p.corpseX == null) continue;
      const d = Math.hypot(p.corpseX - self.x, p.corpseY - self.y);
      if (d > range * 0.8) continue;
      if (!ship.hasLineOfSight(self.x, self.y, p.corpseX, p.corpseY, { step: 20 })) continue;
      facts.push({ kind: 'corpse', id: p.id, name: p.name, x: p.corpseX, y: p.corpseY, dist: d, killedAt: p.killedAt });
    }

    // Вид из вентиляции абсолютно обычен для всех.
    return facts;
  }

  /**
   * Память агента: список подозрений по id игрока.
   * suspicion — 0..1, растёт от «видел рядом с трупом», падает от
   * «был рядом со мной во время убийства» (алиби).
   */
  class Memory {
    constructor() {
      this.suspects = {};
      this.alibis = {};
      this.seen = {};        // последние наблюдения: id -> {x,y,t,room}
      this.corpses = [];     // известные трупы
      this.lastRoom = null;
      this.lastMeetingAt = 0;
    }

    bump(id, amount) {
      this.suspects[id] = VP.util.clamp((this.suspects[id] || 0) + amount, 0, 1);
    }
    calm(id, amount) {
      this.suspects[id] = VP.util.clamp((this.suspects[id] || 0) - amount, 0, 1);
    }
    suspicion(id) { return this.suspects[id] || 0; }
    topSuspect(excludeIds) {
      let best = null, bestScore = 0;
      for (const id in this.suspects) {
        if (excludeIds && excludeIds.indexOf(id) !== -1) continue;
        if (this.suspects[id] > bestScore) { bestScore = this.suspects[id]; best = id; }
      }
      return best ? { id: best, level: bestScore } : null;
    }
    remember(id, x, y, t, room) { this.seen[id] = { x, y, t, room }; }
    wasNear(id, x, y, radius, t, windowSec) {
      const s = this.seen[id];
      if (!s) return false;
      if (t - s.t > (windowSec || 6)) return false;
      return Math.hypot(s.x - x, s.y - y) < radius;
    }
    forget(n) {
      // память угасает между раундами
      for (const id in this.suspects) this.suspects[id] *= (n == null ? 0.92 : n);
    }
  }

  /** Алиби: если я наблюдал подозреваемого в другом месте в момент убийства, он не виноват. */
  function applyAlibi(memory, facts, self) {
    for (const f of facts) {
      if (f.kind !== 'player') continue;
      memory.calm(f.id, 0.004);
    }
  }

  VP.perception = { observe, Memory, applyAlibi, DEFAULT_EYE };
})(typeof window !== 'undefined' ? window : globalThis);
