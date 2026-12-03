/* ============================================================
 *  main.js — игровой цикл и связь UI ↔ ядро ↔ сеть.
 *
 *  Локальная игра: матч живёт в браузере, тикает каждый кадр и
 *  проходит через тот же «протокол сообщений», что и сетевой.
 *  Сетевая игра: сервер присылает снапшоты 30 раз в секунду,
 *  клиент интерполирует и предсказывает своё движение.
 * ============================================================ */
(function () {
  'use strict';
  const VP = window.VP;
  const U = VP.util;
  const ship = VP.ship;
  const M = VP.match;
  const B = VP.data.BALANCE;

  VP.nav.build();
  const root = window;
  window.__vp_tasksProgress = () => {
    const done = S.myTasks.filter((t) => t.done).length;
    return { done, total: S.myTasks.length };
  };

  /* =========================================================
   *  Состояние приложения
   * ========================================================= */
  const S = {
    mode: null,          // 'local' | 'online'
    match: null,         // локальный матч
    snap: null,          // последний снапшот
    youId: null,
    myColorId: null,
    myName: 'Игрок',
    isImpostor: false,
    myTasks: [],
    interp: {},          // интерполяция чужих позиций
    ghost: null,         // предсказание своего положения
    lastInputSend: 0,
    pendingMe: null,
    meetingShown: false,
    ejectShown: false,
    endShown: false,
    lastSabotage: null,
    roleShown: false,
    gameActive: false,
    onlineLobby: null,
    stepAccumulator: 0,
    activeTaskPoint: null,
    roomChat: [],
    killCooldownUntil: 0,
    sabotageCooldownUntil: 0,
    toastThrottle: {},
    lastFrame: 0,
    netInputTimer: 0,
    soundsEnabled: true,
    resumeToken: null,
    reconnecting: false,
    profile: null,       // прогресс игрока (ранги, скины) — см. VP.rank
    recorder: null,      // запись текущего матча (кадры для реплея)
    lastReplay: null,    // последний завершённый реплей
    replay: null,        // состояние проигрывателя: {rec, t, playing, speed, reveal}
  };

  const renderer = new VP.render.Renderer(document.getElementById('game'));

  /* =========================================================
   *  UI
   * ========================================================= */
  const ui = new VP.ui.UI({
    onPlayLocal: () => startLocal(),
    onCreate: () => {
      VP.audio.unlock();
      VP.net.send({ type: 'create', private: false });
    },
    onJoin: (code) => {
      const c = String(code || '').trim().toUpperCase();
      if (!U.isValidRoomCode(c)) { ui.toast('Код должен состоять из 4 символов', 'warn'); return; }
      VP.audio.unlock();
      VP.net.send({ type: 'join', code: c });
    },
    onNameChange: (name) => {
      S.myName = name || 'Игрок';
      saveProfile();
      if (S.mode === 'online') VP.net.send({ type: 'name', name: S.myName });
    },
    onColorChange: (id) => {
      S.myColorId = id;
      saveProfile();
      if (S.mode === 'online') VP.net.send({ type: 'color', colorId: id });
    },
    getMyId: () => S.youId,
    onStart: () => VP.net.send({ type: 'start' }),
    onLeaveLobby: () => {
      VP.net.send({ type: 'leave' });
      S.mode = null;
      S.gameActive = false;
      ui.showScreen('menu');
      ui.setConnStatus('● соединение активно', 'ok');
    },
    onSettings: (key, delta) => {
      if (!S.onlineLobby) return;
      const val = (S.onlineLobby.settings[key] || 0) + delta;
      VP.net.send({ type: 'settings', [key]: val });
    },
    onChat: (text) => {
      if (S.mode === 'online') {
        VP.net.send({ type: 'chat', text });
        return;
      }
      // Локальная игра: собрание ведёт ядро матча, сервера нет —
      // раньше реплика падала только в закадровый лог, и в окне
      // собрания её не было видно ни игроку, ни ботам.
      if (S.match && S.match.state === M.STATE.MEETING && M.sendMeetingChat(S.match, 'me', text)) {
        const data = buildLocalMeeting(S.match);
        if (ui.meetingData) {
          ui.meetingData.chat = data.chat;
          ui.renderMeetingChat(data.chat);
        }
        ui.logChat('Вы', text);
        return;
      }
      ui.logChat('Вы', text);
    },
    onHudAction: (name) => handleHudAction(name),
    onVote: (targetId) => {
      if (S.mode === 'online') VP.net.send({ type: 'action', action: { type: 'vote', targetId } });
      else localAction({ type: 'vote', targetId });
    },
    amIImpostor: () => S.isImpostor,
    onAgain: () => {
      if (S.mode === 'online') {
        VP.net.send({ type: 'start' });
        ui.hideEnd();
        ui.showScreen('lobby');
      } else startLocal();
    },
    onSkinChange: (id) => {
      if (!S.profile) return;
      const lvl = VP.rank.levelForXp(S.profile.xp);
      const allowed = VP.rank.skinsForLevel(lvl).some((sk) => sk.id === id);
      if (!allowed) return;
      S.profile = Object.assign({}, S.profile, { skin: id });
      saveProfile();
      ui.setSkin(id);
    },
    onReplay: () => openReplay(),
    onReplayToggle: () => { if (S.replay) { S.replay.playing = !S.replay.playing; refreshReplayHud(); } },
    onReplaySpeed: () => {
      if (!S.replay) return;
      const steps = [1, 2, 4, 0.5];
      const i = steps.indexOf(S.replay.speed);
      S.replay.speed = steps[(i + 1) % steps.length];
      refreshReplayHud();
    },
    onReplayReveal: () => { if (S.replay) { S.replay.reveal = !S.replay.reveal; refreshReplayHud(); } },
    onReplayExit: () => closeReplay(),
    onReplaySeek: (pct) => {
      if (!S.replay || !S.replay.rec) return;
      const dur = replayDuration(S.replay.rec);
      S.replay.t = Math.max(0, Math.min(dur, pct * dur));
      refreshReplayHud();
    },
    onToMenu: () => {
      S.mode = null;
      S.gameActive = false;
      ui.showScreen('menu');
    },
  });

  /* =========================================================
   *  Профиль
   * ========================================================= */
  function loadProfile() {
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem('vp_profile') || 'null'); } catch (e) { raw = null; }
    // sanitizeProfile переживает что угодно: битый JSON, массив, NaN в очках.
    S.profile = VP.rank.sanitizeProfile(raw);
    S.myName = S.profile.name;
    S.myColorId = S.profile.colorId;
    if (!S.myColorId) S.myColorId = VP.data.COLORS[Math.floor(Math.random() * VP.data.COLORS.length)].id;
    ui.setProfile(S.myName, S.myColorId);
    ui.setSkin(S.profile.skin);
    refreshRank();
    // Реплей из прошлой сессии не читаем в память целиком: только проверяем,
    // что он есть и валиден, иначе каждое открытие меню парсит сотни килобайт.
    S.lastReplay = null;
  }
  function saveProfile() {
    if (S.profile) {
      S.profile = Object.assign({}, S.profile, { name: S.myName, colorId: S.myColorId });
    }
    const data = S.profile
      ? S.profile
      : { name: S.myName, colorId: S.myColorId };
    try { localStorage.setItem('vp_profile', JSON.stringify(data)); } catch (e) { /* ignore */ }
  }

  /** Краткий прогресс для сервера: очки, игры, победы, скин. */
  function rankForServer() {
    if (!S.profile) return null;
    return { xp: S.profile.xp, games: S.profile.games, wins: S.profile.wins, skin: S.profile.skin };
  }

  /** Пересчитывает блок ранга в меню из текущего профиля. */
  function refreshRank() {
    if (!S.profile) return;
    const prog = VP.rank.levelProgress(S.profile.xp);
    ui.setRank({
      level: prog.level,
      progress: prog,
      rankName: VP.rank.rankName(prog.level),
      games: S.profile.games,
      wins: S.profile.wins,
      lastGain: S.profile.lastGain,
      skin: S.profile.skin,
      skins: VP.rank.SKINS,
    });
  }

  /**
   * Начисляет очки за матч. Вызывается один раз на итог: повторный показ
   * экрана (например, по снапшоту после обрыва) не должен давать очки дважды.
   */
  function awardMatch(match, playerId) {
    if (!match || !S.profile) return null;
    const stats = VP.rank.statsFromMatch(match, playerId);
    if (!stats) return null;
    const res = VP.rank.applyMatch(S.profile, stats);
    S.profile = res.profile;
    saveProfile();
    refreshRank();
    return res;
  }

  /* =========================================================
   *  Локальная игра (в браузере, с ботами)
   * ========================================================= */
  function startLocal(fixedSeed) {
    VP.audio.unlock();
    // Сид фиксируется только для воспроизводимых прогонов (тесты, отладка):
    // в обычной игре каждая смена должна быть новой.
    const seed = fixedSeed == null ? (Math.random() * 4294967295) >>> 0 : (fixedSeed >>> 0);
    S.mode = 'local';
    S.youId = 'me';
    ui.localId = 'me';
    S.isImpostor = false;
    S.myTasks = [];
    S.ghost = null;
    S.interp = {};
    S.meetingShown = false;
    S.ejectShown = false;
    S.endShown = false;
    S.reveal = null;
    S.roleShown = false;
    S.gameActive = false;
    S.killCooldownUntil = 0;
    S.sabotageCooldownUntil = 0;
    ui.endShownReal = false;
    const match = M.createMatch({
      seed,
      bots: 7,
      impostors: 1,
      localId: 'me',
      playerName: S.myName || 'Игрок',
    });
    const me = M.getLocal(match);
    me.colorId = S.myColorId;
    const col = VP.data.COLORS.find((c) => c.id === S.myColorId) || VP.data.COLORS[0];
    me.hex = col.hex; me.hexDark = col.dark; me.hexLight = col.light;
    S.match = match;
    S.snap = null;
    // Новая смена — новая запись. Прошлый реплей остаётся в localStorage.
    S.recorder = VP.replay.createRecorder(match);
    S.isImpostor = me.isImpostor;
    S.myTasks = me.tasks.map((t) => ({ ...t }));
    ui.roleSkipped = false;
    // Сразу «стартуем» раунд, роль показываем поверх.
    match.state = M.STATE.INTRO;
    startLoop();
    const partners = match.players.filter((p) => p.isImpostor && p !== me).map((p) => p.name);
    ui.showScreen('game');
    const role = roleOf(me);
    ui.role = role;
    ui.setRoleTag(S.isImpostor);
    ui.hideEnd();
    ui.hideMeeting();
    ui.hideEject();
    processMatchEvents(match, true);
    ui.showRole(role, partners, () => {
      S.gameActive = true;
      M.beginRound(match);
      ui.toast(S.isImpostor ? 'Вы — саботажник. Убивайте и ломайте системы.' : 'Смена началась. Выполните задания.', S.isImpostor ? 'bad' : 'good', 3400);
    });
  }

  function localAction(act) {
    if (!S.match) return;
    const res = M.action(S.match, 'me', act);
    processMatchEvents(S.match, true);
    return res;
  }

  /* =========================================================
   *  Сеть
   * ========================================================= */
  function initNet() {
    const net = VP.net;
    function resetOnline() {
      S.mode = null;
      S.gameActive = false;
      S.onlineLobby = null;
      S.isHost = false;
      S.match = null;
      S.snap = null;
      S.resumeToken = null;
      S.reconnecting = false;
      ui.hideMeeting();
      ui.hideEnd();
      if (ui.screen === 'game' || ui.screen === 'lobby') ui.showScreen('menu');
    }
    net.on('connected', () => {
      ui.setConnStatus('● онлайн: соединение активно', 'ok');
      net.setProfile(S.myName, S.myColorId, rankForServer());
      if (S.reconnecting) {
        if (S.resumeToken) net.send({ type: 'resume', token: S.resumeToken });
        else resetOnline();
      }
    });
    net.on('disconnected', () => {
      ui.setConnStatus('● соединение потеряно, переподключение…', 'bad');
      // Место в комнате держится на сервере; экран матча не сбрасываем,
      // иначе после восстановления игрок потеряет контекст.
      if (S.mode === 'online') {
        S.reconnecting = true;
        S.gameActive = false;
        ui.toast('Связь с сервером потеряна. Переподключение…', 'bad', 4200);
      }
    });
    net.on('offline', () => {
      ui.setConnStatus('● нет связи с сервером. Доступна локальная игра.', 'bad');
      if (S.reconnecting) resetOnline();
    });
    net.on('session', (m) => {
      S.resumeToken = m.token || S.resumeToken;
      // Сервер — источник правды по очкам (он их провалидировал).
      // Берём максимум из локального и серверного: прогресс не откатывается.
      if (S.profile && Number.isFinite(m.xp) && m.xp > S.profile.xp) {
        S.profile = Object.assign({}, S.profile, { xp: m.xp });
        saveProfile();
        refreshRank();
      }
    });
    net.on('resumed', () => {
      S.reconnecting = false;
      ui.setConnStatus('● онлайн: соединение активно', 'ok');
      ui.toast('Связь восстановлена', 'good', 2200);
    });
    net.on('resumeFailed', () => {
      ui.toast('Не удалось вернуться в комнату. Войдите заново.', 'bad', 4200);
      resetOnline();
    });
    net.on('hello', () => net.setProfile(S.myName, S.myColorId, rankForServer()));
    net.on('profile', (m) => {
      S.youId = m.id;
      if (m.name) { S.myName = m.name; }
    });
    net.on('lobby', (m) => {
      S.mode = 'online';
      S.onlineLobby = m;
      S.youId = (m.players.find((p) => p.self) || {}).id || S.youId;
      S.isHost = !!m.hostId && m.hostId === S.youId;
      ui.showScreen('lobby');
      ui.updateLobby(m);
    });
    net.on('left', () => { S.resumeToken = null; S.mode = null; ui.showScreen('menu'); });
    net.on('error', (m) => {
      ui.setConnStatus('● ' + (m.message || 'ошибка'), 'bad');
      ui.toast(m.message || 'Ошибка', 'bad', 3600);
    });
    net.on('toast', (m) => ui.toast(m.text || '', 'warn'));
    net.on('taskAccepted', (m) => {
      const t = S.myTasks.find((x) => x.uid === m.uid);
      if (t) t.done = true;
      VP.audio.play('task');
    });
    net.on('taskRejected', () => ui.toast('Слишком далеко от терминала', 'warn'));
    net.on('actionRateLimited', () => {
      ui.toast('Слишком много действий подряд. Подождите немного.', 'warn', 1800);
    });
    net.on('actionFailed', (m) => {
      // Раньше сервер сообщал об отказе, а клиент молчал — игрок не понимал,
      // почему убийство или голос не сработали.
      const reasons = {
        kill: 'Убить нельзя: кулдаун, дистанция или цель недоступна',
        report: 'Рядом нет тела или собрание уже идёт',
        vote: 'Голос уже отдан или голосование закрыто',
        emergency: 'Кнопка недоступна или кулдаун',
        ventEnter: 'Вентиляция недоступна',
        ventExit: 'Выйти из вентиляции не удалось',
        ventNext: 'Другой вентиляции нет',
        ventPrev: 'Другой вентиляции нет',
        sabotage: 'Саботаж недоступен: кулдаун или другая система уже сломана',
        fixLights: 'Свет чинится только у электрощита',
      };
      ui.toast(reasons[m.action] || 'Действие недоступно', 'warn', 1800);
    });
    net.on('gameStart', (m) => onGameStart(m));
    net.on('snap', (m) => onSnapshot(m));
    net.on('chat', (m) => {
      ui.logChat(m.name || 'Игрок', m.text);
      if (S.onlineLobby && ui.screen === 'lobby') {
        S.onlineLobby.chat = (S.onlineLobby.chat || []).concat([{ fromId: m.fromId, name: m.name, text: m.text }]);
        ui.renderLobbyChat(S.onlineLobby.chat);
      }
      if (ui.meetingData) {
        // Дополняем данные собрания, а не только разметку: каждый следующий
        // вызов renderMeetingChat строит список из meetingData.chat, поэтому
        // раньше в окне оставалась лишь последняя реплика.
        const list = ui.meetingData.chat || (ui.meetingData.chat = []);
        list.push({ fromId: m.fromId, text: m.text, name: m.name });
        ui.renderMeetingChat(list);
      }
    });
    net.on('backToLobby', () => {
      S.gameActive = false;
      S.snap = null;
      S.match = null;
      ui.hideEnd(); ui.hideMeeting(); ui.hideEject(); ui.closeTask(true);
      ui.showScreen('lobby');
    });
    net.connect();
  }

  /** Роль локального игрока для карточки и метки: импостер / инженер / экипаж. */
  function roleOf(player) {
    if (!player) return 'crew';
    if (player.isImpostor) return 'impostor';
    if (player.role === 'engineer') return 'engineer';
    if (player.role === 'watch') return 'watch';
    return 'crew';
  }

  function onGameStart(m) {
    S.mode = 'online';
    S.youId = m.youId;
    ui.localId = m.youId;
    S.isImpostor = !!m.youAreImpostor;
    S.snap = m.match;
    S.meetingShown = false;
    S.ejectShown = false;
    S.endShown = false;
    S.reveal = null;
    S.interp = {};
    S.roleShown = true;
    S.gameActive = false;
    S.roomChat = [];
    S.killCooldownUntil = 0;
    S.sabotageCooldownUntil = 0;
    ui.endShownReal = false;
    S.myTasks = (m.yourTasks || []).map((t) => ({ ...t }));
    const me = (m.match.players || []).find((p) => p.id === S.youId);
    // Точка предсказания
    S.ghost = me ? { x: me.x, y: me.y } : null;
    renderer.cam.x = me ? me.x : ship.spawn.x;
    renderer.cam.y = me ? me.y : ship.spawn.y;
    ui.showScreen('game');
    ui.setRoleTag(S.isImpostor);
    ui.hideEnd(); ui.hideMeeting(); ui.hideEject();
    const partners = S.isImpostor ? (m.impostors || []) : [];
    // Роль берём из снапшота: инженер — не тайная роль и приходит всем.
    const mine = (S.snap && (S.snap.players || []).find((p) => p.id === S.youId)) || null;
    ui.role = S.isImpostor ? 'impostor' : (mine && mine.role === 'watch' ? 'watch' : (mine && mine.role) || 'crew');
    if (m.resumed) {
      // После переподключения роль уже известна: не показываем карточку заново.
      S.reconnecting = false;
      S.gameActive = true;
      ui.hideRole();
      if (S.ghost) { renderer.cam.x = S.ghost.x; renderer.cam.y = S.ghost.y; }
    } else {
      ui.showRole(ui.role, partners, () => {
        S.gameActive = true;
        if (S.ghost) { renderer.cam.x = S.ghost.x; renderer.cam.y = S.ghost.y; }
      });
    }
  }

  function onSnapshot(m) {
    const prev = S.snap;
    S.snap = m;
    S.youId = S.youId || m.youId;
    if (m.youAreImpostor != null) S.isImpostor = !!m.youAreImpostor;
    const me = (m.players || []).find((p) => p.id === S.youId);
    if (me && !S.ghost) S.ghost = { x: me.x, y: me.y };
    // Интерполяция чужих
    for (const p of m.players) {
      if (p.id === S.youId) continue;
      let ip = S.interp[p.id];
      if (!ip) { ip = S.interp[p.id] = { x: p.x, y: p.y, wx: p.x, wy: p.y }; }
      ip.wx = p.x; ip.wy = p.y;
    }
    // Задания из подтверждений
    if (m.events) processOnlineEvents(m.events);
    if (prev && prev.state !== m.state) onStateChange(prev.state, m.state);
    if (m.state === 'meeting' && m.meeting) {
      if (showOnlineMeeting(m.meeting)) VP.audio.play('meeting');
    } else if (m.state !== 'meeting' && S.meetingShown && m.state !== 'eject') {
      S.meetingShown = false;
      ui.hideMeeting();
    }
    if (m.state === 'eject' && !S.ejectShown) {
      S.ejectShown = true;
      // Та же причина, что и в локальной игре: meetingData не сбрасывался.
      if (ui.meetingData) ui.hideMeeting();
      ui.showEject(S.ejectData || { ejected: false }, () => { S.ejectData = null; });
    }
    if (m.state === 'play' && S.ejectShown) {
      S.ejectShown = false;
      ui.hideEject();
      if (ui.meetingData) ui.hideMeeting();
    }
    if (m.state === 'end' && !S.endShown) {
      S.endShown = true;
      // ждём события reveal/gameOver; fallback
      setTimeout(() => { if (S.snap && S.snap.state === 'end' && !ui.endShownReal) showEndFromSnap(); }, 1200);
    }
    // Саботаж: новые звуки
    const sabNow = m.sabotage && m.sabotage.active;
    if (sabNow && sabNow !== S.lastSabotage) VP.audio.play('alarm');
    S.lastSabotage = sabNow;
    updateLighting();
  }

  function onStateChange(prev, next) {
    if (next === 'eject') {
      // Уже показываем по событию voteResult/eject.
    }
    if (next === 'play' && (prev === 'meeting' || prev === 'eject')) {
      S.meetingShown = false;
      S.ejectShown = false;
      S.ejectData = null;
      ui.hideMeeting();
      ui.hideEject();
      S.myTasks = S.myTasks.map((t) => ({ ...t }));
      // обновляем позицию предсказания по спавну
      const me = (S.snap.players || []).find((p) => p.id === S.youId);
      if (me && S.ghost) { S.ghost.x = me.x; S.ghost.y = me.y; }
    }
    if (next === 'end') {
      // показать итоги
    }
  }

  function showOnlineMeeting(meeting) {
    if (!meeting) return false;
    if (!S.meetingShown || !ui.meetingData) {
      S.meetingShown = true;
      ui.showMeeting(meeting);
      return true;
    }
    ui.updateMeetingPhase(meeting);
    return false;
  }

  function processOnlineEvents(events) {
    for (const ev of events) {
      switch (ev.type) {
        case 'kill': {
          VP.audio.play('kill');
          renderer.addShake(9, 0.4);
          renderer.burst(ev.x, ev.y, '#ff5a6e', 22, { speed: 130, life: 0.9, size: 3.4 });
          const victim = (S.snap.players || []).find((p) => p.id === ev.victimId);
          ui.toast('Сигнал скафандра потерян' + (victim ? ' · ' + victim.name : ''), 'bad');
          break;
        }
        case 'selfKilled': {
          VP.audio.play('kill');
          renderer.addShake(9, 0.5);
          ui.toast('Вас устранили — теперь вы призрак. Управление: WASD/', 'bad', 4200);
          break;
        }
        case 'sabotage': {
          VP.audio.play('alarm');
          break;
        }
        case 'o2Open': {
          const mg = ui.makeO2Game(ev.code);
          ui.openTask({
            title: 'Кислород', hint: 'Введите код герметизации с панели', kicker: 'САБОТАЖ · O₂', mg,
            onSolved: () => VP.net.send({ type: 'action', action: { type: 'o2Solve', pointId: ev.pointId, code: ev.code } }),
          });
          break;
        }
        case 'sound': {
          VP.audio.play(ev.sound || 'click');
          break;
        }
        case 'sabotageFixed': {
          ui.toast('Система восстановлена', 'good');
          VP.audio.play('task');
          break;
        }
        case 'taskDone': {
          const t = S.myTasks.find((x) => x.uid === ev.uid);
          if (t) t.done = true;
          break;
        }
        case 'taskAccepted': {
          const t = S.myTasks.find((x) => x.uid === ev.uid);
          if (t) { t.done = true; }
          VP.audio.play('task');
          break;
        }
        case 'taskRejected': {
          ui.toast('Слишком далеко от терминала', 'warn');
          break;
        }
        case 'vent': {
          VP.audio.play('vent');
          break;
        }
        case 'meeting': {
          if (showOnlineMeeting(ev.meeting)) VP.audio.play('meeting');
          break;
        }
        case 'meetingState':
        case 'votingStart': {
          if (ev.meeting) showOnlineMeeting(ev.meeting);
          break;
        }
        case 'voteCast': {
          if (ui.meetingData) {
            if (ev.tally) ui.meetingData.tally = ev.tally;
            if (ev.votedCount != null) ui.meetingData.votedCount = ev.votedCount;
            ui.updateVoteCounts(ui.meetingData);
          }
          break;
        }
        case 'o2Fixed': {
          ui.toast('Кислород восстановлен', 'good');
          break;
        }
        case 'voteResult': {
          if (ui.meetingData) {
            ui.meetingData.result = { tally: ev.tally, skip: ev.skip, ejected: ev.ejected };
            ui.meetingData.phase = 'done';
            ui.updateMeetingPhase(ui.meetingData);
          }
          const p = (S.snap.players || []).find((x) => x.id === ev.ejected);
          S.ejectData = ev.ejected && p ? {
            ejected: true, name: p.name, colorId: p.colorId, wasImpostor: false,
          } : { ejected: false };
          break;
        }
        case 'revealEject': {
          if (S.ejectData) S.ejectData.wasImpostor = !!ev.wasImpostor;
          break;
        }
        case 'reveal': {
          // Сервер присылает reveal перед gameOver: запоминаем роли,
          // чтобы финальный экран не зависел от порядка событий.
          S.reveal = ev;
          break;
        }
        case 'gameOver': {
          // Сервер прислал авторитетную запись матча — чистим её как любые
          // внешние данные (это тот же формат, что и локальный реплей).
          if (ev.replay) {
            const rec = VP.replay.sanitizeReplay(ev.replay);
            if (rec && rec.frames.length > 1) {
              S.lastReplay = rec;
              saveReplay(rec);
            }
          }
          showEnd(S.reveal ? Object.assign({}, ev, { reveal: S.reveal }) : ev);
          break;
        }
        case 'meetingEnd': {
          S.meetingShown = false;
          ui.hideMeeting();
          break;
        }
        case 'disconnect': {
          const p = (S.snap.players || []).find((x) => x.id === ev.playerId);
          if (p) ui.toast(p.name + ' отключился', 'warn');
          break;
        }
        case 'chat': {
          ui.logChat(ev.name || 'Игрок', ev.text);
          break;
        }
        default: break;
      }
    }
  }

  /* =========================================================
   *  Локальные события → сообщения
   * ========================================================= */
  let localMeetingShown = false;
  function processMatchEvents(match, drain) {
    if (!match) return;
    const events = drain ? match.events.splice(0, match.events.length) : match.events;
    for (const ev of events) {
      switch (ev.type) {
        case 'roundStart': {
          ui.toast('Смена началась', 'good');
          break;
        }
        case 'kill': {
          VP.audio.play('kill');
          if (ev.victimId === 'me') {
            // Убит сам игрок: камера должна пойти за призраком, а не остаться на трупе.
            renderer.addShake(11, 0.55);
            renderer.burst(ev.x, ev.y, '#ff5a6e', 28, { speed: 150, life: 1.0, size: 3.6 });
            ui.toast('Вас устранили — теперь вы призрак. Управление: WASD/', 'bad', 4200);
          } else {
            renderer.addShake(10, 0.45);
            renderer.burst(ev.x, ev.y, '#ff5a6e', 26, { speed: 140, life: 0.9, size: 3.4 });
            if (!S.isImpostor) ui.toast('Сигнал скафандра потерян', 'bad');
            else ui.toast('Цель устранена', 'bad');
          }
          break;
        }
        case 'report': {
          VP.audio.play('meeting');
          break;
        }
        case 'meetingStart': {
          localMeetingShown = false;
          break;
        }
        case 'sabotage': {
          VP.audio.play('alarm');
          if (!S.isImpostor) {
            const def = VP.data.SABOTAGES.find((x) => x.id === ev.kind);
            ui.toast('САБОТАЖ: ' + (def ? def.name : ev.kind), 'warn', 3200);
          }
          break;
        }
        case 'sabotageFixed': {
          ui.toast('Система восстановлена', 'good');
          VP.audio.play('task');
          break;
        }
        case 'taskDone': {
          const t = S.myTasks.find((x) => x.uid === ev.uid);
          if (t) t.done = true;
          VP.audio.play('task');
          break;
        }
        case 'vent': {
          VP.audio.play('vent');
          break;
        }
        case 'voteResult': {
          const ejected = ev.ejected;
          const p = ejected && M.getPlayer(match, ejected);
          S.ejectData = p ? { ejected: true, name: p.name, colorId: p.colorId, wasImpostor: p.isImpostor } : { ejected: false };
          break;
        }
        case 'gameOver': {
          showEndLocal(match, ev);
          break;
        }
        default: break;
      }
    }
  }

  /* =========================================================
   *  Реплеи
   * ========================================================= */
  const REPLAY_KEY = 'vp_replay';
  const REPLAY_LIMIT_KB = 900; // localStorage обычно 5 МБ на домен

  function replayDuration(rec) { return VP.replay.duration(rec); }

  /**
   * Закрывает запись матча и кладёт её в последний реплей. Вызывается из
   * любого пути показа итогов: экран может прийти и событием, и по
   * снапшоту после обрыва — запись всё равно должна быть завершена.
   */
  function finalizeReplay() {
    if (!S.recorder) return null;
    const match = S.match;
    const rec = match ? VP.replay.finish(S.recorder, match) : null;
    S.recorder = null;
    if (rec && rec.frames.length > 1) {
      S.lastReplay = rec;
      saveReplay(rec);
      return rec;
    }
    return null;
  }

  function fmtClock(sec) {
    const s = Math.max(0, Math.round(sec || 0));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  /** Сохраняет реплей в localStorage: последний матч переживает перезагрузку. */
  function saveReplay(rec) {
    if (!rec) return false;
    if (VP.replay.sizeKb(rec) > REPLAY_LIMIT_KB) return false;
    try {
      localStorage.setItem(REPLAY_KEY, JSON.stringify(rec));
      return true;
    } catch (e) { return false; }
  }

  /** Читает реплей из localStorage и чистит его: данные недоверенные. */
  function loadReplay() {
    try {
      const raw = localStorage.getItem(REPLAY_KEY);
      if (!raw) return null;
      return VP.replay.sanitizeReplay(JSON.parse(raw));
    } catch (e) { return null; }
  }

  /** Открывает экран реплея с последним матчем. */
  function openReplay() {
    const rec = S.lastReplay || loadReplay();
    if (!rec) { ui.toast('Реплей ещё не записан', 'warn', 1800); return; }
    // После конца матча роли раскрыты, и кнопка «РОЛИ» их прячет.
    S.replay = { rec, t: 0, playing: true, speed: 1, reveal: !!rec.result };
    ui.showScreen('replay');
    ui.setReplayAvailable(false);
    S.lastFrame = performance.now();
    refreshReplayHud();
    startLoop();
  }

  function closeReplay() {
    S.replay = null;
    ui.showScreen('end');
    ui.setReplayAvailable(!!(S.lastReplay || loadReplay()));
  }

  /** Обновляет панель управления реплеем. */
  function refreshReplayHud() {
    const st = S.replay;
    if (!st || !st.rec) return;
    const dur = replayDuration(st.rec);
    const pct = dur > 0 ? st.t / dur : 0;
    const frameIdx = VP.replay.indexAt(st.rec.frames, st.t);
    const frame = st.rec.frames[frameIdx] || null;
    const players = st.rec.players.map((p, i) => ({
      id: p.id, name: p.name, isImpostor: p.isImpostor,
      alive: frame ? !!(frame.al & (1 << i)) : true,
    }));
    ui.updateReplay({
      meta: VP.replay.describe(st.rec) + (st.rec.result ? ' · ' + (st.rec.result.winner === 'crew' ? 'победа экипажа' : 'победа саботажников') : ''),
      playing: st.playing,
      speed: st.speed,
      reveal: st.reveal,
      pct,
      now: fmtClock(st.t),
      total: fmtClock(dur),
      players,
    });
  }

  /** Один кадр проигрывателя: время, вид, рендер. */
  function tickReplay(dt) {
    const st = S.replay;
    if (!st || !st.rec) return;
    const dur = replayDuration(st.rec);
    if (st.playing) {
      st.t += dt * st.speed;
      if (st.t >= dur) {
        st.t = dur;
        st.playing = false;
      }
    }
    const view = VP.replay.viewAt(st.rec, st.t, { reveal: st.reveal });
    // Камера ведёт за центром живых, чтобы действие не уезжало за экран.
    const alive = view.players.filter((p) => p.alive);
    if (alive.length) {
      let sx = 0, sy = 0;
      for (const p of alive) { sx += p.x; sy += p.y; }
      renderer.follow(sx / alive.length, sy / alive.length, dt);
    }
    renderer.render(view);
    refreshReplayHud();
  }

  /* =========================================================
   *  Итоги
   * ========================================================= */
  function showEndLocal(match, ev) {
    if (ui.endShownReal) return;
    ui.endShownReal = true;
    // Итог закрывает запись: финальный кадр + результат матча.
    finalizeReplay();
    const me = M.getPlayer(match, 'me');
    const win = ev.winner === 'crew' ? !S.isImpostor : S.isImpostor;
    const titles = {
      tasks: 'Все задания выполнены',
      kills: 'Саботажник обезврежен',
      ejected: 'Саботажник изгнан',
      time: 'Смена пережита',
      reactor: 'Реактор взорвался',
      o2: 'Кислород закончился',
      wiped: 'Экипаж уничтожен',
      majority: 'Саботажники захватили корабль',
    };
    const descs = {
      tasks: 'Экипаж успел сделать работу до того, как стало слишком поздно.',
      kills: 'Саботажник был выброшен в космос голосованием.',
      ejected: 'Голосование оказалось верным — корабль спасён.',
      time: 'Смена закончилась. Саботажник так и не успел закончить начатое.',
      reactor: 'Реактор не удержали — «Гелиос-7» превратился в облако обломков.',
      o2: 'Кислород кончился раньше, чем пришла помощь.',
      wiped: 'Экипаж пал. Корабль дрейфует в пустоте.',
      majority: 'Саботажников стало больше экипажа. Судьба корабля решена.',
    };
    const reason = ev.reason || '';
    // Очки начисляются здесь же: экран итогов в локальной игре
    // показывается ровно один раз (флаг endShownReal).
    const gain = awardMatch(match, 'me');
    ui.showEnd({
      win,
      gain,
      title: (win ? 'ПОБЕДА · ' : 'ПОРАЖЕНИЕ · ') + (titles[reason] || 'Конец раунда'),
      desc: descs[reason] || 'Раунд завершён.',
      players: match.players.map((p) => ({ id: p.id, name: p.name, colorId: p.colorId, role: p.isImpostor ? 'impostor' : 'crew', alive: p.alive })),
      stats: {
        'Заданий выполнено': M.countTasksDone(match) + '/' + M.countTasksTotal(match),
        'Убийств': me ? me.stats.kills : 0,
        'Отчётов': me ? me.stats.reports : 0,
        'Саботажников': match.players.filter((p) => p.isImpostor).length,
      },
      canAgain: true,
    });
    ui.setReplayAvailable(!!S.lastReplay);
    if (win) VP.audio.play('win'); else VP.audio.play('lose');
  }

  function showEnd(ev) {
    if (ui.endShownReal) return;
    ui.endShownReal = true;
    // Если итог пришёл по «сетевому» пути, а матч локальный —
    // запись всё равно надо закрыть, иначе реплей останется без финала.
    finalizeReplay();
    const win = ev.winner === 'crew' ? !S.isImpostor : S.isImpostor;
    const titles = {
      tasks: 'Все задания выполнены',
      kills: 'Саботажник обезврежен',
      ejected: 'Саботажник изгнан',
      time: 'Смена пережита',
      reactor: 'Реактор взорвался',
      o2: 'Кислород закончился',
      wiped: 'Экипаж уничтожен',
      majority: 'Саботажники захватили корабль',
    };
    const descs = {
      tasks: 'Экипаж успел сделать работу до того, как стало слишком поздно.',
      kills: 'Второй саботажник был выброшен в космос голосованием.',
      ejected: 'Голосование оказалось верным — корабль спасён.',
      time: 'Смена закончилась. Саботаж не удался.',
      reactor: 'Реактор не удержали — «Гелиос-7» превратился в облако обломков.',
      o2: 'Кислород кончился раньше, чем пришла помощь.',
      wiped: 'Экипаж пал. Корабль дрейфует в пустоте.',
      majority: 'Саботажников стало больше экипажа.',
    };
    const reason = ev.reason || '';
    // Сервер присылает статистику каждого игрока в том же событии:
    // клиент не может восстановить её из снапшота (там нет чужих заданий).
    let gain = null;
    const stats = ev.rank && S.youId ? ev.rank[S.youId] : null;
    if (stats && S.profile) {
      const res = VP.rank.applyMatch(S.profile, stats);
      S.profile = res.profile;
      saveProfile();
      refreshRank();
      gain = res;
    }
    const revealed = ev.reveal && Array.isArray(ev.reveal.players) ? ev.reveal.players : null;
    const players = (revealed || (S.snap && S.snap.players) || []).map((p) => ({
      id: p.id, name: p.name, colorId: p.colorId, role: p.role, alive: p.alive,
    }));
    ui.showEnd({
      win,
      title: (win ? 'ПОБЕДА · ' : 'ПОРАЖЕНИЕ · ') + (titles[reason] || 'Конец раунда'),
      desc: ev.fallback
        ? 'Связь с сервером прервалась до финального сигнала — итог восстановлен по снапшоту.'
        : (descs[reason] || 'Раунд завершён.'),
      gain,
      players,
      stats: {
        'Заданий': ((S.snap && S.snap.tasksDone) || 0) + '/' + ((S.snap && S.snap.tasksTotal) || 0),
        'Саботажников': players.filter((p) => p.role === 'impostor').length,
      },
      // В локальной игре раунд перезапускает кнопка, в онлайне — только хост:
      // остальным сервер всё равно не даст стартовать (startRoom проверяет hostId).
      canAgain: S.mode === 'local' || !!S.isHost,
    });
    // В онлайне полного кадра матча у клиента нет (только снапшоты),
    // поэтому кнопка «Смотреть реплей» показывает последний локальный матч.
    ui.setReplayAvailable(!!(S.lastReplay || loadReplay()));
    if (win) VP.audio.play('win'); else VP.audio.play('lose');
  }

  function showEndFromSnap() {
    // Запасной путь: gameOver потерялся, но сервер уже прислал итог в снапшоте.
    if (ui.endShownReal) return;
    const snap = S.snap;
    if (!snap || snap.state !== 'end' || !snap.result) return;
    showEnd({ winner: snap.result.winner, reason: snap.result.reason, fallback: true });
  }

  /* =========================================================
   *  Построение «вида» для рендера
   * ========================================================= */
  /* =========================================================
   *  Подсказка курса к ближайшей задаче
   * ========================================================= */
  const guide = { route: null, targetUid: null, at: 0, key: '' };

  /** Ближайшая невыполненная задача по длине пути, а не по прямой. */
  function nearestTaskRoute(me, tasks, closedDoors) {
    if (!me || !tasks || !tasks.length) return null;
    const from = { x: me.x, y: me.y };
    let best = null;
    for (const t of tasks) {
      if (t.done) continue;
      const route = VP.guide.routeTo(from, { x: t.x, y: t.y }, { closedDoors });
      if (!route) continue;
      let len = 0;
      let prev = from;
      for (const p of route) { len += Math.hypot(p.x - prev.x, p.y - prev.y); prev = p; }
      if (!best || len < best.len) best = { len, route, task: t };
    }
    return best;
  }

  /**
   * Курс пересчитываем не каждый кадр: путь по сетке стоит времени, а
   * игрок за кадр сдвигается на пару пикселей. 250 мс хватает, чтобы
   * подсказка не «отставала» на глаз, и не жжёт CPU.
   */
  function updateGuide(view, dt) {
    const now = performance.now();
    const me = view.me;
    const tasks = view.showTasks ? (view.tasks || []) : [];
    const key = (view.state || '') + ':' + (view.sabotage && view.sabotage.doors ? view.sabotage.doors.join(',') : '')
      + ':' + tasks.map((t) => t.uid + (t.done ? '1' : '0')).join(',');
    const shouldWatch = !!(me && me.alive && view.state === 'play' && tasks.length);
    if (!shouldWatch) {
      guide.route = null; guide.targetUid = null;
      return null;
    }
    if (guide.route && guide.key === key && now - guide.at < 250) return guide;
    const found = nearestTaskRoute(me, tasks, (view.sabotage && view.sabotage.doors && view.sabotage.doors.length)
      ? toDoorSet(view.sabotage.doors) : null);
    guide.key = key;
    guide.at = now;
    guide.route = found ? found.route : null;
    guide.targetUid = found ? found.task.uid : null;
    guide.task = found ? found.task : null;
    guide.length = found ? found.len : 0;
    return guide;
  }

  function toDoorSet(ids) {
    const set = {};
    for (const id of ids) set[id] = true;
    return set;
  }

  function buildView() {
    const view = {
      players: [],
      youId: S.youId,
      youAreImpostor: S.isImpostor,
      me: null,
      tasks: [],
      showTasks: false,
      sabotage: null,
      state: 'play',
      roundTimer: 0,
      tasksDone: 0,
      tasksTotal: 0,
      lightsOut: false,
      commsDown: false,
      role: 'crew',
      // Камера сторожа: включена ли, сколько заряда и кого видно.
      watching: false,
      watchCharge: 0,
      watchMax: B.watchChargeMax,
      watchRoom: null,
      watchTargets: [],
    };
    if (S.mode === 'local' && S.match) {
      const match = S.match;
      view.state = match.state;
      view.roundTimer = match.roundTimer;
      view.tasksDone = M.countTasksDone(match);
      view.tasksTotal = M.countTasksTotal(match);
      view.lightsOut = M.isLightsOut(match);
      view.commsDown = M.isCommsDown(match);
      view.sabotage = {
        active: match.sabotage.active,
        timer: match.sabotage.timer,
        fixed: match.sabotage.fixed,
        doors: (match.sabotage.doors || []).slice(),
      };
      const me = M.getLocal(match);
      if (me) {
        view.role = me.isImpostor ? 'impostor' : (me.role || 'crew');
        view.watching = !!me.watching;
        view.watchCharge = me.watchCharge || 0;
        view.watchRoom = me.watchRoom || null;
        view.watchTargets = M.watchTargets(match, me).map((t) => ({ id: t.id }));
      }
      for (const p of match.players) {
        const dead = !p.alive;
        view.players.push({
          id: p.id, name: p.name, colorId: p.colorId, hex: p.hex,
          x: p.body.x, y: p.body.y, faceX: p.body.faceX, faceY: p.body.faceY,
          walkPhase: p.body.walkPhase, moving: p.body.moving,
          alive: p.alive, role: (p.isImpostor && (S.isImpostor || dead || match.state === M.STATE.END)) ? 'impostor' : 'unknown',
          venting: p.id === 'me' ? p.venting : p.venting && p.isImpostor && S.isImpostor,
          corpseX: p.alive ? null : p.corpseX, corpseY: p.alive ? null : p.corpseY,
          killedAt: p.killedAt,
        });
      }
      if (me) {
        view.me = { x: me.body.x, y: me.body.y, alive: me.alive, ghost: !me.alive };
        view.tasks = me.tasks;
        view.showTasks = !S.isImpostor && me.alive && !view.commsDown;
      }
    } else if (S.snap) {
      const snap = S.snap;
      view.state = snap.state;
      view.roundTimer = snap.roundTimer;
      view.tasksDone = snap.tasksDone;
      view.tasksTotal = snap.tasksTotal;
      view.sabotage = snap.sabotage;
      view.lightsOut = !!(snap.sabotage && snap.sabotage.active === 'lights' && !(snap.sabotage.fixed && snap.sabotage.fixed.lights));
      view.commsDown = !!(snap.sabotage && snap.sabotage.active === 'comms' && !(snap.sabotage.fixed && snap.sabotage.fixed.comms));
      for (const p of snap.players) {
        const isMe = p.id === S.youId;
        let x = p.x, y = p.y;
        if (isMe && S.ghost) { x = S.ghost.x; y = S.ghost.y; }
        else if (!isMe) {
          const ip = S.interp[p.id];
          if (ip) { x = ip.x; y = ip.y; }
        }
        view.players.push({
          id: p.id, name: p.name, colorId: p.colorId, hex: p.hex,
          x, y, faceX: p.faceX, faceY: p.faceY, walkPhase: p.walkPhase, moving: p.moving,
          alive: p.alive, role: p.role,
          venting: !!p.venting && isMe,
          corpseX: p.corpseX, corpseY: p.corpseY, killedAt: p.killedAt,
        });
      }
      // Раскрытые роли (конец игры / импостер видит своих)
      const myTaskPoints = {};
      for (const t of S.myTasks) myTaskPoints[t.uid] = true;
      view.me = view.players.find((p) => p.id === S.youId) || null;
    if (!view.me && view.players.length) view.me = view.players[Math.floor(view.players.length / 2)] || null;
      if (snap.watch) {
        // Сервер отдаёт обзор камеры только её владельцу.
        view.watching = true;
        view.watchCharge = snap.watch.charge || 0;
        view.watchRoom = snap.watch.room || null;
        view.watchTargets = (snap.watch.targets || []).slice();
      }
      if (view.me) view.role = view.me.role === 'impostor'
        ? 'impostor'
        : (view.me.role === 'engineer' || view.me.role === 'watch' ? view.me.role : 'crew');
      view.tasks = S.myTasks.map((t) => {
        const isDone = t.done;
        return { uid: t.uid, x: t.x, y: t.y, done: isDone, type: t.type, room: t.room, name: t.name, uidRef: t.uid };
      });
      view.showTasks = !S.isImpostor && !view.commsDown;
    }
    // Курс к ближайшей задаче: стрелка на HUD и линия на мини-карте.
    // Только для живого экипажа в игре: призраку и импостеру он не нужен.
    view.guide = updateGuide(view, 0);
    return view;
  }

  /* =========================================================
   *  Цикл
   * ========================================================= */
  let running = false;
  function startLoop() {
    if (running) return;
    running = true;
    S.lastFrame = performance.now();
    requestAnimationFrame(frame);
  }

  function frame(now) {
    const dt = Math.min(0.05, Math.max(0.0001, (now - S.lastFrame) / 1000));
    S.lastFrame = now;
    const uiActive = ui.screen === 'game';
    if (ui.screen === 'replay' && S.replay) {
      tickReplay(dt);
      requestAnimationFrame(frame);
      return;
    }
    if (S.mode === 'local' && S.match) {
      localTick(dt);
    }
    if (S.mode === 'online' && S.gameActive) {
      onlineTick(dt);
    }
    // Интерполяция
    const k = 1 - Math.pow(0.0008, dt);
    for (const id in S.interp) {
      const ip = S.interp[id];
      ip.x += (ip.wx - ip.x) * k;
      ip.y += (ip.wy - ip.y) * k;
    }
    const view = buildView();
    if (uiActive || S.mode) {
      const me = view.me;
      // Камера идёт за тем, кем управляет игрок: живой — телом, мёртвый — призраком.
      if (me && S.gameActive) renderer.follow(me.x, me.y, dt);
      else if (S.match) renderer.follow(ship.spawn.x, ship.spawn.y, dt);
      else if (S.snap) {
        const mine = (S.snap.players || []).find((p) => p.id === S.youId);
        if (mine) renderer.follow(mine.x, mine.y, dt);
      }
      updateCameraZoom(dt);
      renderer.updateEffects(dt);
      renderer.render(view);
      if (uiActive) {
        ui.updateHud(S.mode === 'local' ? localHudSnap() : S.snap, view.me, computeCanDo(view));
        ui.updateGuide(view.guide, view);
        if (ui.minimap && !ui.mobile) {
          ui.setCommsDown(!!view.commsDown);
          if (!view.commsDown) ui.minimap.draw(view, renderer.time);
        }
        ui.updateWatch(view);
      }
    }
    requestAnimationFrame(frame);
  }

  function updateCameraZoom(dt) {
    // Немного отдаляем при саботаже/собрании, приближаем при убийстве.
    const target = renderer.fitZoom() * (ui.screen === 'game' ? 1 : 0.96);
    renderer.cam.zoom += (target - renderer.cam.zoom) * Math.min(1, dt * 2.2);
  }

  function localHudSnap() {
    const m = S.match;
    if (!m) return null;
    const me = M.getLocal(m);
    return {
      state: m.state,
      roundTimer: m.roundTimer,
      tasksDone: M.countTasksDone(m),
      tasksTotal: M.countTasksTotal(m),
      sabotage: {
        active: m.sabotage.active, timer: m.sabotage.timer, fixed: m.sabotage.fixed,
        commsDown: !!(m.sabotage.active === 'comms' && !m.sabotage.fixed.comms),
      },
      players: m.players.map((p) => ({ id: p.id, alive: p.alive })),
      canSeeMeeting: true,
      meeting: m.meeting,
    };
  }

  function localTick(dt) {
    const match = S.match;
    if (!match) return;
    const inModal = !!ui.task;
    const inputs = {};
    const me = M.getLocal(match);
    // Мёртвый игрок летает призраком: без ввода экран навсегда замирал на трупе.
    const canControl = !!me && match.state === M.STATE.PLAY && !inModal
      && ui.screen === 'game' && !ui.meetingData;
    if (canControl) {
      const v = VP.input.getVector();
      inputs['me'] = { mx: v.mx, my: v.my };
    }
    M.tick(match, dt, inputs);
    // Запись реплея идёт сразу после тика: кадр отражает то состояние,
    // которое игрок только что увидел.
    if (S.recorder) VP.replay.record(S.recorder, match);
    processMatchEvents(match, true);
    // Показ собрания
    if (match.state === M.STATE.MEETING && match.meeting) {
      if (!localMeetingShown) {
        localMeetingShown = true;
        VP.audio.play('meeting');
        ui.showMeeting(M.serializeFor(match, 'me').meeting || buildLocalMeeting(match));
      } else {
        const data = buildLocalMeeting(match);
        ui.updateMeetingPhase(data);
        if (data.chat && data.chat.length !== (ui.meetingData && ui.meetingData.chat ? ui.meetingData.chat.length : -1)) {
          const prevLen = ui.meetingData && ui.meetingData.chat ? ui.meetingData.chat.length : 0;
          // Новая реплика в собрании — короткий сигнал, иначе в чате можно
          // пропустить обвинение в свой адрес, глядя на карту.
          if (data.chat.length > prevLen) VP.audio.play('ping');
          ui.meetingData.chat = data.chat;
          ui.renderMeetingChat(data.chat);
        }
      }
      // Боты уже проголосовали; локальный игрок — через UI.
    } else {
      if (localMeetingShown && match.state !== M.STATE.MEETING) {
        localMeetingShown = false;
        if (match.state !== M.STATE.EJECT) ui.hideMeeting();
      }
    }
    // Выброс
    if (match.state === M.STATE.EJECT) {
      // Без hideMeeting управление оставалось заблокированным: localTick
      // проверяет ui.meetingData, а его сбрасывает только «конец собрания»,
      // которого при переходе в выброс не приходит.
      if (ui.meetingData) ui.hideMeeting();
      if (!S.ejectShown) {
        S.ejectShown = true;
        const data = S.ejectData || { ejected: false };
        ui.showEject(data, () => {});
      }
    } else if (match.state === M.STATE.PLAY) {
      S.ejectShown = false;
      if (ui.meetingData) ui.hideMeeting();
      // Экран выброса держится своей анимацией; при возврате в игру его
      // нужно снять, иначе он висит поверх и блокирует клики.
      ui.hideEject();
    }
    // Звук шагов
    if (me && me.alive && me.body.moving && match.state === M.STATE.PLAY) {
      S.stepAccumulator += dt;
      if (S.stepAccumulator > 0.32) { S.stepAccumulator = 0; VP.audio.play('step'); }
    }
  }

  function buildLocalMeeting(match) {
    const m = match.meeting;
    if (!m) return null;
    const data = {
      kind: m.kind,
      starterId: m.starterId,
      victimId: m.victimId,
      phase: m.phase,
      timeLeft: m.phase === 'discuss' ? m.discussLeft : m.timeLeft,
      chat: m.chat.map((c) => ({ fromId: c.fromId, text: c.text, name: c.name || (M.getPlayer(match, c.fromId) || {}).name })),
      votes: { ...m.votes },
      myVote: m.votes.me || null,
      youId: 'me',
      youAlive: (M.getPlayer(match, 'me') || {}).alive !== false,
      votedCount: m.votedCount,
      result: m.result || null,
      alive: match.players.filter((p) => p.alive).map((p) => p.id),
      all: match.players.map((p) => ({ id: p.id, name: p.name, alive: p.alive, colorId: p.colorId, bot: p.bot })),
    };
    return data;
  }

  function onlineTick(dt) {
    if (!S.snap || !S.ghost) return;
    const meSnap = (S.snap.players || []).find((p) => p.id === S.youId);
    const canMove = S.snap.state === 'play' && meSnap && meSnap.alive && !ui.task && !ui.meetingData && ui.screen === 'game';
    const v = VP.input.getVector();
    if (canMove) {
      const speed = S.isImpostor ? B.impostorSpeed : B.crewSpeed;
      tryMoveGhost(v.mx * speed * dt, v.my * speed * dt);
    }
    // Мягкая коррекция к серверу
    if (meSnap) {
      const dx = meSnap.x - S.ghost.x, dy = meSnap.y - S.ghost.y;
      const d = Math.hypot(dx, dy);
      if (d > 110) { S.ghost.x = meSnap.x; S.ghost.y = meSnap.y; }
      else if (d > 2) {
        const f = Math.min(0.35, dt * 6);
        S.ghost.x += dx * f; S.ghost.y += dy * f;
      }
    }
    // Отправка ввода
    S.netInputTimer += dt;
    if (S.netInputTimer > 0.05) {
      S.netInputTimer = 0;
      VP.net.send({
        type: 'input',
        mx: canMove ? v.mx : 0, my: canMove ? v.my : 0,
        faceX: Math.abs(v.mx) + Math.abs(v.my) > 0.1 ? v.mx : 0,
        faceY: Math.abs(v.mx) + Math.abs(v.my) > 0.1 ? v.my : 1,
      });
    }
  }

  function tryMoveGhost(dx, dy) {
    const g = S.ghost;
    if (!g) return;
    const R = B.playerRadius;
    if (ship.isFree(g.x + dx, g.y + dy, R)) { g.x += dx; g.y += dy; return; }
    if (dx !== 0 && ship.isFree(g.x + dx, g.y, R)) { g.x += dx; return; }
    if (dy !== 0 && ship.isFree(g.x, g.y + dy, R)) { g.y += dy; }
  }

  /* =========================================================
   *  Что можно сделать сейчас
   * ========================================================= */
  function computeCanDo(view) {
    const can = { kill: false, report: false, vent: false, sabotage: false, task: false, use: false, useLabel: 'Использовать', killTimer: 0 };
    const me = view.me;
    if (!me || !me.alive) return can;
    if (view.state !== 'play') return can;
    const match = S.mode === 'local' ? S.match : null;
    const meObj = match ? M.getLocal(match) : null;
    // Убийство
    if (S.isImpostor) {
      let cdReady = true;
      if (match) {
        cdReady = match.time >= meObj.killReadyAt;
        can.killTimer = Math.max(0, meObj.killReadyAt - match.time);
      }
      const nearTarget = view.players.some((p) => p.alive && p.id !== me.id && Math.hypot(p.x - me.x, p.y - me.y) < B.killDistance + 8);
      can.kill = cdReady && nearTarget;
      can.vent = ship.vents.some((v) => Math.hypot(v.x - me.x, v.y - me.y) < 50) || !!(match && meObj && meObj.venting);
      can.sabotage = match ? (match.time >= meObj.sabotageReadyAt && !match.sabotage.active) : true;
    }
    // Отчёт
    const corpse = view.players.find((p) => !p.alive && p.corpseX != null && Math.hypot(p.corpseX - me.x, p.corpseY - me.y) < B.reportDistance);
    can.report = !!corpse && !S.isImpostor;
    // Задание
    if (!S.isImpostor && view.tasks && !view.commsDown) {
      const t = view.tasks.find((x) => !x.done && Math.hypot(x.x - me.x, x.y - me.y) < 46);
      can.task = !!t;
      S.activeTaskPoint = t || null;
    }
    // Контекстные точки
    const ctx = findContextPoint(me, view);
    if (ctx) { can.use = true; can.useLabel = ctx.label; S.contextPoint = ctx; }
    else S.contextPoint = null;
    if (S.isImpostor) can.report = false;
    return can;
  }

  function findContextPoint(me, view) {
    const sab = view.sabotage && view.sabotage.active;
    // Камера сторожа: включается у поста
    if (view.role === 'watch') {
      const c = ship.sabotagePoints.watch;
      if (Math.hypot(c.x - me.x, c.y - me.y) < 60) {
        return { type: 'watch', label: view.watching ? 'Выключить камеру' : 'Смотреть в камеру', x: c.x, y: c.y };
      }
    }
    // Аварийная кнопка
    const btn = ship.sabotagePoints.emergency;
    if (Math.hypot(btn.x - me.x, btn.y - me.y) < 70) {
      return { type: 'emergency', label: 'Собрание', x: btn.x, y: btn.y };
    }
    // Реактор
    if (sab === 'reactor') {
      for (let i = 0; i < ship.reactorPads.length; i++) {
        const pad = ship.reactorPads[i];
        if (Math.hypot(pad.x - me.x, pad.y - me.y) < 56) {
          return { type: 'reactor', index: i, label: 'Держать панель', x: pad.x, y: pad.y };
        }
      }
    }
    // Свет
    if (sab === 'lights') {
      const pt = ship.sabotagePoints.lights;
      if (Math.hypot(pt.x - me.x, pt.y - me.y) < 60) return { type: 'lights', label: 'Починить свет', x: pt.x, y: pt.y };
    }
    // Связь
    if (sab === 'comms') {
      const pt = ship.sabotagePoints.comms;
      if (Math.hypot(pt.x - me.x, pt.y - me.y) < 60) return { type: 'comms', label: 'Починить связь', x: pt.x, y: pt.y };
    }
    // Кислород
    if (sab === 'o2') {
      for (const pt of ship.sabotagePoints.o2) {
        if (Math.hypot(pt.x - me.x, pt.y - me.y) < 60) return { type: 'o2', pointId: pt.id, label: 'Ввести код', x: pt.x, y: pt.y };
      }
    }
    return null;
  }

  /* =========================================================
   *  Действия
   * ========================================================= */
  function handleHudAction(name) {
    if (!S.gameActive) return;
    const view = buildView();
    const me = view.me;
    if (!me || !me.alive) return;
    switch (name) {
      case 'kill': {
        if (!S.isImpostor) return;
        if (S.mode === 'online') VP.net.send({ type: 'action', action: { type: 'kill' } });
        else {
          const res = localAction({ type: 'kill' });
          if (!res.ok) ui.toast('Некого или рано убивать', 'warn', 1600);
        }
        break;
      }
      case 'report': {
        if (S.mode === 'online') VP.net.send({ type: 'action', action: { type: 'report' } });
        else {
          const res = localAction({ type: 'report' });
          if (!res.ok) ui.toast('Рядом нет тела', 'warn', 1400);
        }
        break;
      }
      case 'vent': {
        const match = S.mode === 'local' ? S.match : null;
        const meObj = match ? M.getLocal(match) : null;
        if (meObj && meObj.venting) {
          if (S.mode === 'online') VP.net.send({ type: 'action', action: { type: 'ventExit' } });
          else localAction({ type: 'ventExit' });
        } else {
          if (S.mode === 'online') VP.net.send({ type: 'action', action: { type: 'ventEnter' } });
          else {
            const res = localAction({ type: 'ventEnter' });
            if (!res.ok) ui.toast('Рядом нет вентиляции', 'warn', 1400);
          }
        }
        break;
      }
      case 'sabotage': {
        if (!S.isImpostor) return;
        const match = S.mode === 'local' ? S.match : null;
        if (match && match.sabotage.active) { ui.toast('Саботаж уже активен', 'warn'); return; }
        ui.openSabotageMenu((kind) => {
          if (S.mode === 'online') VP.net.send({ type: 'action', action: { type: 'sabotage', kind } });
          else localAction({ type: 'sabotage', kind });
        });
        break;
      }
      case 'task': {
        if (S.isImpostor) return;
        const t = S.activeTaskPoint;
        if (!t) { ui.toast('Подойдите к терминалу задания', 'warn', 1500); return; }
        openTaskByPoint(t);
        break;
      }
      case 'use': {
        const ctx = S.contextPoint;
        if (!ctx) return;
        if (ctx.type === 'emergency') {
          if (S.mode === 'online') VP.net.send({ type: 'action', action: { type: 'emergency' } });
          else {
            const res = localAction({ type: 'emergency' });
            if (!res.ok) ui.toast('Кнопка недоступна', 'warn');
          }
        } else if (ctx.type === 'lights') {
          const mg = VP.minigames.createLights(U.makeRng((Math.random() * 1e9) | 0));
          ui.openTask({
            title: 'Электрощит', hint: mg.hint, kicker: 'САБОТАЖ · ОСВЕЩЕНИЕ', mg,
            onSolved: () => {
              if (S.mode === 'online') VP.net.send({ type: 'action', action: { type: 'fixLights', solved: true } });
              else localAction({ type: 'fixLights' });
            },
          });
        } else if (ctx.type === 'comms') {
          const mg = VP.minigames.createWires(U.makeRng((Math.random() * 1e9) | 0));
          ui.openTask({
            title: 'Панель связи', hint: mg.hint, kicker: 'САБОТАЖ · СВЯЗЬ', mg,
            onSolved: () => {
              if (S.mode === 'online') VP.net.send({ type: 'action', action: { type: 'fixComms' } });
              else localAction({ type: 'fixComms' });
            },
          });
        } else if (ctx.type === 'o2') {
          openO2(ctx.pointId);
        } else if (ctx.type === 'reactor') {
          startReactorHold(ctx.index);
        } else if (ctx.type === 'watch') {
          handleHudAction('watch');
        }
        break;
      }
      case 'ventNext': {
        if (S.mode === 'online') VP.net.send({ type: 'action', action: { type: 'ventNext' } });
        else localAction({ type: 'ventNext' });
        break;
      }
      case 'watch': {
        // Камера включается у поста сторожа и работает, пока есть заряд.
        const on = !(S.watch && S.watch.room);
        const room = S.watch && S.watch.room ? S.watch.room : (ship.sabotagePoints.watch.room);
        if (S.mode === 'online') VP.net.send({ type: 'action', action: { type: 'watch', on, room } });
        else {
          const res = localAction({ type: 'watch', on, room });
          if (!res.ok) ui.toast(on ? 'Камера разряжена или роль не ваша' : 'Камера уже выключена', 'warn', 1600);
        }
        break;
      }
      default: break;
    }
  }

  function openTaskByPoint(t) {
    const rng = U.makeRng(U.hashString(t.uid + '|' + (S.match ? S.match.seed : 'x')));
    const mg = VP.minigames.create(t.type, rng);
    const meta = VP.data.TASK_META[t.type] || { name: 'Задание' };
    ui.openTask({
      title: meta.name, hint: meta.hint, kicker: 'ЗАДАНИЕ · ' + ((t.name || '').replace(/^.*?в /i, '') || '').toUpperCase(), mg,
      onSolved: () => {
        if (S.mode === 'online') VP.net.send({ type: 'action', action: { type: 'taskComplete', uid: t.uid } });
        else {
          localAction({ type: 'taskComplete', uid: t.uid });
          const my = S.myTasks.find((x) => x.uid === t.uid);
          if (my) my.done = true;
        }
        ui.toast('Задание выполнено', 'good', 1800);
      },
    });
  }

  function openO2(pointId) {
    const match = S.match;
    let code = '0000';
    if (match && match.o2Codes[pointId]) code = match.o2Codes[pointId];
    else if (S.snap && S.snap.o2Codes ? S.snap.o2Codes[pointId] : false) code = S.snap.o2Codes[pointId];
    // В онлайне код приходит событием o2Open; здесь — запрос.
    if (S.mode === 'online') {
      VP.net.send({ type: 'action', action: { type: 'o2Open', pointId } });
      ui.toast('Запрос кода…', 'warn', 1400);
      return;
    }
    const mg = ui.makeO2Game(code);
    ui.openTask({
      title: 'Кислород', hint: 'Введите код герметизации с панели', kicker: 'САБОТАЖ · O₂', mg,
      onSolved: () => {
        localAction({ type: 'o2Solve', pointId, code });
      },
    });
  }

  function startReactorHold(index) {
    let holding = false;
    let done = false;
    const send = (h) => {
      if (S.mode === 'online') VP.net.send({ type: 'action', action: { type: 'reactorPad', index, holding: h } });
      else {
        M.setReactorPad(S.match, M.getLocal(S.match), index, h);
        processMatchEvents(S.match, true);
      }
    };
    const overlay = document.createElement('div');
    overlay.className = 'modal';
    overlay.innerHTML = `
      <div class="modal-panel reactor-hold-panel">
        <div class="modal-kicker">САБОТАЖ · РЕАКТОР</div>
        <h2 style="margin:6px 0 4px">УДЕРЖИВАЙТЕ ПАНЕЛЬ</h2>
        <p style="color:var(--text-dim);font-size:13px">Не отпускайте, пока напарник не удержит вторую панель.</p>
        <div class="reactor-ring" id="reactorRing"><span>ДЕРЖАТЬ</span></div>
        <button class="ghost sm" id="reactorClose">ЗАКРЫТЬ</button>
      </div>`;
    document.body.appendChild(overlay);
    const ring = overlay.querySelector('#reactorRing');
    const start = () => { if (!holding) { holding = true; send(true); ring.classList.add('active'); } };
    const stop = () => { if (holding) { holding = false; send(false); ring.classList.remove('active'); } };
    // Кадр проверки живёт ровно столько, сколько панель на экране.
    // Раньше requestAnimationFrame(check) продолжал крутиться после
    // закрытия панели: кадр за кадром без выхода, до перезагрузки вкладки.
    let raf = 0;
    const closeOverlay = () => {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      root.removeEventListener('pointerup', stop);
      if (overlay.parentNode) overlay.remove();
    };
    ring.addEventListener('pointerdown', (e) => { e.preventDefault(); start(); });
    root.addEventListener('pointerup', stop);
    overlay.querySelector('#reactorClose').addEventListener('click', () => { stop(); closeOverlay(); });
    // Авто-закрытие когда саботаж устранён
    const check = () => {
      raf = 0;
      if (!overlay.parentNode) return;
      const sab = S.mode === 'local' ? (S.match && S.match.sabotage.active) : (S.snap && S.snap.sabotage && S.snap.sabotage.active);
      if (sab !== 'reactor') { stop(); closeOverlay(); return; }
      raf = requestAnimationFrame(check);
    };
    raf = requestAnimationFrame(check);
  }

  /* =========================================================
   *  Ввод с клавиатуры
   * ========================================================= */
  function bindKeys() {
    VP.input.setEnabled(true);
    const loop = () => {
      const presses = VP.input.consumePresses();
      for (const code of presses) {
        if (code === 'Escape') {
          if (ui.task) { ui.closeTask(); continue; }
          if (document.getElementById('sabModal')) { document.getElementById('sabModal').remove(); continue; }
          if (!$('helpModal').classList.contains('hidden')) { ui.closeHelp(); continue; }
        }
        if (code === 'KeyM') {
          const on = !VP.audio.enabled;
          VP.audio.setEnabled(on);
          $('btnSound').textContent = on ? '🔊' : '🔇';
          $('btnSound').classList.toggle('off', !on);
          continue;
        }
        if (!S.gameActive || ui.screen !== 'game') continue;
        if (ui.task) {
          if (ui.task.type === 'hold' && (code === 'KeyE' || code === 'Space')) ui.task.press();
          continue;
        }
        if (ui.meetingData) {
          if (code === 'Digit1' && ui.meetingData.phase === 'vote') ui.cb.onVote && ui.cb.onVote('skip');
          continue;
        }
        if (code === 'KeyE') {
          const view = buildView();
          const can = computeCanDo(view);
          if (S.isImpostor) handleHudAction('kill');
          else if (can.use) handleHudAction('use');
          else if (can.report) handleHudAction('report');
          else if (can.task) handleHudAction('task');
        }
        if (code === 'KeyR') handleHudAction('report');
        if (code === 'KeyQ') handleHudAction('vent');
        if (code === 'KeyS') handleHudAction('sabotage');
        if (code === 'Tap' && S.isImpostor) {
          // тап по правой половине экрана
        }
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    root.addEventListener('keyup', (e) => {
      if (e.code === 'KeyE' && ui.task && ui.task.type === 'hold' && ui.task.release) ui.task.release();
      if (e.code === 'Space' && ui.task && ui.task.type === 'hold' && ui.task.release) ui.task.release();
    });
  }
  const $ = (id) => document.getElementById(id);

  /* =========================================================
   *  Освещение/звук
   * ========================================================= */
  function updateLighting() {
    // Место для будущих эффектов (например, луча от игрока).
  }

  /* =========================================================
   *  Старт
   * ========================================================= */
  function boot() {
    loadProfile();
    renderer.buildFloor();
    renderer.buildStars();
    renderer.resize();
    renderer.cam.x = ship.spawn.x;
    renderer.cam.y = ship.spawn.y;
    ui.showScreen('menu');
    initNet();
    bindKeys();
    // Без этого канвас оставался стартового размера: на телефоне поворот
    // экрана давал обрезанную карту и джойстик не там, где палец.
    let resizeTimer = 0;
    root.addEventListener('resize', () => {
      // На мобильных resize приходит пачкой при скрытии адресной строки.
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        renderer.resize();
        if (ui.screen === 'game') updateCameraZoom(1);
      }, 80);
    });
    root.addEventListener('orientationchange', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => renderer.resize(), 150);
    });
    // Первый клик разблокирует аудио
    const once = () => {
      VP.audio.unlock();
      VP.audio.setEnabled(S.soundsEnabled);
      root.removeEventListener('pointerdown', once);
      root.removeEventListener('keydown', once);
    };
    root.addEventListener('pointerdown', once);
    root.addEventListener('keydown', once);
    // Идём в игровой цикл сразу — меню рисует DOM, canvas пуст
    startLoop();
    // Заголовок вкладки + подсказки
    setInterval(() => {
      if (S.mode === 'online') {
        if (!VP.net.connected) ui.setConnStatus('● переподключение…', 'bad');
        else if (ui.screen === 'menu') ui.setConnStatus('● онлайн: соединение активно', 'ok');
      }
    }, 3000);
  }

  /* Небольшой хук для отладки и автотестов (не влияет на игру). */
  VP.game = {
    get state() { return S; },
    refreshRank, awardMatch, rankForServer,
    openReplay, closeReplay, tickReplay, refreshReplayHud, saveReplay, loadReplay,
    // Для тестов: перечитать профиль из localStorage, как при старте.
    loadProfileForTest: () => loadProfile(),
    startLocal, localAction, handleHudAction, buildView, computeCanDo, openTaskByPoint,
    showEnd, showEndFromSnap, renderer, ui, startReactorHold,
    // Для тестов: один кадр игрового цикла без requestAnimationFrame.
    // Явный шаг: передаём накопленное время, а не now — frame() считает
    // dt как разницу с S.lastFrame.
    stepFrame: (dt) => {
      const step = dt == null ? 0.01667 : dt;
      S.lastFrame -= step * 1000;
      frame(performance.now());
    },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
