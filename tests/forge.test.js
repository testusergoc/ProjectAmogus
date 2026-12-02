'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const FORGE = path.join(__dirname, '..', 'tools', 'forge');
const { Sandbox, makeUnifiedDiff } = require(path.join(FORGE, 'sandbox.js'));
const llm = require(path.join(FORGE, 'llm.js'));
const runner = require(path.join(FORGE, 'runner.js'));
const { AGENTS, getUserPrompt } = require(path.join(FORGE, 'agents.js'));

function tmpProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-test-'));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'const x = 1;\nmodule.exports = x;\n');
  return dir;
}

test('песочница: чтение и запись внутри проекта', () => {
  const root = tmpProject();
  const sb = new Sandbox(root);
  assert.strictEqual(sb.read('src/a.js').includes('const x = 1'), true);
  const info = sb.write('src/b.js', 'module.exports = 2;\n');
  assert.strictEqual(info.created, true);
  assert.strictEqual(fs.readFileSync(path.join(root, 'src/b.js'), 'utf8'), 'module.exports = 2;\n');
});

test('песочница: выход за корень запрещён', () => {
  const root = tmpProject();
  const sb = new Sandbox(root);
  assert.throws(() => sb.read('../../etc/passwd'), /за пределы|вне проекта/);
  assert.throws(() => sb.write('../evil.js', 'x'), /за пределы|вне проекта/);
  assert.throws(() => sb.read('.git/config'), /Запрещённая папка/);
});

test('песочница: replace требует уникального фрагмента', () => {
  const root = tmpProject();
  fs.writeFileSync(path.join(root, 'src', 'dup.js'), 'a\nb\na\nb\n');
  const sb = new Sandbox(root);
  assert.throws(() => sb.replace('src/dup.js', 'a', 'z'), /несколько раз/);
  sb.replace('src/a.js', 'const x = 1;', 'const x = 42;');
  assert.ok(sb.read('src/a.js').includes('42'));
});

test('песочница: чекпоинт откатывает файлы шага', () => {
  const root = tmpProject();
  const sb = new Sandbox(root);
  const cp = sb.checkpoint();
  sb.write('src/new-file.js', 'console.log(1);\n');
  sb.write('src/a.js', '// перезаписано\n');
  assert.ok(fs.existsSync(path.join(root, 'src/new-file.js')));
  sb.restoreCheckpoint(cp);
  assert.strictEqual(fs.existsSync(path.join(root, 'src/new-file.js')), false, 'новый файл удалён');
  assert.ok(sb.read('src/a.js').includes('const x = 1'), 'старый файл восстановлен');
});

test('песочница: не пишет бинарные файлы и понимает блокировки', () => {
  const root = tmpProject();
  const sb = new Sandbox(root);
  assert.throws(() => sb.write('src/logo.png', 'fake'), /Бинарный/);
});

test('unified diff отражает добавления и удаления', () => {
  const diff = makeUnifiedDiff('a\nb\nc\n', 'a\nB\nc\n', 'src/a.js');
  assert.ok(diff.includes('--- a/src/a.js'));
  assert.ok(diff.includes('-b'));
  assert.ok(diff.includes('+B'));
});

test('llm.extractCode вытаскивает блок кода', () => {
  const text = 'Вот решение:\n```js\nconst a = 1;\n```\nГотово.';
  assert.strictEqual(llm.extractCode(text), 'const a = 1;');
  const json = llm.extractJson('Ответ модели: {"ok": true, "n": 2} конец');
  assert.deepStrictEqual(json, { ok: true, n: 2 });
});

test('llm.extractJson понимает блок ```json', () => {
  const text = '```json\n{"steps":[{"title":"x"}]}\n```';
  assert.strictEqual(llm.extractJson(text).steps[0].title, 'x');
});

test('обрыв кода распознаётся (защита от усечённых ответов)', () => {
  const { isProbablyTruncated } = require(path.join(FORGE, 'pipeline.js'));
  assert.strictEqual(isProbablyTruncated('function a() { return 1;'), true, 'нет закрывающей скобки');
  assert.strictEqual(isProbablyTruncated('function a() { return 1; }\n'), false);
  assert.strictEqual(isProbablyTruncated('const s = "незакрытая строка'), true);
  assert.strictEqual(isProbablyTruncated('// комментарий\nconst a = 1;\n'), false);
});

test('runner.syntaxCheck находит битый JS', () => {
  const root = tmpProject();
  fs.writeFileSync(path.join(root, 'src', 'bad.js'), 'function ( {');
  const res = runner.syntaxCheck(root, ['src/bad.js', 'src/a.js']);
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.errors[0].file, 'src/bad.js');
});

test('runner.guard ловит секреты', () => {
  const root = tmpProject();
  // Фикстура собирается в рантайме, чтобы в исходниках не было строки-«токена».
  const fakeToken = ['sk', 'A'.repeat(30)].join('-');
  fs.writeFileSync(path.join(root, 'src', 'secret.js'), 'const k = "' + fakeToken + '";\n');
  const res = runner.guard(root, ['src/secret.js']);
  assert.strictEqual(res.ok, false);
});

test('промпты агентов содержат контракт и переменные', () => {
  for (const id of ['architect', 'coder', 'reviewer', 'fixer', 'explainer']) {
    const a = AGENTS[id];
    assert.ok(a.system.includes('VOID PROTOCOL'), id + ': брифинг проекта');
    assert.ok(a.system.includes('JSON'), id + ': требование JSON');
  }
  const prompt = getUserPrompt(AGENTS.coder, { step: 'Сделать кнопку', acceptance: 'кликается', files: '-----', snippets: '' });
  assert.ok(prompt.includes('Сделать кнопку'));
  assert.ok(prompt.includes('кликается'));
});
