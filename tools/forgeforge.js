#!/usr/bin/env node
/* ============================================================
 *  tools/forgeforge.js — CLI мультиагентной фабрики кода.
 *
 *  Примеры:
 *    node tools/forgeforge.js "Добавь систему достижений с сохранением"
 *    node tools/forgeforge.js --plan "Умные боты-саботажники"
 *    node tools/forgeforge.js --provider ollama --model qwen2.5-coder:7b "..."
 *    node tools/forgeforge.js --provider pollinations "Экран выбора сложности"
 *    node tools/forgeforge.js --providers        # что доступно
 *    node tools/forgeforge.js --probe  pollinations
 * ============================================================ */
'use strict';

const path = require('path');
const fs = require('fs');
const forge = require('./forge/pipeline');
const { PROVIDERS, available, pick } = require('./forge/providers');
const llm = require('./forge/llm');

const ROOT = path.join(__dirname, '..');

function parseArgs(argv) {
  const out = { task: '', flags: {}, rest: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--plan' || a === '--dry-run') out.flags.dryRun = true;
    else if (a === '--keep') out.flags.keepOnFail = true;
    else if (a === '--quiet') out.flags.quiet = true;
    else if (a === '--json') out.flags.json = true;
    else if (a === '--auto') out.flags.auto = true;
    else if (a === '--providers') out.flags.providers = true;
    else if (a === '--probe') out.flags.probe = argv[++i] || 'pollinations';
    else if (a.startsWith('--provider=')) out.flags.provider = a.split('=')[1];
    else if (a === '--provider') out.flags.provider = argv[++i];
    else if (a.startsWith('--model=')) out.flags.model = a.split('=')[1];
    else if (a === '--model') out.flags.model = argv[++i];
    else if (a.startsWith('--root=')) out.flags.root = a.split('=')[1];
    else if (a === '--root') out.flags.root = argv[++i];
    else if (a.startsWith('--')) out.flags[a.slice(2)] = true;
    else out.rest.push(a);
  }
  out.task = out.rest.join(' ').trim();
  return out;
}

function ts() { return new Date().toISOString().slice(11, 19); }
const C = {
  dim: (s) => '\x1b[2m' + s + '\x1b[0m',
  bold: (s) => '\x1b[1m' + s + '\x1b[0m',
  teal: (s) => '\x1b[36m' + s + '\x1b[0m',
  green: (s) => '\x1b[32m' + s + '\x1b[0m',
  red: (s) => '\x1b[31m' + s + '\x1b[0m',
  yellow: (s) => '\x1b[33m' + s + '\x1b[0m',
  magenta: (s) => '\x1b[35m' + s + '\x1b[0m',
};

