/* ============================================================
 *  VOID PROTOCOL — match.js
 *  Ядро матча без DOM. Полностью детерминировано (seed + команды).
 *
 *  Матч воспроизводит один и тот же поток событий на клиенте и
 *  на сервере (lockstep): клиент отправляет только intents
 *  (ввод, действия), сервер применяет и рассылает снапшоты.
 * ============================================================ */
(function (root) {
  'use strict';
  const VP = (root.VP = root.VP || {});
  const U = VP.util;
  U; // (используется ниже в шаблонах)
  const ship = VP.ship;
  const B = VP.data.BALANCE;
  // Скользящее окно реплик в собрании: то же число, что CHAT_WINDOW на сервере.
  const MEETING_CHAT_LIMIT = 30;

  const TAU = Math.PI * 2;
  const TICK_RATE = 60;
  const DT = 1 / TICK_RATE;
  const ROUND_SECONDS = 10 * 60;
  const MAX_PLAYERS = 10;

  const STATE = {
    INTRO: 'intro',
    PLAY: 'play',
    MEETING: 'meeting',
    EJECT: 'eject',
    END: 'end',
  };

  /* =========================================================
   *  Сущности
   * ========================================================= */
  function makeBody(x, y) {
    return {
      x, y, vx: 0, vy: 0,
      faceX: 0, faceY: 1,
      walkPhase: 0,
      moving: false,
      // null, а не 0: (0,0) — валидная точка вне пола, и бот бежал к ней.
      corpseX: null, corpseY: null,
      roomId: null,
    };
  }

  function createPlayer(opts) {
    const color = opts.color || VP.data.COLORS[0];
    const p = {
      id: opts.id,
      name: opts.name || 'Игрок',
      colorId: color.id,
      hex: color.hex,
      hexDark: color.dark,
      hexLight: color.light,
      bot: !!opts.bot,
      local: !!opts.local,
      hat: opts.hat || (VP.data.COLORS.findIndex((c) => c.id === color.id) % 4),
      role: VP.data.ROLE.CREW,
      isImpostor: false,
      alive: true,
      body: makeBody(ship.spawn.x + (opts.offset || 0), ship.spawn.y),
      tasks: [],
      killReadyAt: 0,
      sabotageReadyAt: 0,
      venting: false,
      ventId: null,
      ventFrom: null,
      ventCooldownUntil: 0,
      reportReadyAt: 0,
      emergencyUses: B.emergencyButtonUses,
      emergencyReadyAt: 0,
      // Камера сторожа. У остальных ролей поля просто не используются:
      // watching — камера включена, watchRoom — за какой комнатой смотрит.
      watching: false,
      watchRoom: null,
      watchCharge: B.watchChargeMax,
      // Раскрытие (для UI и ИИ)
      revealedAt: -999,
      lastSeenAt: {},
      // ИИ
      ai: {
        mode: 'idle', target: null, path: null, pathIndex: 0,
        repathAt: 0, task: null, taskDoneAt: 0, killTarget: null,
        nextThink: 0, sabotageAt: 0, reportAt: 0, defend: false,
        voteTarget: null, ambientTimer: 0,
      },
      stats: { tasksDone: 0, kills: 0, reports: 0, votes: 0 },
    };
    return p;
  }

  /**
   * Точка задания для игрока. Если точка стоит в мебели (данные карты можно
   * поправить, но страховка нужна), сдвигаем её к ближайшему свободному месту —
   * иначе бот упирается в преграду и никогда не «доходит» до задания.
   */
  function makeTask(point, index) {
    const spot = ship.isFree(point.x, point.y, B.playerRadius + 1)
      ? { x: point.x, y: point.y }
      : ship.nearestFree(point.x, point.y, B.playerRadius + 1);
    return {
      uid: point.id + '-' + index,
      point: point.id,
      room: point.room,
      x: spot.x,
      y: spot.y,
      type: point.type,
      name: point.name,
      done: false,
      progress: 0, // 0..1 для ботов и отображения
    };
  }

  /* =========================================================
   *  Match
   * ========================================================= */
  function createMatch(opts) {
    opts = opts || {};
    // Двери живут в состоянии матча (match.sabotage.doors): два матча на
    // сервере не мешают друг другу.
    const seed = opts.seed == null ? (Math.random() * 4294967295) >>> 0 : opts.seed;
    const match = {
      seed,
      round: opts.round || 1,
      difficulty: opts.difficulty || 'normal',
      state: STATE.INTRO,
      stateTime: 0,
      time: 0,
      players: [],
      localId: opts.localId || null,
      events: [],          // для UI-рендера/звука: {type, ...}
      log: [],             // история для экрана итогов
      settings: {
        impostors: opts.impostors || 1,
        bots: opts.bots == null ? 7 : opts.bots,
        playerName: opts.playerName || 'Игрок',
      },
      sabotage: { active: null, timer: 0, fixed: {}, pads: [false, false], o2: {}, doors: [] },
      o2Codes: {},
      meeting: null,
      ejection: null,
      result: null,
      roundTimer: ROUND_SECONDS,
      stats: { tasksDone: 0, tasksTotal: 0 },
      nextPlayerId: 1,
      rng: U.makeRng(seed),
      corpseCount: 0,
    };

    setupPlayers(match, opts);
    assignRoles(match);
    assignTasks(match);
    match.stats.tasksTotal = countTasksTotal(match);
    // Стартовый разброс по кораблю.
    for (const p of match.players) {
      const room = match.rng.chance(0.5) ? ship.rooms[0] : match.rng.pick(ship.rooms);
      const pt = ship.randomPointInRoom(room, match.rng, 11);
      p.body.x = pt.x; p.body.y = pt.y;
    }
    if (match.localId) {
      const me = getPlayer(match, match.localId);
      if (me) {
        const pt = ship.randomPointInRoom(ship.rooms[0], match.rng, 11);
        me.body.x = pt.x; me.body.y = pt.y; // локальный игрок всегда в оранжерее
      }
    }
    pushEvent(match, { type: 'matchStart' });
    return match;
  }

  function setupPlayers(match, opts) {
    const usedColors = [];
    const usedNames = [];
    const add = (o) => {
      // Цветов меньше, чем мест в матче: на 10 игроках find() возвращал
      // undefined и создание матча падало. Лишние крутятся по кругу.
      const color = VP.data.COLORS.find((c) => usedColors.indexOf(c.id) === -1)
        || VP.data.COLORS[usedColors.length % VP.data.COLORS.length];
      usedColors.push(color.id);
      const p = createPlayer({ id: 'p' + (match.nextPlayerId++), color, ...o });
      match.players.push(p);
      return p;
    };
    if (opts.localId) {
      add({ id: opts.localId, name: opts.playerName || 'Игрок', local: true, bot: false });
    }
    const names = match.rng.shuffle(VP.data.BOT_NAMES.slice());
    const botCount = Math.min(opts.bots == null ? 7 : opts.bots, MAX_PLAYERS - (opts.localId ? 1 : 0));
    for (let i = 0; i < botCount; i++) {
      let name = names[i % names.length];
      while (usedNames.indexOf(name) !== -1) name += '·';
      usedNames.push(name);
      add({ name, bot: true });
    }
    if (!match.localId && match.players.length === 0) add({ name: 'Тест', bot: true });
  }

  function assignRoles(match) {
    const n = match.players.length;
    let impCount = match.settings.impostors;
    if (n >= 7 && match.settings.impostors === 1) impCount = 1;
    if (n >= 8) impCount = Math.max(1, Math.min(3, Math.round(n / 4)));
    if (match.settings.impostors) impCount = Math.min(match.settings.impostors, Math.max(1, n - 3));
    // Инвариант: в матче всегда есть и экипаж, и саботажник. Без этой строки
    // createMatch({ bots: 1, impostors: 1 }) выдавал роль единственному
    // игроку, и матч начинался с победой импостера по 'wiped' в первом тике.
    if (n >= 2) impCount = Math.max(1, Math.min(impCount, n - 1));
    else impCount = 0;
    const pool = match.rng.shuffle(match.players.slice());
    const impostors = pool.slice(0, impCount);
    for (const p of match.players) {
      p.isImpostor = impostors.indexOf(p) !== -1;
      p.role = p.isImpostor ? VP.data.ROLE.IMPOSTOR : VP.data.ROLE.CREW;
    }
    // Инженер — один на команду, только если экипажа хватает на нормальную
    // игру (иначе роль просто не появляется). Он не импостер по определению.
    const crewPool = pool.filter((p) => !p.isImpostor);
    const wantEngineer = crewPool.length >= 3 && !match.settings.noEngineer;
    if (wantEngineer) {
      const eng = crewPool[0];
      eng.role = VP.data.ROLE.ENGINEER;
      match.engineerIds = [eng.id];
    } else {
      match.engineerIds = [];
    }
    // Сторож — вторая уникальная роль экипажа. Он появляется только когда
    // в команде достаточно людей (инженер + сторож + хотя бы один «простой»
    // член экипажа), иначе роли съедают весь экипаж.
    // Порог выше, чем у инженера: кроме сторожа и инженера в команде должны
    // остаться хотя бы два «простых» члена экипажа, иначе особые роли
    // съедают весь экипаж и играть становится некому.
    const watchPool = crewPool.filter((p) => p.role === VP.data.ROLE.CREW);
    const wantWatch = crewPool.length >= 4 && watchPool.length >= 2 && !match.settings.noWatch;
    if (wantWatch) {
      const w = watchPool[0];
      w.role = VP.data.ROLE.WATCH;
      w.watchCharge = B.watchChargeMax;
      w.watchRoom = B.watchRoom;
      match.watchIds = [w.id];
    } else {
      match.watchIds = [];
    }
    // Саботажник не может быть единственным «боеспособным» — норм, роли уже выданы.
    match.impostorIds = impostors.map((p) => p.id);
  }

  function assignTasks(match) {
    const crew = match.players.filter((p) => !p.isImpostor);
    // Каждому члену экипажа — по 6 уникальных в рамках его набора заданий.
    for (const p of match.players) {
      if (p.isImpostor) {
        p.tasks = []; // фейковые задания добавляем в UI отдельно
        continue;
      }
      const points = match.rng.shuffle(ship.taskPoints.slice()).slice(0, B.taskCount);
      p.tasks = points.map((pt, i) => makeTask(pt, i));
    }
    // Синхронизация: каждое задание есть у одного-двух членов экипажа (командное).
    match.stats.tasksTotal = countTasksTotal(match);
  }

  /**
   * Задания, которые ещё можно выполнить: задания мёртвых и вышедших
   * не должны держать счётчик открытым, иначе победа по заданиям
   * становится недостижимой после первых убийств.
   */
  function countTasksTotal(match) {
    let total = 0;
    for (const p of match.players) {
      if (p.isImpostor || !p.alive) continue;
      total += p.tasks.length;
    }
    return total;
  }

  function countTasksDone(match) {
    let done = 0;
    for (const p of match.players) {
      if (p.isImpostor || !p.alive) continue;
      for (const t of p.tasks) if (t.done) done++;
    }
    return done;
  }

  function getPlayer(match, id) {
    for (const p of match.players) if (p.id === id) return p;
    return null;
  }
  const getLocal = (match) => (match.localId ? getPlayer(match, match.localId) : null);

  function pushEvent(match, ev) {
    match.events.push(ev);
  }

  /* =========================================================
   *  Движение
   * ========================================================= */
  /** Перемещение с защитой от застревания в стенах (скольжение по осям). */
  function tryMove(body, dx, dy, radius, closedDoors) {
    let nx = body.x + dx, ny = body.y + dy;
    if (ship.isFree(nx, ny, radius, closedDoors)) { body.x = nx; body.y = ny; return true; }
    // Проверяем оси по отдельности, но только если смещение по ней ненулевое —
    // иначе «нулевая» ось всегда свободна (тело уже там) и возвращает true без движения.
    if (dx !== 0 && ship.isFree(body.x + dx, body.y, radius, closedDoors)) { body.x += dx; return true; }
    if (dy !== 0 && ship.isFree(body.x, body.y + dy, radius, closedDoors)) { body.y += dy; return true; }
    // Микроскольжение вдоль стен, чтобы не залипать на углах.
    const sx = dx !== 0 ? Math.sign(dx) * 0.5 : 0;
    const sy = dy !== 0 ? Math.sign(dy) * 0.5 : 0;
    if (sx !== 0 && ship.isFree(body.x + sx, body.y, radius, closedDoors)) { body.x += sx; }
    if (sy !== 0 && ship.isFree(body.x, body.y + sy, radius, closedDoors)) { body.y += sy; }
    return false;
  }

  /**
   * Движение призрака: стены держат, а мелкие препятствия (столы, консоли,
   * ящики) — нет. Раздельные оси дают скольжение вдоль стены.
   */
  function moveGhost(body, dx, dy) {
    const R = B.ghostRadius;
    if (ghostFree(body.x + dx, body.y + dy, R)) { body.x += dx; body.y += dy; return true; }
    let moved = false;
    if (dx && ghostFree(body.x + dx, body.y, R)) { body.x += dx; moved = true; }
    if (dy && ghostFree(body.x, body.y + dy, R)) { body.y += dy; moved = true; }
    return moved;
  }

  /**
   * Свободно ли место для призрака. В отличие от isFree, преграды (столы,
   * консоли, ящики) бесплотного не держат: проверяем только «есть ли тут пол»
   * и границы карты. Салон-реактор с отдельным полом остаётся доступным.
   */
  function ghostFree(x, y, r) {
    if (!ship.onFloor(x, y)) return false;
    if (x - r < 0 || y - r < 0 || x + r > ship.data.width || y + r > ship.data.height) return false;
    return true;
  }

  function movePlayer(match, p, input, dt) {
    const body = p.body;
    let mx = U.clamp(input.mx || 0, -1, 1);
    let my = U.clamp(input.my || 0, -1, 1);
    const len = Math.hypot(mx, my);
    if (len > 1) { mx /= len; my /= len; }
    const speed = p.isImpostor ? B.impostorSpeed : B.crewSpeed;
    const playing = match.state === STATE.PLAY && !match.meeting;
    // Живые ходят по коридорам, мёртвые летают призраками: иначе после
    // смерти экран навсегда замирал на трупе и наблюдать за игрой было нельзя.
    const alive = p.alive && !p.venting && playing;
    const ghost = !p.alive && playing && match.ghostFlying !== false;
    if (alive && (mx !== 0 || my !== 0)) {
      const step = speed * dt;
      tryMove(body, mx * step, my * step, B.playerRadius, doorSet(match));
      body.faceX = mx; body.faceY = my;
      body.moving = true;
      body.walkPhase += dt * 9;
    } else if (ghost && (mx !== 0 || my !== 0)) {
      // Призрак не толкается о мебель — только о стены: он же бесплотный.
      const step = B.ghostSpeed * dt;
      moveGhost(body, mx * step, my * step);
      body.faceX = mx; body.faceY = my;
      body.moving = true;
      body.walkPhase += dt * 6;
    } else {
      body.moving = false;
    }
    if (input.faceX != null && (input.faceX || input.faceY)) {
      body.faceX = input.faceX; body.faceY = input.faceY;
    }
  }

  /* =========================================================
   *  Тик
   * ========================================================= */
  function tick(match, dt, inputsByPlayer) {
    dt = Math.min(dt, 0.05);
    match._dt = dt;
    match.time += dt;
    match.stateTime += dt;
    if (match.state !== STATE.END) match.roundTimer -= dt;
    inputsByPlayer = inputsByPlayer || {};

    switch (match.state) {
      case STATE.INTRO: tickIntro(match, dt); break;
      case STATE.PLAY: tickPlay(match, dt, inputsByPlayer); break;
      case STATE.MEETING: tickMeeting(match, dt, inputsByPlayer); break;
      case STATE.EJECT: tickEject(match, dt); break;
      case STATE.END: tickEnd(match, dt); break;
    }

    return match;
  }

  function tickIntro(match, dt) {
    for (const p of match.players) {
      const dx = ship.spawn.x - p.body.x;
      const dy = ship.spawn.y - p.body.y;
      const d = Math.hypot(dx, dy);
      if (d > 4) {
        const step = Math.min(d, 130 * dt);
        tryMove(p.body, (dx / d) * step, (dy / d) * step, B.playerRadius);
        p.body.moving = true;
        p.body.walkPhase += dt * 8;
      } else p.body.moving = false;
    }
    if (match.stateTime > 2.2) {
      setState(match, STATE.PLAY);
      pushEvent(match, { type: 'roundStart' });
    }
  }

  function tickPlay(match, dt, inputsByPlayer) {
    const impsAlive = aliveImpostors(match);
    const crewAlive = aliveCrew(match);

    for (const p of match.players) {
      tickWatch(match, p, dt);
      if (!p.alive) {
        // Мёртвые живых не трогают, но летают призраками и смотрят.
        if (!p.bot && inputsByPlayer[p.id]) movePlayer(match, p, inputsByPlayer[p.id], dt);
        p.body.roomId = (ship.roomAt(p.body.x, p.body.y) || {}).id || null;
        continue;
      }
      if (p.bot) {
        botThink(match, p, dt);
      } else {
        const input = inputsByPlayer[p.id] || {};
        movePlayer(match, p, input, dt);
      }
      p.body.roomId = (ship.roomAt(p.body.x, p.body.y) || {}).id || null;
    }

    // Саботаж: таймер.
    tickSabotage(match, dt);

    // Проверка победы.
    if (match.state !== STATE.PLAY) return;
    if (match.sabotage.active === 'reactor' && match.sabotage.timer <= 0) return endGame(match, 'impostor', 'reactor');
    if (match.sabotage.active === 'o2' && match.sabotage.timer <= 0) return endGame(match, 'impostor', 'o2');
    if (impsAlive === 0) return endGame(match, 'crew', 'kills');
    if (crewAlive === 0) return endGame(match, 'impostor', 'wiped');
    // 1 саботажник против 1 члена экипажа — уже победа саботажника.
    // Старое условие > 3 оставляло такие матчи без победы до таймера.
    if (impsAlive >= crewAlive && crewAlive > 0 && match.players.filter((p) => p.alive).length > 1) {
      return endGame(match, 'impostor', 'majority');
    }
    if (match.roundTimer <= 0) return endGame(match, 'crew', 'time');
    const total = countTasksTotal(match);
    if (total > 0 && countTasksDone(match) >= total) return endGame(match, 'crew', 'tasks');
  }

  function aliveImpostors(match) {
    return match.players.filter((p) => p.alive && p.isImpostor).length;
  }
  function aliveCrew(match) {
    return match.players.filter((p) => p.alive && !p.isImpostor).length;
  }

  function setState(match, state) {
    match.state = state;
    match.stateTime = 0;
    pushEvent(match, { type: 'state', state });
  }

  function endGame(match, winner, reason) {
    if (match.state === STATE.END) return;
    match.result = { winner, reason, at: match.time };
    setState(match, STATE.END);
    pushEvent(match, { type: 'gameOver', winner, reason });
    // Раскрываем всех.
    for (const p of match.players) p.revealedAt = match.time;
  }

  /* =========================================================
   *  Убийства, отчёты, вентиляция
   * ========================================================= */
  function tryKill(match, killer) {
    if (!killer.alive || !killer.isImpostor) return false;
    if (match.state !== STATE.PLAY || match.meeting) return false;
    if (match.time < killer.killReadyAt) return false;
    if (killer.venting) return false;
    let best = null, bestD = Infinity;
    for (const p of match.players) {
      if (p === killer || !p.alive || p.isImpostor) continue;
      const d = Math.hypot(p.body.x - killer.body.x, p.body.y - killer.body.y);
      if (d < B.killDistance && d < bestD) { best = p; bestD = d; }
    }
    if (!best) return false;
    best.alive = false;
    best.body.moving = false;
    best.corpseX = best.body.x;
    best.corpseY = best.body.y;
    best.killedAt = match.time;
    best.killedBy = killer.id;
    best.reported = false;
    match.corpseCount++;
    // Свидетели: живые, кто видел убийство в радиусе обзора по линии взгляда.
    // Раньше экипаж вообще не запоминал убийцу — город голосовал случайно и
    // не изгонял саботажника ни разу за 12 замерных матчей.
    for (const w of match.players) {
      if (!w.alive || w === killer || w.isImpostor) continue;
      const dist = Math.hypot(w.body.x - killer.body.x, w.body.y - killer.body.y);
      if (dist > B.impostorVision) continue;
      if (!ship.hasLineOfSight(w.body.x, w.body.y, killer.body.x, killer.body.y, { step: 18, closedDoors: doorSet(match) })) continue;
      w.ai.witness = { killerId: killer.id, at: match.time, victimId: best.id };
      w.ai.suspectId = killer.id;
      w.ai.suspectAt = match.time;
      pushEvent(match, { type: 'witness', playerId: w.id });
    }
    // С двумя саботажниками кулдаун дольше: иначе пара успевает вырезать
    // почти весь экипаж до первого собрания (замеры: 90% побед импостеров).
    const kcd = B.killCooldown * (aliveImpostors(match) > 1 ? B.killCooldownTwoImpsMul : 1);
    killer.killReadyAt = match.time + kcd;
    killer.stats.kills++;
    pushEvent(match, { type: 'kill', killerId: killer.id, victimId: best.id, x: best.corpseX, y: best.corpseY });
    // Победа по «зачистке» проверяется в tickPlay.
    return true;
  }

  function nearestCorpse(match, p) {
    let best = null, bestD = Infinity;
    for (const q of match.players) {
      // Вышедший из игры — не труп: иначе по нему можно созвать собрание.
      if (q.alive || q.reported || q.disconnected || q.corpseX == null) continue;
      const d = Math.hypot(q.corpseX - p.body.x, q.corpseY - p.body.y);
      if (d < B.reportDistance && d < bestD) { best = q; bestD = d; }
    }
    return best;
  }

  function tryReport(match, p) {
    if (!p.alive || match.state !== STATE.PLAY) return false;
    const c = nearestCorpse(match, p);
    if (!c) return false;
    if (match.time < p.reportReadyAt) return false;
    c.reported = true;
    p.stats.reports++;
    pushEvent(match, { type: 'report', byId: p.id, victimId: c.id });
    startMeeting(match, { kind: 'report', starterId: p.id, victimId: c.id });
    return true;
  }

  function /** Можно ли войти в вентиляцию **/
  canVent(match, p) {
    if (!p.alive || !p.isImpostor || match.state !== STATE.PLAY) return null;
    if (match.time < p.ventCooldownUntil) return null;
    for (const v of ship.vents) {
      if (Math.hypot(v.x - p.body.x, v.y - p.body.y) < 50) return v;
    }
    return null;
  }

  function enterVent(match, p, vent) {
    if (!p.isImpostor || !vent || p.venting) return false;
    p.venting = true;
    p.ventId = vent.id;
    p.ventFrom = { x: p.body.x, y: p.body.y };
    pushEvent(match, { type: 'vent', playerId: p.id, ventId: vent.id, enter: true });
    return true;
  }

  function exitVent(match, p, targetVent) {
    if (!p.venting) return false;
    const v = targetVent || ship.vents.find((x) => x.id === p.ventId);
    if (!v) return false;
    const free = ship.nearestFree(v.x, v.y + 46, B.playerRadius);
    p.body.x = free.x; p.body.y = free.y;
    p.venting = false;
    p.ventId = null;
    p.ventCooldownUntil = match.time + B.ventKillLockTime;
    pushEvent(match, { type: 'vent', playerId: p.id, ventId: v.id, enter: false });
    return true;
  }

  /** Перемещение по вентам (импостер). */
  function ventTravel(match, p, dir) {
    if (!p.venting) return false;
    const list = ship.vents;
    let i = list.findIndex((v) => v.id === p.ventId);
    if (i < 0) return false;
    i = (i + dir + list.length) % list.length;
    p.ventId = list[i].id;
    pushEvent(match, { type: 'ventMove', playerId: p.id, ventId: p.ventId });
    return true;
  }

  /* =========================================================
   *  Саботаж
   * ========================================================= */
  function trySabotage(match, p, kind) {
    if (!p.alive || !p.isImpostor) return false;
    if (match.state !== STATE.PLAY) return false;
    if (match.time < p.sabotageReadyAt) return false;
    if (match.sabotage.active) return false;
    const def = VP.data.SABOTAGES.find((s) => s.id === kind);
    if (!def) return false;
    if (kind === 'doors') return sabotageDoors(match, p, def);
    match.sabotage.active = kind;
    match.sabotage.timer = def.time;
    match.sabotage.fixed = {};
    match.sabotage.pads = [false, false];
    match.o2Codes = {};
    match.sabotage.doors = [];
    if (kind === 'o2') {
      match.o2Codes = { 'o2-a': code(4, match), 'o2-b': code(4, match) };
      match.sabotage.fixed = { 'o2-a': false, 'o2-b': false };
    }
    if (kind === 'lights') match.sabotage.fixed = { lights: false };
    if (kind === 'comms') match.sabotage.fixed = { comms: false };
    p.sabotageReadyAt = match.time + B.sabotageCooldown;
    p.stats.sabotages = (p.stats.sabotages || 0) + 1;
    pushEvent(match, { type: 'sabotage', kind, byId: p.id });
    return true;
  }

  /**
   * Гермодвери запирают до doorsMaxClosed отсеков рядом с саботажником.
   * Дверь не ломает системы: она меняет маршруты и запирает жертву в комнате.
   */
  function sabotageDoors(match, p, def) {
    const candidates = ship.doors
      .map((d) => ({ d, dist: Math.hypot(d.x + d.w / 2 - p.body.x, d.y + d.h / 2 - p.body.y) }))
      .sort((a, b) => a.dist - b.dist)
      .slice(0, B.doorsMaxClosed || 2);
    if (!candidates.length) return false;
    match.sabotage.active = 'doors';
    match.sabotage.timer = def.time;
    match.sabotage.fixed = {};
    match.sabotage.doors = candidates.map((c) => c.d.id);
    p.sabotageReadyAt = match.time + B.sabotageCooldown;
    p.stats.sabotages = (p.stats.sabotages || 0) + 1;
    pushEvent(match, { type: 'sabotage', kind: 'doors', byId: p.id, doors: match.sabotage.doors.slice() });
    return true;
  }

  /** Набор закрытых дверей матча для проверки проходимости. */
  function doorSet(match) {
    if (!match || !match.sabotage || !match.sabotage.doors || !match.sabotage.doors.length) return null;
    const set = {};
    for (const id of match.sabotage.doors) set[id] = true;
    return set;
  }

  /** Открыть все двери, запертые саботажем. */
  function clearDoors(match) {
    if (match.sabotage) match.sabotage.doors = [];
  }

  /**
   * Двери открываются сами по таймеру. Отдельного ремонта нет: их нельзя
   * «починить», можно только переждать или обойти — в этом и смысл.
   */
  function tickDoors(match) {
    if (match.sabotage.active !== 'doors') return;
    if (match.sabotage.timer <= 0) clearSabotage(match);
  }

  function code(n, match) {
    const rng = (match && match.rng) || U.makeRng((Math.random() * 1e9) | 0);
    let s = '';
    for (let i = 0; i < n; i++) s += String(rng.int(0, 9));
    return s;
  }

  function isLightsOut(match) { return match.sabotage.active === 'lights' && !match.sabotage.fixed.lights; }
  function isCommsDown(match) { return match.sabotage.active === 'comms' && !match.sabotage.fixed.comms; }

  function tickSabotage(match, dt) {
    const s = match.sabotage;
    if (!s.active) return;
    s.timer -= dt;
    if (s.active === 'lights' && s.fixed.lights) { clearSabotage(match); return; }
    // Предохранитель: слишком долгий сбой света перезапускает системы.
    if (s.active === 'lights' && s.timer < -25) { clearSabotage(match); return; }
    if (s.active === 'o2') {
      if (s.fixed['o2-a'] && s.fixed['o2-b']) { clearSabotage(match); return; }
    }
    if (s.active === 'comms' && (s.fixed.comms || s.timer <= 0)) { clearSabotage(match); return; }
    if (s.active === 'doors') tickDoors(match);
  }

  function clearSabotage(match) {
    if (!match.sabotage.active) return;
    const kind = match.sabotage.active;
    // Двери нельзя оставить запертыми после завершения саботажа:
    // иначе проход в отсек пропадает до конца матча.
    if (kind === 'doors') clearDoors(match);
    match.sabotage.active = null;
    match.sabotage.timer = 0;
    pushEvent(match, { type: 'sabotageFixed', kind });
  }

  /** Инженер: быстрый ремонт систем. */
  function isEngineer(p) {
    return !!(p && p.role === VP.data.ROLE.ENGINEER && !p.isImpostor);
  }

  /** Сколько секунд нужно держать панель/щиток этому игроку. */
  function repairHoldTime(p) {
    return isEngineer(p) ? B.engineerHoldTime : B.crewHoldTime;
  }

  /** Удержание реакторной панели: p держит панель index. */
  function setReactorPad(match, p, index, holding) {
    if (match.state !== STATE.PLAY || match.sabotage.active !== 'reactor' || !p.alive) return false;
    // Индекс приходит от клиента: без проверки ship.reactorPads[7] даёт
    // undefined и обращение к .x роняет сервер (remote DoS).
    if (!Number.isInteger(index) || index < 0 || index >= ship.reactorPads.length) return false;
    const pad = ship.reactorPads[index];
    const near = Math.hypot(pad.x - p.body.x, pad.y - p.body.y) < 60;
    match.sabotage.pads[index] = !!(holding && near);
    if (match.sabotage.pads[0] && match.sabotage.pads[1]) {
      clearSabotage(match);
    } else if (holding && near && isEngineer(p)) {
      // Инженер в одиночку запускает аварийный контур: держит панель
      // engineerHoldTime — и реактор стабилизирован без напарника.
      p.ai.repairHold = (p.ai.repairHold || 0) + (match._dt || DT);
      if (p.ai.repairHold >= B.engineerHoldTime) {
        p.ai.repairHold = 0;
        pushEvent(match, { type: 'lightsFixed', playerId: p.id, fast: true });
        clearSabotage(match);
      }
    } else {
      p.ai.repairHold = 0;
    }
    return true;
  }

  function enterO2(match, p, pointId) {
    if (!p || !p.alive || match.state !== STATE.PLAY || match.sabotage.active !== 'o2') return false;
    const pt = ship.sabotagePoints.o2.find((q) => q.id === pointId);
    if (!pt) return false;
    if (Math.hypot(pt.x - p.body.x, pt.y - p.body.y) > 64) return false;
    // Мини-игру отдаём клиенту; сервер/детерминизм — по событию solveO2.
    pushEvent(match, { type: 'o2Open', playerId: p.id, pointId, code: match.o2Codes[pointId] });
    return true;
  }

  function solveO2(match, p, pointId, codeState) {
    if (!p || !p.alive || match.state !== STATE.PLAY || match.sabotage.active !== 'o2') return false;
    const pt = ship.sabotagePoints.o2.find((q) => q.id === pointId);
    if (!pt) return false;
    if (Math.hypot(pt.x - p.body.x, pt.y - p.body.y) > 64) return false;
    if (String(codeState) !== String(match.o2Codes[pointId])) return false;
    match.sabotage.fixed[pointId] = true;
    pushEvent(match, { type: 'o2Fixed', playerId: p.id, pointId });
    if (match.sabotage.fixed['o2-a'] && match.sabotage.fixed['o2-b']) clearSabotage(match);
    return true;
  }

  function fixLights(match, p) {
    if (!p || !p.alive || match.state !== STATE.PLAY || match.sabotage.active !== 'lights') return false;
    const pt = ship.sabotagePoints.lights;
    // Инженер чинит свет из любого места: это его профильное умение.
    if (!isEngineer(p) && Math.hypot(pt.x - p.body.x, pt.y - p.body.y) > 70) return false;
    match.sabotage.fixed.lights = true;
    pushEvent(match, { type: 'lightsFixed', playerId: p.id, fast: isEngineer(p) });
    clearSabotage(match);
    return true;
  }

  /**
   * Починка связи. В отличие от света, инженер НЕ чинит её издалека:
   * терминал в навигации — единственная точка, куда обязаны дойти.
   */
  function fixComms(match, p) {
    if (!p || !p.alive || match.state !== STATE.PLAY || match.sabotage.active !== 'comms') return false;
    const pt = ship.sabotagePoints.comms;
    if (Math.hypot(pt.x - p.body.x, pt.y - p.body.y) > 70) return false;
    match.sabotage.fixed.comms = true;
    pushEvent(match, { type: 'commsFixed', playerId: p.id });
    clearSabotage(match);
    return true;
  }

  /* =========================================================
   *  Сторож: камера наблюдения
   * ========================================================= */

  function isWatch(p) {
    return !!(p && p.role === VP.data.ROLE.WATCH && !p.isImpostor);
  }

  /** Может ли игрок смотреть в камеру прямо сейчас. */
  function canWatch(p) {
    if (!isWatch(p) || !p.alive) return false;
    if (p.watching) return true;
    return (p.watchCharge || 0) > 0.5;
  }

  /**
   * Включает/выключает камеру. Пока камера работает, сторож не выполняет
   * задания — в этом и цена роли: удобно смотреть, но работа стоит.
   */
  function setWatching(match, p, on, roomId) {
    if (!isWatch(p) || !p.alive || match.state !== STATE.PLAY) return false;
    if (on) {
      if ((p.watchCharge || 0) <= 0.5) return false;
      p.watching = true;
      const room = roomId && ship.roomById(roomId);
      if (room) p.watchRoom = room.id;
      if (!p.watchRoom) p.watchRoom = B.watchRoom;
      pushEvent(match, { type: 'watchOn', playerId: p.id, room: p.watchRoom });
      return true;
    }
    if (!p.watching) return false;
    p.watching = false;
    pushEvent(match, { type: 'watchOff', playerId: p.id });
    return true;
  }

  /** Заряд камеры: тратится при наблюдении, возвращается в покое. */
  function tickWatch(match, p, dt) {
    if (!isWatch(p)) return;
    const max = B.watchChargeMax;
    if (p.watching) {
      p.watchCharge = Math.max(0, (p.watchCharge || 0) - dt);
      // Батарея села — камера гаснет сама, без «залипшего» наблюдения.
      if (p.watchCharge <= 0) {
        p.watching = false;
        pushEvent(match, { type: 'watchOff', playerId: p.id, empty: true });
      }
    } else {
      p.watchCharge = Math.min(max, (p.watchCharge || 0) + B.watchRegenPerSec * dt);
    }
  }

  /**
   * Что видно в камеру: живые игроки (кроме самого сторожа) в выбранной
   * комнате. Импостеры не выделяются — камера не выдаёт роли.
   */
  function watchTargets(match, p) {
    if (!p || !p.watching || !p.watchRoom) return [];
    const room = ship.roomById(p.watchRoom);
    if (!room) return [];
    const out = [];
    for (const q of match.players) {
      if (q === p || !q.alive) continue;
      if ((ship.roomAt(q.body.x, q.body.y) || {}).id !== room.id) continue;
      out.push({ id: q.id, x: q.body.x, y: q.body.y, impostor: !!q.isImpostor });
    }
    return out;
  }

  /* =========================================================
   *  Собрания и голосование
   * ========================================================= */
  function startMeeting(match, info) {
    if (match.state === STATE.MEETING) return;
    // Все венты закрываются, саботаж сбрасывается при собрании кроме критического.
    for (const p of match.players) {
      if (p.venting) exitVent(match, p);
    }
    // Камера на собрании выключается: сторож не должен «смотреть» сквозь
    // встречу и терять заряд впустую.
    for (const p of match.players) if (p.watching) { p.watching = false; }
    if (match.sabotage.active === 'lights') clearSabotage(match);
    // Очищаем подозрения ботов для честного голоса.
    for (const p of match.players) {
      p.ai.suspectId = null;
      p.ai.sawVent = false;
      p.ai.sawVentRoom = null;
      p.ai.reportTargetId = null;
      p.ai.reportAt = 0;
    }
    
    const votes = {};
    if (info.kind === 'report' && info.victimId) {
      const victim = getPlayer(match, info.victimId);
      if (victim) {
        // Все, кто видел труп, запоминают, кто был рядом.
        for (const p of match.players) {
          if (!p.alive || p === victim) continue;
          let near = null, nearD = 130;
          for (const q of match.players) {
            if (q === p || q === victim || !q.alive) continue;
            const d = Math.hypot(q.body.x - victim.corpseX, q.body.y - victim.corpseY);
            if (d < nearD) { nearD = d; near = q; }
          }
          // Подозрение — только если сосед был реально близко к телу:
          // раньше «ближайший» находился и за стеной в 129 px, и город
          // изгонял случайного мирного.
          if (near && nearD < 70 && p.bot && !p.isImpostor) {
            p.ai.suspectId = near.id;
            p.ai.suspectAt = match.time;
          }
        }
      }
    }
    match.meeting = {
      kind: info.kind || 'emergency',
      starterId: info.starterId || null,
      victimId: info.victimId || null,
      phase: 'discuss',
      timeLeft: B.discussTime,
      votes,
      votedCount: 0,
      discussLeft: B.discussTime,
      chat: [],
    };
    // Автоматические показания ботов.
    generateBotChat(match);
    setState(match, STATE.MEETING);
    pushEvent(match, { type: 'meetingStart', kind: match.meeting.kind, starterId: match.meeting.starterId, victimId: match.meeting.victimId });
  }

  function tickMeeting(match, dt, inputsByPlayer) {
    const m = match.meeting;
    if (!m) return;
    if (m.phase === 'discuss') {
      m.discussLeft -= dt;
      // Боты голосуют, когда время обсуждения вышло.
      if (m.discussLeft <= 0) {
        m.phase = 'vote';
        m.timeLeft = B.meetingTime;
        botVotes(match);
        pushEvent(match, { type: 'votingStart' });
      }
    } else if (m.phase === 'vote') {
      m.timeLeft -= dt;
      // Автовот «пропуск» тем, кто не успел.
      if (m.timeLeft <= 0) resolveVotes(match);
    }
  }

  /**
   * Реплика игрока в чат собрания. В локальной игре сервера нет, поэтому
   * сюда же приходит и текст интерфейса — без этого сообщение уходило только
   * в закадровый лог и не появлялось в окне собрания.
   * Мёртвые говорить не могут, длина ограничена как на сервере.
   */
  function sendMeetingChat(match, playerId, text) {
    const m = match && match.meeting;
    if (!m) return false;
    const p = getPlayer(match, playerId);
    if (!p || !p.alive) return false;
    const clean = String(text == null ? '' : text).trim().slice(0, 140);
    if (!clean) return false;
    m.chat.push({ fromId: p.id, text: clean, name: p.name });
    if (m.chat.length > MEETING_CHAT_LIMIT) m.chat.splice(0, m.chat.length - MEETING_CHAT_LIMIT);
    return true;
  }

  function castVote(match, voterId, targetId) {
    const m = match.meeting;
    if (!m || m.phase !== 'vote') return false;
    const voter = getPlayer(match, voterId);
    if (!voter || !voter.alive) return false;
    if (voter.deadVoted) return false;
    if (targetId) {
      const target = getPlayer(match, targetId);
      if (!target || !target.alive || target.id === voterId) return false;
    }
    m.votes[voterId] = targetId || 'skip';
    voter.deadVoted = true;
    voter.stats.votes = (voter.stats.votes || 0) + 1;
    // Улика для рангов: голос «в саботажника» или «в своего». Считаем здесь,
    // пока роли под рукой, а не после матча по разобранному собранию.
    if (targetId) {
      const target = getPlayer(match, targetId);
      if (target) {
        if (target.isImpostor) voter.stats.rightVotes = (voter.stats.rightVotes || 0) + 1;
        else voter.stats.wrongVotes = (voter.stats.wrongVotes || 0) + 1;
      }
    }
    if (voter.alive) m.votedCount++;
    pushEvent(match, { type: 'vote', voterId, targetId: targetId || 'skip' });
    return true;
  }

  function useEmergency(match, p) {
    if (match.state !== STATE.PLAY) return false;
    if (!p.alive || p.emergencyUses <= 0) return false;
    if (match.time < p.emergencyReadyAt) return false;
    const btn = ship.sabotagePoints.emergency;
    if (Math.hypot(btn.x - p.body.x, btn.y - p.body.y) > 80) return false;
    p.emergencyUses--;
    p.emergencyReadyAt = match.time + B.emergencyCooldown;
    pushEvent(match, { type: 'emergency', playerId: p.id });
    startMeeting(match, { kind: 'emergency', starterId: p.id });
    return true;
  }

  function resolveVotes(match) {
    const m = match.meeting;
    if (!m) return;
    // Кто не успел проголосовать — автоматический пропуск.
    for (const p of match.players) {
      if (!p.alive || Object.prototype.hasOwnProperty.call(m.votes, p.id)) continue;
      m.votes[p.id] = 'skip';
      m.votedCount++;
    }
    const tally = {};
    let skip = 0;
    for (const pid in m.votes) {
      const t = m.votes[pid];
      if (t === 'skip') skip++;
      else tally[t] = (tally[t] || 0) + 1;
    }
    let max = 0, winners = [];
    for (const pid in tally) {
      if (tally[pid] > max) { max = tally[pid]; winners = [pid]; }
      else if (tally[pid] === max) winners.push(pid);
    }
    // Один голос не должен изгонять: минимум два голоса.
    const ejected = (winners.length === 1 && max > skip && max >= 2) ? winners[0] : null;
    m.result = { tally, skip, ejected, max };
    m.phase = 'done';
    pushEvent(match, { type: 'voteResult', ...m.result });
    // Переход в анимацию выброса.
    match.ejection = { playerId: ejected, timer: 4.2, wasImpostor: ejected ? getPlayer(match, ejected).isImpostor : false };
    if (ejected) {
      const p = getPlayer(match, ejected);
      p.alive = false;
      p.ejected = true;
      p.body.moving = false;
      match.log.push({ type: 'eject', name: p.name, isImpostor: p.isImpostor, at: match.time });
    } else {
      match.log.push({ type: 'noEject', at: match.time });
    }
    setState(match, STATE.EJECT);
  }

  function tickEject(match, dt) {
    if (!match.ejection) { afterMeeting(match); return; }
    match.ejection.timer -= dt;
    if (match.ejection.timer <= 0) {
      match.ejection = null;
      afterMeeting(match);
    }
  }

  function afterMeeting(match) {
    match.meeting = null;
    // Проверка конца игры.
    const imps = aliveImpostors(match);
    const crew = aliveCrew(match);
    if (imps === 0) return endGame(match, 'crew', 'ejected');
    if (crew === 0) return endGame(match, 'impostor', 'wiped');
    if (imps >= crew) return endGame(match, 'impostor', 'majority');
    // Возврат к игре, всех ставим на Spawn-точку оранжереи по кругу.
    for (const p of match.players) {
      if (!p.alive) continue;
      const a = (match.players.indexOf(p) / match.players.length) * TAU;
      const pt = ship.nearestFree(ship.spawn.x + Math.cos(a) * 40, ship.spawn.y + Math.sin(a) * 26, B.playerRadius);
      p.body.x = pt.x; p.body.y = pt.y;
      p.killReadyAt = Math.max(p.killReadyAt, match.time + B.killCooldownAfterMeeting);
      p.venting = false;
      p.deadVoted = false;
      p.reportReadyAt = match.time + 1;
    }
    match.sabotage.active = null;
    match.sabotage.timer = 0;
    setState(match, STATE.PLAY);
    match.stateTime = 0; // не считаем время раунда
    pushEvent(match, { type: 'meetingEnd' });
  }

  function tickEnd(match, dt) {
    // Ничего: экран итогов рисует UI.
  }

  /* =========================================================
   *  Действия игрока (единая точка входа)
   * ========================================================= */
  function action(match, playerId, act) {
    const p = getPlayer(match, playerId);
    if (!p) return { ok: false };
    switch (act.type) {
      case 'kill': return { ok: tryKill(match, p) };
      case 'report': return { ok: tryReport(match, p) };
      case 'ventEnter': {
        const v = canVent(match, p);
        return { ok: v ? enterVent(match, p, v) : false };
      }
      case 'ventExit': return { ok: p.venting ? exitVent(match, p) : false };
      case 'ventNext': return { ok: ventTravel(match, p, 1) };
      case 'ventPrev': return { ok: ventTravel(match, p, -1) };
      case 'sabotage': return { ok: trySabotage(match, p, act.kind) };
      case 'fixLights': return { ok: fixLights(match, p) };
      case 'fixComms': return { ok: fixComms(match, p) };
      case 'watch': return { ok: setWatching(match, p, !!act.on, act.room) };
      case 'o2Open': return { ok: enterO2(match, p, act.pointId) };
      case 'o2Solve': return { ok: solveO2(match, p, act.pointId, act.code) };
      case 'reactorPad': return { ok: setReactorPad(match, p, act.index, act.holding) };
      case 'emergency': return { ok: useEmergency(match, p) };
      case 'vote': return { ok: castVote(match, playerId, act.targetId) };
      case 'taskComplete': return { ok: completeTask(match, p, act.uid) };
      case 'taskProgress': return { ok: setTaskProgress(match, p, act.uid, act.progress) };
      default: return { ok: false };
    }
  }

  function completeTask(match, p, uid) {
    if (!p || !p.alive) return false;
    // Сбой связи: терминалы заданий не отвечают. Это и есть цена саботажа —
    // команда обязана сначала восстановить связь в навигации.
    if (isCommsDown(match)) return false;
    // Сторож за камерой не работает руками: иначе роль без цены.
    if (p.watching) return false;
    // Ядро тоже проверяет дистанцию: сервер дублирует это, но локальная
    // игра и будущие клиенты идут напрямую в action().
    if (match.state !== STATE.PLAY) return false;
    const t = (p.tasks || []).find((x) => x.uid === uid);
    if (!t || t.done) return false;
    if (Math.hypot((t.x || 0) - p.body.x, (t.y || 0) - p.body.y) > B.taskDistance * 1.35) return false;
    t.done = true;
    t.progress = 1;
    p.stats.tasksDone++;
    pushEvent(match, { type: 'taskDone', playerId: p.id, uid, room: t.room });
    const total = countTasksTotal(match);
    if (countTasksDone(match) >= total) endGame(match, 'crew', 'tasks');
    return true;
  }

  function setTaskProgress(match, p, uid, progress) {
    if (!p || !p.alive) return false;
    const t = (p.tasks || []).find((x) => x.uid === uid);
    if (!t || t.done) return false;
    // Принимаем только числа: null/NaN/объект ломали прогресс и счётчики UI.
    // Number() здесь нельзя — он превращает null в 0, а '0.5' в 0.5.
    if (typeof progress !== 'number' || !Number.isFinite(progress)) return false;
    const value = progress;
    t.progress = U.clamp(value, 0, 1);
    return true;
  }

  /* =========================================================
   *  Чат и голоса ботов
   * ========================================================= */
  const CHAT_LINES = {
    accuse: ['{b} был рядом с телом, я видел.', 'Меня бесит, что {b} молчит.', '{b}, где ты был?', 'Голосую за {b}, слишком тихо себя ведёт.'],
    agree: ['Согласен с обвинением против {b}.', 'Тоже голосую за {b}.', '{b} — мой голос.'],
    defend: ['Я выполнял задания, проверьте прогресс.', 'Я вообще не заходил туда.', 'Меня подставляют, серьёзно.'],
    skip: ['Недостаточно данных, пропускаю.', 'Давайте пропустим и просто поиграем.', 'Никого не заметил.'],
    witness: ['Видел, как {b} выходил из вентиляции!', '{b} и {c} вместе пошли в сторону {room}.', 'Я своими глазами видел {b} на месте убийства.'],
    saw: ['Я видел убийство: это был {b}.', '{b} стоял прямо над телом.'],
    panic: ['Реактор! Кто-нибудь, бегите туда!', 'Свет вырубило, сидите на месте.'],
  };

  function fill(tpl, vars) {
    return tpl.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : m));
  }

  function generateBotChat(match) {
    const m = match.meeting;
    if (!m) return;
    const alive = match.players.filter((p) => p.alive);
    const starter = m.starterId && getPlayer(match, m.starterId);
    if (starter) {
      m.chat.push({ fromId: starter.id, text: m.kind === 'report'
        ? `Найден труп${m.victimId ? ' (' + getPlayer(match, m.victimId).name + ')' : ''}!` : 'Экстренный сбор!', kind: 'report' });
    }
    const shuffled = match.rng.shuffle(alive.slice()).slice(0, Math.min(alive.length, 3));
    for (const bot of shuffled) {
      if (!bot.bot) continue;
      const others = alive.filter((q) => q !== bot);
      const target = others.length ? match.rng.pick(others) : null;
      const r = match.rng();
      let pool, vars;
      if (target && bot.isImpostor) {
        // Саботажник подставляет «мирного» подозреваемого.
        const scapegoat = match.rng.pick(others.filter((q) => !q.isImpostor).length ? others.filter((q) => !q.isImpostor) : others);
        pool = CHAT_LINES.accuse; vars = { b: scapegoat.name };
      } else if (target && (r < 0.45 || bot.ai.sawVent)) {
        const imp = match.players.find((q) => q.isImpostor && q.alive && q !== bot);
        if (imp && bot.ai.sawVent) { pool = CHAT_LINES.witness; vars = { b: imp.name, c: match.rng.pick(alive).name, room: bot.ai.sawVentRoom || 'трюм' }; }
        else { pool = CHAT_LINES.accuse; vars = { b: target.name }; }
      } else if (r < 0.7) {
        pool = CHAT_LINES.defend; vars = {};
      } else {
        pool = CHAT_LINES.skip; vars = {};
      }
      m.chat.push({ fromId: bot.id, text: fill(match.rng.pick(pool), vars) });
    }
    // Реакция на саботаж до собрания.
    if (match.sabotage.active) {
      const others = alive.filter((p) => p.bot);
      if (others.length) {
        const author = match.rng.pick(others);
        m.chat.push({ fromId: author.id, text: match.rng.pick(CHAT_LINES.panic) });
      }
    }
    m.chat = m.chat.slice(0, MEETING_CHAT_LIMIT);
  }

  function botVotes(match) {
    const m = match.meeting;
    const alive = match.players.filter((p) => p.alive);
    const say = (bot, line, vars) => {
      if (m.chat.length >= MEETING_CHAT_LIMIT) return;
      m.chat.push({ fromId: bot.id, text: fill(match.rng.pick(CHAT_LINES[line]), vars || {}) });
    };
    const victim = m.victimId ? getPlayer(match, m.victimId) : null;
    const votes = {};      // botId -> targetId|null
    const evidence = {};   // targetId -> вес обвинения от экипажа

    // ПРОХОД 1: у кого есть настоящее свидетельство — говорит первым,
    // остальной город опирается уже на эти обвинения.
    for (const bot of alive) {
      if (!bot.bot || bot.isImpostor) continue;
      const seen = bot.ai.witness && match.time - bot.ai.witness.at < 150
        && getPlayer(match, bot.ai.witness.killerId);
      if (seen && seen.alive && seen !== bot && (!victim || bot.ai.witness.victimId === victim.id)
          && match.rng.chance(0.92)) {
        votes[bot.id] = seen.id;
        evidence[seen.id] = (evidence[seen.id] || 0) + 3;
        say(bot, 'saw', { b: seen.name });
        continue;
      }
      const sus = bot.ai.suspectId && match.time - (bot.ai.suspectAt || 0) < 120
        && getPlayer(match, bot.ai.suspectId);
      if (sus && sus.alive && sus !== bot && match.rng.chance(0.6)) {
        votes[bot.id] = sus.id;
        evidence[sus.id] = (evidence[sus.id] || 0) + 1;
        say(bot, 'accuse', { b: sus.name });
      }
    }

    // ПРОХОД 2: остальные — поддерживают сильнейшее обвинение или пропускают.
    const accused = Object.keys(evidence).sort((a, b) => evidence[b] - evidence[a]);
    for (const bot of alive) {
      if (!bot.bot || Object.prototype.hasOwnProperty.call(votes, bot.id)) continue;
      if (bot.isImpostor) {
        // Саботажник валит мирного, но не себя и не слишком явно.
        const crew = alive.filter((q) => !q.isImpostor && q !== bot);
        if (crew.length && match.rng.chance(0.72)) {
          votes[bot.id] = match.rng.pick(crew).id;
        } else votes[bot.id] = null;
        continue;
      }
      const top = accused.find((id) => id !== bot.id);
      if (top && match.rng.chance(0.75)) {
        votes[bot.id] = top;
        say(bot, 'agree', { b: getPlayer(match, top).name });
      } else votes[bot.id] = null;
    }

    for (const botId in votes) castVote(match, botId, votes[botId]);
    if (!alive.some((p) => p.bot && !p.isImpostor && votes[p.id])) {
      // Никто из экипажа не выдвинул версию — кто-то должен хотя бы высказаться.
      const quiet = alive.find((p) => p.bot && !p.isImpostor);
      if (quiet) say(quiet, 'skip', {});
    }
  }

  /* =========================================================
   *  ИИ ботов
   * ========================================================= */
  function botThink(match, p, dt) {
    const ai = p.ai;
    const body = p.body;
    // Убитый/вне игры не думает.
    if (!p.alive) return;

    // Инвариант вентиляции: пока бот в вентиляции, он не ходит и не делает
    // ничего, кроме перемещения между люками. Без этого бот, оказавшийся в
    // вентиляции без режима escape (например, после смены состояния),
    // оставался невидимым, но продолжал ходить по кораблю как обычный игрок.
    if (p.venting && ai.mode !== 'escape' && ai.mode !== 'flee') ai.mode = 'escape';

    // Поиск трупа: увидели в радиусе обзора — идём к нему и отчитываемся.
    // Побег с места убийства важнее: саботажник не должен «находить» свой труп.
    const fleeing = ai.mode === 'flee' || ai.mode === 'escape';
    if (!p.venting && !fleeing && match.state === STATE.PLAY) {
      if (ai.reportTargetId) {
        const c = getPlayer(match, ai.reportTargetId);
        if (!c || c.alive || c.reported) ai.reportTargetId = null;
      }
      if (!ai.reportTargetId && match.time > (ai.corpseScanAt || 0)) {
        ai.corpseScanAt = match.time + 0.45;
        for (const q of match.players) {
          if (q.alive || q.reported || q.corpseX == null) continue;
          // Саботажник, решивший не сдавать труп, больше к нему не возвращается.
          if (p.isImpostor && (ai.ignoredCorpses || []).indexOf(q.id) !== -1) continue;
          const d = Math.hypot(q.corpseX - body.x, q.corpseY - body.y);
          if (d > 320) continue;
          if (!ship.hasLineOfSight(body.x, body.y, q.corpseX, q.corpseY, { step: 18, closedDoors: doorSet(match) })) continue;
          ai.reportTargetId = q.id;
          break;
        }
      }
      if (ai.reportTargetId) {
        const c = getPlayer(match, ai.reportTargetId);
        const d = Math.hypot(c.corpseX - body.x, c.corpseY - body.y);
        if (d < B.reportDistance - 10) {
          // Импостеры «находят» трупы редко — только ради алиби.
          // Решение принимается ОДИН раз при подходе: раньше chance(0.35)
          // вызывался каждый тик и импостер сдавал собственный труп почти
          // всегда (95% собраний в ботовых матчах открывал саботажник).
          if (!p.isImpostor) {
            ai.reportTargetId = null;
            body.moving = false;
            tryReport(match, p);
            return;
          }
          ai.reportTargetId = null;
          if (match.rng.chance(0.55)) {
            body.moving = false;
            tryReport(match, p);
            return;
          }
          ai.ignoredCorpses = (ai.ignoredCorpses || []).concat([c.id]).slice(-8);
        } else {
          moveAlong(match, p, { x: c.corpseX, y: c.corpseY }, 1.05);
          return;
        }
      }
    }

    // Реакция экипажа на саботаж: ближайшие двое бегут чинить.
    if (!p.isImpostor) {
      const sab = match.sabotage.active;
      if (!sab) {
        if (ai.mode === 'fixLights' || ai.mode === 'fixComms' || ai.mode === 'reactor' || ai.mode === 'o2') ai.mode = 'task';
        ai.lightsStarted = 0;
      } else {
        const role = crewSabotageRole(match, p);
        if (sab === 'lights' && role === 'lights') ai.mode = 'fixLights';
        else if (sab === 'comms' && role === 'comms') ai.mode = 'fixComms';
        else if (sab === 'reactor' && (role === 'pad0' || role === 'pad1')) { ai.mode = 'reactor'; ai.pad = role === 'pad1' ? 1 : 0; }
        else if (sab === 'o2' && (role === 'o2-a' || role === 'o2-b')) { ai.mode = 'o2'; ai.o2Point = role; }
        else if (ai.mode === 'fixLights' || ai.mode === 'fixComms' || ai.mode === 'reactor' || ai.mode === 'o2') ai.mode = 'task';
      }
    }

    switch (ai.mode || 'task') {
      case 'reactor': botReactor(match, p, dt); break;
      case 'o2': botO2(match, p, dt); break;
      case 'fixLights': botFixLights(match, p, dt); break;
      case 'fixComms': botFixComms(match, p, dt); break;
      case 'flee': botFlee(match, p, dt); break;
      case 'escape': botEscape(match, p, dt); break;
      case 'meetingGoal': botIdleWalk(match, p, dt); break;
      default: // 'task' / 'idle'
        if (p.isImpostor) botImpostorIdle(match, p, dt);
        else botCrewTask(match, p, dt);
    }

    // Отчёт о трупе для всех (кроме убийцы).
    if (ai.reportAt && match.time >= ai.reportAt) {
      ai.reportAt = 0;
      const c = nearestCorpse(match, p);
      if (c) { tryReport(match, p); return; }
    }

    // Импостер: саботаж по таймингу.
    if (p.isImpostor && !p.bot) return;
    if (p.isImpostor && p.bot) maybeBotSabotage(match, p);
  }

  /** Сдвинуть бота с угла/затора: короткий обход в сторону. */
  function unstick(match, p) {
    const ai = p.ai;
    const body = p.body;
    for (let i = 0; i < 24; i++) {
      const a = match.rng() * TAU;
      const rad = match.rng.range(28, 90);
      const x = body.x + Math.cos(a) * rad, y = body.y + Math.sin(a) * rad;
      if (ship.isFree(x, y, B.playerRadius)) {
        ai.sidestep = { x, y, until: match.time + 0.45 };
        ai.path = null; ai.repathAt = 0;
        return true;
      }
    }
    // Совсем застряли — телепорт в ближайшую свободную точку (крайний случай).
    const free = ship.nearestFree(body.x, body.y, B.playerRadius + 2);
    if (Math.hypot(free.x - body.x, free.y - body.y) > 24) { body.x = free.x; body.y = free.y; }
    ai.path = null; ai.repathAt = 0;
    return false;
  }

  function moveAlong(match, p, target, speedMul) {
    const ai = p.ai;
    const body = p.body;
    if (!target) return false;
    const dx0 = target.x - body.x, dy0 = target.y - body.y;
    const d2 = dx0 * dx0 + dy0 * dy0;
    if (d2 < 64) { body.moving = false; return true; }
    const d = Math.sqrt(d2);
    if (ai.sidestep && match.time < ai.sidestep.until) {
      target = ai.sidestep;
    } else if (ai.sidestep) {
      ai.sidestep = null;
    }
    if (ai.repathAt < match.time || !ai.path || ai.path.length === 0) {
      ai.path = VP.nav.findPath(body.x, body.y, target.x, target.y, 6000) || [];
      ai.pathIndex = 0;
      ai.repathAt = match.time + 1.1 + match.rng() * 0.4;
      // Пути нет вообще — цель недостижима (заперта дверью, вне пола).
      // Считаем попытку, чтобы вызывающий код мог сменить цель.
      ai.noPath = ai.path.length === 0;
    }
    let next = ai.path && ai.path[ai.pathIndex];
    while (next && Math.hypot(next.x - body.x, next.y - body.y) < 10) {
      ai.pathIndex++;
      next = ai.path[ai.pathIndex];
    }
    if (!next) {
      // Прямой ход, если линии хватает.
      if (VP.nav.lineWalkable(body.x, body.y, target.x, target.y)) next = target;
      else {
        // Путь исчерпан, а по прямой не пройти: без сброса pathIndex бот
        // на каждом тике «проскакивал» последнюю точку и дрожал на месте
        // (классический deadlock у стены).
        ai.path = null;
        ai.pathIndex = 0;
        ai.repathAt = 0;
        return false;
      }
    }
    const dx = next.x - body.x, dy = next.y - body.y;
    const len = Math.hypot(dx, dy) || 1;
    const speed = (p.isImpostor ? B.impostorSpeed : B.crewSpeed) * (speedMul || 1);
    const px = body.x, py = body.y;
    const step = (match._dt || DT);
    tryMove(body, (dx / len) * speed * step, (dy / len) * speed * step, B.playerRadius, doorSet(match));
    body.faceX = dx / len; body.faceY = dy / len;
    body.moving = true;
    body.walkPhase += DT * 9;
    // Детектор застревания.
    const moved = Math.hypot(body.x - px, body.y - py);
    const stepDt = (match._dt || DT);
    if (moved < speed * stepDt * 0.25) {
      ai.stuckTime = (ai.stuckTime || 0) + stepDt;
      if (ai.stuckTime > 0.55) { ai.stuckTime = 0; unstick(match, p); }
    } else ai.stuckTime = 0;
    return d < 12;
  }

  /** Курсор-блуждание для импостера без цели. */
  function botIdleWalk(match, p, dt) {
    const ai = p.ai;
    if (!ai.wanderTarget || ai.noPath
      || Math.hypot(ai.wanderTarget.x - p.body.x, ai.wanderTarget.y - p.body.y) < 20) {
      const room = match.rng.pick(ship.rooms);
      ai.wanderTarget = ship.randomPointInRoom(room, match.rng, B.playerRadius);
      ai.noPath = false;
    }
    moveAlong(match, p, ai.wanderTarget, 0.6);
  }

  /* --- Экипаж: задания --- */
  function botCrewTask(match, p, dt) {
    const ai = p.ai;
    // Без связи терминалы заданий молчат: вместо бессмысленного похода к
    // экрану бот патрулирует, пока кто-то чинит навигацию.
    if (isCommsDown(match)) {
      ai.task = null;
      ai.taskDoneAt = 0;
      botIdleWalk(match, p, dt);
      return;
    }
    let task = ai.task;
    const remaining = p.tasks.filter((t) => !t.done);
    if (!task || task.done) {
      if (remaining.length === 0) { botIdleWalk(match, p, dt); return; }
      // Ближайшая задача экономит путь и делает ботов полезнее.
      let best = remaining[0], bestD = Infinity;
      for (const t of remaining) {
        const dx = t.x - p.body.x, dy = t.y - p.body.y;
        const d = dx * dx + dy * dy;
        if (d < bestD) { bestD = d; best = t; }
      }
      task = ai.task = best;
      ai.taskDoneAt = 0;
      ai.repathAt = 0;
      ai.taskSince = match.time;
    }
    // Страховка от «вечного» задания: если бот не дошёл за taskRetryTime
    // (точка за запертой дверью, путь не строится), он помечает задание
    // пропущенным и берёт следующее, а не осциллирует до конца матча.
    if (!ai.taskDoneAt && match.time - (ai.taskSince || match.time) > B.taskRetryTime) {
      ai.skippedTasks = (ai.skippedTasks || []).concat([task.uid]).slice(-16);
      ai.task = null;
      ai.taskSince = match.time;
      ai.repathAt = 0;
      ai.path = null;
      // Нет пути к заданию — тоже повод сменить цель.
      return botCrewTask(match, p, dt);
    }
    const point = { x: task.x, y: task.y };
    const near = Math.hypot(point.x - p.body.x, point.y - p.body.y) < 34;
    if (!near) {
      moveAlong(match, p, point, 1);
      // Иногда отступаем от стены (безопасность).
      return;
    }
    // На точке — «выполняем» задание.
    p.body.moving = false;
    if (!ai.taskDoneAt) {
      ai.taskDoneAt = match.time + VP.minigames.botSolveTime(task.type, match.rng);
    } else if (match.time >= ai.taskDoneAt) {
      completeTask(match, p, task.uid);
      ai.task = null;
      ai.taskDoneAt = 0;
    }
    // Шанс заметить саботажника рядом и запомнить подозрение.
    if (match.rng.chance(0.02)) {
      for (const q of match.players) {
        if (q.alive && q.isImpostor && Math.hypot(q.body.x - p.body.x, q.body.y - p.body.y) < 150) {
          ai.suspectId = q.id;
          ai.suspectAt = match.time;
        }
      }
    }
  }

  /* --- Кто из экипажа что чинит: назначаем ближайших --- */
  function crewSabotageRole(match, p) {
    const key = match.sabotage.active;
    if (match._crewAssign && match._crewAssign.key === key && match._crewAssign.at > match.time - 1) {
      return match._crewAssign.map[p.id] || null;
    }
    const crew = match.players.filter((q) => q.alive && !q.isImpostor && !q.venting);
    const kinds = key === 'reactor' ? ship.reactorPads
      : key === 'o2' ? ship.sabotagePoints.o2
        : key === 'comms' ? [ship.sabotagePoints.comms]
          : [ship.sabotagePoints.lights];
    const roles = key === 'reactor' ? ['pad0', 'pad1']
      : key === 'o2' ? ['o2-a', 'o2-b']
        : key === 'comms' ? ['comms']
          : ['lights'];
    const map = {};
    // Жадное назначение: каждому посту — ближайший ещё не занятый член экипажа.
    const taken = [];
    for (let i = 0; i < kinds.length; i++) {
      let best = null, bestD = Infinity;
      for (const q of crew) {
        if (taken.indexOf(q) !== -1) continue;
        if (key === 'lights' && q.ai.lightsStarted && match.time - q.ai.lightsStarted > 30) continue;
        const d = Math.hypot(kinds[i].x - q.body.x, kinds[i].y - q.body.y);
        if (d < bestD) { bestD = d; best = q; }
      }
      if (best) { taken.push(best); map[best.id] = roles[i]; }
    }
    match._crewAssign = { key, at: match.time, map };
    return map[p.id] || null;
  }

  /* --- Экипаж: реактор --- */
  function botReactor(match, p, dt) {
    const padIndex = p.ai.pad === 1 ? 1 : 0;
    const pad = ship.reactorPads[padIndex];
    const near = Math.hypot(pad.x - p.body.x, pad.y - p.body.y) < 56;
    if (!near) { moveAlong(match, p, pad, 1.15); return; }
    p.body.moving = false;
    setReactorPad(match, p, padIndex, true);
  }

  /* --- Экипаж: кислород --- */
  function botO2(match, p, dt) {
    if (match.sabotage.active !== 'o2') { p.ai.mode = 'task'; return; }
    const pointId = p.ai.o2Point || 'o2-a';
    if (match.sabotage.fixed[pointId]) {
      // Панель уже введена — помогаем на другой, если она свободна.
      const other = pointId === 'o2-a' ? 'o2-b' : 'o2-a';
      if (!match.sabotage.fixed[other]) { p.ai.o2Point = other; return; }
      p.ai.mode = 'task'; return;
    }
    const pt = ship.sabotagePoints.o2.find((q) => q.id === pointId);
    if (Math.hypot(pt.x - p.body.x, pt.y - p.body.y) > 54) { moveAlong(match, p, pt, 1.15); return; }
    p.body.moving = false;
    if (!p.ai.o2Started) p.ai.o2Started = match.time;
    if (match.time - p.ai.o2Started > 4.5) {
      solveO2(match, p, pointId, match.o2Codes[pointId]);
      p.ai.o2Started = 0;
    }
  }

  function botFixLights(match, p, dt) {
    const pt = ship.sabotagePoints.lights;
    if (match.sabotage.active !== 'lights') { p.ai.mode = 'task'; return; }
    if (Math.hypot(pt.x - p.body.x, pt.y - p.body.y) > 55) { moveAlong(match, p, pt, 1.1); return; }
    p.body.moving = false;
    // Бот «щёлкает реле» со временем.
    if (!p.ai.lightsStarted) p.ai.lightsStarted = match.time;
    if (match.time - p.ai.lightsStarted > 3.2) { fixLights(match, p); p.ai.lightsStarted = 0; p.ai.mode = 'task'; }
  }

  /** Бот-экипаж идёт к терминалу связи и чинит её (инженер — тоже только там). */
  function botFixComms(match, p, dt) {
    const pt = ship.sabotagePoints.comms;
    if (match.sabotage.active !== 'comms') { p.ai.mode = 'task'; p.ai.commsStarted = 0; return; }
    if (Math.hypot(pt.x - p.body.x, pt.y - p.body.y) > 55) { moveAlong(match, p, pt, 1.15); return; }
    p.body.moving = false;
    if (!p.ai.commsStarted) p.ai.commsStarted = match.time;
    if (match.time - p.ai.commsStarted > 2.6) { fixComms(match, p); p.ai.commsStarted = 0; p.ai.mode = 'task'; }
  }

  /* --- Импостер: охота --- */
  /**
   * Точка для фейковой задачи: подальше от экипажа, но не через весь корабль.
   * Саботажник стоит у терминала и «работает», чтобы не выглядеть охотником.
   */
  function chooseFakeTask(match, p) {
    let best = null, bestScore = -Infinity;
    for (const t of ship.taskPoints) {
      const d = Math.hypot(t.x - p.body.x, t.y - p.body.y);
      if (d < 100 || d > 650) continue;
      let crewNear = 0;
      for (const q of match.players) {
        if (!q.alive || q.isImpostor) continue;
        if (Math.hypot(q.body.x - t.x, q.body.y - t.y) < 190) crewNear++;
      }
      const score = d * 0.4 - crewNear * 240;
      if (score > bestScore) { bestScore = score; best = t; }
    }
    return best;
  }

  function botImpostorIdle(match, p, dt) {
    const ai = p.ai;
    // Фейковая задача уже выбрана: идём к ней и стоим, пока не истечёт таймер.
    if (ai.fakeTask) {
      const point = ai.fakeTask;
      if (match.time >= (ai.fakeUntil || 0)) {
        ai.fakeTask = null;
        ai.fakeUntil = 0;
        ai.mode = 'idle';
        return;
      }
      const d = Math.hypot(point.x - p.body.x, point.y - p.body.y);
      if (d > 12) moveAlong(match, p, point, 0.85);
      else p.body.moving = false;
      return;
    }
    // Выбираем жертву раз в пару секунд.
    if (match.time > ai.nextThink) {
      ai.nextThink = match.time + 1.6;
      const candidates = match.players.filter((q) => q.alive && !q.isImpostor);
      if (!candidates.length) return;
      let best = null, bestScore = Infinity;
      for (const c of candidates) {
        const ddx = c.body.x - p.body.x, ddy = c.body.y - p.body.y;
        const d = Math.sqrt(ddx * ddx + ddy * ddy);
        // приоритет — одиночки (нет союзников рядом)
        // Одиночку видно только по линии взгляда — как в реальной игре.
        const allies = match.players.filter((q) => {
          if (!q.alive || q.isImpostor || q === c) return false;
          if (Math.hypot(q.body.x - c.body.x, q.body.y - c.body.y) >= 170) return false;
          return ship.hasLineOfSight(q.body.x, q.body.y, c.body.x, c.body.y, { step: 18, closedDoors: doorSet(match) });
        }).length;
        const score = d * 0.6 + allies * 420 + (c.ai.mode === 'task' ? 0 : 200);
        if (score < bestScore) { bestScore = score; best = c; }
      }
      ai.killTarget = best ? best.id : null;
      // Саботаж в стратегически удобный момент.
    }
    const target = ai.killTarget && getPlayer(match, ai.killTarget);
    if (!target || !target.alive) {
      // Нет жертвы — иногда маскируемся под выполнение задания.
      if (match.time > (ai.nextFakeAt || 0)) {
        ai.nextFakeAt = match.time + match.rng.range(7, 15);
        if (match.rng.chance(0.7)) {
          const fake = chooseFakeTask(match, p);
          if (fake) {
            ai.fakeTask = { x: fake.x, y: fake.y };
            ai.fakeUntil = match.time + match.rng.range(5, 9);
            ai.killTarget = null;
            return;
          }
        }
      }
      botIdleWalk(match, p, dt);
      return;
    }
    const d = Math.hypot(target.body.x - p.body.x, target.body.y - p.body.y);
    // Слишком людно — ждём или уходим в вентиляцию.
    // Свидетель — только тот, кто реально видит убийство: раньше в расчёт
    // шли все в радиусе 190 px, включая стоящих за стеной, и саботажник
    // почти никогда не решался напасть.
    const witnesses = match.players.filter((q) => {
      if (!q.alive || q.isImpostor || q === target) return false;
      if (Math.hypot(q.body.x - p.body.x, q.body.y - p.body.y) >= 190) return false;
      return ship.hasLineOfSight(q.body.x, q.body.y, p.body.x, p.body.y, { step: 18, closedDoors: doorSet(match) });
    });
    if (witnesses.length > 0 && d > B.killDistance) {
      const v = nearestVent(match, p);
      // Было `match.time > p.venting`: сравнение числа с булевым флагом,
      // условие выполнялось всегда. Нужен кулдаун вентиляции.
      if (v && !p.venting && match.time >= p.ventCooldownUntil && match.rng.chance(0.15)) {
        enterVent(match, p, v);
        p.ai.mode = 'escape';
        return;
      }
    }
    if (d > B.killDistance * 0.8) { moveAlong(match, p, target.body, 1); return; }
    if (witnesses.length > 0) { botIdleWalk(match, p, dt); return; }
    if (match.time >= p.killReadyAt) {
      const killed = tryKill(match, p);
      if (killed) {
        // Убегаем.
        p.ai.mode = 'flee';
        p.ai.fleeUntil = match.time + 2.6;
        p.ai.fleeFrom = { x: p.body.x, y: p.body.y };
        return;
      }
      // Кулдаун — ведём себя мирно.
      ai.killTarget = null;
    }
    // Иногда «прикидываемся» у задания.
    botIdleWalk(match, p, dt);
  }

  function nearestVent(match, p) {
    let best = null, bestD = 999;
    for (const v of ship.vents) {
      const d = Math.hypot(v.x - p.body.x, v.y - p.body.y);
      if (d < 150 && d < bestD) { best = v; bestD = d; }
    }
    return best;
  }

  function botFlee(match, p, dt) {
    if (match.time > p.ai.fleeUntil) { p.ai.mode = 'idle'; p.ai.killTarget = null; return; }
    if (p.venting) { ventTravel(match, p, 1); return; }
    const v = nearestVent(match, p);
    if (v && Math.hypot(v.x - p.body.x, v.y - p.body.y) < 40) {
      enterVent(match, p, v);
      p.ai.mode = 'escape';
      p.ai.escapeAt = match.time + 0.9;
      return;
    }
    if (!p.ai.fleeTarget || Math.hypot(p.ai.fleeTarget.x - p.body.x, p.ai.fleeTarget.y - p.body.y) < 20) {
      const room = match.rng.pick(ship.rooms);
      p.ai.fleeTarget = ship.randomPointInRoom(room, match.rng, B.playerRadius);
    }
    moveAlong(match, p, p.ai.fleeTarget, 1.05);
  }

  function botEscape(match, p, dt) {
    if (!p.venting) { p.ai.mode = 'idle'; return; }
    if (match.time > (p.ai.escapeAt || 0)) {
      exitVent(match, p);
      p.ai.mode = 'idle';
      p.ai.killTarget = null;
    }
  }

  function maybeBotSabotage(match, p) {
    if (match.sabotage.active) return;
    if (match.time < p.sabotageReadyAt) return;
    if (match.time < p.ai.sabotageAt) return;
    // Умный тайминг: саботируем, если есть чем заняться экипажу.
    const alive = match.players.filter((q) => q.alive).length;
    if (alive <= 3) return;
    if (match.rng.chance(0.55)) {
      const kinds = ['lights', 'reactor', 'o2'];
      const kind = match.rng.weighted(kinds, (k) => (k === 'lights' ? 3 : k === 'reactor' ? 2 : 1));
      trySabotage(match, p, kind);
      p.ai.sabotageAt = match.time + 24 + match.rng() * 26;
    } else {
      p.ai.sabotageAt = match.time + 8;
    }
  }

  /* =========================================================
   *  Управление хостом (онлайн): начать/завершить раунд
   * ========================================================= */
  /** Дать/убрать управление игроком от человека (в локальной игре — сам себе). */
  function setHost(match, playerId, isHost) {
    const p = getPlayer(match, playerId);
    if (!p) return;
    p.isHost = !!isHost;
    p.bot = !isHost;
  }

  /** Старт раунда: снять заставку. */
  function beginRound(match) {
    if (match.sabotage) match.sabotage.doors = [];
    if (match.state !== STATE.INTRO) return false;
    setState(match, STATE.PLAY);
    pushEvent(match, { type: 'roundStart' });
    return true;
  }

  function serializeFor(match, viewerId) {
    return VP.serialize.buildSnapshot(match, viewerId);
  }

  function eventsSplice(match, limit) {
    const n = limit == null ? match.events.length : limit;
    return match.events.splice(0, n);
  }

  /* =========================================================
   *  Экспорт
   * ========================================================= */
  VP.match = {
    createMatch, tick, action, getPlayer, getLocal,
    STATE, DT, TICK_RATE, ROUND_SECONDS, MAX_PLAYERS,
    aliveCrew, aliveImpostors, countTasksTotal, countTasksDone,
    tryKill, tryReport, isLightsOut, isCommsDown, nearestCorpse, canVent, tryMove,
    castVote, useEmergency, startMeeting, resolveVotes, sendMeetingChat,
    setReactorPad, fixLights, fixComms, solveO2, enterO2, isEngineer, repairHoldTime,
    isWatch, canWatch, setWatching, watchTargets, doorSet,
    SABOTAGES: VP.data.SABOTAGES,
    setHost, beginRound, serializeFor, eventsSplice, pushEvent, setState, endGame,
    _test: { chooseFakeTask },
  };
})(typeof window !== 'undefined' ? window : globalThis);
