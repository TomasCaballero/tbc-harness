#!/usr/bin/env node
// Gate determinista de fase / pre-commit para tbc-harness.
// Cero dependencias externas. Node 18+.
// Uso: node check-phase.mjs [--staged] [--allow-main] [--allow-test-edit] [--allow-deps] [--require-tasks]

import { execSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';

const flags = new Set(process.argv.slice(2));
const onlyStaged = flags.has('--staged');
const allowMain = flags.has('--allow-main');
const allowTestEdit = flags.has('--allow-test-edit') || process.env.TBC_ALLOW_TEST_EDIT === '1';
const allowDeps = flags.has('--allow-deps') || process.env.TBC_ALLOW_DEPS === '1';
const requireTasks = flags.has('--require-tasks');

// core.quotePath=false: sin esto git escapa los nombres con tildes o ñ y los diffs por ruta salen vacíos.
function git(cmd) {
  return execSync(`git -c core.quotePath=false ${cmd}`, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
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

// 3. Lista de archivos tocados (sin --staged también los nuevos sin agregar: es lo que deja el builder)
const splitLines = (text) => text.split(/\r?\n/).map((f) => f.trim()).filter(Boolean);

const untracked = new Set(onlyStaged ? [] : splitLines(tryGit('ls-files --others --exclude-standard')));
const filesRaw = onlyStaged
  ? tryGit('diff --cached --name-only --diff-filter=ACMR')
  : [tryGit('diff --name-only --diff-filter=ACMR'), tryGit('diff --cached --name-only --diff-filter=ACMR')].join('\n');

const files = [...new Set([...splitLines(filesRaw), ...untracked])];

function diffOf(f) {
  return onlyStaged
    ? tryGit(`diff --cached -U0 -- "${f}"`)
    : tryGit(`diff -U0 HEAD -- "${f}"`) || tryGit(`diff --cached -U0 -- "${f}"`);
}

// Un archivo sin agregar es todo línea nueva. Se saltean los binarios y los muy grandes.
const MAX_UNTRACKED_BYTES = 1024 * 1024;
function untrackedLines(f) {
  if (!existsSync(f) || statSync(f).size > MAX_UNTRACKED_BYTES) return [];
  const text = readFileSync(f, 'utf8');
  return text.includes('\0') ? [] : text.split(/\r?\n/);
}

const addedCache = new Map();
function addedLines(f) {
  if (!addedCache.has(f)) {
    const lines = untracked.has(f)
      ? untrackedLines(f)
      : diffOf(f)
          .split(/\r?\n/)
          .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
          .map((l) => l.slice(1));
    addedCache.set(f, lines);
  }
  return addedCache.get(f);
}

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

// 4b. Escáner rápido de secretos hardcodeados en líneas agregadas (+)
const secretPatterns = [
  { name: 'Clave privada PEM/SSH', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/ },
  { name: 'API key OpenAI/Anthropic', re: /\bsk-(?:proj-|ant-)[A-Za-z0-9_-]{20,}\b/ },
  { name: 'Token de GitHub', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: 'AWS Access Key ID', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Google API Key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'Contraseña en connection string', re: /(?:Password|Pwd)\s*=\s*([^;\s"'<>{}$*]{6,})/i, skipMarkdown: true },
];
const placeholderValue = /^(changeme|example|placeholder|password|secret|tu_clave|your_password|postgres|test123|123456)$/i;

for (const f of files) {
  const isMd = /\.md$/i.test(f);
  for (const line of addedLines(f)) {
    for (const pat of secretPatterns) {
      if (pat.skipMarkdown && isMd) continue;
      const m = line.match(pat.re);
      if (!m) continue;
      if (m[1] && placeholderValue.test(m[1])) continue;
      errors.push(`Posible secreto hardcodeado (${pat.name}) en '${f}'. Movelo a variables de entorno o user-secrets.`);
      break;
    }
  }
}

// 4c. Bloquear dependencias nuevas sin aprobación (Regla Ponytail)
function getPkgDeps(jsonText) {
  try {
    const obj = JSON.parse(jsonText);
    const out = new Set();
    for (const sec of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      if (obj[sec] && typeof obj[sec] === 'object') {
        for (const k of Object.keys(obj[sec])) out.add(k);
      }
    }
    return out;
  } catch {
    return new Set();
  }
}

const hasHeadForDeps = Boolean(tryGit('rev-parse --verify HEAD'));
for (const f of files) {
  const norm = f.replaceAll('\\', '/');
  const addedDeps = [];

  if (/(^|\/)package\.json$/i.test(norm)) {
    const oldText = hasHeadForDeps ? tryGit(`show "HEAD:${norm}"`) : '';
    const newText = onlyStaged ? tryGit(`show ":${norm}"`) : (existsSync(f) ? readFileSync(f, 'utf8') : '');
    if (oldText && newText) {
      const oldDeps = getPkgDeps(oldText);
      const newDeps = getPkgDeps(newText);
      for (const d of newDeps) if (!oldDeps.has(d)) addedDeps.push(d);
    }
  } else if (/\.csproj$/i.test(norm) || /(^|\/)requirements.*\.txt$/i.test(norm)) {
    for (const line of addedLines(f).map((l) => l.trim())) {
      if (/\.csproj$/i.test(norm)) {
        const m = line.match(/<PackageReference\s+[^>]*Include="([^"]+)"/i);
        if (m) addedDeps.push(m[1]);
      } else if (line && !line.startsWith('#') && !line.startsWith('-')) {
        addedDeps.push(line.split(/[=<>!~\s]/)[0]);
      }
    }
  }

  if (addedDeps.length > 0) {
    const lista = addedDeps.join(', ');
    if (allowDeps) {
      warnings.push(`TBC_ALLOW_DEPS=1 activo: se permitieron dependencias nuevas en '${f}' (${lista}).`);
    } else {
      errors.push(
        `Dependencia(s) nueva(s) sin aprobación en '${f}': ${lista}. ` +
        `Aprobalo como D-xx y corré con TBC_ALLOW_DEPS=1.`
      );
    }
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
  for (const line of addedLines(tf)) {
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
      const removedLines = diffOf(filePath)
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
