/* ============================================================
 *  forge/pipeline.js
 *  Мультиагентный конвейер: Архитектор → Кодер → Ревьюер →
 *  Починщик → Тесты → Летописец.
 *
 *  Каждый шаг виден в журнале (onEvent), любое падение тестов
 *  откатывается или уходит на починку. По умолчанию изменения
 *  на диске остаются — их видно в интерфейсе, а применяет/
 *  коммитит человек кнопкой.
 * ============================================================ */
'use strict';

const path = require('path');
const fs = require('fs');
const { Sandbox } = require('./sandbox');
const { AGENTS, getUserPrompt } = require('./agents');
const llm = require('./llm');
const runner = require('./runner');
const { PROVIDERS, pick } = require('./providers');

const TEST_EXAMPLE = `// Пример стиля тестов проекта (node:test, без зависимостей)
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
require(path.join(__dirname, '..', 'src', 'core', 'util.js'));
require(path.join(__dirname, '..', 'src', 'game', 'my-module.js'));
const VP = globalThis.VP;

test('описание проверки', () => {
  assert.strictEqual(VP.myModule.add(2, 3), 5);
});`;

const MAX_FIX_ROUNDS = 2;
const SNIPPET_LIMIT = 14000;

/**
 * @param {object} opts
 *   root       — корень репозитория
 *   task       — текст задачи
 *   provider   — id провайдера (иначе авто)
 *   model      — id модели (иначе первая подходящая)
 *   dryRun     — только план, без записи
 *   autoFix    — чинить упавшие тесты
 *   keepOnFail — не откатывать при провале
 *   onEvent(ev) — колбэк журнала: {type, agent?, message, data?}
 */
