/* ============================================================
 *  VOID PROTOCOL — ship.js
 *  Карта корабля «Гелиос-7»: комнаты, коридоры, преграды,
 *  вентиляция, точки заданий, посты саботажа.
 *  Всё в мировых координатах (1 unit = 1 px при zoom 1).
 * ============================================================ */
(function (root) {
  'use strict';
  const VP = (root.VP = root.VP || {});

  const ROOMS = [
    { id: 'cafeteria', name: 'Оранжерея', short: 'ОРЖ', x: 120, y: 90, w: 420, h: 300, color: '#1d3348', accent: '#5fd6c6' },
    { id: 'weapons',   name: 'Оружейная', short: 'ОРУ', x: 940, y: 60, w: 230, h: 200, color: '#2a2438', accent: '#ff8a5c' },
    { id: 'navigation',name: 'Навигация', short: 'НАВ', x: 1230, y: 170, w: 250, h: 230, color: '#152c3d', accent: '#63b3ff' },
    { id: 'medbay',    name: 'Медотсек', short: 'МЕД', x: 180, y: 460, w: 300, h: 200, color: '#1b3a37', accent: '#57e08a' },
    { id: 'admin',     name: 'Админпанель', short: 'АДМ', x: 860, y: 470, w: 260, h: 200, color: '#33301c', accent: '#f2c94c' },
    { id: 'shields',   name: 'Щиты', short: 'ЩИТ', x: 1210, y: 520, w: 270, h: 190, color: '#22284a', accent: '#8b7bff' },
    { id: 'electrical',name: 'Электрощит', short: 'ЭЛК', x: 180, y: 700, w: 300, h: 190, color: '#3a2a1d', accent: '#ffb454' },
    { id: 'storage',   name: 'Трюм', short: 'ТРЮ', x: 560, y: 620, w: 330, h: 290, color: '#2b2f33', accent: '#9fb3c8' },
    { id: 'reactor',   name: 'Реактор', short: 'РЕК', x: 1300, y: 760, w: 230, h: 190, color: '#3d1f28', accent: '#ff4d6d' },
    { id: 'engine',    name: 'Двигатели', short: 'ДВГ', x: 40, y: 430, w: 120, h: 300, color: '#26323a', accent: '#7ee081' },
  ];

  const CORRIDORS = [
    { id: 'c1', x: 540, y: 180, w: 200, h: 90, name: 'Верхний шлюз' },
    { id: 'c2', x: 740, y: 60,  w: 110, h: 420, name: 'Центральный холл' },
    { id: 'c3', x: 850, y: 120, w: 90,  h: 60 },
    { id: 'c4', x: 1160,y: 250, w: 70,  h: 60 },
    { id: 'c5', x: 300, y: 390, w: 90,  h: 70 },
    { id: 'c6', x: 300, y: 660, w: 90,  h: 40 },
    { id: 'c7', x: 480, y: 760, w: 80,  h: 90 },
    { id: 'c8', x: 740, y: 420, w: 500, h: 70, name: 'Главный коридор' },
    { id: 'c9', x: 855, y: 610, w: 120, h: 70 },
    { id: 'c10',x: 1180,y: 470, w: 70,  h: 80 },
    { id: 'c11',x: 90,  y: 340, w: 60,  h: 100 },
    { id: 'c12',x: 100, y: 520, w: 80,  h: 60 },
    { id: 'c13',x: 1260,y: 690, w: 80,  h: 70 },
    { id: 'c14',x: 1300,y: 400, w: 70,  h: 120 },
    { id: 'c15',x: 470, y: 640, w: 110, h: 70 },
    { id: 'c16',x: 700, y: 480, w: 110, h: 250, name: 'Нижний холл' },
  ];

  /* Преграды внутри помещений (мебель, техника). Блокируют движение и обзор. */
  const BLOCKERS = [
    // Оранжерея — круглый стол и стеллажи
    { x: 250, y: 165, w: 170, h: 130, kind: 'table' },
    { x: 140, y: 100, w: 30, h: 60, kind: 'plant' },
    { x: 470, y: 100, w: 30, h: 60, kind: 'plant' },
    { x: 140, y: 330, w: 40, h: 40, kind: 'crate' },
    // Оружейная
    { x: 960, y: 80, w: 70, h: 60, kind: 'console' },
    { x: 1090, y: 190, w: 60, h: 50, kind: 'console' },
    // Навигация
    { x: 1290, y: 300, w: 100, h: 50, kind: 'console' },
    { x: 1380, y: 200, w: 60, h: 60, kind: 'console' },
    // Медотсек — койки
    { x: 200, y: 500, w: 70, h: 40, kind: 'bed' },
    { x: 200, y: 590, w: 70, h: 40, kind: 'bed' },
    { x: 400, y: 500, w: 50, h: 50, kind: 'console' },
    // Админпанель
    { x: 980, y: 550, w: 100, h: 60, kind: 'console' },
    { x: 880, y: 620, w: 50, h: 30, kind: 'console' },
    // Щиты
    { x: 1250, y: 560, w: 70, h: 70, kind: 'console' },
    { x: 1400, y: 570, w: 50, h: 60, kind: 'console' },
    // Электрощит
    { x: 200, y: 720, w: 60, h: 40, kind: 'console' },
    { x: 380, y: 830, w: 70, h: 45, kind: 'console' },
    // Трюм — ящики
    { x: 600, y: 660, w: 70, h: 60, kind: 'crate' },
    { x: 810, y: 800, w: 60, h: 60, kind: 'crate' },
    { x: 640, y: 840, w: 50, h: 50, kind: 'crate' },
    // Реактор
    { x: 1370, y: 800, w: 100, h: 110, kind: 'reactor' },
    // Двигатели
    { x: 55, y: 470, w: 50, h: 90, kind: 'engine' },
    { x: 55, y: 610, w: 50, h: 90, kind: 'engine' },
  ];

  /**
   * Гермодвери: перекрывают проход между комнатой и коридором.
   * Прямоугольник ставится в проёме и при закрытии становится преградой.
   */
  const DOORS = [
    { id: 'd-caf',  room: 'cafeteria',  x: 536, y: 200, w: 10, h: 52, name: 'Шлюз оранжереи' },
    { id: 'd-wep',  room: 'weapons',    x: 936, y: 140, w: 10, h: 44, name: 'Шлюз оружейной' },
    { id: 'd-nav',  room: 'navigation', x: 1226, y: 262, w: 10, h: 44, name: 'Шлюз навигации' },
    { id: 'd-med',  room: 'medbay',     x: 476, y: 520, w: 10, h: 50, name: 'Шлюз медотсека' },
    { id: 'd-adm',  room: 'admin',      x: 856, y: 520, w: 10, h: 50, name: 'Шлюз админпанели' },
    { id: 'd-shd',  room: 'shields',    x: 1206, y: 566, w: 10, h: 50, name: 'Шлюз щитов' },
    { id: 'd-elc',  room: 'electrical', x: 476, y: 756, w: 10, h: 50, name: 'Шлюз электрощита' },
    { id: 'd-str',  room: 'storage',    x: 556, y: 720, w: 10, h: 50, name: 'Шлюз трюма' },
    { id: 'd-rct',  room: 'reactor',    x: 1296, y: 806, w: 10, h: 50, name: 'Шлюз реактора' },
    { id: 'd-eng',  room: 'engine',     x: 156, y: 520, w: 10, h: 50, name: 'Шлюз двигателей' },
  ];

  const VENTS = [
    { id: 'v-caf', room: 'cafeteria', x: 500, y: 350 },
    { id: 'v-elec', room: 'electrical', x: 250, y: 860 },
    { id: 'v-admin', room: 'admin', x: 1090, y: 640 },
    { id: 'v-react', room: 'reactor', x: 1335, y: 900 },
    { id: 'v-nav', room: 'navigation', x: 1450, y: 370 },
    { id: 'v-eng', room: 'engine', x: 90, y: 690 },
    { id: 'v-stor', room: 'storage', x: 605, y: 875 },
  ];

  /* Задания. type: wires | swipe | hold | asteroids | simon | lights | cleaning */
  const TASK_POINTS = [
    { id: 't1', room: 'cafeteria',  x: 210, y: 130, type: 'wires',   name: 'Починить проводку в оранжерее' },
    { id: 't2', room: 'cafeteria',  x: 450, y: 130, type: 'hold',    name: 'Откалибровать полив' },
    { id: 't3', room: 'weapons',    x: 1070, y: 110, type: 'asteroids', name: 'Отстрелить астероиды' },
    { id: 't4', room: 'weapons',    x: 1010, y: 220, type: 'hold',    name: 'Навести орудия' },
    { id: 't5', room: 'navigation', x: 1445, y: 300, type: 'swipe',   name: 'Проложить курс' },
    { id: 't6', room: 'navigation', x: 1260, y: 360, type: 'hold',    name: 'Считать звёзды' },
    { id: 't7', room: 'medbay',     x: 380, y: 580, type: 'simon',   name: 'Диагностика криокапсул' },
    { id: 't8', room: 'medbay',     x: 330, y: 640, type: 'wires',   name: 'Проверить датчики' },
    { id: 't9', room: 'admin',      x: 1040, y: 640, type: 'swipe',  name: 'Подтвердить отчёт' },
    { id: 't10', room: 'admin',     x: 900, y: 500, type: 'hold',    name: 'Загрузить логи' },
    { id: 't11', room: 'shields',   x: 1350, y: 620, type: 'simon',  name: 'Калибровка щитов' },
    { id: 't12', room: 'shields',   x: 1250, y: 660, type: 'hold',   name: 'Проверить поля' },
    { id: 't13', room: 'electrical',x: 300, y: 730, type: 'wires',   name: 'Заменить предохранители' },
    { id: 't14', room: 'electrical',x: 330, y: 860, type: 'simon',   name: 'Сбросить реле' },
    { id: 't15', room: 'storage',   x: 760, y: 660, type: 'hold',    name: 'Заправить двигатель' },
    { id: 't16', room: 'storage',   x: 600, y: 770, type: 'wires',   name: 'Починить гравицапу' },
    { id: 't17', room: 'reactor',   x: 1340, y: 790, type: 'hold',   name: 'Сбросить тепло' },
    { id: 't18', room: 'reactor',   x: 1500, y: 860, type: 'swipe',  name: 'Охладить контур' },
    { id: 't19', room: 'engine',    x: 80,  y: 450, type: 'hold',    name: 'Проверить тягу' },
    { id: 't20', room: 'engine',    x: 130, y: 690, type: 'wires',   name: 'Смазать турбину' },
    { id: 't21', room: 'storage',   x: 860, y: 690, type: 'cleaning', name: 'Прочистить вентиляцию трюма' },
    { id: 't22', room: 'medbay',    x: 250, y: 645, type: 'cleaning', name: 'Продезинфицировать фильтры' },
  ];

  /* Площадки саботажа «Реактор»: держать обе одновременно. */
  const REACTOR_PADS = [
    { x: 1330, y: 790, room: 'reactor' },
    { x: 1470, y: 900, room: 'reactor' },
  ];

  const SPAWN = { x: 335, y: 380 };

  /* Точки починки саботажа. */
  const SABOTAGE_POINTS = {
    lights: { x: 290, y: 770, room: 'electrical' },
    comms: { x: 1360, y: 330, room: 'navigation' },
    o2: [
      { id: 'o2-a', x: 1000, y: 560, room: 'admin' },
      { id: 'o2-b', x: 400, y: 600, room: 'medbay' },
    ],
    emergency: { x: 335, y: 120, room: 'cafeteria' },
    // Пост сторожа: камера висит на стене оранжереи рядом с рубкой.
    // Отдельная точка от аварийной кнопки, чтобы действия не спорили.
    watch: { x: 480, y: 250, room: 'cafeteria' },
  };

  const SHIP = {
    id: 'helios-7',
    name: 'ГЕЛИОС-7',
    width: 1580,
    height: 990,
    rooms: ROOMS,
    corridors: CORRIDORS,
    blockers: BLOCKERS,
    vents: VENTS,
    taskPoints: TASK_POINTS,
    reactorPads: REACTOR_PADS,
    sabotagePoints: SABOTAGE_POINTS,
    doors: DOORS,
    spawn: SPAWN,
  };

  /**
   * Закрытые двери работают как преграды. Набор передаётся из матча:
   * у каждой комнаты на сервере он свой, глобального состояния нет.
   */
  function isDoorBlocked(x, y, closedDoors) {
    if (!closedDoors) return null;
    for (const d of DOORS) {
      if (!closedDoors[d.id]) continue;
      if (x >= d.x && x <= d.x + d.w && y >= d.y && y <= d.y + d.h) return d.id;
    }
    return null;
  }

  // Индекс «все проходимые прямоугольники».
  SHIP.walkRects = ROOMS.concat(CORRIDORS);

  const roomById = {};
  for (const r of ROOMS) roomById[r.id] = r;

  function rectContains(rect, x, y) { return x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h; }

  /** Комната в точке (или null, если это коридор / пустота). */
  function roomAt(x, y) {
    for (const r of ROOMS) if (rectContains(r, x, y)) return r;
    return null;
  }
  function roomByIdOrNull(id) { return roomById[id] || null; }

  /** Находится ли точка на проходимом полу (без учёта мебели). */
  function onFloor(x, y) {
    for (const r of SHIP.walkRects) if (rectContains(r, x, y)) return true;
    return false;
  }
  /** Точка внутри преграды. */
  function inBlocker(x, y, closedDoors) {
    for (const b of SHIP.blockers) if (rectContains(b, x, y)) return true;
    return isDoorBlocked(x, y, closedDoors) != null;
  }
  // Направления вокруг тела: isFree зовётся десятки раз за тик (движение игрока,
  // ботов, поиск маршрута), а тригонометрия на каждую точку — лишняя работа.
  function unitRing(count) {
    const out = [];
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      out.push({ c: Math.cos(a), s: Math.sin(a) });
    }
    return out;
  }
  const RING8 = unitRing(8);
  const RING16 = unitRing(16);

  /** Полностью ли свободна точка для существа радиуса r. */
  function isFree(x, y, radius, closedDoors) {
    const r = radius || 0;
    if (r <= 0) return onFloor(x, y) && !inBlocker(x, y, closedDoors);
    // центр + 8 точек по окружности
    if (!onFloor(x, y) || inBlocker(x, y, closedDoors)) return false;
    for (let i = 0; i < RING8.length; i++) {
      const px = x + RING8[i].c * r, py = y + RING8[i].s * r;
      if (!onFloor(px, py) || inBlocker(px, py, closedDoors)) return false;
    }
    return true;
  }

  /** Ближайшая свободная точка (для безопасного спавна/выброса). */
  function nearestFree(x, y, radius) {
    if (isFree(x, y, radius)) return { x, y };
    for (let ring = 1; ring <= 40; ring++) {
      const rad = ring * 6;
      for (let i = 0; i < RING16.length; i++) {
        const px = x + RING16[i].c * rad, py = y + RING16[i].s * rad;
        if (isFree(px, py, radius)) return { x: px, y: py };
      }
    }
    return { x: SHIP.spawn.x, y: SHIP.spawn.y };
  }

  /** Случайная точка в комнате. */
  function randomPointInRoom(room, rng, radius) {
    for (let i = 0; i < 60; i++) {
      const x = room.x + 14 + rng() * Math.max(1, room.w - 28);
      const y = room.y + 14 + rng() * Math.max(1, room.h - 28);
      if (isFree(x, y, radius || 10)) return { x, y };
    }
    return nearestFree(room.x + room.w / 2, room.y + room.h / 2, radius || 10);
  }

  /** Видимость между точками: учитывает преграды и отсутствие пола. */
  function hasLineOfSight(x1, y1, x2, y2, opts) {
    const step = (opts && opts.step) || 14;
    const ignoreBlockers = !!(opts && opts.ignoreBlockers);
    // Запертые гермодвери — такая же преграда для взгляда, как мебель.
    const closedDoors = (opts && opts.closedDoors) || null;
    const d = Math.hypot(x2 - x1, y2 - y1);
    if (d < 1) return true;
    const steps = Math.ceil(d / step);
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const x = x1 + (x2 - x1) * t, y = y1 + (y2 - y1) * t;
      if (!onFloor(x, y)) return false;
      if (!ignoreBlockers && inBlocker(x, y, closedDoors)) return false;
    }
    return true;
  }

  /** Длина пути «по коридорам» (для оценки дистанции в UI). */
  function corridorDistance(x1, y1, x2, y2) {
    return Math.hypot(x2 - x1, y2 - y1);
  }

  VP.ship = {
    data: SHIP,
    rooms: ROOMS,
    corridors: CORRIDORS,
    blockers: BLOCKERS,
    vents: VENTS,
    taskPoints: TASK_POINTS,
    reactorPads: REACTOR_PADS,
    sabotagePoints: SABOTAGE_POINTS,
    spawn: SPAWN,
    roomAt, roomById: roomByIdOrNull, onFloor, inBlocker, isFree, nearestFree, doors: DOORS, isDoorBlocked,
    randomPointInRoom, hasLineOfSight, corridorDistance, rectContains,
  };
})(typeof window !== 'undefined' ? window : globalThis);
