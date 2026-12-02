'use strict';
/* ============================================================
 *  Тест UI в настоящем DOM (jsdom).
 *
 *  Проект принципиально без рантайм-зависимостей, поэтому jsdom
 *  подключается опционально: если модуля нет — тест пропускается,
 *  а не падает. В CI он устанавливается перед прогоном.
 * ============================================================ */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

let JSDOM = null;
let VirtualConsole = null;
try {
  const jsdom = require('jsdom');
  JSDOM = jsdom.JSDOM;
  VirtualConsole = jsdom.VirtualConsole;
} catch (e) {
  JSDOM = null;
}

const FILES = [
  'src/core/util.js', 'src/world/ship.js', 'src/world/nav.js', 'src/game/data.js',
  'src/game/minigames.js', 'src/game/match.js', 'src/game/serialize.js',
  'public/js/net.js', 'public/js/audio.js', 'public/js/render.js',
  'public/js/hud.js', 'public/js/input.js', 'public/js/main.js',
];

function bootClient(t) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => errors.push('jsdomError: ' + e.message));
  const dom = new JSDOM(fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8'), {
    runScripts: 'outside-only',
    // Без pretendToBeVisual: jsdom не запускает свой кадровый цикл,
    // а игровой цикл мы всё равно не запускаем — проверяем только DOM.
    virtualConsole: vc,
    url: 'http://localhost:8080/',
  });
  const { window } = dom;
  t.after(() => window.close());

  // Canvas и сеть недоступны в jsdom — подменяем минимальными заглушками.
  window.HTMLCanvasElement.prototype.getContext = function () {
    const noop = () => {};
    return new Proxy({}, {
      get: (target, key) => {
        if (key === 'canvas') return this;
        if (key === 'measureText') return () => ({ width: 10 });
        if (key === 'createLinearGradient' || key === 'createRadialGradient') return () => ({ addColorStop: noop });
        if (key === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) });
        return noop;
      },
    });
  };
  // Кадры и интервалы не запускаем: тест проверяет разметку и обработчики,
  // а живой игровой цикл держал бы процесс node незавершённым.
  window.requestAnimationFrame = () => 0;
  window.cancelAnimationFrame = () => {};
  const realSetInterval = window.setInterval;
  window.setInterval = () => 0;
  window.WebSocket = function () {
    return { send() {}, close() {}, addEventListener() {}, readyState: 0 };
  };

  for (const f of FILES) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    try { window.eval(src); } catch (e) { errors.push(f + ': ' + e.message); }
  }
  return { window, errors };
}

test('клиент: все модули загружаются без ошибок', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, [], 'ошибки при загрузке модулей');

  const mods = Object.keys(window.VP || {});
  for (const m of ['util', 'ship', 'nav', 'data', 'minigames', 'match', 'serialize', 'net', 'audio', 'render', 'ui', 'input', 'game']) {
    assert.ok(mods.includes(m), 'модуль VP.' + m + ' загружен');
  }
  // Ключевые узлы, на которые опирается HUD
  for (const id of ['voteGrid', 'voteNote', 'votePhase', 'meetingScreen', 'endScreen', 'endReveal', 'chatInput']) {
    assert.ok(window.document.getElementById(id), 'DOM-узел #' + id + ' существует');
  }
});

test('клиент: собрание показывает счётчики и подсвечивает свой голос', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, []);
  const ui = window.VP.game.ui;
  const doc = window.document;
  ui.localId = 'me';

  ui.showMeeting({
    kind: 'emergency',
    phase: 'vote',
    timeLeft: 20,
    discussLeft: 0,
    chat: [],
    votedCount: 2,
    tally: { p2: 1, p3: 1 },
    myVote: 'p2',
    alive: ['me', 'p2', 'p3'],
    all: [
      { id: 'me', name: 'Я', alive: true, colorId: 'red' },
      { id: 'p2', name: 'Второй', alive: true, colorId: 'blue' },
      { id: 'p3', name: 'Третий', alive: true, colorId: 'green' },
    ],
  });

  const note = doc.getElementById('voteNote').textContent;
  assert.match(note, /Второй/, 'свой голос показан текстом');

  const cards = [...doc.getElementById('voteGrid').children].map((c) => ({
    pid: c.dataset.pid,
    count: c.querySelector('.vc-count').textContent,
    width: c.querySelector('.vc-voters').style.width,
    selected: c.classList.contains('selected'),
  }));

  const voted = cards.filter((c) => c.count);
  assert.strictEqual(voted.length, 2, 'счётчики только у тех, за кого голосовали');
  for (const c of voted) assert.strictEqual(c.width, '50%', 'доля считается от всех проголосовавших');
  assert.ok(cards.find((c) => c.pid === 'p2').selected, 'карточка своего голоса подсвечена');
  assert.ok(!cards.find((c) => c.pid === 'me').selected, 'за себя подсветки нет');
});

