#!/usr/bin/env node
// CLI de tbc-harness: init | status | check | run | verify | release-check | worktree
// Cero dependencias externas. Node 18+.

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, chmodSync, copyFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync, execSync, execFileSync } from 'node:child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = resolve(__dirname, '..');

const args = process.argv.slice(2);
const cmd = args[0];

function hasFlag(name) {
  return args.includes(name);
}

function getFlagValue(name, fallback) {
  const idx = args.indexOf(name);
  if (idx !== -1 && args[idx + 1] && !args[idx + 1].startsWith('--')) {
    return args[idx + 1];
  }
  return fallback;
}

function showHelp() {
  console.log(`tbc-harness — Harness ejecutable para desarrollo guiado por PRD

Uso:
  tbc-harness init [--agent all|agents|claude] [--force-hook] [--force-skills] [--target <dir>]
      Instala skills, subagentes (tbc-builder, tbc-verifier), verificadores
      deterministas (.tbc-harness/checks/), el git hook pre-commit y, para
      Claude Code, un hook PreToolUse que impide al agente apagar esos controles.
      Las skills y subagentes que el proyecto ya cambió se conservan salvo --force-skills.

  tbc-harness status [--target <dir>]
      Muestra el estado actual del proyecto (PRD, AGENTS, plan, tareas, rama)
      y qué skill corresponde ejecutar a continuación.

  tbc-harness check [--staged] [--allow-main] [--allow-test-edit] [--allow-deps] [--allow-suppress] [--allow-rules] [--require-tasks] [--strict]
      Ejecuta los gates deterministas (check-phase.mjs y, si hay PRD+plan,
      controlar.mjs). Con --strict, controlar.mjs falla ante candidatos [M-xx] no ignorados.

  tbc-harness run [--label <nombre>] [--max-lines <n>] [--target <dir>] -- <comando...>
      Ejecuta un comando capturando la salida completa en .tbc-harness/logs/
      y mostrando un resumen compacto apto para el contexto del agente.

  tbc-harness verify [--fast|--full] [--staged] [--filter <expr>] [--strict] [--target <dir>]
      Ejecuta check-phase.mjs y los comandos configurados en .tbc-harness/config.json
      (fast: typecheck, lint, test/testFiltered; full: además build, smoke,
      budgets.maxAssetBytes y controlar.mjs).

  tbc-harness release-check [--strict] [--skip-verify] [--target <dir>]
      Semáforo pre-release antes de mergear a main: verifica rama, working tree limpio,
      push al día, check-phase.mjs, comandos y presupuestos de verify --full,
      0 tareas pendientes en docs/tareas_v*.md y controlar.mjs.

  tbc-harness worktree <add|list|remove> ...
      Aísla spikes, prototipos o tareas independientes en un Git worktree hermano:
        worktree add <nombre> [--branch <rama>] [--base <ref>] [--path <dir>] [--target <dir>]
        worktree list [--target <dir>]
        worktree remove <nombre|ruta> [--delete-branch] [--force] [--target <dir>]
`);
}

function filesUnder(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath ?? e.path, e.name)));
}

function sameTree(src, dest) {
  if (statSync(src).isFile()) {
    return existsSync(dest) && readFileSync(src).equals(readFileSync(dest));
  }
  return filesUnder(src).every((rel) => {
    const d = join(dest, rel);
    return existsSync(d) && readFileSync(join(src, rel)).equals(readFileSync(d));
  });
}

// Copia cada entrada (carpeta de skill o archivo de agente) sin pisar las que el proyecto cambió,
// salvo con force. Devuelve las rutas conservadas.
function installTree(srcRoot, destRoot, force) {
  mkdirSync(destRoot, { recursive: true });
  const kept = [];
  for (const name of readdirSync(srcRoot)) {
    const src = join(srcRoot, name);
    const dest = join(destRoot, name);
    if (existsSync(dest) && !sameTree(src, dest) && !force) {
      kept.push(dest);
      continue;
    }
    cpSync(src, dest, { recursive: true, force: true });
  }
  return kept;
}

const GUARD_COMMAND = 'node "$CLAUDE_PROJECT_DIR/.tbc-harness/checks/guard.mjs"';
const GUARD_MATCHER = 'Bash|PowerShell|Edit|Write|MultiEdit|NotebookEdit';

// Agrega el hook al .claude/settings.json del proyecto sin tocar el resto. Idempotente.
function installClaudeGuard(target) {
  const path = join(target, '.claude', 'settings.json');
  let settings = {};
  if (existsSync(path)) {
    try {
      settings = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      return { error: `${path} no es JSON válido; no se instaló el guardián. Corregilo y corré init de nuevo.` };
    }
  }
  settings.hooks ??= {};
  settings.hooks.PreToolUse ??= [];
  const already = settings.hooks.PreToolUse.some((e) => (e.hooks ?? []).some((h) => h.command === GUARD_COMMAND));
  if (already) return { path, added: false };
  settings.hooks.PreToolUse.push({
    matcher: GUARD_MATCHER,
    hooks: [{ type: 'command', command: GUARD_COMMAND }],
  });
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(settings, null, 2) + '\n');
  return { path, added: true };
}

