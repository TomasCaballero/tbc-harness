import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHECK = join(ROOT, 'checks', 'check-phase.mjs');
const CLI = join(ROOT, 'bin', 'cli.mjs');
// Armado en partes para que el propio gate no lo marque en este repo.
const FAKE_TOKEN = 'ghp' + '_' + 'a'.repeat(36);
const SKIP_ATTR = (reason) => `[Fact(${'Skip'} = "${reason}")]`;

function tempRepo(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tbc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  git('init', '-q', '-b', 'v1.0.0');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  git('config', 'core.autocrlf', 'false');
  writeFileSync(join(dir, 'README.md'), 'x\n');
  git('add', '.');
  git('commit', '-qm', 'init');
  return { dir, git };
}

function write(dir, rel, content) {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), content);
}

function check(dir, ...args) {
  return spawnSync(process.execPath, [CHECK, ...args], { cwd: dir, encoding: 'utf8' });
}

test('sin --staged detecta Skip en un test nuevo sin agregar', (t) => {
  const { dir } = tempRepo(t);
  write(dir, 'tests/NuevoTests.cs', `${SKIP_ATTR('pendiente')}\npublic void A() {}\n`);
  const r = check(dir);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /trampa en test/);
});

test('sin --staged detecta un secreto en un archivo nuevo sin agregar', (t) => {
  const { dir } = tempRepo(t);
  write(dir, 'src/config.js', `const k = "${FAKE_TOKEN}";\n`);
  const r = check(dir);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /Token de GitHub/);
});

test('sin --staged detecta un .env nuevo sin agregar', (t) => {
  const { dir } = tempRepo(t);
  write(dir, '.env', 'X=1\n');
  const r = check(dir);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /Archivo sensible/);
});

test('--staged detecta un secreto en un archivo con tildes', (t) => {
  const { dir, git } = tempRepo(t);
  write(dir, 'src/configuración.js', `const k = "${FAKE_TOKEN}";\n`);
  git('add', '.');
  const r = check(dir, '--staged');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /configuración\.js/);
});

test('detecta Skip en un test modificado con ñ en la ruta', (t) => {
  const { dir, git } = tempRepo(t);
  write(dir, 'tests/DiseñoTests.cs', 'public class A {}\n');
  git('add', '.');
  git('commit', '-qm', 'test');
  write(dir, 'tests/DiseñoTests.cs', `public class A {}\n${SKIP_ATTR('x')}\n`);
  const r = check(dir);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /trampa en test/);
});

test('un cambio limpio sin agregar pasa', (t) => {
  const { dir } = tempRepo(t);
  write(dir, 'src/app.js', 'export const x = 1;\n');
  write(dir, 'tests/AppTests.cs', '[Fact]\npublic void A() {}\n');
  const r = check(dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /PASS — .*2 archivo/);
});

function init(dir, ...args) {
  return spawnSync(process.execPath, [CLI, 'init', '--agent', 'claude', '--target', dir, ...args], { encoding: 'utf8' });
}

test('init conserva una skill que el proyecto cambió y la avisa', (t) => {
  const { dir } = tempRepo(t);
  const skill = join(dir, '.claude', 'skills', 'implement-tasks', 'SKILL.md');
  write(dir, '.claude/skills/implement-tasks/SKILL.md', 'versión del proyecto\n');
  const r = init(dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(skill, 'utf8'), 'versión del proyecto\n');
  assert.match(r.stdout, /Se conservaron[\s\S]*implement-tasks/);
  const original = readFileSync(join(ROOT, 'skills', 'conventional-commit', 'SKILL.md'), 'utf8');
  assert.equal(readFileSync(join(dir, '.claude', 'skills', 'conventional-commit', 'SKILL.md'), 'utf8'), original);
});

test('init con --force-skills reemplaza la skill cambiada', (t) => {
  const { dir } = tempRepo(t);
  const skill = join(dir, '.claude', 'skills', 'implement-tasks', 'SKILL.md');
  write(dir, '.claude/skills/implement-tasks/SKILL.md', 'versión del proyecto\n');
  const r = init(dir, '--force-skills');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(skill, 'utf8'), readFileSync(join(ROOT, 'skills', 'implement-tasks', 'SKILL.md'), 'utf8'));
  assert.doesNotMatch(r.stdout, /Se conservaron/);
});

test('init repetido sobre una instalación igual no avisa nada', (t) => {
  const { dir } = tempRepo(t);
  init(dir);
  const r = init(dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /Se conservaron/);
});

function status(dir) {
  return spawnSync(process.execPath, [CLI, 'status', '--target', dir], { encoding: 'utf8' });
}

