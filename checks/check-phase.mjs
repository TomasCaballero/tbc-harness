#!/usr/bin/env node
// Gate determinista de fase / pre-commit para tbc-harness.
// Cero dependencias externas. Node 18+.
// Uso: node check-phase.mjs [--staged] [--allow-main] [--allow-test-edit] [--require-tasks]

import { execSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';

const flags = new Set(process.argv.slice(2));
const onlyStaged = flags.has('--staged');
const allowMain = flags.has('--allow-main');
const allowTestEdit = flags.has('--allow-test-edit') || process.env.TBC_ALLOW_TEST_EDIT === '1';
const requireTasks = flags.has('--require-tasks');

function git(cmd) {
  return execSync(`git ${cmd}`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function tryGit(cmd) {
  try {
    return git(cmd);
  } catch {
    return '';
  }
}

const errors = [];
const warnings = [];

// 1. Verificar que estamos en un repo git
if (!tryGit('rev-parse --is-inside-work-tree')) {
  console.error('[tbc-harness] No estás dentro de un repositorio git.');
  process.exit(2);
}

// 2. Rama protegida (main / master)
const branch = tryGit('symbolic-ref --short HEAD') || tryGit('rev-parse --abbrev-ref HEAD');
if (!allowMain && (branch === 'main' || branch === 'master')) {
  errors.push(`Rama protegida: estás en '${branch}'. Trabajá en la rama de versión (ej. v1.0.0).`);
}

// 3. Lista de archivos tocados
const diffTarget = onlyStaged ? '--cached' : 'HEAD';
let filesRaw = onlyStaged
  ? tryGit('diff --cached --name-only --diff-filter=ACMR')
  : tryGit('diff --name-only --diff-filter=ACMR');

if (!onlyStaged) {
  const stagedRaw = tryGit('diff --cached --name-only --diff-filter=ACMR');
  filesRaw = [filesRaw, stagedRaw].filter(Boolean).join('\n');
}

const files = [...new Set(filesRaw.split(/\r?\n/).map((f) => f.trim()).filter(Boolean))];

// 4. Archivos sensibles / secretos
const allowedEnv = /(^|\/)\.env\.(example|template|sample)$/i;
const sensitivePatterns = [
  /(^|\/)\.env(\..+)?$/i,
  /(^|\/)secrets\.json$/i,
  /(^|\/)appsettings\.Production\.json$/i,
  /\.(pem|key|pfx|p12|jks)$/i,
  /(^|\/)id_(rsa|ed25519)$/i,
];

for (const f of files) {
  if (allowedEnv.test(f)) continue;
  if (sensitivePatterns.some((re) => re.test(f))) {
    errors.push(`Archivo sensible detectado: '${f}'. Nunca commitear secretos, claves ni .env reales.`);
  }
}

// 5. Detectar "trampa" en tests (Skip / .skip / xfail / @Disabled / @Ignore)
const isTestFile = (f) =>
  /(^|\/)(tests?|__tests__|specs?)\//i.test(f) ||
  /(test|spec)\.[a-z0-9]+$/i.test(f) ||
  /(Tests?|Specs?)\.(cs|ts|js|py|java|go)$/i.test(f);

const cheatPatterns = [
  { name: 'Skip en xUnit/NUnit', re: /\bSkip\s*=/ },
  { name: '.skip() en JS/TS', re: /\b(it|test|describe)\.skip\s*\(/ },
  { name: 'xit / xdescribe', re: /\b(xit|xdescribe|xtest)\s*\(/ },
  { name: 'pytest skip / xfail', re: /pytest\.mark\.(skip|skipif|xfail)/ },
  { name: '@Disabled / @Ignore', re: /@(Disabled|Ignore)\b/ },
];

const testFiles = files.filter(isTestFile);
for (const tf of testFiles) {
  const diff = onlyStaged
    ? tryGit(`diff --cached -U0 -- "${tf}"`)
    : tryGit(`diff -U0 ${diffTarget} -- "${tf}"`) || tryGit(`diff --cached -U0 -- "${tf}"`);

  const addedLines = diff
    .split(/\r?\n/)
    .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
    .map((l) => l.slice(1));

  for (const line of addedLines) {
    for (const pat of cheatPatterns) {
      if (pat.re.test(line)) {
        errors.push(`Posible trampa en test (${pat.name}) en '${tf}': ${line.trim()}`);
      }
    }
  }
}

// 5b. Protección append-only sobre tests existentes (evita editar/borrar tests sin permiso)
const hasHead = Boolean(tryGit('rev-parse --verify HEAD'));
if (hasHead) {
  const statusLinesRaw = onlyStaged
    ? tryGit('diff --cached --name-status')
    : [tryGit('diff --name-status HEAD'), tryGit('diff --cached --name-status')]
        .filter(Boolean)
        .join('\n');

  const seenStatus = new Set();
  for (const rawLine of statusLinesRaw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || seenStatus.has(line)) continue;
    seenStatus.add(line);

    const parts = line.split('\t');
    const st = parts[0];
    const filePath = parts.length >= 3 ? parts[2] : parts[1];
    if (!filePath || !isTestFile(filePath)) continue;

    if (st === 'D') {
      const msg = `Test existente eliminado sin autorización: '${filePath}'. Si fue aprobado por el usuario, usá TBC_ALLOW_TEST_EDIT=1.`;
      if (allowTestEdit) warnings.push(`TBC_ALLOW_TEST_EDIT=1 activo: se permitió eliminar '${filePath}'.`);
      else errors.push(msg);
      continue;
    }

    if (st.startsWith('M') || st.startsWith('R')) {
      const diff = onlyStaged
        ? tryGit(`diff --cached -U0 -- "${filePath}"`)
        : tryGit(`diff -U0 HEAD -- "${filePath}"`) || tryGit(`diff --cached -U0 -- "${filePath}"`);

      const removedLines = diff
        .split(/\r?\n/)
        .filter((l) => l.startsWith('-') && !l.startsWith('---'))
        .map((l) => l.slice(1))
        .filter((l) => l.trim().length > 0);

      if (removedLines.length > 0) {
        const sample = removedLines[0].trim().slice(0, 80);
        const msg =
          `Test existente modificado ('${filePath}', ${removedLines.length} línea(s) alteradas/borradas, ej.: "${sample}"). ` +
          `Solo se permite agregar tests nuevos; si el cambio fue aprobado por el usuario, usá TBC_ALLOW_TEST_EDIT=1.`;
        if (allowTestEdit) {
          warnings.push(`TBC_ALLOW_TEST_EDIT=1 activo: se permitió modificar '${filePath}' (${removedLines.length} línea(s)).`);
        } else {
          errors.push(msg);
        }
      }
    }
  }
}

// 6. Verificar actualización de docs/tareas_v*.md
const hasTareasDoc =
  existsSync('docs') && readdirSync('docs').some((n) => /^tareas_v.*\.md$/i.test(n));

if (hasTareasDoc && files.length > 0) {
  const tareasTouched = files.some((f) => /^docs\/tareas_v.*\.md$/i.test(f.replaceAll('\\', '/')));
  if (!tareasTouched) {
    const msg = 'No se modificó ningún docs/tareas_v*.md en este cambio (recordá actualizar casillas y §1 al cerrar fase).';
    if (requireTasks) errors.push(msg);
    else warnings.push(msg);
  }
}

// Resultado
if (warnings.length > 0) {
  console.log('\n[tbc-harness] Advertencias:');
  for (const w of warnings) console.log(`  ⚠ ${w}`);
}

if (errors.length > 0) {
  console.error('\n[tbc-harness] FAIL — Se bloquearon los cambios por:');
  for (const e of errors) console.error(`  ✖ ${e}`);
  process.exit(1);
}

console.log(`[tbc-harness] PASS — Rama '${branch}', ${files.length} archivo(s) verificados.`);