function cmdInit() {
  const target = resolve(getFlagValue('--target', process.cwd()));
  const agent = getFlagValue('--agent', 'all');
  const forceHook = hasFlag('--force-hook');
  const forceSkills = hasFlag('--force-skills');

  if (!existsSync(target)) {
    console.error(`[tbc-harness] No existe el directorio destino: ${target}`);
    process.exit(1);
  }

  const installed = [];

  // 1. Skills
  const skillTargets = [];
  if (agent === 'all' || agent === 'agents') skillTargets.push(join(target, '.agents', 'skills'));
  if (agent === 'all' || agent === 'claude') skillTargets.push(join(target, '.claude', 'skills'));

  const kept = [];
  for (const dest of skillTargets) {
    kept.push(...installTree(join(PKG_ROOT, 'skills'), dest, forceSkills));
    installed.push(`skills → ${dest}`);
  }

  // 2. Subagentes (builder + verifier)
  const agentTargets = [];
  if (agent === 'all' || agent === 'agents') agentTargets.push(join(target, '.agents', 'agents'));
  if (agent === 'all' || agent === 'claude') agentTargets.push(join(target, '.claude', 'agents'));

  for (const dest of agentTargets) {
    kept.push(...installTree(join(PKG_ROOT, 'agents'), dest, forceSkills));
    installed.push(`agents → ${dest}`);
  }

  // 3. Verificadores deterministas + CLI local (offline)
  // No toca archivos propios del proyecto (.tbc-harness/config.json, rules.json, controlar-ignore.json).
  const checksDest = join(target, '.tbc-harness', 'checks');
  mkdirSync(checksDest, { recursive: true });
  copyFileSync(join(PKG_ROOT, 'bin', 'cli.mjs'), join(target, '.tbc-harness', 'cli.mjs'));
  copyFileSync(join(PKG_ROOT, 'checks', 'check-phase.mjs'), join(checksDest, 'check-phase.mjs'));
  copyFileSync(join(PKG_ROOT, 'checks', 'guard.mjs'), join(checksDest, 'guard.mjs'));
  copyFileSync(join(PKG_ROOT, 'checks', 'run-compact.mjs'), join(checksDest, 'run-compact.mjs'));
  copyFileSync(
    join(PKG_ROOT, 'skills', 'analyze-implementation', 'scripts', 'controlar.mjs'),
    join(checksDest, 'controlar.mjs')
  );
  installed.push(`cli    → ${join(target, '.tbc-harness', 'cli.mjs')}`);
  installed.push(`checks → ${checksDest}`);

  // 4. Hook PreToolUse de Claude Code (guard.mjs): el agente no puede apagar los gates.
  if (agent === 'all' || agent === 'claude') {
    const res = installClaudeGuard(target);
    if (res.error) console.log(`[tbc-harness] ⚠ ${res.error}`);
    else installed.push(`guard  → ${res.path}${res.added ? '' : ' (ya estaba)'}`);
  }

  // 5. Git hook pre-commit (compatible con repos normales y Git worktrees donde .git es archivo)
  const gitEntry = join(target, '.git');
  if (existsSync(gitEntry)) {
    let gitHooksDir = null;
    try {
      const hooksRaw = execFileSync('git', ['rev-parse', '--git-path', 'hooks'], {
        cwd: target,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
      if (hooksRaw) gitHooksDir = resolve(target, hooksRaw);
    } catch {
      if (statSync(gitEntry).isDirectory()) gitHooksDir = join(gitEntry, 'hooks');
    }

    if (!gitHooksDir) {
      console.log('[tbc-harness] ⚠ No se pudo resolver la carpeta de hooks de git; se omitió pre-commit.');
    } else {
      mkdirSync(gitHooksDir, { recursive: true });
      const hookDest = join(gitHooksDir, 'pre-commit');
      if (existsSync(hookDest) && !forceHook) {
        console.log(`[tbc-harness] ⚠ Ya existe ${hookDest}. Usá --force-hook para sobrescribirlo.`);
      } else {
        copyFileSync(join(PKG_ROOT, 'hooks', 'pre-commit'), hookDest);
        try {
          chmodSync(hookDest, 0o755);
        } catch {
          // En Windows chmod puede ser no-op
        }
        installed.push(`hook   → ${hookDest}`);
      }
    }
  } else {
    console.log('[tbc-harness] ℹ No se encontró .git/ en el destino; se omitió el hook pre-commit.');
  }

  console.log('\n[tbc-harness] Instalación completa:');
  for (const item of installed) console.log(`  ✓ ${item}`);
  if (kept.length > 0) {
    console.log('\n[tbc-harness] ⚠ Se conservaron versiones del proyecto distintas a las del harness:');
    for (const k of kept) console.log(`  · ${k}`);
    console.log('  Revisalas y, si querés reemplazarlas, corré init con --force-skills.');
  }
  console.log('\nSiguiente paso: corré `node .tbc-harness/cli.mjs status` (o `npx github:TomasCaballero/tbc-harness status`).');
}

// Mismo orden que controlar.mjs: por números de versión, para que v1.10.0 vaya después de v1.9.0.
function porVersion(a, b) {
  const x = (a.match(/\d+/g) ?? []).map(Number);
  const y = (b.match(/\d+/g) ?? []).map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  }
  return a.localeCompare(b);
}

// El PRD que enlaza el encabezado del plan (igual que controlar.mjs); si no enlaza ninguno, el último por versión.
function activePrd(target, prds, plan) {
  if (plan) {
    const text = readFileSync(join(target, 'docs', plan), 'utf8');
    const linked = text.match(/\]\(([^)]*PRD[^)]*\.md)\)/)?.[1];
    if (linked && existsSync(join(target, 'docs', linked))) return linked;
  }
  return prds.at(-1);
}