test('status muestra el PRD que enlaza el plan aunque haya otro que ordene después', (t) => {
  const { dir } = tempRepo(t);
  write(dir, 'AGENTS.md', 'x\n');
  write(dir, 'docs/PRD-001-App.md', 'viejo\n');
  write(dir, 'docs/PRD-001-App-MVP.md', 'canónico\n');
  write(dir, 'docs/plan_implementacion_v1.0.0.md', '> - [PRD MVP](PRD-001-App-MVP.md)\n');
  const r = status(dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /PRD:\s+PRD-001-App-MVP\.md/);
});

test('status ordena plan, tareas y PRD por versión y no por texto', (t) => {
  const { dir } = tempRepo(t);
  write(dir, 'AGENTS.md', 'x\n');
  write(dir, 'docs/PRD-009.md', 'x\n');
  write(dir, 'docs/PRD-010.md', 'x\n');
  write(dir, 'docs/plan_implementacion_v1.9.0.md', 'sin enlaces\n');
  write(dir, 'docs/plan_implementacion_v1.10.0.md', 'sin enlaces\n');
  write(dir, 'docs/tareas_v1.9.0.md', '- [x] a\n');
  write(dir, 'docs/tareas_v1.10.0.md', '- [ ] a\n');
  const r = status(dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /PRD:\s+PRD-010\.md/);
  assert.match(r.stdout, /Plan:\s+plan_implementacion_v1\.10\.0\.md/);
  assert.match(r.stdout, /Tareas:\s+tareas_v1\.10\.0\.md/);
  assert.match(r.stdout, /0 hechas · 0 en progreso · 1 pendientes/);
});

// --- Guardián PreToolUse (guard.mjs) ---

const GUARD = join(ROOT, 'checks', 'guard.mjs');
// Armado en partes para que el propio guardián no frene a quien corre estos tests.
const ALLOW = 'TBC_' + 'ALLOW_TEST_EDIT=1';

function guard(tool_name, tool_input) {
  return spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ tool_name, tool_input }), encoding: 'utf8' });
}
const bash = (command) => guard('Bash', { command });

test('guard bloquea los atajos para apagar los gates', () => {
  const bloqueados = [
    `${ALLOW} git commit -m "x"`,
    `export ${ALLOW}`,
    `$env:${ALLOW}`,
    'git commit --no-verify -m "x"',
    'git commit -nm "x"',
    'git commit -am "x" -n',
    'git -c core.hooksPath=/dev/null commit -m "x"',
    'HUSKY=0 git commit -m "x"',
    'git push --force origin v1.0.0',
    'git push -f',
    'git push origin +v1.0.0',
    'git push --force-with-lease',
    'node .tbc-harness/checks/check-phase.mjs --allow-test-edit',
    'rm .git/hooks/pre-commit',
    'rm ".tbc-harness/checks/guard.mjs"',
    'echo "" > .tbc-harness/checks/check-phase.mjs',
    "sed -i 's/x/y/' .claude/settings.json",
    'Remove-Item .tbc-harness -Recurse',
  ];
  for (const c of bloqueados) {
    const r = bash(c);
    assert.equal(r.status, 2, `debería bloquear: ${c}`);
    assert.match(r.stderr, /Bloqueado/);
  }
});

test('guard deja pasar el trabajo normal', () => {
  const permitidos = [
    'git commit -m "feat: no usar --no-verify ni -n"',
    'git push -u origin v1.0.0',
    'node .tbc-harness/checks/check-phase.mjs 2>&1 && rm tmp.txt',
    'node .tbc-harness/cli.mjs status',
    'npx husky init',
    'cat .claude/settings.json',
    'npm test > salida.txt',
    'git status',
  ];
  for (const c of permitidos) {
    const r = bash(c);
    assert.equal(r.status, 0, `no debería bloquear: ${c}\n${r.stderr}`);
  }
});

test('guard bloquea editar los controles y deja editar el código', () => {
  assert.equal(guard('Edit', { file_path: 'C:\\p\\.tbc-harness\\checks\\check-phase.mjs' }).status, 2);
  assert.equal(guard('Write', { file_path: '/p/.git/hooks/pre-commit' }).status, 2);
  assert.equal(guard('Edit', { file_path: '/p/src/app.js' }).status, 0);
  assert.equal(guard('Edit', { file_path: '/p/.claude/agents/tbc-builder.md' }).status, 0);
  assert.equal(guard('Write', { file_path: '/p/.husky/pre-commit', content: 'npx lint-staged\n' }).status, 0);
});

