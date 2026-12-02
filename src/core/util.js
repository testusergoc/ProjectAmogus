/* ============================================================
 *  VOID PROTOCOL — util.js
 *  Математика, ГПСЧ, геометрия, шум. Никаких зависимостей.
 * ============================================================ */
(function (root) {
  'use strict';
  const VP = (root.VP = root.VP || {});

  const TAU = Math.PI * 2;

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const invLerp = (a, b, v) => (b === a ? 0 : (v - a) / (b - a));
  const smoothstep = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
  const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
  const easeInCubic = (t) => t * t * t;
  const easeInOutQuad = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
  const dist = (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay);
  const dist2 = (ax, ay, bx, by) => (bx - ax) * (bx - ax) + (by - ay) * (by - ay);

  /** Кратчайшая разница углов, всегда в (-PI, PI]. */
  function angleDiff(from, to) {
    let d = (to - from) % TAU;
    if (d > Math.PI) d -= TAU;
    if (d <= -Math.PI) d += TAU;
    return d;
  }
  /** Плавный поворот угла к цели. */
  function angleLerp(from, to, t) { return from + angleDiff(from, to) * clamp(t, 0, 1); }

  /** Компактный детерминированный ГПСЧ (mulberry32). */
  function makeRng(seed) {
    let a = (seed >>> 0) || 0x9e3779b9;
    const rng = function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    rng.range = (min, max) => min + rng() * (max - min);
    rng.int = (min, max) => Math.floor(min + rng() * (max - min + 1)); // включительно
    rng.pick = (arr) => arr[Math.floor(rng() * arr.length)];
    rng.chance = (p) => rng() < p;
    rng.shuffle = (arr) => {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
      }
      return arr;
    };
    rng.weighted = (items, weightOf) => {
      let total = 0;
      for (const it of items) total += Math.max(0, weightOf(it));
      if (total <= 0) return rng.pick(items);
      let r = rng() * total;
      for (const it of items) {
        r -= Math.max(0, weightOf(it));
        if (r <= 0) return it;
      }
      return items[items.length - 1];
    };
    return rng;
  }

  /** Стабильный 32-битный хеш строки — для сидов «по имени комнаты». */
  function hashString(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  /** 2D value-noise с сидом (для «живого» фона и звёзд). */
  function makeNoise2D(seed) {
    const rng = makeRng(seed);
    const size = 256;
    const grid = new Float32Array(size * size);
    for (let i = 0; i < grid.length; i++) grid[i] = rng();
    const at = (x, y) => grid[((y & 255) * size) + (x & 255)];
    return function noise(x, y) {
      const xi = Math.floor(x), yi = Math.floor(y);
      const xf = smoothstep(x - xi), yf = smoothstep(y - yi);
      const a = at(xi, yi), b = at(xi + 1, yi);
      const c = at(xi, yi + 1), d = at(xi + 1, yi + 1);
      return lerp(lerp(a, b, xf), lerp(c, d, xf), yf);
    };
  }

  /** Точка в прямоугольнике (x,y,w,h). */
  const rectContains = (r, x, y) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
  function rectsOverlap(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  }
  /** Точка в эллипсе. */
  function ellipseContains(cx, cy, rx, ry, x, y) {
    const dx = (x - cx) / rx, dy = (y - cy) / ry;
    return dx * dx + dy * dy <= 1;
  }
  /** Пересечение отрезка и прямоугольника (слэб-метод). */
  function segmentIntersectsRect(x1, y1, x2, y2, r) {
    // Сначала быстрый отбор по габаритам.
    const minX = Math.min(x1, x2), maxX = Math.max(x1, x2);
    const minY = Math.min(y1, y2), maxY = Math.max(y1, y2);
    if (maxX < r.x || minX > r.x + r.w || maxY < r.y || minY > r.y + r.h) return false;
    const dx = x2 - x1, dy = y2 - y1;
    let t0 = 0, t1 = 1;
    const p = [-dx, dx, -dy, dy];
    const q = [x1 - r.x, r.x + r.w - x1, y1 - r.y, r.y + r.h - y1];
    for (let i = 0; i < 4; i++) {
      if (p[i] === 0) {
        if (q[i] < 0) return false;
      } else {
        const t = q[i] / p[i];
        if (p[i] < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
        else { if (t < t0) return false; if (t < t1) t1 = t; }
      }
    }
    return true;
  }

  /** md5-подобный короткий код комнаты (4 заглавные буквы/цифры). */
  const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  function makeRoomCode(rng) {
    let out = '';
    for (let i = 0; i < 4; i++) out += CODE_ALPHABET[Math.floor(rng() * CODE_ALPHABET.length)];
    return out;
  }
  const isValidRoomCode = (code) => /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/.test(String(code || '').toUpperCase());

  /** Форматирование секунд в «1:07». */
  function formatTime(sec) {
    sec = Math.max(0, Math.ceil(sec));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  /** Простой кольцевой буфер среднего значения (сглаживание). */
  function makeSmoother(size, initial) {
    const buf = new Float32Array(size).fill(initial || 0);
    let i = 0;
    let sum = (initial || 0) * size;
    return {
      push(v) { sum -= buf[i]; buf[i] = v; sum += v; i = (i + 1) % size; },
      get value() { return sum / buf.length; },
    };
  }

  /** Форматирование числа с разделителями тысяч: 12345 -> «12 345». */
  function formatNumber(n) {
    const value = Math.round(Number(n) || 0);
    const sign = value < 0 ? '−' : '';
    const digits = Math.abs(value).toString();
    let out = '';
    for (let i = 0; i < digits.length; i++) {
      if (i > 0 && (digits.length - i) % 3 === 0) out += ' ';
      out += digits[i];
    }
    return sign + out;
  }

  VP.util = {
    TAU, clamp, lerp, invLerp, smoothstep, easeOutCubic, easeInCubic, easeInOutQuad,
    dist, dist2, angleDiff, angleLerp, makeRng, hashString, makeNoise2D,
    rectContains, rectsOverlap, ellipseContains, segmentIntersectsRect,
    makeRoomCode, isValidRoomCode, formatTime, formatNumber, makeSmoother, CODE_ALPHABET,
  };
})(typeof window !== 'undefined' ? window : globalThis);
