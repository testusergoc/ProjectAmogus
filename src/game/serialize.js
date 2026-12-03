/* ============================================================
 *  VOID PROTOCOL — serialize.js
 *  Единый формат снапшота для сервера и локальной игры.
 *  Скрывает роли и позиции трупов от тех, кому не положено.
 * ============================================================ */
(function (root) {
  'use strict';
  const VP = (root.VP = root.VP || {});

  function playerColor(p) { return p.hex; }

  function serializePlayer(p, match, viewer, showAll) {
    const reveal = showAll || !p.alive || match.state === VP.match.STATE.END;
    const ended = match.state === VP.match.STATE.END;
    return {
      id: p.id,
      name: p.name,
      colorId: p.colorId,
      hex: p.hex,
      x: Math.round(p.body.x * 10) / 10,
      y: Math.round(p.body.y * 10) / 10,
      faceX: Math.round((p.body.faceX || 0) * 100) / 100,
      faceY: Math.round((p.body.faceY || 1) * 100) / 100,
      walkPhase: Math.round((p.body.walkPhase || 0) * 100) / 100,
      moving: !!p.body.moving,
      alive: !!p.alive,
      // Инженер виден всем: это не тайная роль, а полезная информация
      // для экипажа (кто чинит) и для саботажника (кого убивать первым).
      // Инженер — не тайная роль: его видят все, это информация для
      // координации экипажа и мишень для саботажника. Сторож, наоборот,
      // знает о себе только сам: иначе саботажник сразу видит, за кем следить.
      role: p.isImpostor
        ? (reveal ? 'impostor' : 'unknown')
        : (p.role === VP.data.ROLE.ENGINEER ? 'engineer'
          : (p.role === VP.data.ROLE.WATCH
            ? (ended || (viewer && viewer.id === p.id) ? 'watch' : 'unknown')
            : (reveal ? 'crew' : 'unknown'))),
      venting: viewer && p.id === viewer.id ? !!p.venting : false,
      hidden: !!p.venting && !(viewer && p.id === viewer.id),
      // Math.round(null) === 0: труп «в углу карты» появлялся у игроков без
      // оставленного трупа (вышедшие, ещё не убитые). Оставляем null.
      corpseX: p.alive || p.corpseX == null ? null : Math.round(p.corpseX),
      corpseY: p.alive || p.corpseY == null ? null : Math.round(p.corpseY),
      killedAt: p.alive ? null : p.killedAt,
      // Косметика: шапка куплена по уровню и видна всем. На логику не влияет.
      hat: p.hat == null ? 0 : p.hat,
      // Заряд камеры знает только сам сторож: остальным незачем.
      watchCharge: viewer && p.id === viewer.id ? Math.round((p.watchCharge || 0) * 10) / 10 : null,
      watching: viewer && p.id === viewer.id ? !!p.watching : false,
      watchRoom: viewer && p.id === viewer.id ? (p.watchRoom || null) : null,
      bot: !!p.bot,
      disconnected: !!p.disconnected,
      ejected: !!p.ejected,
      tasksDone: viewer && p.id === viewer.id ? (p.tasks || []).filter((t) => t.done).length : null,
      tasksTotal: viewer && p.id === viewer.id ? (p.tasks || []).length : null,
    };
  }

  function serializeSabotage(match) {
    return {
      active: match.sabotage.active,
      timer: Math.round(match.sabotage.timer * 10) / 10,
      fixed: Object.assign({}, match.sabotage.fixed),
      pads: match.sabotage.pads.slice(),
      // Какие гермодвери заперты — клиенту нужно рисовать створки.
      doors: (match.sabotage.doors || []).slice(),
      // Связь: клиент прячет карту, задания и мини-карту.
      commsDown: match.sabotage.active === 'comms' && !match.sabotage.fixed.comms,
    };
  }

  function tallyVotes(votes) {
    const tally = {};
    for (const target of Object.values(votes || {})) {
      if (!target || target === 'skip') continue;
      tally[target] = (tally[target] || 0) + 1;
    }
    return tally;
  }

  function serializeMeeting(match, viewerId) {
    const m = match.meeting;
    if (!m) return null;
    const viewer = viewerId ? match.players.find((p) => p.id === viewerId) : null;
    return {
      kind: m.kind,
      starterId: m.starterId,
      victimId: m.victimId,
      phase: m.phase,
      timeLeft: Math.round(m.timeLeft * 10) / 10,
      discussLeft: Math.round(m.discussLeft * 10) / 10,
      chat: m.chat.map((c) => ({ fromId: c.fromId, text: c.text, name: c.name || null })),
      // Полный список голосов остаётся на сервере; клиент видит только счётчики.
      tally: tallyVotes(m.votes),
      myVote: viewerId ? (m.votes[viewerId] || null) : null,
      youId: viewerId || null,
      youAlive: viewer ? !!viewer.alive : null,
      votedCount: m.votedCount,
      result: m.result || null,
      alive: match.players.filter((p) => p.alive).map((p) => p.id),
      all: match.players.map((p) => ({ id: p.id, name: p.name, alive: p.alive, colorId: p.colorId, bot: p.bot })),
    };
  }

  /** Полный снапшот для конкретного зрителя. */
  function buildSnapshot(match, viewerId) {
    const viewer = viewerId ? VP.match.getPlayer(match, viewerId) : null;
    const showAll = !!(viewer && viewer.isImpostor) || match.state === VP.match.STATE.END;
    return {
      t: Math.round(match.time * 100) / 100,
      state: match.state,
      roundTimer: Math.round(match.roundTimer * 10) / 10,
      tasksDone: VP.match.countTasksDone(match),
      tasksTotal: VP.match.countTasksTotal(match),
      youId: viewerId,
      youAreImpostor: !!(viewer && viewer.isImpostor),
      aliveCrew: VP.match.aliveCrew(match),
      aliveImpostors: VP.match.aliveImpostors(match),
      players: match.players.map((p) => serializePlayer(p, match, viewer, showAll)),
      sabotage: serializeSabotage(match),
      impostorIds: showAll ? match.impostorIds.slice() : [],
      result: match.result ? { winner: match.result.winner, reason: match.result.reason } : null,
      meeting: serializeMeeting(match, viewerId),
      // Камера: только владельцу и только когда она включена.
      watch: (() => {
        if (!viewer || !viewer.watching) return null;
        return {
          room: viewer.watchRoom,
          charge: Math.round((viewer.watchCharge || 0) * 10) / 10,
          max: VP.data.BALANCE.watchChargeMax,
          targets: VP.match.watchTargets(match, viewer).map((t) => ({ id: t.id })),
        };
      })(),
    };
  }

  VP.serialize = { playerColor, serializePlayer, serializeSabotage, serializeMeeting, tallyVotes, buildSnapshot };
})(typeof window !== 'undefined' ? window : globalThis);
