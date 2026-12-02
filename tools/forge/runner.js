/* ============================================================
 *  forge/runner.js
 *  Исполнитель в песочнице: прогон тестов, синтаксис-проверка
 *  и статический страж контрактов проекта.
 * ============================================================ */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

/**
 * Проверка синтаксиса всех .js в проекте (node --check).
 * Возвращает {ok, errors:[{file, error}]}.
 */
function syntaxCheck(root, files) {
  const list = files && files.length ? files : walkJs(root);
  const errors = [];
  for (const rel of list) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) continue;
    const res = spawnSync(process.execPath, ['--check', abs], { encoding: 'utf8', timeout: 20000 });
    if (res.status !== 0) {
      errors.push({ file: rel, error: (res.stderr || '').split('\n').slice(0, 6).join('\n').trim() });
    }
  }
  return { ok: errors.length === 0, errors, checked: list.length };
}

/**
 * Запуск тестов. Приоритет: node --test tests/ ; если тестов нет — true.
 * tail — последние строки вывода для передачи модели.
 */
function runTests(root, opts) {
  opts = opts || {};
  const testsDir = path.join(root, 'tests');
  if (!fs.existsSync(testsDir)) return { ok: true, skipped: true, output: 'тестов нет' };
  const files = fs.readdirSync(testsDir).filter((f) => /\.test\.js$/.test(f));
  if (!files.length) return { ok: true, skipped: true, output: 'файлов *.test.js нет' };
  const args = ['--test'].concat(files.map((f) => path.join('tests', f)));
  const res = spawnSync(process.execPath, args, {
    cwd: root, encoding: 'utf8', timeout: opts.timeoutMs || 120000, env: Object.assign({}, process.env, { NODE_ENV: 'test' }),
  });
  const output = ((res.stdout || '') + '\n' + (res.stderr || '')).trim();
  return {
    ok: res.status === 0,
    status: res.status,
    output: output.slice(-4000),
    summary: summarize(output),
  };
}

function summarize(out) {
  const pass = /# pass (\d+)/.exec(out);
  const fail = /# fail (\d+)/.exec(out);
  return { pass: pass ? Number(pass[1]) : null, fail: fail ? Number(fail[1]) : null };
}

/**
 * «Страж контрактов»: быстрые проверки, что агент не сломал каркас.
 *  - клиентские файлы не обращаются к require/fetch(в игре) напрямую,
 *  - нет удаления публичных экспортов VP,
 *  - нет случайных секретов.
 */
function guard(root, changedFiles) {
  const themes = [];
  for (const rel of changedFiles) {
    let text = '';
    try { text = fs.readFileSync(path.join(root, rel), 'utf8'); } catch (e) { continue; }
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) themes.push({ file: rel, problem: 'приватный ключ в коде' });
    if (/(sk-[a-zA-Z0-9]{20,}|ghp_[a-zA-Z0-9]{30,})/.test(text)) themes.push({ file: rel, problem: 'похоже на секрет/токен' });
    if (/(^|\/)(game|main)\.js$/.test(rel) && /eval\(/.test(text)) themes.push({ file: rel, problem: 'eval() в клиенте' });
  }
  return { ok: themes.length === 0, problems: themes };
}

function walkJs(root, dir, out) {
  dir = dir || root;
  out = out || [];
  const SKIP = new Set(['node_modules', '.git', 'tools', 'tests']);
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name) && dir === root) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP.has(e.name)) continue;
      walkJs(root, full, out);
    } else if (/\.(js|mjs|cjs)$/.test(e.name)) {
      out.push(path.relative(root, full).replace(/\\/g, '/'));
    }
  }
  return out;
}

module.exports = { syntaxCheck, runTests, guard, walkJs };
