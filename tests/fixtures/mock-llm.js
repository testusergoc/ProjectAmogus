// Mock-сервер «модели»: отвечает по протоколу OpenAI, знает все стадии конвейера.
/* Детерминированная «модель» для автотестов пайплайна: отвечает по стадиям
   конвейера, не ходит в сеть. Порт 18080. */
const http = require('http');
const state = { stage: 0 };
function plan() {
  return JSON.stringify({
    understanding: 'Добавить модуль статистики матча и его тест.',
    risks: ['Не сломать экспорт VP'],
    steps: [
      { title: 'Новый модуль статистики', detail: 'Создать src/game/stats.js с функциями collect и summary.', files: ['src/game/stats.js'], acceptance: 'Модуль экспортирует VP.stats' },
      { title: 'Тест модуля', detail: 'Проверить подсчёт по сценарию.', files: ['tests/stats.test.js'], acceptance: 'node --test зелёный' }
    ]
  });
}
const statsSrc = `(function (root) {
  'use strict';
  const VP = (root.VP = root.VP || {});
  function collect(match) {
    const players = (match && match.players) || [];
    const kills = players.reduce((a, p) => a + ((p.stats && p.stats.kills) || 0), 0);
    return { players: players.length, kills };
  }
  function summary(match) {
    const c = collect(match);
    return c.players + ' игроков, ' + c.kills + ' убийств';
  }
  VP.stats = { collect, summary };
})(typeof window !== 'undefined' ? window : globalThis);
`;
const statsTest = `const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
require(path.join(__dirname, '..', 'src', 'core', 'util.js'));
require(path.join(__dirname, '..', 'src', 'game', 'stats.js'));
const VP = globalThis.VP;
test('collect считает игроков и убийства', () => {
  const match = { players: [ { stats: { kills: 2 } }, { stats: { kills: 1 } } ] };
  assert.deepStrictEqual(VP.stats.collect(match), { players: 2, kills: 3 });
});
test('summary форматирует', () => {
  assert.strictEqual(VP.stats.summary({ players: [{}] }), '1 игроков, 0 убийств');
});
`;
http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => body += c);
  req.on('end', () => {
    const payload = JSON.parse(body || '{}');
    const sys = (payload.messages || []).map(m => m.content).join('\n');
    let content = 'ok';
    if (sys.includes('АРХИТЕКТОР')) content = plan();
    else if (sys.includes('КОДЕР')) {
      const isTest = /ШАГ ПЛАНА:\s*[\s\S]*Тест модуля/.test(sys) || sys.includes('Проверить подсчёт');
      content = JSON.stringify({ summary: 'написан код', files: [ isTest ? { path: 'tests/stats.test.js', language: 'js', content: statsTest } : { path: 'src/game/stats.js', language: 'js', content: statsSrc } ], edits: [], howToCheck: 'node --test tests' });
    }
    else if (sys.includes('ПОЧИНЩИК')) {
      // Починщик «исправляет» — отдаёт тот же рабочий код.
      content = JSON.stringify({ summary: 'исправлено', files: [ { path: 'src/game/stats.js', content: statsSrc } ], edits: [] });
    }
    else if (sys.includes('РЕВЬЮЕР')) content = JSON.stringify({ verdict: 'ok', issues: [] });
    else if (sys.includes('ЛЕТОПИСЕЦ')) content = JSON.stringify({ commitTitle: 'feat(stats): модуль статистики матча', commitBody: 'Добавлен сбор и вывод статистики.', prSummary: 'Модуль статистики матча с тестами.' });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: 'mock', model: 'mock-coder', choices: [{ message: { role: 'assistant', content } }], usage: { total_tokens: 100 } }));
  });
}).listen(18080, () => console.log('mock llm on 18080'));