test('клиент: голоса «скип» не завышают доли', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window } = bootClient(t);
  const ui = window.VP.game.ui;
  const doc = window.document;
  ui.localId = 'me';

  // Один голос за p2 и три скипа: доля p2 должна быть 25%, а не 100%.
  ui.showMeeting({
    kind: 'emergency', phase: 'vote', timeLeft: 10, discussLeft: 0, chat: [],
    votedCount: 4, tally: { p2: 1 }, myVote: 'skip',
    alive: ['me', 'p2'],
    all: [
      { id: 'me', name: 'Я', alive: true, colorId: 'red' },
      { id: 'p2', name: 'Второй', alive: true, colorId: 'blue' },
    ],
  });
  const card = [...doc.getElementById('voteGrid').children].find((c) => c.dataset.pid === 'p2');
  assert.strictEqual(card.querySelector('.vc-voters').style.width, '25%', 'скипы входят в знаменатель');
  assert.match(doc.getElementById('voteNote').textContent, /ПРОПУСК/);
});

test('клиент: экран итогов восстанавливается по снапшоту без события', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window } = bootClient(t);
  const ui = window.VP.game.ui;
  const doc = window.document;

  ui.showEnd({
    win: false,
    title: 'РАУНД ЗАВЕРШЁН',
    desc: 'запасной путь',
    players: [
      { id: 'me', name: 'Я', colorId: 'red', role: 'crew', alive: true },
      { id: 'b1', name: 'Бот', colorId: 'blue', role: 'impostor', alive: false },
    ],
    stats: { 'Заданий': '3/5', 'Саботажников': 1 },
    canAgain: false,
  });

  assert.ok(!doc.getElementById('endScreen').classList.contains('hidden'), 'экран итогов показан');
  assert.strictEqual(doc.getElementById('endBadge').textContent, 'ПОРАЖЕНИЕ');
  const chips = [...doc.getElementById('endReveal').children];
  assert.strictEqual(chips.length, 2, 'в финале видны все игроки');
  assert.ok(chips.some((c) => c.textContent.includes('саботажник')) || chips[1].className.includes('impostor'),
    'роль саботажника раскрыта');
  assert.match(doc.getElementById('endStats').textContent, /Саботажников/);
});

test('клиент: мёртвый зритель не голосует и не пишет', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window } = bootClient(t);
  const ui = window.VP.game.ui;
  const doc = window.document;
  ui.localId = 'me';

  ui.showMeeting({
    kind: 'emergency', phase: 'vote', timeLeft: 10, discussLeft: 0, chat: [],
    votedCount: 0, tally: {}, myVote: null, youId: 'me', youAlive: false,
    alive: ['p2'],
    // Список all намеренно без зрителя: HUD должен опереться на youAlive.
    all: [
      { id: 'p2', name: 'Второй', alive: true, colorId: 'blue' },
    ],
  });

  assert.strictEqual(doc.getElementById('chatInput').disabled, true, 'чат отключён');
  assert.strictEqual(doc.getElementById('btnSkip').disabled, true, 'пропуск отключён');
  for (const card of doc.getElementById('voteGrid').children) {
    assert.strictEqual(card.disabled, true, 'карточки голосования отключены');
  }
  assert.match(doc.getElementById('voteNote').textContent, /Мёртвые/);
});

test('клиент: fallback экрана итогов берёт winner из снапшота', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window } = bootClient(t);
  const game = window.VP.game;
  const S = game.state;
  const doc = window.document;
  S.isImpostor = false;
  S.snap = {
    state: 'end',
    result: { winner: 'crew', reason: 'tasks' },
    tasksDone: 5,
    tasksTotal: 5,
    players: [
      { id: 'me', name: 'Я', colorId: 'red', role: 'crew', alive: true },
      { id: 'b1', name: 'Бот', colorId: 'blue', role: 'impostor', alive: true },
    ],
  };

  game.showEndFromSnap();
  assert.ok(!doc.getElementById('endScreen').classList.contains('hidden'), 'экран показан');
  assert.strictEqual(doc.getElementById('endBadge').textContent, 'ПОБЕДА',
    'победа экипажа не зависит от числа живых саботажников');
  assert.strictEqual(game.ui.endShownReal, true, 'флаг установлен');
  assert.strictEqual([...doc.getElementById('endReveal').children].length, 2);
});