function listDocs(target) {
  const docsDir = join(target, 'docs');
  if (!existsSync(docsDir)) return [];
  return readdirSync(docsDir);
}

function getBranch(target) {
  for (const cmd of ['git symbolic-ref --short HEAD', 'git rev-parse --abbrev-ref HEAD']) {
    try {
      return execSync(cmd, {
        cwd: target,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    } catch {
      // probar fallback
    }
  }
  return null;
}

function cmdStatus() {
  const target = resolve(getFlagValue('--target', process.cwd()));
  const docs = listDocs(target);
  const hasAgentsMd = existsSync(join(target, 'AGENTS.md'));
  const prds = docs.filter((f) => /^PRD.*\.md$/i.test(f)).sort(porVersion);
  const plans = docs.filter((f) => /^plan_implementacion_v.*\.md$/i.test(f)).sort(porVersion);
  const tareas = docs.filter((f) => /^tareas_v.*\.md$/i.test(f)).sort(porVersion);
  const deploys = docs.filter((f) => /^guia-despliegue.*\.md$/i.test(f)).sort(porVersion);
  const hasGraph = existsSync(join(target, 'graphify-out', 'GRAPH_REPORT.md'));
  const hasChecks = existsSync(join(target, '.tbc-harness', 'checks', 'check-phase.mjs'));
  const branch = getBranch(target);

  console.log(`\n[tbc-harness] Estado del proyecto (${target})`);
  console.log(`  Rama git:       ${branch ?? '(sin repo git)'}`);
  console.log(`  Harness checks: ${hasChecks ? '✓ instalados' : '✗ no instalados (corré init)'}`);
  console.log(`  Grafo graphify: ${hasGraph ? '✓ graphify-out/GRAPH_REPORT.md' : '— no generado'}`);
  console.log(`  PRD:            ${prds.length ? activePrd(target, prds, plans.at(-1)) : '✗ falta'}`);
  console.log(`  AGENTS.md:      ${hasAgentsMd ? '✓ presente' : '✗ falta'}`);
  console.log(`  Plan:           ${plans.length ? plans.at(-1) : '✗ falta'}`);
  console.log(`  Tareas:         ${tareas.length ? tareas.at(-1) : '✗ falta'}`);
  console.log(`  Guía deploy:    ${deploys.length ? deploys.at(-1) : '— todavía no'}`);

  let nextStep = '';
  if (!prds.length) {
    nextStep = 'Ejecutá la skill `create-prd` para definir el PRD.';
  } else if (!hasAgentsMd) {
    nextStep = 'Ejecutá `create-agents-md` para generar AGENTS.md desde el PRD.';
  } else if (!plans.length) {
    nextStep = 'Ejecutá `create-implementation-plan` para armar el plan.';
  } else if (!tareas.length) {
    nextStep = 'Ejecutá `analyze-implementation` (1.ª pasada) y luego `create-tasks-for-implementation`.';
  } else {
    const activeTareas = join(target, 'docs', tareas.at(-1));
    const text = readFileSync(activeTareas, 'utf8');
    const done = (text.match(/^- \[x\] /gm) ?? []).length;
    const inProg = (text.match(/^- \[\/\] /gm) ?? []).length;
    const pending = (text.match(/^- \[ \] /gm) ?? []).length;
    console.log(`  Progreso:       ${done} hechas · ${inProg} en progreso · ${pending} pendientes`);

    if (pending === 0 && inProg === 0) {
      nextStep = 'Todas las tareas están cerradas. Ejecutá `create-deployment-guide` si vas a desplegar.';
    } else if (done === 0 && inProg === 0) {
      nextStep = 'Ejecutá `analyze-implementation` (2.ª pasada) y luego `implement-tasks` (con subagentes builder + verifier).';
    } else {
      nextStep = 'Seguí con `implement-tasks` (Coordinador → tbc-builder → tbc-verifier) para la fase en curso.';
    }
  }

  console.log(`\nSiguiente paso recomendado:\n  → ${nextStep}\n`);
}

function resolveCheckScript(target, name, repoFallback) {
  const candidates = [
    join(target, '.tbc-harness', 'checks', name),
    join(__dirname, 'checks', name),
    repoFallback,
  ];
  return candidates.find((p) => existsSync(p)) ?? repoFallback;
}

async function loadRunCompact(target) {
  const scriptPath = resolveCheckScript(target, 'run-compact.mjs', join(PKG_ROOT, 'checks', 'run-compact.mjs'));
  const mod = await import(pathToFileURL(scriptPath).href);
  return mod.runCompact;
}

function loadProjectConfig(target) {
  const cfgPath = join(target, '.tbc-harness', 'config.json');
  if (!existsSync(cfgPath)) return { path: cfgPath, exists: false, config: {} };
  try {
    return { path: cfgPath, exists: true, config: JSON.parse(readFileSync(cfgPath, 'utf8')) ?? {} };
  } catch (err) {
    return { path: cfgPath, exists: true, error: `No se pudo parsear ${cfgPath}: ${err.message}`, config: {} };
  }
}

function globToRegExp(pattern) {
  const norm = String(pattern).replaceAll('\\', '/');
  let re = '^';
  for (let i = 0; i < norm.length; i++) {
    const ch = norm[i];
    if (ch === '*') {
      if (norm[i + 1] === '*') {
        if (norm[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if (ch === '{') {
      const end = norm.indexOf('}', i + 1);
      if (end !== -1) {
        const alts = norm
          .slice(i + 1, end)
          .split(',')
          .map((s) => s.replace(/[.+^$|()[\]\\]/g, '\\$&'));
        re += `(?:${alts.join('|')})`;
        i = end;
      } else {
        re += '\\{';
      }
    } else if (/[.+^$|()[\]\\]/.test(ch)) {
      re += '\\' + ch;
    } else {
      re += ch;
    }
  }
  return new RegExp(re + '$');
}

const SKIP_WALK_DIRS = new Set(['.git', 'node_modules', '.tbc-harness', '.venv', '__pycache__']);

function walkProjectFiles(root) {
  const out = [];
  function visit(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (SKIP_WALK_DIRS.has(entry.name)) continue;
        visit(join(dir, entry.name));
      } else if (entry.isFile()) {
        const full = join(dir, entry.name);
        out.push({ rel: relative(root, full).replaceAll('\\', '/'), full });
      }
    }
  }
  visit(root);
  return out;
}

function formatBytes(n) {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function checkAssetBudgets(target, maxAssetBytes) {
  const result = { checked: 0, errors: [], warnings: [] };
  if (!maxAssetBytes || typeof maxAssetBytes !== 'object') return result;
  const entries = Object.entries(maxAssetBytes).filter(([, limit]) => Number.isFinite(limit) && limit > 0);
  if (entries.length === 0) return result;

  const allFiles = walkProjectFiles(target);
  for (const [pattern, limit] of entries) {
    result.checked++;
    const re = globToRegExp(pattern);
    const matched = allFiles.filter((f) => re.test(f.rel));
    if (matched.length === 0) {
      result.warnings.push(`Presupuesto maxAssetBytes: patrón '${pattern}' no coincidió con ningún archivo (¿corrió build?).`);
      continue;
    }
    let maxSeen = 0;
    let violated = false;
    for (const f of matched) {
      const size = statSync(f.full).size;
      if (size > maxSeen) maxSeen = size;
      if (size > limit) {
        violated = true;
        result.errors.push(
          `Presupuesto excedido: '${f.rel}' pesa ${formatBytes(size)} (límite: ${formatBytes(limit)} para '${pattern}').`
        );
      }
    }
    if (!violated) {
      console.log(`  ✓ [budget] ${pattern}: ${matched.length} archivo(s) OK (máx ${formatBytes(maxSeen)} / ${formatBytes(limit)})`);
    }
  }
  return result;
}

function cmdCheck() {
  const strict = hasFlag('--strict');
  const passArgs = args.slice(1).filter((a) => a !== '--strict');
  const checkScript = resolveCheckScript(process.cwd(), 'check-phase.mjs', join(PKG_ROOT, 'checks', 'check-phase.mjs'));

  console.log('[tbc-harness] 1/2 — Gate de fase / git (check-phase.mjs)');
  const res1 = spawnSync(process.execPath, [checkScript, ...passArgs], { stdio: 'inherit' });
  let failed = res1.status !== 0;

  const docs = listDocs(process.cwd());
  const hasPrd = docs.some((f) => /^PRD.*\.md$/i.test(f));
  const hasPlan = docs.some((f) => /^plan_implementacion_v.*\.md$/i.test(f));

  if (hasPrd && hasPlan) {
    console.log('\n[tbc-harness] 2/2 — Control mecánico de documentos (controlar.mjs)');
    const controlScript = resolveCheckScript(
      process.cwd(),
      'controlar.mjs',
      join(PKG_ROOT, 'skills', 'analyze-implementation', 'scripts', 'controlar.mjs')
    );
    const controlArgs = strict ? [controlScript, '--strict'] : [controlScript];
    const res2 = spawnSync(process.execPath, controlArgs, { stdio: 'inherit' });
    if (res2.status !== 0) failed = true;
  } else {
    console.log('\n[tbc-harness] 2/2 — controlar.mjs omitido (no hay PRD + plan en docs/).');
  }

  process.exit(failed ? 1 : 0);
}

async function cmdRun() {
  const rest = args.slice(1);
  let label;
  let maxLines = 60;
  let target = process.cwd();
  let cmdStart = -1;

  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (token === '--') {
      cmdStart = i + 1;
      break;
    } else if (token === '--label' && rest[i + 1]) {
      label = rest[++i];
    } else if (token === '--max-lines' && rest[i + 1]) {
      maxLines = Number(rest[++i]);
    } else if (token === '--target' && rest[i + 1]) {
      target = resolve(rest[++i]);
    } else {
      cmdStart = i;
      break;
    }
  }

  const cmdArgs = cmdStart >= 0 ? rest.slice(cmdStart) : [];
  if (cmdArgs.length === 0) {
    console.error('[tbc-harness] Uso: tbc-harness run [--label <nombre>] [--max-lines <n>] [--target <dir>] -- <comando...>');
    process.exit(2);
  }

  const runCompact = await loadRunCompact(target);
  const res = runCompact(cmdArgs, { cwd: target, label, maxLines });
  process.exit(res.status);
}

async function runConfiguredCommands(target, commands, steps) {
  const runCompact = await loadRunCompact(target);
  let failed = false;
  let executed = 0;
  for (const { key, label, cmdOverride } of steps) {
    const cmdStr = cmdOverride ?? commands?.[key];
    if (!cmdStr || typeof cmdStr !== 'string' || !cmdStr.trim()) continue;
    executed++;
    const r = runCompact(cmdStr, { cwd: target, label });
    if (r.status !== 0) failed = true;
  }
  return { executed, failed };
}

async function cmdVerify() {
  const target = resolve(getFlagValue('--target', process.cwd()));
  const full = hasFlag('--full');
  const staged = hasFlag('--staged');
  const strict = hasFlag('--strict');
  const filterExpr = getFlagValue('--filter', null);

  console.log(`\n[tbc-harness] Verify (${full ? 'full' : 'fast'}) — ${target}`);

  let failed = false;

  // 1. Gate determinista check-phase.mjs
  const checkScript = resolveCheckScript(target, 'check-phase.mjs', join(PKG_ROOT, 'checks', 'check-phase.mjs'));
  const checkArgs = [checkScript, ...(staged ? ['--staged'] : [])];
  const resCheck = spawnSync(process.execPath, checkArgs, { cwd: target, stdio: 'inherit' });
  if (resCheck.status !== 0) failed = true;

  // 2. Comandos del proyecto desde .tbc-harness/config.json
  const loaded = loadProjectConfig(target);
  if (loaded.error) {
    console.error(`[tbc-harness] ✖ ${loaded.error}`);
    process.exit(1);
  }
  const cmds = loaded.config.commands ?? {};

  let testCmd = cmds.test;
  let testLabel = 'test';
  if (filterExpr) {
    if (cmds.testFiltered) {
      testCmd = cmds.testFiltered.includes('{filter}')
        ? cmds.testFiltered.replaceAll('{filter}', filterExpr)
        : `${cmds.testFiltered} ${filterExpr}`;
      testLabel = 'test-filtered';
    } else if (cmds.test) {
      testCmd = `${cmds.test} ${filterExpr}`;
      testLabel = 'test-filtered';
    }
  }

  const steps = [
    { key: 'typecheck', label: 'typecheck' },
    { key: 'lint', label: 'lint' },
    { key: 'test', label: testLabel, cmdOverride: testCmd },
  ];
  if (full) {
    steps.push({ key: 'build', label: 'build' }, { key: 'smoke', label: 'smoke' });
  }

  const { executed, failed: cmdFailed } = await runConfiguredCommands(target, cmds, steps);
  if (cmdFailed) failed = true;
  if (executed === 0) {
    console.log('  ℹ Sin comandos configurados en .tbc-harness/config.json (solo se corrió check-phase.mjs).');
  }

  // 3. En --full, chequear presupuestos de tamaño (budgets.maxAssetBytes) y controlar.mjs
  if (full) {
    const budgetRes = checkAssetBudgets(target, loaded.config.budgets?.maxAssetBytes);
    for (const w of budgetRes.warnings) console.log(`  ⚠ ${w}`);
    for (const e of budgetRes.errors) console.error(`  ✖ ${e}`);
    if (budgetRes.errors.length > 0) failed = true;

    const docs = listDocs(target);
    const hasPrd = docs.some((f) => /^PRD.*\.md$/i.test(f));
    const hasPlan = docs.some((f) => /^plan_implementacion_v.*\.md$/i.test(f));
    if (hasPrd && hasPlan) {
      const controlScript = resolveCheckScript(
        target,
        'controlar.mjs',
        join(PKG_ROOT, 'skills', 'analyze-implementation', 'scripts', 'controlar.mjs')
      );
      const controlArgs = strict ? [controlScript, '--strict'] : [controlScript];
      const resCtrl = spawnSync(process.execPath, controlArgs, { cwd: target, stdio: 'inherit' });
      if (resCtrl.status !== 0) failed = true;
    }
  }

  if (failed) {
    console.error('\n[tbc-harness] VERIFY FAIL\n');
    process.exit(1);
  }
  console.log('\n[tbc-harness] VERIFY PASS\n');
}

async function cmdReleaseCheck() {
  const target = resolve(getFlagValue('--target', process.cwd()));
  const strict = hasFlag('--strict');
  const skipVerify = hasFlag('--skip-verify');
  const errors = [];
  const warnings = [];

  const runGit = (gitArgs) => {
    try {
      return execSync(`git ${gitArgs}`, {
        cwd: target,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    } catch {
      return null;
    }
  };

  console.log(`\n[tbc-harness] Release check (${target})`);

  // 1. Rama de versión
  const branch = getBranch(target);
  if (!branch) {
    errors.push('No se detectó un repositorio git válido.');
  } else if (branch === 'main' || branch === 'master') {
    errors.push(`Estás en '${branch}'. Corré release-check desde la rama de versión (ej. v1.0.0) antes de mergear.`);
  } else {
    console.log(`  ✓ Rama de versión: ${branch}`);
  }

  // 2. Working tree limpio
  const porcelain = runGit('status --porcelain');
  if (porcelain === null) {
    errors.push('No se pudo leer git status.');
  } else if (porcelain.length > 0) {
    const count = porcelain.split(/\r?\n/).filter(Boolean).length;
    errors.push(`Working tree sucio (${count} archivo(s) sin commitear). Commiteá o limpiá antes del release.`);
  } else {
    console.log('  ✓ Working tree limpio');
  }

  // 3. Push sincronizado con remoto
  const upstream = runGit('rev-parse --abbrev-ref @{u}');
  if (!upstream) {
    warnings.push('La rama no tiene upstream configurado (recordá pushear antes de mergear).');
  } else {
    const ahead = Number(runGit('rev-list --count @{u}..HEAD') ?? '0');
    if (ahead > 0) {
      errors.push(`Hay ${ahead} commit(s) locales sin pushear a '${upstream}'.`);
    } else {
      console.log(`  ✓ Rama sincronizada con ${upstream}`);
    }
  }

  // 4. Todas las tareas cerradas
  const docs = listDocs(target);
  const tareas = docs.filter((f) => /^tareas_v.*\.md$/i.test(f)).sort(porVersion);
  if (!tareas.length) {
    errors.push('No se encontró ningún docs/tareas_v*.md.');
  } else {
    const active = tareas.at(-1);
    const text = readFileSync(join(target, 'docs', active), 'utf8');
    const done = (text.match(/^- \[x\] /gm) ?? []).length;
    const inProg = (text.match(/^- \[\/\] /gm) ?? []).length;
    const pending = (text.match(/^- \[ \] /gm) ?? []).length;

    if (pending > 0 || inProg > 0) {
      errors.push(`${active} todavía tiene ${inProg} tarea(s) en progreso y ${pending} pendiente(s) (${done} hechas).`);
    } else if (done === 0) {
      errors.push(`${active} no tiene tareas marcadas como [x].`);
    } else {
      console.log(`  ✓ ${active}: ${done}/${done} tareas cerradas`);
    }
  }

  // 5. Gate determinista + verificación real del proyecto (verify --full)
  const checkScript = resolveCheckScript(target, 'check-phase.mjs', join(PKG_ROOT, 'checks', 'check-phase.mjs'));
  const resPhase = spawnSync(process.execPath, [checkScript, '--allow-main'], { cwd: target, encoding: 'utf8' });
  if (resPhase.status !== 0) {
    const detail = (resPhase.stderr ?? '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith('✖'))
      .slice(0, 3)
      .join(' | ');
    errors.push(detail ? `check-phase.mjs falló: ${detail}` : 'check-phase.mjs devolvió error.');
  } else {
    console.log('  ✓ check-phase.mjs PASS');
  }

  if (skipVerify) {
    warnings.push('--skip-verify activo: se omitió la ejecución de comandos de .tbc-harness/config.json.');
  } else {
    const loaded = loadProjectConfig(target);
    if (loaded.error) {
      errors.push(loaded.error);
    } else {
      const cmds = loaded.config.commands ?? {};
      const { executed, failed: cmdFailed } = await runConfiguredCommands(target, cmds, [
        { key: 'typecheck', label: 'typecheck' },
        { key: 'lint', label: 'lint' },
        { key: 'test', label: 'test' },
        { key: 'build', label: 'build' },
        { key: 'smoke', label: 'smoke' },
      ]);
      if (executed === 0) {
        warnings.push('No hay comandos configurados en .tbc-harness/config.json (typecheck/lint/test/build/smoke); asegurate de haber corrido la suite real.');
      } else if (cmdFailed) {
        errors.push('Falló uno o más comandos de verificación configurados en .tbc-harness/config.json (ver logs en .tbc-harness/logs/).');
      }
      const budgetRes = checkAssetBudgets(target, loaded.config.budgets?.maxAssetBytes);
      warnings.push(...budgetRes.warnings);
      errors.push(...budgetRes.errors);
    }
  }

  // 6. Control mecánico de documentos (controlar.mjs)
  const hasPrd = docs.some((f) => /^PRD.*\.md$/i.test(f));
  const hasPlan = docs.some((f) => /^plan_implementacion_v.*\.md$/i.test(f));
  if (hasPrd && hasPlan) {
    const controlScript = resolveCheckScript(
      target,
      'controlar.mjs',
      join(PKG_ROOT, 'skills', 'analyze-implementation', 'scripts', 'controlar.mjs')
    );
    const hasIgnoreFile = existsSync(join(target, '.tbc-harness', 'controlar-ignore.json'));
    const useStrict = strict || hasIgnoreFile;
    const controlArgs = useStrict ? [controlScript, '--strict'] : [controlScript];
    const res = spawnSync(process.execPath, controlArgs, { cwd: target, encoding: 'utf8' });
    const mHits = (res.stdout.match(/\[M-\d+\]/g) ?? []).length;
    if (res.status !== 0) {
      errors.push(
        mHits > 0
          ? `controlar.mjs (--strict) reportó ${mHits} candidato(s) [M-xx] sin resolver ni descartar en .tbc-harness/controlar-ignore.json.`
          : 'controlar.mjs devolvió error (revisá coherencia PRD/plan/tareas).'
      );
    } else if (mHits > 0) {
      warnings.push(`controlar.mjs reportó ${mHits} candidato(s) [M-xx] — verificá que sean falsos positivos descartados.`);
    } else {
      console.log('  ✓ controlar.mjs: 0 candidatos');
    }
  }

  // 7. Guía de despliegue (aviso)
  const deploys = docs.filter((f) => /^guia-despliegue.*\.md$/i.test(f));
  if (!deploys.length) {
    warnings.push('No se encontró docs/guia-despliegue*.md (ejecutá `create-deployment-guide` si aplica deploy a servidor).');
  } else {
    console.log(`  ✓ Guía de despliegue: ${deploys.at(-1)}`);
  }

  if (warnings.length > 0) {
    console.log('\n[tbc-harness] Advertencias:');
    for (const w of warnings) console.log(`  ⚠ ${w}`);
  }

  if (errors.length > 0) {
    console.error('\n[tbc-harness] RELEASE BLOQUEADO — Resolvé antes de mergear a main:');
    for (const e of errors) console.error(`  ✖ ${e}`);
    process.exit(1);
  }

  console.log(`\n[tbc-harness] PASS — ${branch} está listo para merge a main y tag.\n`);
}

function parseWorktrees(cwd) {
  const out = execFileSync('git', ['worktree', 'list', '--porcelain'], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const list = [];
  let current = null;
  for (const raw of out.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      if (current) list.push(current);
      current = null;
      continue;
    }
    if (line.startsWith('worktree ')) {
      if (current) list.push(current);
      current = { path: line.slice('worktree '.length), head: '', branch: null, detached: false, bare: false };
    } else if (current && line.startsWith('HEAD ')) {
      current.head = line.slice('HEAD '.length);
    } else if (current && line.startsWith('branch ')) {
      current.branch = line.slice('branch '.length).replace(/^refs\/heads\//, '');
    } else if (current && line === 'detached') {
      current.detached = true;
    } else if (current && line === 'bare') {
      current.bare = true;
    }
  }
  if (current) list.push(current);
  return list;
}

function cmdWorktree() {
  const sub = args[1];
  const target = resolve(getFlagValue('--target', process.cwd()));

  let repoRoot;
  try {
    repoRoot = resolve(
      execFileSync('git', ['rev-parse', '--show-toplevel'], {
        cwd: target,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim()
    );
  } catch {
    console.error('[tbc-harness] No se detectó un repositorio git válido.');
    process.exit(1);
  }

  if (sub === 'list') {
    const list = parseWorktrees(repoRoot);
    console.log(`\n[tbc-harness] Worktrees (${list.length}):`);
    list.forEach((wt, idx) => {
      const tag = idx === 0 ? ' (principal)' : '';
      const ref = wt.branch ? wt.branch : wt.detached ? `detached@${wt.head.slice(0, 7)}` : wt.bare ? 'bare' : '?';
      console.log(`  · ${wt.path}  [${ref}]${tag}`);
    });
    console.log('');
    return;
  }

  if (sub === 'add') {
    const name = args[2];
    if (!name || name.startsWith('--') || !/^[A-Za-z0-9._-]+$/.test(name) || name === '.' || name === '..') {
      console.error('[tbc-harness] Uso: tbc-harness worktree add <nombre> [--branch <rama>] [--base <ref>] [--path <dir>] [--target <dir>]');
      console.error('  <nombre> solo puede contener letras, números, ".", "_" y "-".');
      process.exit(2);
    }
    const branch = getFlagValue('--branch', `wt/${name}`);
    if (branch === 'main' || branch === 'master') {
      console.error(`[tbc-harness] No se permite crear un worktree sobre la rama protegida '${branch}'.`);
      process.exit(1);
    }
    const base = getFlagValue('--base', null);
    const customPath = getFlagValue('--path', null);
    const destPath = customPath ? resolve(target, customPath) : resolve(repoRoot, '..', `${basename(repoRoot)}-wt-${name}`);

    if (existsSync(destPath)) {
      console.error(`[tbc-harness] Ya existe la ruta destino: ${destPath}`);
      process.exit(1);
    }

    const branchExists =
      spawnSync('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: repoRoot }).status === 0;
    const gitArgs = branchExists
      ? ['worktree', 'add', destPath, branch]
      : ['worktree', 'add', '-b', branch, destPath, ...(base ? [base] : [])];

    const res = spawnSync('git', gitArgs, { cwd: repoRoot, encoding: 'utf8' });
    if (res.status !== 0) {
      console.error(`[tbc-harness] No se pudo crear el worktree:\n${res.stderr || res.stdout}`);
      process.exit(1);
    }

    console.log(`\n[tbc-harness] Worktree creado:`);
    console.log(`  ✓ Ruta:  ${destPath}`);
    console.log(`  ✓ Rama:  ${branch}`);
    console.log(`  ℹ Para eliminarlo al terminar: node .tbc-harness/cli.mjs worktree remove ${name} --delete-branch\n`);
    return;
  }

  if (sub === 'remove') {
    const selector = args[2];
    if (!selector || selector.startsWith('--')) {
      console.error('[tbc-harness] Uso: tbc-harness worktree remove <nombre|ruta> [--delete-branch] [--force] [--target <dir>]');
      process.exit(2);
    }
    const force = hasFlag('--force');
    const deleteBranch = hasFlag('--delete-branch');
    const list = parseWorktrees(repoRoot);
    const mainWt = list[0];
    const mainBase = mainWt ? basename(mainWt.path) : basename(repoRoot);
    const selectorPath = resolve(target, selector).toLowerCase();

    const found = list.find((wt) => {
      const wtPath = resolve(wt.path).toLowerCase();
      const wtBase = basename(wt.path);
      return (
        wtPath === selectorPath ||
        wtBase === `${mainBase}-wt-${selector}` ||
        wtBase === selector ||
        wt.branch === `wt/${selector}` ||
        wt.branch === selector
      );
    });

    if (!found) {
      console.error(`[tbc-harness] No se encontró ningún worktree que coincida con '${selector}'. Corré 'worktree list' para ver los activos.`);
      process.exit(1);
    }
    if (mainWt && resolve(found.path).toLowerCase() === resolve(mainWt.path).toLowerCase()) {
      console.error('[tbc-harness] No se puede eliminar el worktree principal.');
      process.exit(1);
    }

    const rmArgs = ['worktree', 'remove', ...(force ? ['--force'] : []), found.path];
    const res = spawnSync('git', rmArgs, { cwd: repoRoot, encoding: 'utf8' });
    if (res.status !== 0) {
      console.error(`[tbc-harness] No se pudo eliminar el worktree '${found.path}':\n${res.stderr || res.stdout}`);
      process.exit(1);
    }
    console.log(`  ✓ Worktree eliminado: ${found.path}`);

    if (deleteBranch && found.branch && found.branch !== 'main' && found.branch !== 'master') {
      const brRes = spawnSync('git', ['branch', force ? '-D' : '-d', found.branch], { cwd: repoRoot, encoding: 'utf8' });
      if (brRes.status === 0) {
        console.log(`  ✓ Rama local eliminada: ${found.branch}`);
      } else {
        console.log(`  ⚠ No se pudo borrar la rama '${found.branch}' (usá --force si no fue mergeada): ${(brRes.stderr || '').trim()}`);
      }
    }
    return;
  }

  console.error('[tbc-harness] Subcomando de worktree inválido. Usá: add | list | remove');
  process.exit(2);
}

switch (cmd) {
  case 'init':
    cmdInit();
    break;
  case 'status':
    cmdStatus();
    break;
  case 'check':
    cmdCheck();
    break;
  case 'run':
    await cmdRun();
    break;
  case 'verify':
    await cmdVerify();
    break;
  case 'release-check':
    await cmdReleaseCheck();
    break;
  case 'worktree':
    cmdWorktree();
    break;
  case '-h':
  case '--help':
  case undefined:
    showHelp();
    break;
  default:
    console.error(`[tbc-harness] Comando desconocido: ${cmd}\n`);
    showHelp();
    process.exit(1);
}
