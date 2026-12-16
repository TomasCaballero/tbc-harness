#!/usr/bin/env node
// CLI de tbc-harness: init | status | check
// Cero dependencias externas. Node 18+.

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, chmodSync, copyFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, execSync } from 'node:child_process';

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

  tbc-harness check [--staged] [--allow-main] [--allow-test-edit] [--allow-deps] [--require-tasks]
      Ejecuta los gates deterministas (check-phase.mjs y, si hay PRD+plan,
      controlar.mjs).

  tbc-harness release-check [--target <dir>]
      Semáforo pre-release antes de mergear a main: verifica working tree limpio,
      push al día, 0 tareas pendientes en docs/tareas_v*.md y controlar.mjs.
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
  const checksDest = join(target, '.tbc-harness', 'checks');
  mkdirSync(checksDest, { recursive: true });
  copyFileSync(join(PKG_ROOT, 'bin', 'cli.mjs'), join(target, '.tbc-harness', 'cli.mjs'));
  copyFileSync(join(PKG_ROOT, 'checks', 'check-phase.mjs'), join(checksDest, 'check-phase.mjs'));
  copyFileSync(join(PKG_ROOT, 'checks', 'guard.mjs'), join(checksDest, 'guard.mjs'));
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

  // 5. Git hook pre-commit
  const gitHooksDir = join(target, '.git', 'hooks');
  if (existsSync(join(target, '.git'))) {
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

function cmdCheck() {
  const passArgs = args.slice(1);
  const localCheck = join(process.cwd(), '.tbc-harness', 'checks', 'check-phase.mjs');
  const checkScript = existsSync(localCheck) ? localCheck : join(PKG_ROOT, 'checks', 'check-phase.mjs');

  console.log('[tbc-harness] 1/2 — Gate de fase / git (check-phase.mjs)');
  const res1 = spawnSync(process.execPath, [checkScript, ...passArgs], { stdio: 'inherit' });
  let failed = res1.status !== 0;

  const docs = listDocs(process.cwd());
  const hasPrd = docs.some((f) => /^PRD.*\.md$/i.test(f));
  const hasPlan = docs.some((f) => /^plan_implementacion_v.*\.md$/i.test(f));

  if (hasPrd && hasPlan) {
    console.log('\n[tbc-harness] 2/2 — Control mecánico de documentos (controlar.mjs)');
    const localControl = join(process.cwd(), '.tbc-harness', 'checks', 'controlar.mjs');
    const controlScript = existsSync(localControl)
      ? localControl
      : join(PKG_ROOT, 'skills', 'analyze-implementation', 'scripts', 'controlar.mjs');
    const res2 = spawnSync(process.execPath, [controlScript], { stdio: 'inherit' });
    if (res2.status !== 0) failed = true;
  } else {
    console.log('\n[tbc-harness] 2/2 — controlar.mjs omitido (no hay PRD + plan en docs/).');
  }

  process.exit(failed ? 1 : 0);
}

function cmdReleaseCheck() {
  const target = resolve(getFlagValue('--target', process.cwd()));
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

  // 5. Control mecánico de documentos (controlar.mjs)
  const hasPrd = docs.some((f) => /^PRD.*\.md$/i.test(f));
  const hasPlan = docs.some((f) => /^plan_implementacion_v.*\.md$/i.test(f));
  if (hasPrd && hasPlan) {
    const localControl = join(target, '.tbc-harness', 'checks', 'controlar.mjs');
    const controlScript = existsSync(localControl)
      ? localControl
      : join(PKG_ROOT, 'skills', 'analyze-implementation', 'scripts', 'controlar.mjs');
    const res = spawnSync(process.execPath, [controlScript], { cwd: target, encoding: 'utf8' });
    if (res.status !== 0) {
      errors.push('controlar.mjs devolvió error (revisá coherencia PRD/plan/tareas).');
    } else {
      const mHits = (res.stdout.match(/\[M-\d+\]/g) ?? []).length;
      if (mHits > 0) {
        warnings.push(`controlar.mjs reportó ${mHits} candidato(s) [M-xx] — verificá que sean falsos positivos descartados.`);
      } else {
        console.log('  ✓ controlar.mjs: 0 candidatos');
      }
    }
  }

  // 6. Guía de despliegue (aviso)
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
  case 'release-check':
    cmdReleaseCheck();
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