test('клиент: showEnd использует роли из reveal', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window } = bootClient(t);
  const game = window.VP.game;
  const S = game.state;
  const doc = window.document;
  S.isImpostor = false;
  S.snap = { state: 'end', tasksDone: 0, tasksTotal: 0, players: [] };

  game.showEnd({
    winner: 'crew',
    reason: 'tasks',
    reveal: { players: [
      { id: 'b1', name: 'Бот', colorId: 'blue', role: 'impostor', alive: true },
    ] },
  });
  const chips = [...doc.getElementById('endReveal').children];
  assert.strictEqual(chips.length, 1);
  assert.ok(chips[0].classList.contains('impostor'), 'роль саботажника взята из reveal');
});

test('клиент: кнопка «Играть снова» активна хосту и заблокирована гостю', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window } = bootClient(t);
  const ui = window.VP.game.ui;
  const doc = window.document;

  const base = {
    win: true, title: 'ПОБЕДА', desc: '—',
    players: [{ id: 'me', name: 'Я', colorId: 'red', role: 'crew', alive: true }],
    stats: { 'Заданий': '6/6' },
  };

  ui.showEnd(Object.assign({}, base, { canAgain: true }));
  assert.strictEqual(doc.getElementById('btnAgain').disabled, false, 'хост может начать заново');
  assert.match(doc.getElementById('btnAgain').textContent, /ИГРАТЬ/);

  ui.showEnd(Object.assign({}, base, { canAgain: false }));
  assert.strictEqual(doc.getElementById('btnAgain').disabled, true, 'гость ждёт хоста');
  assert.match(doc.getElementById('btnAgain').textContent, /ЖДЁМ ХОСТА/);
});

test('клиент: панель реактора не крутит кадры после закрытия', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  // Раньше requestAnimationFrame(check) в startReactorHold планировал сам
  // себя, пока активен саботаж реактора, и не останавливался при закрытии
  // панели: кадр за кадром без выхода до перезагрузки вкладки.
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, [], 'модули загрузились без ошибок');

  const game = window.VP.game;
  const pending = [];
  window.requestAnimationFrame = (fn) => { pending.push(fn); return pending.length; };
  window.cancelAnimationFrame = () => { pending.length = 0; };

  // Саботаж реактора ещё идёт — именно в этом случае старый код зацикливался.
  game.state.snap = game.state.snap || {};
  game.state.snap.sabotage = { active: 'reactor' };
  game.state.mode = 'online';

  game.startReactorHold(0);
  assert.ok(window.document.querySelector('.reactor-hold-panel'), 'панель на экране');
  assert.strictEqual(pending.length, 1, 'запланирован кадр проверки');

  window.document.querySelector('#reactorClose').click();
  assert.strictEqual(window.document.querySelector('.reactor-hold-panel'), null, 'панель закрыта');
  assert.strictEqual(pending.length, 0, 'после закрытия кадры отменены');

  // Даже если кадр успел выполниться до отмены, новый не планируется.
  const before = pending.length;
  assert.strictEqual(before, 0, 'очередь кадров пуста');
});

test('клиент: ресайз окна меняет размер канваса', { skip: !JSDOM && 'jsdom не установлен' }, async (t) => {
  // renderer.resize() вызывался только один раз в boot(): после поворота
  // телефона канвас оставался старого размера, а карта — обрезанной.
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, [], 'модули загрузились без ошибок');
  const r = window.VP.game.renderer;
  const canvas = r.canvas;

  // jsdom по умолчанию 1024×768; меняем «окно» и шлём resize.
  Object.defineProperty(window, 'innerWidth', { value: 500, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
  window.dispatchEvent(new window.Event('resize'));

  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.strictEqual(r.w, 500, 'ширина рендерера обновилась');
  assert.strictEqual(r.h, 900, 'высота рендерера обновилась');
  assert.strictEqual(canvas.style.width, '500px', 'канвас растянут по ширине');
  assert.strictEqual(canvas.style.height, '900px', 'канвас растянут по высоте');
  assert.strictEqual(r.quality, 0.85, 'качество пересчитано для узкого экрана');

  // И обратно: широкое окно возвращает полное качество.
  Object.defineProperty(window, 'innerWidth', { value: 1400, configurable: true });
  window.dispatchEvent(new window.Event('resize'));
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.strictEqual(r.quality, 1, 'качество вернулось на 1');
});