function printProviders() {
  console.log(C.bold('\n  Доступные «мозги» для агентов\n'));
  for (const p of Object.values(PROVIDERS)) {
    const hasKey = !!p.apiKey();
    const mark = p.id === 'mock' ? C.dim('(тесты)') : hasKey || p.free ? C.green('доступен') : C.red('нужен ключ');
    console.log(`  ${C.teal(p.id.padEnd(12))} ${mark}`);
    console.log(C.dim('               ' + p.label));
    console.log(C.dim('               модели: ' + p.models.join(', ')));
    console.log(C.dim('               ' + p.note + '\n'));
  }
  console.log(C.dim('  По умолчанию берётся pollinations (без ключа). Локально: --provider ollama.\n'));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = args.flags.root ? path.resolve(args.flags.root) : ROOT;

  if (args.flags.providers) { printProviders(); return; }

  if (args.flags.probe) {
    const id = args.flags.probe;
    console.log(C.dim(`Проверяю ${id}…`));
    try {
      const r = await llm.probe(id === 'all' ? undefined : id);
      console.log(C.green('  ✓ ') + r.provider + ' / ' + r.model + ' — ' + r.ms + ' мс, ответ: ' + JSON.stringify(r.text));
    } catch (err) {
      console.log(C.red('  ✗ ') + err.message);
      process.exitCode = 1;
    }
    return;
  }

  if (!args.task) {
    console.log(C.bold('\n  VOID FORGE — ИИ-разработчики проекта\n'));
    console.log('  Использование: node tools/forgeforge.js [флаги] "задача"\n');
    console.log('  Флаги:');
    console.log('    --plan                  только план (архитектор), без правок');
    console.log('    --provider <id>         pollinations | ollama | groq | gemini | openrouter | openai');
    console.log('    --model <id>            конкретная модель');
    console.log('    --keep                  не откатывать при упавших тестах');
    console.log('    --json                  вывести итог в JSON');
    console.log('    --providers             список провайдеров');
    console.log('    --probe <id|all>        проверка связи с моделью\n');
    console.log('  Пример: node tools/forgeforge.js "Добавь режим наблюдателя после смерти"\n');
    return;
  }

  const startedAt = Date.now();
  let lastAgent = null;
  const onEvent = (ev) => {
    if (args.flags.json) return;
    const t = C.dim('[' + ts() + ']');
    switch (ev.type) {
      case 'start': console.log(t + ' ' + C.bold('FORGE') + ' ' + ev.message); break;
      case 'context': console.log(t + ' ' + C.dim(ev.message)); break;
      case 'agentStart': { lastAgent = ev; console.log(t + ' ' + C.magenta(ev.emoji + ' ' + ev.name) + ' ' + C.dim(ev.message)); break; }
      case 'agentDone': console.log(t + ' ' + C.dim('            ' + (ev.ms / 1000).toFixed(1) + ' c · ' + ev.model)); break;
      case 'plan': {
        console.log(t + ' ' + C.bold('План:'));
        (ev.data.steps || []).forEach((s, i) => {
          console.log('   ' + C.teal((i + 1) + '.') + ' ' + s.title);
          if (s.detail) console.log(C.dim('      ' + s.detail.replace(/\n/g, '\n      ')));
          if (s.files && s.files.length) console.log(C.dim('      файлы: ' + s.files.join(', ')));
        });
        break;
      }
      case 'stepStart': console.log('\n' + t + ' ' + C.bold('Шаг ' + ev.index + '/' + ev.total) + ' — ' + ev.message); break;
      case 'applied': console.log(t + ' ' + C.green('✓') + ' ' + ev.message); break;
      case 'review': console.log(t + ' ' + C.yellow('Ревью:') + ' ' + ev.message); break;
      case 'tests': {
        console.log(t + ' ' + (ev.ok ? C.green('✓ тесты') : C.red('✗ тесты')) + ' ' + (ev.message || ''));
        const out = ev.data && ev.data.output;
        if (out) console.log(C.dim(out.split('\n').map((l) => '      ' + l).join('\n')));
        break;
      }
      case 'code': console.log(t + ' ' + C.dim(ev.message)); break;
      case 'warn': console.log(t + ' ' + C.yellow('! ' + ev.message)); break;
      case 'error': console.log(t + ' ' + C.red('✗ ' + ev.message)); break;
      case 'stepFail': console.log(t + ' ' + C.red('Шаг провален: ' + ev.message)); break;
      case 'done':
        console.log('\n' + (ev.data.ok ? C.green('  ГОТОВО') : C.yellow('  ЗАВЕРШЕНО С ЗАМЕЧАНИЯМИ')) +
          C.dim(' · вызовов: ' + ev.data.ctx.calls + ' · токенов: ~' + ev.data.ctx.tokens + ' · ' + ((ev.data.ctx.ms / 1000) | 0) + ' c'));
        break;
      case 'chronicle': {
        console.log(C.bold('\n  Коммит: ') + (ev.data.commitTitle || ''));
        if (ev.data.commitBody) console.log(C.dim('  ' + String(ev.data.commitBody).replace(/\n/g, '\n  ')));
        break;
      }
      default: if (ev.message) console.log(t + ' ' + C.dim(ev.message));
    }
  };

  try {
    const res = await forge.run({
      root,
      task: args.task,
      provider: args.flags.provider,
      model: args.flags.model,
      dryRun: !!args.flags.dryRun,
      keepOnFail: !!args.flags.keepOnFail,
      onEvent,
    });

    if (args.flags.json) {
      const out = { ok: res.ok, plan: res.plan, staged: res.staged, chronicle: res.chronicle, ctx: res.ctx, diff: res.diff };
      console.log(JSON.stringify(out, null, 2));
      return;
    }

    if (res.dryRun) {
      console.log('\n' + C.dim('  Режим плана: файлы не изменялись. Уберите --plan, чтобы агенты писали код.\n'));
      return;
    }

    if (res.staged && res.staged.length) {
      console.log(C.bold('\n  Изменённые файлы:'));
      for (const s of res.staged) console.log('   ' + (s.created ? C.green('+ ') : C.yellow('~ ')) + s.path + C.dim(' (' + (s.added >= 0 ? '+' : '') + s.added + ' строк)'));
      const diffPath = path.join(root, 'test-artifacts', 'last-diff.patch');
      fs.mkdirSync(path.dirname(diffPath), { recursive: true });
      fs.writeFileSync(diffPath, res.diff || '', 'utf8');
      console.log(C.dim('\n  Дифф сохранён: ' + path.relative(root, diffPath) + '\n  Проверьте глазами, затем: git add -A && git commit'));
    } else {
      console.log(C.yellow('\n  Изменений нет.\n'));
    }
  } catch (err) {
    console.error(C.red('\n  ОШИБКА: ') + err.message);
    if (process.env.FORGE_DEBUG) console.error(err.stack);
    if (/ECONNREFUSED|fetch failed|Сеть недоступна/.test(err.message)) {
      console.error(C.dim('  Подсказка: проверьте связь с провайдером: node tools/forgeforge.js --probe ' + (args.flags.provider || 'pollinations')));
      console.error(C.dim('  Локальный вариант без интернета: ollama serve && ollama pull qwen2.5-coder:7b, затем --provider ollama'));
    }
    process.exitCode = 1;
  }
}

main();
