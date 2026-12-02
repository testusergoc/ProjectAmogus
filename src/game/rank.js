/* ============================================================
 *  VOID PROTOCOL — rank.js
 *  Ранги и прогрессия: очки за матч, уровень, косметика.
 *
 *  Модуль намеренно «чистый»: никакого DOM, localStorage и сети.
 *  Ему на вход дают профиль и итог матча, на выход — новый профиль.
 *  Так одна и та же логика работает в браузере, на сервере и в тестах,
 *  а мусорные данные из localStorage не могут сломать игру.
 * ============================================================ */
(function (root) {
  'use strict';
  const VP = (root.VP = root.VP || {});

  /* Награды за действия. Значения подобраны так, чтобы один хороший
   * матч экипажем (~6 заданий + правильный голос + победа) давал
   * примерно уровень 2, а импостерская победа не была выгоднее. */
  const POINTS = {
    task: 8,          // закрытое задание
    taskTeam: 25,     // бонус, если команда добила все задания
    vote: 5,          // отданный голос (не пропуск)
    voteRight: 15,    // голос против саботажника
    voteWrong: -5,    // голос против своего — наказываем мягко
    report: 10,       // найденный труп
    win: 40,          // победа
    lose: 10,         // поражение: играть всё равно выгодно
    survive: 15,      // дожил до конца живым
    kill: 12,         // убийство саботажника
    sabotage: 4,      // удачный саботаж
  };

  /** Уровень по очкам: каждый следующий уровень дороже на STEP. */
  const LEVEL = { base: 120, step: 80 };
  const MAX_LEVEL = 60;

  /** Сколько очков нужно, чтобы перейти с уровня на следующий. */
  function xpForLevel(level) {
    const l = Math.max(1, Math.floor(level));
    return LEVEL.base + (l - 1) * LEVEL.step;
  }

  /** Всего очков, нужное для входа на уровень (1 → 0). */
  function xpToReach(level) {
    const l = Math.max(1, Math.floor(level));
    let sum = 0;
    for (let i = 1; i < l; i++) sum += xpForLevel(i);
    return sum;
  }

  /** Уровень по накопленным очкам. */
  function levelForXp(xp) {
    let left = Math.max(0, Math.floor(Number(xp) || 0));
    let level = 1;
    while (level < MAX_LEVEL && left >= xpForLevel(level)) {
      left -= xpForLevel(level);
      level++;
    }
    return level;
  }

  /** Прогресс внутри текущего уровня: { level, into, need, pct }. */
  /** Название ранга по уровню (тексты лежат в data.js). */
  function rankName(level) {
    const f = VP.data && VP.data.rankName;
    return typeof f === 'function' ? f(level) : 'УРОВЕНЬ ' + level;
  }

  function levelProgress(xp) {
    const total = Math.max(0, Math.floor(Number(xp) || 0));
    const level = levelForXp(total);
    const into = total - xpToReach(level);
    const need = level >= MAX_LEVEL ? 0 : xpForLevel(level);
    const pct = need > 0 ? Math.min(1, into / need) : 1;
    return { level, into, need, pct };
  }

  /* Косметика. Каждый скин открывается на определённом уровне;
   * id совпадает с индексом «шапки» в рендере (0..3), чтобы клиенту
   * не нужна отдельная таблица. */
  const SKINS = [
    { id: 'plain', name: 'Без шапки', level: 1, hat: 0, icon: '▪' },
    { id: 'antenna', name: 'Антенна', level: 2, hat: 1, icon: '📡' },
    { id: 'cap', name: 'Фуражка', level: 5, hat: 2, icon: '🎩' },
    { id: 'crest', name: 'Гребень', level: 9, hat: 3, icon: '▲' },
  ];

  function skinsForLevel(level) {
    const l = Math.max(1, Math.floor(Number(level) || 1));
    return SKINS.filter((s) => s.level <= l);
  }

  function findSkin(id) {
    return SKINS.find((s) => s.id === id) || null;
  }

  /** Профиль по умолчанию: имя, цвет, скин, очки, история. */
  function defaultProfile() {
    return {
      v: 1,
      name: 'Игрок',
      colorId: null,
      xp: 0,
      games: 0,
      wins: 0,
      skin: 'plain',
      lastGain: 0,
    };
  }

  function num(v, fallback) {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
  }

  /**
   * Приводит что угодно к валидному профилю. Вызывается на любые данные
   * из localStorage/сети: NaN, отрицательные очки, чужой скин и массив
   * вместо объекта не должны ломать игру.
   */
  function sanitizeProfile(raw) {
    const out = defaultProfile();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    if (typeof raw.name === 'string' && raw.name.trim()) out.name = raw.name.trim().slice(0, 14);
    if (typeof raw.colorId === 'string' && raw.colorId) out.colorId = raw.colorId;
    out.xp = num(raw.xp, 0);
    out.games = num(raw.games, 0);
    out.wins = num(raw.wins, 0);
    out.lastGain = num(raw.lastGain, 0);
    const level = levelForXp(out.xp);
    const allowed = skinsForLevel(level);
    const skin = findSkin(raw.skin);
    out.skin = skin && allowed.indexOf(skin) !== -1 ? skin.id : allowed[0].id;
    return out;
  }

  /**
   * Очки за матч. Без DOM и без сети: только цифры и факты.
   * stats — итог игрока: { tasks, votes, rightVotes, wrongVotes,
   * reports, kills, sabotages, won, survived, teamTasks }.
   */
  function scoreMatch(stats) {
    const s = stats && typeof stats === 'object' ? stats : {};
    const n = (k) => Math.max(0, Math.floor(Number(s[k]) || 0));
    const parts = [];
    const add = (label, key, count) => {
      const pts = POINTS[key] * count;
      if (pts) parts.push({ key, label, count, points: pts });
      return pts;
    };
    let total = 0;
    total += add('Задания', 'task', n('tasks'));
    total += add('Голоса', 'vote', n('votes'));
    total += add('Верные голоса', 'voteRight', n('rightVotes'));
    total += add('Неверные голоса', 'voteWrong', n('wrongVotes'));
    total += add('Отчёты', 'report', n('reports'));
    total += add('Убийства', 'kill', n('kills'));
    total += add('Саботаж', 'sabotage', n('sabotages'));
    total += add('Выжил', 'survive', n('survived'));
    total += add('Победа', 'win', n('won'));
    // Поражение даём только тем, кто не выиграл: иначе двойная награда.
    total += add('Участие', 'lose', s.won ? 0 : 1);
    total += add('Командные задания', 'taskTeam', n('teamTasks') ? 1 : 0);
    // Отрицательные поправки могут увести сумму ниже нуля — обрезаем.
    if (total < 0) total = 0;
    return { total, parts };
  }

  /** Суммирует очки по всему матчу: [{id, stats}]. */
  function scoreAll(entries) {
    const out = {};
    for (const e of entries || []) {
      const r = scoreMatch(e.stats);
      out[e.id] = r;
    }
    return out;
  }

  /**
   * Применяет итог матча к профилю. Возвращает новый объект —
   * профиль-аргумент не мутируется (удобно для тестов и отката).
   */
  function applyMatch(profile, stats) {
    const base = sanitizeProfile(profile);
    const score = scoreMatch(stats);
    const xp = base.xp + score.total;
    const level = levelForXp(xp);
    const allowed = skinsForLevel(level);
    const kept = allowed.find((s) => s.id === base.skin);
    const next = Object.assign({}, base, {
      xp,
      games: base.games + 1,
      wins: base.wins + (stats && stats.won ? 1 : 0),
      // Скин, открытый на новом уровне, сам не надевается —
      // игрок выбирает его в профиле.
      skin: kept ? base.skin : allowed[0].id,
      lastGain: score.total,
    });
    return { profile: next, score, levelBefore: levelForXp(base.xp), levelAfter: level };
  }

  /**
   * Итог игрока из матча ядра. Отдельная функция, чтобы UI и сервер
   * считали одинаково и не дублировали разбор голосов.
   */
  function statsFromMatch(match, playerId) {
    const p = match && (match.players || []).find((x) => x.id === playerId);
    if (!p) return null;
    const st = p.stats || {};
    const won = !!(match.result && (
      (p.isImpostor && match.result.winner === 'impostor') ||
      (!p.isImpostor && match.result.winner === 'crew')));
    // Голоса считаются в ядре в момент голосования (castVote): после конца
    // матча собрание уже разобрано, а роли игроков переписаны.
    return {
      tasks: st.tasksDone || 0,
      votes: st.votes || 0,
      rightVotes: st.rightVotes || 0,
      wrongVotes: st.wrongVotes || 0,
      reports: st.reports || 0,
      kills: p.isImpostor ? (st.kills || 0) : 0,
      sabotages: st.sabotages || 0,
      won: won ? 1 : 0,
      survived: p.alive ? 1 : 0,
      teamTasks: match.result && match.result.winner === 'crew' && match.result.reason === 'tasks' ? 1 : 0,
    };
  }

  VP.rank = {
    POINTS, LEVEL, MAX_LEVEL, SKINS,
    xpForLevel, xpToReach, levelForXp, levelProgress, rankName,
    skinsForLevel, findSkin, defaultProfile, sanitizeProfile,
    scoreMatch, scoreAll, applyMatch, statsFromMatch,
  };
})(typeof window !== 'undefined' ? window : globalThis);