async function run(opts) {
  const root = path.resolve(opts.root || process.cwd());
  const sandbox = new Sandbox(root, { onWrite: opts.onWrite });
  const log = (ev) => { if (opts.onEvent) opts.onEvent(ev); };
  const provider = opts.provider ? PROVIDERS[opts.provider] || pick({ provider: opts.provider }) : pick(opts);
  const ctx = {
    root,
    sandbox,
    provider: provider.id,
    model: opts.model || null,
    calls: 0,
    tokens: 0,
    startedAt: Date.now(),
  };

  log({ type: 'start', message: `Провайдер: ${provider.label}. Задача: ${opts.task}` });

  const call = async (agentId, vars, extra) => {
    const agent = AGENTS[agentId];
    ctx.calls++;
    const t0 = Date.now();
    log({ type: 'agentStart', agent: agentId, name: agent.name, emoji: agent.emoji, message: agent.goal });
    const res = await llm.chat({
      provider: ctx.provider,
      model: ctx.model,
      json: false,
      messages: [
        { role: 'system', content: agent.system },
        { role: 'user', content: getUserPrompt(agent, vars) },
      ],
      temperature: extra && extra.temperature != null ? extra.temperature : agent.temperature,
      maxTokens: (extra && extra.maxTokens) || agent.maxTokens,
      timeoutMs: opts.timeoutMs || 180000,
      signal: opts.signal,
    });
    ctx.model = res.model;
    if (res.usage && res.usage.total_tokens) ctx.tokens += res.usage.total_tokens;
    log({ type: 'agentDone', agent: agentId, name: agent.name, ms: Date.now() - t0, model: res.model, message: `ответ ${res.text.length} симв.` });
    return res;
  };

  /* ---------- 1. Контекст репозитория ---------- */
  const tree = sandbox.list()
    .filter((f) => f.type === 'file')
    .map((f) => f.path)
    .filter((p) => !p.startsWith('tools/forge/models'))
    .slice(0, 120)
    .join('\n');

  const snippets = collectSnippets(sandbox, opts.task);
  log({ type: 'context', message: `Контекст: ${tree.split('\n').length} файлов в дереве, ${snippets.length} симв. фрагментов` });

  /* ---------- 2. Архитектор ---------- */
  let plan;
  try {
    const res = await call('architect', { task: opts.task, tree, snippets });
    plan = llm.extractJson(res.text);
    plan.steps = (plan.steps || []).slice(0, 6);
    log({ type: 'plan', data: plan, message: `План: ${plan.steps.length} шаг(ов)` });
  } catch (err) {
    log({ type: 'error', message: 'Архитектор не справился: ' + err.message });
    throw err;
  }
  if (!plan.steps.length) throw new Error('Архитектор не вернул шагов плана');
  if (opts.dryRun) {
    return { ok: true, dryRun: true, plan, ctx, staged: [] };
  }

  /* ---------- 3. Этапы: код → ревью → фикс → тесты ---------- */
  const results = [];
  for (let i = 0; i < plan.steps.length; i++) {
    const step = plan.steps[i];
    log({ type: 'stepStart', index: i + 1, total: plan.steps.length, message: step.title || 'шаг ' + (i + 1) });
    const stepFiles = (step.files || []).filter((f) => f && !f.includes('..'));
    const before = snapshot(sandbox, stepFiles);
    const checkpoint = sandbox.checkpoint();

    let applied = null;
    try {
      const codeRes = await call('coder', {
        step: `${step.title}\n${step.detail}`,
        acceptance: step.acceptance || '',
        files: before.text || '(файлы ещё не существуют)',
        snippets: snippets.slice(0, 6000),
        tree: tree,
        testExample: TEST_EXAMPLE,
      });
      const code = llm.extractJson(codeRes.text);
      log({ type: 'code', message: `Кодер предложил: ${(code.files || []).length} файл(ов), ${(code.edits || []).length} правк(и)`, data: { summary: code.summary, files: (code.files || []).map((f) => f.path) } });
      applied = await applyChanges(sandbox, code);
      log({ type: 'applied', message: 'изменено файлов: ' + applied.length, data: applied });

      /* Ревьюер */
      let review = { verdict: 'ok', issues: [] };
      try {
        const revRes = await call('reviewer', {
          task: opts.task,
          files: dumpFiles(sandbox, applied.map((a) => a.path)),
          tests: '',
        });
        review = llm.extractJson(revRes.text);
      } catch (err) {
        log({ type: 'warn', message: 'Ревьюер недоступен: ' + err.message });
      }
      const serious = (review.issues || []).filter((it) => it.severity === 'high' || it.severity === 'medium');
      if (serious.length) {
        log({ type: 'review', message: `Замечаний: ${serious.length}`, data: review.issues });
        const fixRes = await call('fixer', {
          task: opts.task,
          issues: serious.map((x) => `[${x.severity}] ${x.file}: ${x.what}\n  → ${x.fix}`).join('\n'),
          tests: '',
          files: dumpFiles(sandbox, applied.map((a) => a.path)),
        });
        const fixed = llm.extractJson(fixRes.text);
        applied = applied.concat(await applyChanges(sandbox, fixed));
      }

      /* Синтаксис + тесты */
      const syn = runner.syntaxCheck(root, applied.map((a) => a.path));
      let test = { ok: true, skipped: true };
      if (!syn.ok) {
        test = { ok: false, output: syn.errors.map((e) => e.file + ': ' + e.error).join('\n\n') };
      } else {
        test = runner.runTests(root, { timeoutMs: opts.testTimeoutMs });
      }
      log({ type: 'tests', ok: test.ok, message: test.skipped ? 'тестов нет — пропуск' : (test.ok ? 'тесты зелёные' : 'тесты упали'), data: { summary: test.summary, output: test.ok ? '' : String(test.output || '').split('\n').slice(-12).join('\n') } });

      /* Починка при падении */
      let rounds = 0;
      while (!test.ok && rounds < MAX_FIX_ROUNDS) {
        rounds++;
        try {
          const fixRes = await call('fixer', {
            task: opts.task,
            issues: 'Автотесты/синтаксис не проходят.',
            tests: String(test.output || '').slice(-3500),
            files: dumpFiles(sandbox, applied.map((a) => a.path)),
          });
          const fixed = llm.extractJson(fixRes.text);
          applied = applied.concat(await applyChanges(sandbox, fixed));
          const syn2 = runner.syntaxCheck(root, applied.map((a) => a.path));
          test = syn2.ok ? runner.runTests(root, { timeoutMs: opts.testTimeoutMs }) : { ok: false, output: syn2.errors.map((e) => e.file + ': ' + e.error).join('\n') };
          log({ type: 'tests', ok: test.ok, message: 'повторная проверка: ' + (test.ok ? 'ок' : 'упало') });
        } catch (err) {
          log({ type: 'warn', message: 'Починщик не справился: ' + err.message });
          break;
        }
      }

      const guard = runner.guard(root, applied.map((a) => a.path));
      if (!guard.ok) {
        log({ type: 'warn', message: 'Страж контрактов нашёл проблемы', data: guard.problems });
      }
      results.push({ step, applied, tests: { ok: test.ok, skipped: !!test.skipped }, review, ok: test.ok });

      if (!test.ok) {
        log({ type: 'stepFail', index: i + 1, message: 'Шаг не прошёл тесты' + (opts.keepOnFail ? ' (изменения оставлены)' : '') });
        if (!opts.keepOnFail) sandbox.restoreCheckpoint(checkpoint);
        break;
      }
    } catch (err) {
      log({ type: 'error', message: `Шаг ${i + 1} упал: ${err.message}` });
      if (!opts.keepOnFail) sandbox.restoreCheckpoint(checkpoint);
      results.push({ step, ok: false, error: err.message });
      break;
    }
  }

  /* ---------- 4. Летописец ---------- */
  const changed = sandbox.listStaged();
  let chronicle = null;
  if (changed.length) {
    try {
      const diff = sandbox.diffAll().slice(0, 9000);
      const res = await call('explainer', {
        task: opts.task,
        changes: changed.map((c) => `- ${c.path} (${c.created ? 'новый' : (c.added >= 0 ? '+' + c.added : c.added) + ' строк'})`).join('\n'),
        diff,
      });
      chronicle = llm.extractJson(res.text);
      log({ type: 'chronicle', data: chronicle, message: chronicle.commitTitle });
    } catch (err) {
      log({ type: 'warn', message: 'Летописец недоступен: ' + err.message });
    }
  }

  const allOk = results.every((r) => r.ok);
  const summary = {
    ok: allOk && changed.length > 0,
    plan,
    results,
    staged: changed,
    chronicle,
    ctx: { provider: ctx.provider, model: ctx.model, calls: ctx.calls, tokens: ctx.tokens, ms: Date.now() - ctx.startedAt },
    diff: sandbox.diffAll(),
  };
  log({ type: 'done', data: summary, message: summary.ok ? 'Готово' : 'Есть проблемы — смотрите журнал' });
  return summary;
}

