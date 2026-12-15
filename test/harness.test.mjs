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