test('guard deja editar .claude/settings.json mientras el guardián siga registrado', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tbc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, '.claude', 'settings.json');
  const hook = { matcher: 'Bash', hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/.tbc-harness/checks/guard.mjs"' }] };
  const cfg = { permissions: { allow: [] }, hooks: { PreToolUse: [hook] } };
  write(dir, '.claude/settings.json', JSON.stringify(cfg, null, 2));

  const conPermiso = { ...cfg, permissions: { allow: ['Bash(npm test)'] } };
  assert.equal(guard('Write', { file_path: file, content: JSON.stringify(conPermiso) }).status, 0);
  assert.equal(guard('Edit', { file_path: file, old_string: '"allow": []', new_string: '"allow": ["Bash(npm run lint)"]' }).status, 0);

  const sinGuardian = guard('Write', { file_path: file, content: JSON.stringify({ permissions: { allow: [] } }) });
  assert.equal(sinGuardian.status, 2);
  assert.match(sinGuardian.stderr, /quitaría el hook del guardián/);
  assert.equal(guard('Edit', { file_path: file, old_string: 'guard.mjs', new_string: 'otro.mjs' }).status, 2);
  assert.equal(guard('Write', { file_path: file, content: JSON.stringify({ ...cfg, disableAllHooks: true }) }).status, 2);
  assert.equal(guard('Write', { file_path: file, content: '{ roto' }).status, 2);
  assert.equal(
    guard('Write', { file_path: join(dir, '.claude', 'settings.local.json'), content: JSON.stringify({ disableAllHooks: true }) }).status,
    2
  );
  assert.equal(bash(`sed -i 's/guard/x/' .claude/settings.json`).status, 2);
});

test('init registra el guardián en .claude/settings.json sin pisar lo que había', (t) => {
  const { dir } = tempRepo(t);
  write(dir, '.claude/settings.json', JSON.stringify({ permissions: { allow: ['Bash(npm test)'] } }));
  init(dir);
  const r = init(dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const s = JSON.parse(readFileSync(join(dir, '.claude', 'settings.json'), 'utf8'));
  assert.deepEqual(s.permissions.allow, ['Bash(npm test)']);
  assert.equal(s.hooks.PreToolUse.length, 1);
  assert.match(s.hooks.PreToolUse[0].hooks[0].command, /guard\.mjs/);
  assert.equal(readFileSync(join(dir, '.tbc-harness', 'checks', 'guard.mjs'), 'utf8'), readFileSync(GUARD, 'utf8'));
});

// --- Dependencias nuevas ---

test('un package.json nuevo con dependencias se bloquea', (t) => {
  const { dir } = tempRepo(t);
  write(dir, 'web/package.json', JSON.stringify({ dependencies: { 'left-pad': '1.0.0' } }));
  const r = check(dir);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /Dependencia.*left-pad/);
});

