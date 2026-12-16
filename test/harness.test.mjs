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
