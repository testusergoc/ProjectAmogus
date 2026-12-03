/* ============================================================
 *  VOID PROTOCOL — replay.js
 *  Запись и воспроизведение матча.
 *
 *  Ядро детерминировано: одинаковый seed и одинаковый ввод дают
 *  одинаковый матч. Поэтому реплей — это кадры состояния, а не
 *  повторная симуляция: так запись нельзя «разойтись» с матчем,
 *  и её можно сохранить в localStorage без риска исполнить чужой код.
 *
 *  Здесь нет DOM, сети и таймеров — только данные. Формат:
 *    { v, seed, hz, players:[...], frames:[...], result }
 *  Кадр: { t, s, x, y, al, task, sab }
 *    x/y    — координаты по игрокам в порядке header.players (целые)
 *    al     — битовая маска живых (бит i = i-й игрок)
 *    task   — [выполнено, всего]
 *    sab    — [активный саботаж или null, остаток секунд]
 * ============================================================ */
(function (root) {
  'use strict';
  const VP = (root.VP = root.VP || {});

  const VERSION = 1;
  const HZ = 10;                 // кадров в секунду записи
  const STEP = 1 / HZ;
  /** Потолок кадра в памяти: ~40 минут при 10 Гц. Дальше пишем реже, а не падаем. */
  const MAX_FRAMES = 24000;

  function num(v) { return Number.isFinite(Number(v)) ? Number(v) : 0; }

  /** Заголовок: кто в матче. Роли храним для финального раскрытия. */
  function createRecorder(match, opts) {
    opts = opts || {};
    const players = (match && match.players ? match.players : []).map((p) => ({
      id: p.id,
      name: p.name,
      colorId: p.colorId,
      hex: p.hex || '#889',
      hexDark: p.hexDark || '#445',
      hexLight: p.hexLight || '#ccd',
      bot: !!p.bot,
      isImpostor: !!p.isImpostor,
      role: p.role || 'crew',
      hat: p.hat == null ? 0 : p.hat,
    }));
    return {
      v: VERSION,
      seed: match ? match.seed : 0,
      hz: opts.hz || HZ,
      players,
      frames: [],
      result: null,
      // Сколько тиков приходится на кадр: при переполнении режем частоту.
      skip: 1,
    };
  }

  function aliveMask(match) {
    let mask = 0;
    (match.players || []).forEach((p, i) => { if (p.alive) mask |= (1 << i); });
    return mask;
  }

  function makeFrame(match) {
    const x = [], y = [];
    for (const p of match.players) {
      x.push(Math.round(p.body.x));
      y.push(Math.round(p.body.y));
    }
    const sab = match.sabotage || {};
    return {
      t: Math.round(match.time * 1000) / 1000,
      s: match.state,
      x,
      y,
      al: aliveMask(match),
      task: [VP.match.countTasksDone(match), VP.match.countTasksTotal(match)],
      sab: [sab.active || null, Math.max(0, Math.round((sab.timer || 0) * 10) / 10)],
    };
  }

  /**
   * Записывает кадр, если с прошлого прошёл шаг. Вызывается после каждого
   * тика — частота записи решается здесь, а не вызывающим кодом.
   */
  function record(recorder, match, now) {
    if (!recorder || !match) return false;
    const step = STEP * (recorder.skip || 1);
    const last = recorder.frames.length ? recorder.frames[recorder.frames.length - 1] : null;
    const t = now == null ? match.time : now;
    if (last && t - last.t < step - 1e-6) return false;
    if (recorder.frames.length >= MAX_FRAMES) {
      // Матч длиннее буфера: удваиваем шаг и оставляем каждый второй кадр.
      recorder.skip = Math.min(64, (recorder.skip || 1) * 2);
      recorder.frames = recorder.frames.filter((f, i) => i % 2 === 0);
    }
    recorder.frames.push(makeFrame(match));
    return true;
  }

  /** Финальный кадр и итог матча. */
  function finish(recorder, match) {
    if (!recorder || !match) return recorder;
    const last = recorder.frames.length ? recorder.frames[recorder.frames.length - 1] : null;
    if (!last || Math.abs(last.t - match.time) > 1e-6) recorder.frames.push(makeFrame(match));
    if (match.result) {
      recorder.result = { winner: match.result.winner, reason: match.result.reason };
    }
    return recorder;
  }

  function duration(rec) {
    if (!rec || !rec.frames || !rec.frames.length) return 0;
    return rec.frames[rec.frames.length - 1].t - rec.frames[0].t;
  }

  /** Индекс кадра, ближайшего к моменту t (бинарный поиск). */
  function indexAt(frames, t) {
    if (!frames.length) return -1;
    if (t <= frames[0].t) return 0;
    const n = frames.length;
    if (t >= frames[n - 1].t) return n - 1;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (frames[mid].t <= t) lo = mid; else hi = mid;
    }
    return lo;
  }

  /**
   * «Вид» для рендера в момент t. Позиции интерполируются между кадрами,
   * роли чужих скрыты — реплей не должен превращаться в читерский радар.
   */
  function viewAt(rec, t, opts) {
    opts = opts || {};
    const frames = (rec && rec.frames) || [];
    const players = (rec && rec.players) || [];
    const view = {
      state: 'play',
      roundTimer: 0,
      tasksDone: 0,
      tasksTotal: 0,
      tasks: [],
      showTasks: false,
      sabotage: { active: null, timer: 0, fixed: {}, doors: [] },
      lightsOut: false,
      commsDown: false,
      players: [],
      me: null,
      youId: null,
      youAreImpostor: false,
      role: 'crew',
      watching: false,
      watchTargets: [],
      canSeeAll: true,
      replay: true,
    };
    if (!frames.length) return view;

    const i = indexAt(frames, num(t));
    const a = frames[i];
    const b = frames[Math.min(frames.length - 1, i + 1)];
    const span = b.t - a.t;
    const k = span > 0 ? Math.max(0, Math.min(1, (num(t) - a.t) / span)) : 0;
    // Роли по умолчанию раскрываются только после конца матча: иначе реплей
    // превращается в радар. Вызывающий может переопределить это явно —
    // на этом построена кнопка «РОЛИ» в проигрывателе.
    const reveal = opts.reveal === undefined ? !!rec.result : !!opts.reveal;

    view.state = a.s;
    view.tasksDone = a.task ? a.task[0] : 0;
    view.tasksTotal = a.task ? a.task[1] : 0;
    view.sabotage.active = a.sab && a.sab[0] ? a.sab[0] : null;
    view.sabotage.timer = a.sab ? a.sab[1] : 0;
    view.lightsOut = view.sabotage.active === 'lights';
    view.commsDown = view.sabotage.active === 'comms';

    for (let n = 0; n < players.length; n++) {
      const meta = players[n];
      const x0 = a.x[n] == null ? 0 : a.x[n];
      const y0 = a.y[n] == null ? 0 : a.y[n];
      const x1 = b.x[n] == null ? x0 : b.x[n];
      const y1 = b.y[n] == null ? y0 : b.y[n];
      const moved = Math.hypot(x1 - x0, y1 - y0) > 0.5;
      const role = meta.isImpostor
        ? (reveal ? 'impostor' : 'unknown')
        : (meta.role === 'engineer' ? 'engineer' : (reveal ? 'crew' : 'unknown'));
      view.players.push({
        id: meta.id,
        name: meta.name,
        colorId: meta.colorId,
        hex: meta.hex,
        x: x0 + (x1 - x0) * k,
        y: y0 + (y1 - y0) * k,
        faceX: 0,
        faceY: 1,
        walkPhase: moved ? (num(t) * 8) % (Math.PI * 2) : 0,
        moving: moved,
        alive: !!(a.al & (1 << n)),
        role,
        hat: meta.hat || 0,
        venting: false,
        corpseX: null,
        corpseY: null,
      });
    }
    // Камера реплея: центр карты, если не попросили за кем-то следить.
    const focus = opts.focusId ? view.players.find((p) => p.id === opts.focusId) : null;
    view.camera = focus ? { x: focus.x, y: focus.y } : null;
    return view;
  }

  /** Валидация: реплей из localStorage или сети — недоверенные данные. */
  function sanitizeReplay(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (raw.v !== VERSION) return null;
    const players = Array.isArray(raw.players) ? raw.players.slice(0, 16).map((p) => ({
      id: String(p && p.id || 'p'),
      name: String(p && p.name || 'Игрок').slice(0, 20),
      colorId: String(p && p.colorId || 'red'),
      hex: /^#[0-9a-f]{3,8}$/i.test(String(p && p.hex)) ? p.hex : '#889',
      hexDark: /^#[0-9a-f]{3,8}$/i.test(String(p && p.hexDark)) ? p.hexDark : '#445',
      hexLight: /^#[0-9a-f]{3,8}$/i.test(String(p && p.hexLight)) ? p.hexLight : '#ccd',
      bot: !!(p && p.bot),
      isImpostor: !!(p && p.isImpostor),
      role: p && p.role === 'engineer' ? 'engineer' : 'crew',
      hat: Math.max(0, Math.min(3, Math.floor(num(p && p.hat)))),
    })) : [];
    if (!players.length) return null;
    const frames = [];
    for (const f of (Array.isArray(raw.frames) ? raw.frames : [])) {
      if (!f || !Array.isArray(f.x) || !Array.isArray(f.y)) continue;
      const x = f.x.slice(0, players.length).map((v) => Math.round(num(v)));
      const y = f.y.slice(0, players.length).map((v) => Math.round(num(v)));
      while (x.length < players.length) x.push(0);
      while (y.length < players.length) y.push(0);
      const task = Array.isArray(f.task) ? [Math.max(0, Math.floor(num(f.task[0]))), Math.max(0, Math.floor(num(f.task[1])))] : [0, 0];
      const sab = Array.isArray(f.sab) ? [typeof f.sab[0] === 'string' ? f.sab[0] : null, Math.max(0, num(f.sab[1]))] : [null, 0];
      frames.push({
        t: Math.max(0, num(f.t)),
        s: typeof f.s === 'string' ? f.s : 'play',
        x, y,
        al: Math.max(0, Math.floor(num(f.al))),
        task, sab,
      });
      if (frames.length >= MAX_FRAMES) break;
    }
    if (!frames.length) return null;
    frames.sort((p, q) => p.t - q.t);
    const result = raw.result && typeof raw.result === 'object'
      ? { winner: String(raw.result.winner || ''), reason: String(raw.result.reason || '') }
      : null;
    return { v: VERSION, seed: num(raw.seed), hz: HZ, players, frames, result, skip: 1 };
  }

  /** Оценка размера сериализованного реплея в килобайтах (для лимита localStorage). */
  function sizeKb(rec) {
    try { return Math.round(JSON.stringify(rec).length / 1024); } catch (e) { return 0; }
  }

  /** Короткое описание для экрана итогов: «2:14 · 7 игроков». */
  function describe(rec) {
    if (!rec) return '';
    const dur = Math.max(0, Math.round(duration(rec)));
    const m = Math.floor(dur / 60);
    const s = dur % 60;
    return m + ':' + (s < 10 ? '0' : '') + s + ' · ' + (rec.players || []).length + ' игроков';
  }

  VP.replay = {
    VERSION, HZ, STEP, MAX_FRAMES,
    createRecorder, record, finish, duration, indexAt, viewAt,
    sanitizeReplay, sizeKb, describe,
  };
})(typeof window !== 'undefined' ? window : globalThis);