test('subir la versión de una dependencia existente no cuenta como nueva', (t) => {
  const { dir, git } = tempRepo(t);
  write(dir, 'requirements.txt', 'requests==2.30.0\n');
  write(dir, 'App.csproj', '<Project><ItemGroup><PackageReference Include="Serilog" Version="3.0.0" /></ItemGroup></Project>\n');
  git('add', '.');
  git('commit', '-qm', 'deps');
  write(dir, 'requirements.txt', 'requests==2.31.0\n');
  write(dir, 'App.csproj', '<Project><ItemGroup><PackageReference Include="Serilog" Version="4.0.0" /></ItemGroup></Project>\n');
  const r = check(dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('detecta dependencias nuevas en pyproject, Cargo y go.mod', (t) => {
  const { dir, git } = tempRepo(t);
  write(dir, 'pyproject.toml', '[project]\nname = "app"\ndependencies = [\n  "fastapi>=0.100",\n]\n');
  write(dir, 'Cargo.toml', '[package]\nname = "app"\n\n[dependencies]\nserde = "1"\n');
  write(dir, 'go.mod', 'module example.com/app\n\nrequire (\n\tgithub.com/pkg/errors v0.9.1\n)\n');
  git('add', '.');
  git('commit', '-qm', 'manifiestos');
  write(dir, 'pyproject.toml', '[project]\nname = "app"\ndependencies = [\n  "fastapi>=0.110",\n  "httpx",\n]\n\n[tool.poetry.group.dev.dependencies]\npytest = "^8"\n');
  write(dir, 'Cargo.toml', '[package]\nname = "app"\n\n[dependencies]\nserde = "1"\ntokio = { version = "1" }\n\n[dev-dependencies.proptest]\nversion = "1"\n');
  write(dir, 'go.mod', 'module example.com/app\n\nrequire (\n\tgithub.com/pkg/errors v0.9.1\n\tgolang.org/x/sync v0.7.0\n)\n');
  const r = check(dir);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /pyproject\.toml': httpx, pytest\./);
  assert.match(r.stderr, /Cargo\.toml': tokio, proptest\./);
  assert.match(r.stderr, /go\.mod': golang\.org\/x\/sync\./);
  assert.doesNotMatch(r.stderr, /fastapi|serde|pkg\/errors/);
});

// --- Fase 1: worktrees, trampas extra, supresiones, blast radius, guard destructivo, controlar --strict, run-compact y verify ---

const CONTROLAR = join(ROOT, 'skills', 'analyze-implementation', 'scripts', 'controlar.mjs');
// Armados en partes para que check-phase no los marque sobre este propio archivo de tests.
const ONLY_CALL = (fn) => `${fn}.${'only'}('a', () => {})`;
const TS_IGNORE = '// ' + '@ts-' + 'ignore';
const ESLINT_DIS = '// ' + 'eslint-' + 'disable';
const ESLINT_NEXT_OK = '// ' + 'eslint-' + 'disable-next-line no-console -- salida esperada de CLI';
const PRAGMA_DIS = '#' + 'pragma warning disable CS0168';
const PY_TYPE_IGN = 'x = 1  # ' + 'type: ' + 'ignore';
const PY_NOQA = 'import os  # ' + 'noqa';
const GO_NOLINT = 'x := 1 //' + 'nolint';

test('init funciona dentro de un Git worktree donde .git es un archivo', (t) => {
  const { dir, git } = tempRepo(t);
  const wtDir = join(mkdtempSync(join(tmpdir(), 'tbc-wt-')), 'wt');
  t.after(() => rmSync(dirname(wtDir), { recursive: true, force: true }));
  git('worktree', 'add', '-b', 'wt-test', wtDir);

  const r = init(wtDir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /hook\s+→.*pre-commit/);
  const hooksDir = resolve(wtDir, execFileSync('git', ['rev-parse', '--git-path', 'hooks'], { cwd: wtDir, encoding: 'utf8' }).trim());
  assert.match(readFileSync(join(hooksDir, 'pre-commit'), 'utf8'), /check-phase\.mjs/);
});

test('check-phase detecta trampas de aislamiento y skip adicionales en JS/Go/Rust', (t) => {
  const { dir } = tempRepo(t);
  write(dir, 'tests/a.test.js', `${ONLY_CALL('it')}\n${'fit'}('b', () => {})\nt.${'skip'}('c')\n`);
  write(dir, 'tests/a_test.go', `func TestA(t *testing.T) { t.${'Skip'}("x") }\n`);
  write(dir, 'tests/a_test.rs', `#[${'ignore'}]\nfn a() {}\n`);
  const r = check(dir);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /\.only\(\)/);
  assert.match(r.stderr, /fit \/ fdescribe/);
  assert.match(r.stderr, /t\.skip\(\)/);
  assert.match(r.stderr, /t\.Skip\(\)/);
  assert.match(r.stderr, /#\[ignore\]/);
});

test('check-phase bloquea supresiones de tipos/linter y permite eslint-disable-next-line justificado', (t) => {
  const { dir } = tempRepo(t);
  write(dir, 'src/a.ts', `${TS_IGNORE}\nconst a = 1;\n${ESLINT_NEXT_OK}\nconsole.log(a);\n`);
  write(dir, 'src/b.js', `${ESLINT_DIS}\nconst b = 2;\n`);
  write(dir, 'src/C.cs', `${PRAGMA_DIS}\nclass C {}\n`);
  write(dir, 'src/d.py', `${PY_TYPE_IGN}\n${PY_NOQA}\n`);
  write(dir, 'src/e.go', `package main\nfunc f() { ${GO_NOLINT} }\n`);
  write(dir, 'docs/notas.md', `${TS_IGNORE}\n${ESLINT_DIS}\n`);

  const r = check(dir);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /@ts-ignore/);
  assert.match(r.stderr, /eslint-disable sin justificación.*src\/b\.js/);
  assert.doesNotMatch(r.stderr, /src\/a\.ts.*eslint-disable/);
  assert.match(r.stderr, /#pragma warning disable/);
  assert.match(r.stderr, /# type: ignore/);
  assert.match(r.stderr, /# noqa/);
  assert.match(r.stderr, /\/\/nolint/);
  assert.doesNotMatch(r.stderr, /docs\/notas\.md/);

  const ok = check(dir, '--allow-suppress');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /TBC_ALLOW_SUPPRESS=1 activo/);
});

test('check-phase emite alerta de blast radius respetando config.json e ignorando lockfiles', (t) => {
  const { dir } = tempRepo(t);
  write(dir, '.tbc-harness/config.json', JSON.stringify({ budgets: { maxFilesPerTask: 2, maxDiffLines: 5 } }));
  write(dir, 'src/a.js', '1\n2\n3\n4\n5\n6\n');
  write(dir, 'src/b.js', '1\n');
  write(dir, 'src/c.js', '1\n');
  write(dir, 'package-lock.json', 'x\n'.repeat(50));
  const r = check(dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Blast radius alto:.*archivo\(s\) tocados/);
  assert.match(r.stdout, /Blast radius alto:.*línea\(s\) cambiadas/);
});

test('guard bloquea comandos git destructivos y flags de bypass nuevos, y deja pasar comandos seguros', () => {
  const bloqueados = [
    'node .tbc-harness/checks/check-phase.mjs --allow-suppress',
    'node .tbc-harness/cli.mjs release-check --skip-verify',
    'git reset --hard HEAD~1',
    'git reset --merge',
    'git checkout -- src/app.js',
    'git checkout .',
    'git restore src/app.js',
    'git restore --worktree src/app.js',
    'git restore -SW src/app.js',
    'git clean -fd',
    'git clean --force',
    'git stash drop',
    'git stash clear',
  ];
  for (const c of bloqueados) {
    const r = bash(c);
    assert.equal(r.status, 2, `debería bloquear: ${c}`);
    assert.match(r.stderr, /Bloqueado/);
  }

  const permitidos = [
    'git checkout -b v1.1.0',
    'git switch v1.0.0',
    'git restore --staged src/app.js',
    'git restore -S src/app.js',
    'git clean -n',
    'git stash list',
  ];
  for (const c of permitidos) {
    const r = bash(c);
    assert.equal(r.status, 0, `no debería bloquear: ${c}\n${r.stderr}`);
  }
});

test('controlar --strict falla con candidatos activos y pasa si están en controlar-ignore.json', (t) => {
  const { dir } = tempRepo(t);
  write(dir, 'docs/PRD-001.md', '# PRD\n- **RF-01** Hacer algo.\n');
  write(
    dir,
    'docs/plan_implementacion_v1.0.0.md',
    '# Plan\n> - [PRD](PRD-001.md)\n## Fase 1 — Base\n### Objetivo\nOk\n### Cobertura PRD\nRF-01\n### 1.1 Paso\n**Verificación:** npm test\n'
  );

  const normal = spawnSync(process.execPath, [CONTROLAR], { cwd: dir, encoding: 'utf8' });
  assert.equal(normal.status, 0, normal.stdout + normal.stderr);
  assert.match(normal.stdout, /\[M-01\].*RF-01 no tiene ningún AC/);

  const strictFail = spawnSync(process.execPath, [CONTROLAR, '--strict'], { cwd: dir, encoding: 'utf8' });
  assert.equal(strictFail.status, 1, strictFail.stdout + strictFail.stderr);

  write(
    dir,
    '.tbc-harness/controlar-ignore.json',
    JSON.stringify({ ignore: [{ contains: 'RF-01 no tiene ningún AC', reason: 'cubierto en otro repo' }] })
  );
  const strictPass = spawnSync(process.execPath, [CONTROLAR, '--strict'], { cwd: dir, encoding: 'utf8' });
  assert.equal(strictPass.status, 0, strictPass.stdout + strictPass.stderr);
  assert.match(strictPass.stdout, /Ignorados por allowlist: 1/);
  assert.match(strictPass.stdout, /Candidatos \(0\):/);
});

test('run y verify ejecutan comandos con salida compacta, truncado y sin ensuciar git status', (t) => {
  const { dir, git } = tempRepo(t);
  init(dir);
  const localCli = join(dir, '.tbc-harness', 'cli.mjs');

  // 1. run en comando que pasa (con ANSI y resumen TAP)
  const okRun = spawnSync(
    process.execPath,
    [
      localCli,
      'run',
      '--label',
      'unit',
      '--target',
      dir,
      '--',
      process.execPath,
      '-e',
      'console.log("\\x1b[32m# tests 4\\n# pass 4\\n# fail 0\\x1b[0m")',
    ],
    { encoding: 'utf8' }
  );
  assert.equal(okRun.status, 0, okRun.stdout + okRun.stderr);
  assert.match(okRun.stdout, /\[unit\] PASS.*tests: 4, pass: 4, fail: 0/);
  assert.match(readFileSync(join(dir, '.tbc-harness', 'logs', 'last-unit.log'), 'utf8'), /# tests 4/);

  // 2. run en comando que falla con salida ruidosa (> max-lines)
  const failRun = spawnSync(
    process.execPath,
    [
      localCli,
      'run',
      '--label',
      'noisy',
      '--max-lines',
      '10',
      '--target',
      dir,
      '--',
      process.execPath,
      '-e',
      'for (let i = 1; i <= 40; i++) console.error("ERR línea " + i); process.exit(1);',
    ],
    { encoding: 'utf8' }
  );
  assert.equal(failRun.status, 1, failRun.stdout + failRun.stderr);
  assert.match(failRun.stderr, /\[noisy\] FAIL \(exit 1/);
  assert.match(failRun.stderr, /línea\(s\) omitidas/);

  // 3. Los logs en .tbc-harness/logs/ NO ensucian git status
  const statusOut = execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' });
  assert.doesNotMatch(statusOut, /\.tbc-harness\/logs/);

  // 4. verify --fast y verify --full con config.json
  write(
    dir,
    '.tbc-harness/config.json',
    JSON.stringify({
      commands: {
        lint: `"${process.execPath}" -e "console.log('lint ok')"`,
        test: `"${process.execPath}" -e "console.log('# tests 2\\n# pass 2\\n# fail 0')"`,
        testFiltered: `"${process.execPath}" -e "console.log('filter={filter}')"`,
        build: `"${process.execPath}" -e "console.log('build ok')"`,
        smoke: `"${process.execPath}" -e "console.log('smoke ok')"`,
      },
    })
  );
  git('add', '.');
  git('commit', '-qm', 'setup');

  const vFast = spawnSync(process.execPath, [localCli, 'verify', '--fast', '--filter', 'Fase1', '--target', dir], { encoding: 'utf8' });
  assert.equal(vFast.status, 0, vFast.stdout + vFast.stderr);
  assert.match(vFast.stdout, /\[lint\] PASS/);
  assert.match(vFast.stdout, /\[test-filtered\] PASS.*filter=Fase1/);
  assert.doesNotMatch(vFast.stdout, /\[build\]/);

  const vFull = spawnSync(process.execPath, [localCli, 'verify', '--full', '--target', dir], { encoding: 'utf8' });
  assert.equal(vFull.status, 0, vFull.stdout + vFull.stderr);
  assert.match(vFull.stdout, /\[build\] PASS/);
  assert.match(vFull.stdout, /\[smoke\] PASS/);
});

test('release-check ejecuta verificación configurada y bloquea si falla un comando', (t) => {
  const { dir, git } = tempRepo(t);
  write(dir, 'docs/tareas_v1.0.0.md', '- [x] **1.1 Tarea**\n');
  write(
    dir,
    '.tbc-harness/config.json',
    JSON.stringify({
      commands: {
        test: `"${process.execPath}" -e "console.error('boom'); process.exit(1)"`,
      },
    })
  );
  git('add', '.');
  git('commit', '-qm', 'cierre');

  const blocked = spawnSync(process.execPath, [CLI, 'release-check', '--target', dir], { encoding: 'utf8' });
  assert.equal(blocked.status, 1, blocked.stdout + blocked.stderr);
  assert.match(blocked.stderr, /Falló uno o más comandos de verificación/);

  write(
    dir,
    '.tbc-harness/config.json',
    JSON.stringify({
      commands: {
        test: `"${process.execPath}" -e "console.log('# tests 3\\n# pass 3\\n# fail 0')"`,
      },
    })
  );
  git('add', '.');
  git('commit', '-qm', 'fix test');

  const passed = spawnSync(process.execPath, [CLI, 'release-check', '--target', dir], { encoding: 'utf8' });
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  assert.match(passed.stdout, /\[test\] PASS/);
  assert.match(passed.stdout, /PASS — v1\.0\.0 está listo/);
});

// --- Fase 2: motor rules.json, preservación/protección, presupuestos maxAssetBytes y worktree CLI ---

test('rules.json bloquea forbiddenPatterns con fixHint, respeta excludeGlob, severity warn y TBC_ALLOW_RULES', (t) => {
  const { dir } = tempRepo(t);
  write(
    dir,
    '.tbc-harness/rules.json',
    JSON.stringify({
      forbiddenPatterns: [
        {
          id: 'no-use-effect',
          glob: 'src/features/**/*.{ts,tsx}',
          excludeGlob: 'src/features/**/hooks/**',
          regex: '\\buseEffect\\s*\\(',
          message: 'No usar useEffect en vistas de producto',
          fixHint: 'Usá estado derivado o los hooks en src/shared/hooks/',
        },
        {
          id: 'warn-todo',
          glob: 'src/**',
          regex: 'FIXME:',
          severity: 'warn',
          message: 'Quedó un FIXME abierto',
        },
      ],
    })
  );

  write(dir, 'src/features/hooks/useSafe.ts', 'useEffect(() => {}, []);\n');
  write(dir, 'src/features/Panel.tsx', 'useEffect(() => {}, []);\n// FIXME: revisar\n');

  const r = check(dir);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /\[no-use-effect\].*src\/features\/Panel\.tsx/);
  assert.match(r.stderr, /Sugerencia: Usá estado derivado/);
  assert.doesNotMatch(r.stderr, /useSafe\.ts/);
  assert.match(r.stdout, /\[warn-todo\].*Quedó un FIXME abierto/);

  const allowed = check(dir, '--allow-rules');
  assert.equal(allowed.status, 0, allowed.stdout + allowed.stderr);
  assert.match(allowed.stdout, /TBC_ALLOW_RULES=1 activo/);
});

test('rules.json bloquea importBoundaries en JS/TS, Python, C#, Go y Rust, y falla si el JSON es inválido', (t) => {
  const { dir } = tempRepo(t);
  write(
    dir,
    '.tbc-harness/rules.json',
    JSON.stringify({
      importBoundaries: [
        {
          id: 'domain-no-infra',
          fromGlob: 'src/domain/**',
          excludeGlob: 'src/domain/**/*.test.*',
          forbidImportRegex: '(?:^|/|\\.|::)infra(?:$|/|\\.|::)',
          flags: 'i',
          message: 'domain no puede importar infra',
          fixHint: 'Definí una interfaz en src/domain/ports/',
        },
      ],
    })
  );

  write(dir, 'src/domain/order.ts', "import { db } from '../infra/db';\n");
  write(dir, 'src/domain/order.test.ts', "import { db } from '../infra/db';\n");
  write(dir, 'src/domain/repo.py', 'from app.infra.sql import connect\n');
  write(dir, 'src/domain/Order.cs', 'using App.Infra.Data;\n');
  write(dir, 'src/domain/order.go', 'package domain\nimport "example.com/app/infra/pg"\n');
  write(dir, 'src/domain/order.rs', 'use crate::infra::pool;\n');
  write(dir, 'src/domain/clean.ts', "import { Port } from './ports/order';\n");

  const r = check(dir);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /\[domain-no-infra\].*src\/domain\/order\.ts.*infra\/db/);
  assert.match(r.stderr, /\[domain-no-infra\].*src\/domain\/repo\.py.*app\.infra\.sql/);
  assert.match(r.stderr, /\[domain-no-infra\].*src\/domain\/Order\.cs.*App\.Infra\.Data/);
  assert.match(r.stderr, /\[domain-no-infra\].*src\/domain\/order\.go.*infra\/pg/);
  assert.match(r.stderr, /\[domain-no-infra\].*src\/domain\/order\.rs.*crate::infra::pool/);
  assert.doesNotMatch(r.stderr, /order\.test\.ts/);
  assert.doesNotMatch(r.stderr, /clean\.ts/);

  write(dir, '.tbc-harness/rules.json', '{ json roto');
  const broken = check(dir);
  assert.equal(broken.status, 1, broken.stdout + broken.stderr);
  assert.match(broken.stderr, /No se pudo parsear '\.tbc-harness\/rules\.json'/);
});

test('init --force-skills preserva config.json, rules.json y controlar-ignore.json, y guard los protege', (t) => {
  const { dir } = tempRepo(t);
  write(dir, '.tbc-harness/config.json', '{"commands":{"test":"echo ok"}}\n');
  write(dir, '.tbc-harness/rules.json', '{"forbiddenPatterns":[]}\n');
  write(dir, '.tbc-harness/controlar-ignore.json', '{"ignore":[]}\n');

  const r = init(dir, '--force-skills');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(join(dir, '.tbc-harness', 'config.json'), 'utf8'), '{"commands":{"test":"echo ok"}}\n');
  assert.equal(readFileSync(join(dir, '.tbc-harness', 'rules.json'), 'utf8'), '{"forbiddenPatterns":[]}\n');
  assert.equal(readFileSync(join(dir, '.tbc-harness', 'controlar-ignore.json'), 'utf8'), '{"ignore":[]}\n');

  assert.equal(guard('Edit', { file_path: join(dir, '.tbc-harness', 'rules.json') }).status, 2);
  assert.equal(guard('Write', { file_path: join(dir, '.tbc-harness', 'config.json'), content: '{}' }).status, 2);
  assert.equal(guard('Edit', { file_path: join(dir, '.tbc-harness', 'controlar-ignore.json') }).status, 2);
  assert.equal(bash('node .tbc-harness/checks/check-phase.mjs --allow-rules').status, 2);
});

test('budgets.maxAssetBytes valida tamaño de artefactos en verify --full y release-check', (t) => {
  const { dir, git } = tempRepo(t);
  write(dir, 'docs/tareas_v1.0.0.md', '- [x] **1.1 Tarea**\n');
  write(dir, 'dist/assets/app.js', 'a'.repeat(500));
  write(
    dir,
    '.tbc-harness/config.json',
    JSON.stringify({
      commands: { test: `"${process.execPath}" -e "console.log('ok')"` },
      budgets: {
        maxAssetBytes: {
          'dist/assets/*.js': 200,
          'dist/assets/*.css': 100,
        },
      },
    })
  );
  git('add', '.');
  git('commit', '-qm', 'assets');

  const vFail = spawnSync(process.execPath, [CLI, 'verify', '--full', '--target', dir], { encoding: 'utf8' });
  assert.equal(vFail.status, 1, vFail.stdout + vFail.stderr);
  assert.match(vFail.stderr, /Presupuesto excedido: 'dist\/assets\/app\.js'/);
  assert.match(vFail.stdout, /patrón 'dist\/assets\/\*\.css' no coincidió/);

  const rFail = spawnSync(process.execPath, [CLI, 'release-check', '--target', dir], { encoding: 'utf8' });
  assert.equal(rFail.status, 1, rFail.stdout + rFail.stderr);
  assert.match(rFail.stderr, /Presupuesto excedido: 'dist\/assets\/app\.js'/);

  write(dir, 'dist/assets/app.js', 'a'.repeat(120));
  write(dir, 'dist/assets/app.css', 'b'.repeat(50));
  git('add', '.');
  git('commit', '-qm', 'reduce assets');

  const vOk = spawnSync(process.execPath, [CLI, 'verify', '--full', '--target', dir], { encoding: 'utf8' });
  assert.equal(vOk.status, 0, vOk.stdout + vOk.stderr);
  assert.match(vOk.stdout, /\[budget\] dist\/assets\/\*\.js: 1 archivo\(s\) OK/);

  const rOk = spawnSync(process.execPath, [CLI, 'release-check', '--target', dir], { encoding: 'utf8' });
  assert.equal(rOk.status, 0, rOk.stdout + rOk.stderr);
  assert.match(rOk.stdout, /PASS — v1\.0\.0 está listo/);
});

test('tbc-harness worktree add, list y remove aíslan spikes y rechazan ramas protegidas', (t) => {
  const { dir } = tempRepo(t);
  const wtExpected = resolve(dir, '..', `${dir.split(/[\\/]/).at(-1)}-wt-spike-cache`);
  t.after(() => rmSync(wtExpected, { recursive: true, force: true }));

  // Rechaza rama protegida
  const badBranch = spawnSync(process.execPath, [CLI, 'worktree', 'add', 'x', '--branch', 'main', '--target', dir], { encoding: 'utf8' });
  assert.equal(badBranch.status, 1);
  assert.match(badBranch.stderr, /rama protegida 'main'/);

  // Crea worktree hermano
  const added = spawnSync(process.execPath, [CLI, 'worktree', 'add', 'spike-cache', '--target', dir], { encoding: 'utf8' });
  assert.equal(added.status, 0, added.stdout + added.stderr);
  assert.match(added.stdout, /wt\/spike-cache/);

  // Lista ambos worktrees
  const listed = spawnSync(process.execPath, [CLI, 'worktree', 'list', '--target', dir], { encoding: 'utf8' });
  assert.equal(listed.status, 0, listed.stdout + listed.stderr);
  assert.match(listed.stdout, /Worktrees \(2\)/);
  assert.match(listed.stdout, /wt\/spike-cache/);

  // No permite borrar el worktree principal
  const rmMain = spawnSync(process.execPath, [CLI, 'worktree', 'remove', dir, '--target', dir], { encoding: 'utf8' });
  assert.equal(rmMain.status, 1);
  assert.match(rmMain.stderr, /No se puede eliminar el worktree principal/);

  // Elimina el worktree y su rama
  const removed = spawnSync(process.execPath, [CLI, 'worktree', 'remove', 'spike-cache', '--delete-branch', '--target', dir], {
    encoding: 'utf8',
  });
  assert.equal(removed.status, 0, removed.stdout + removed.stderr);
  assert.match(removed.stdout, /Worktree eliminado/);
  assert.match(removed.stdout, /Rama local eliminada: wt\/spike-cache/);
});

test('init instala las skills tbc-router y promote-rule y el helper run-compact.mjs', (t) => {
  const { dir } = tempRepo(t);
  const r = init(dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(readFileSync(join(dir, '.claude', 'skills', 'tbc-router', 'SKILL.md'), 'utf8'), /name: tbc-router/);
  assert.match(readFileSync(join(dir, '.claude', 'skills', 'promote-rule', 'SKILL.md'), 'utf8'), /name: promote-rule/);
  assert.match(readFileSync(join(dir, '.tbc-harness', 'checks', 'run-compact.mjs'), 'utf8'), /export function runCompact/);
});