/* ================= вспомогательные ================= */

async function applyChanges(sandbox, payload) {
  const applied = [];
  const skipped = [];
  for (const f of payload.files || []) {
    if (!f || !f.path || typeof f.content !== 'string') continue;
    if (f.content.trim() === '' || /^```/.test(f.content)) continue;
    if (isProbablyTruncated(f.content)) {
      throw new Error('Файл ' + f.path + ' выглядит обрезанным — модель не дописала код');
    }
    try {
      const info = await sandbox.write(f.path, ensureTrailingNewline(f.content));
      applied.push(Object.assign({ op: 'write' }, info));
    } catch (err) {
      skipped.push(f.path + ': ' + err.message);
    }
  }
  for (const e of payload.edits || []) {
    if (!e || !e.path || typeof e.find !== 'string' || typeof e.replace !== 'string') continue;
    try {
      const info = await sandbox.replace(e.path, e.find, e.replace);
      applied.push(Object.assign({ op: 'edit' }, info));
    } catch (err) {
      // Не роняем весь шаг: модель могла промахнуться одним фрагментом.
      skipped.push(e.path + ': ' + err.message);
    }
  }
  if (skipped.length && typeof sandbox.onSkip === 'function') sandbox.onSkip(skipped);
  return applied;
}

function isProbablyTruncated(code) {
  const trimmed = code.trim();
  if (!trimmed) return true;
  // Незакрытые скобки — почти всегда признак обрыва.
  let depth = 0, inStr = false, quote = '', esc = false, inComment = false, lineComment = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i], next = trimmed[i + 1];
    if (lineComment) { if (ch === '\n') lineComment = false; continue; }
    if (inComment) { if (ch === '*' && next === '/') { inComment = false; i++; } continue; }
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === quote) inStr = false;
      continue;
    }
    if (ch === '/' && next === '/') { lineComment = true; i++; continue; }
    if (ch === '/' && next === '*') { inComment = true; i++; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { inStr = true; quote = ch; continue; }
    if (ch === '{' || ch === '(' || ch === '[') depth++;
    if (ch === '}' || ch === ')' || ch === ']') depth--;
  }
  return depth !== 0 || inStr || inComment;
}

function ensureTrailingNewline(s) { return s.endsWith('\n') ? s : s + '\n'; }

function snapshot(sandbox, files) {
  const parts = [];
  for (const f of files) {
    if (sandbox.exists(f)) parts.push(`/* ===== ${f} ===== */\n${sandbox.read(f)}`);
  }
  const text = parts.join('\n\n');
  return { text: text.slice(0, 24000) };
}

function dumpFiles(sandbox, paths) {
  const uniq = Array.from(new Set(paths));
  const parts = [];
  let budget = 20000;
  for (const p of uniq) {
    try {
      const text = sandbox.read(p);
      const slice = text.slice(0, Math.max(2000, budget));
      parts.push(`/* ===== ${p} ===== */\n${slice}`);
      budget -= slice.length;
      if (budget <= 0) break;
    } catch (e) { /* пропускаем */ }
  }
  return parts.join('\n\n');
}

function collectSnippets(sandbox, task) {
  // Приводим запрос к нижнему регистру посимвольно (без опоры на \p{L}, который
  // поддерживается не во всех сборках Node).
  const lower = Array.from(String(task || '')).map((ch) => (ch.toUpperCase() === ch.toLowerCase() ? ch : ch.toLowerCase())).join('');
  const words = lower
    .replace(/[^\p{L}\p{N}\s_-]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 3)
    .slice(0, 8);
  const seen = new Map();
  for (const w of words) {
    for (const hit of sandbox.search(w, { maxHits: 6 })) {
      const key = hit.path;
      if (!seen.has(key)) seen.set(key, []);
      const arr = seen.get(key);
      if (arr.length < 3) arr.push(hit);
    }
  }
  // Всегда даём кусок ядра — модель должна видеть контракты.
  const anchors = ['src/core/util.js', 'src/game/match.js', 'src/game/serialize.js'];
  const parts = [];
  for (const [file, hits] of seen.entries()) {
    if (anchors.includes(file)) continue;
    parts.push(`/* ${file} (совпадения: ${hits.map((h) => h.line).join(', ')}) */\n` + hits.map((h) => h.text).join('\n'));
  }
  for (const a of anchors) {
    if (!sandbox.exists(a)) continue;
    try { parts.push(`/* ${a} (первые 90 строк) */\n` + sandbox.read(a).split('\n').slice(0, 90).join('\n')); } catch (e) { /* ok */ }
  }
  return parts.join('\n\n').slice(0, SNIPPET_LIMIT);
}

module.exports = { run, applyChanges, isProbablyTruncated };
