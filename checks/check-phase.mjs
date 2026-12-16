#!/usr/bin/env node
// Gate determinista de fase / pre-commit para tbc-harness.
// Cero dependencias externas. Node 18+.
// Uso: node check-phase.mjs [--staged] [--allow-main] [--allow-test-edit] [--allow-deps] [--allow-suppress] [--allow-rules] [--require-tasks]

import { execSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';

const flags = new Set(process.argv.slice(2));
const onlyStaged = flags.has('--staged');
const allowMain = flags.has('--allow-main');
const allowTestEdit = flags.has('--allow-test-edit') || process.env.TBC_ALLOW_TEST_EDIT === '1';
const allowDeps = flags.has('--allow-deps') || process.env.TBC_ALLOW_DEPS === '1';
const allowSuppress = flags.has('--allow-suppress') || process.env.TBC_ALLOW_SUPPRESS === '1';
const allowRules = flags.has('--allow-rules') || process.env.TBC_ALLOW_RULES === '1';
const requireTasks = flags.has('--require-tasks');

function loadConfig() {
  const cfgPath = '.tbc-harness/config.json';
  if (!existsSync(cfgPath)) return {};
  try {
    return JSON.parse(readFileSync(cfgPath, 'utf8')) ?? {};
  } catch {
    return {};
  }
}
const projectConfig = loadConfig();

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
// Se compara el conjunto de dependencias antes (HEAD) y después: un manifiesto nuevo
// cuenta todo como nuevo, y subir la versión de una dependencia existente no cuenta.
const depNamesFrom = (specs) =>
  specs.map((s) => s.trim().split(/[\s=<>!~;\[(@]/)[0].toLowerCase()).filter(Boolean);

function tomlSections(text) {
  // Devuelve [{ section, line }] ignorando comentarios.
  let section = '';
  const out = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, '').trim();
    if (!line || line.startsWith('#')) continue;
    const h = line.match(/^\[\[?([^\]]+)\]\]?$/);
    if (h) section = h[1].trim();
    else out.push({ section, line });
  }
  return out;
}

const depExtractors = [
  {
    test: /(^|\/)package\.json$/i,
    deps(text) {
      const obj = JSON.parse(text);
      const out = [];
      for (const sec of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
        if (obj[sec] && typeof obj[sec] === 'object') out.push(...Object.keys(obj[sec]));
      }
      return out;
    },
  },
  {
    test: /\.(cs|fs|vb)proj$|(^|\/)Directory\.Packages\.props$/i,
    deps: (text) => [...text.matchAll(/<Package(?:Reference|Version)\s+[^>]*Include="([^"]+)"/gi)].map((m) => m[1].toLowerCase()),
  },
  {
    test: /(^|\/)requirements[^/]*\.txt$/i,
    deps: (text) =>
      depNamesFrom(text.split(/\r?\n/).map((l) => l.replace(/#.*$/, '')).filter((l) => l.trim() && !l.trim().startsWith('-'))),
  },
  {
    test: /(^|\/)pyproject\.toml$/i,
    deps(text) {
      const out = [];
      let inArray = false;
      for (const { section, line } of tomlSections(text)) {
        const poetry = /^tool\.poetry\.(.+\.)?(dev-)?dependencies$/.test(section);
        if (poetry) {
          const k = line.match(/^([A-Za-z0-9_.-]+)\s*=/);
          if (k && k[1].toLowerCase() !== 'python') out.push(k[1].toLowerCase());
          continue;
        }
        const arraySection = section === 'project' || section === 'project.optional-dependencies' || section === 'dependency-groups';
        if (!arraySection) continue;
        if (!inArray) {
          const start = section === 'project' ? /^dependencies\s*=\s*\[/ : /^[A-Za-z0-9_.-]+\s*=\s*\[/;
          if (!start.test(line)) continue;
          inArray = true;
        }
        out.push(...depNamesFrom([...line.matchAll(/"([^"]+)"|'([^']+)'/g)].map((m) => m[1] ?? m[2])));
        if (line.includes(']')) inArray = false;
      }
      return out;
    },
  },
  {
    test: /(^|\/)Cargo\.toml$/i,
    deps(text) {
      const out = [];
      for (const { section, line } of tomlSections(text)) {
        const named = section.match(/(?:^|\.)(?:dev-|build-)?dependencies\.([A-Za-z0-9_-]+)$/);
        if (named) {
          out.push(named[1]);
          continue;
        }
        if (!/(^|\.)(dev-|build-)?dependencies$/.test(section)) continue;
        const k = line.match(/^([A-Za-z0-9_-]+)\s*=/);
        if (k) out.push(k[1]);
      }
      return out;
    },
  },
  {
    test: /(^|\/)go\.mod$/i,
    deps(text) {
      const out = [];
      let inBlock = false;
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.replace(/\/\/.*$/, '').trim();
        if (/^require\s*\($/.test(line)) inBlock = true;
        else if (inBlock && line === ')') inBlock = false;
        else {
          const m = inBlock ? line.match(/^(\S+)\s+v\S+/) : line.match(/^require\s+(\S+)\s+v\S+/);
          if (m) out.push(m[1]);
        }
      }
      return out;
    },
  },
];

function safeDeps(extractor, text) {
  if (!text) return new Set();
  try {
    return new Set(extractor.deps(text));
  } catch {
    return null; // Manifiesto ilegible: no se puede comparar.
  }
}

const hasHeadForDeps = Boolean(tryGit('rev-parse --verify HEAD'));
for (const f of files) {
  const norm = f.replaceAll('\\', '/');
  const extractor = depExtractors.find((e) => e.test.test(norm));
  if (!extractor) continue;

  const oldText = hasHeadForDeps ? tryGit(`show "HEAD:${norm}"`) : '';
  const newText = onlyStaged ? tryGit(`show ":${norm}"`) : existsSync(f) ? readFileSync(f, 'utf8') : '';
  const oldDeps = safeDeps(extractor, oldText);
  const newDeps = safeDeps(extractor, newText);
  if (!oldDeps || !newDeps) {
    warnings.push(`No se pudo leer '${f}' para comparar dependencias; revisalo a mano.`);
    continue;
  }
  const addedDeps = [...newDeps].filter((d) => !oldDeps.has(d));

  if (addedDeps.length > 0) {
    const lista = addedDeps.join(', ');
    if (allowDeps) {
      warnings.push(`TBC_ALLOW_DEPS=1 activo: se permitieron dependencias nuevas en '${f}' (${lista}).`);
    } else {
      errors.push(
        `Dependencia(s) nueva(s) sin aprobación en '${f}': ${lista}. ` +
        `Aprobalo como D-xx y que la persona corra el commit con TBC_ALLOW_DEPS=1.`
      );
    }
  }
}

// 4d. Motor declarativo de reglas por proyecto (.tbc-harness/rules.json)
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

function matchesAnyGlob(relPath, globs) {
  if (!globs || globs.length === 0) return true;
  const list = Array.isArray(globs) ? globs : [globs];
  return list.some((g) => globToRegExp(g).test(relPath));
}

function extractImportsFromLine(line, ext) {
  const specs = [];
  // JS / TS: import ... from 'x', export ... from 'x', import 'x', import('x'), require('x')
  for (const m of line.matchAll(/\b(?:import|export)\s+(?:[^'"]+\s+from\s+)?['"]([^'"]+)['"]/g)) specs.push(m[1]);
  for (const m of line.matchAll(/\b(?:require|import)\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) specs.push(m[1]);
  // Python: from pkg.mod import x | import pkg.mod
  if (ext === '.py') {
    const pyFrom = line.match(/^\s*from\s+([A-Za-z0-9_.]+)\s+import\b/);
    if (pyFrom) specs.push(pyFrom[1]);
    const pyImp = line.match(/^\s*import\s+([A-Za-z0-9_.]+)/);
    if (pyImp) specs.push(pyImp[1]);
  }
  // C# / .NET: using Foo.Bar;
  if (ext === '.cs') {
    const cs = line.match(/^\s*(?:global\s+)?using\s+(?:static\s+)?(?:[A-Za-z_][A-Za-z0-9_]*\s*=\s*)?([A-Za-z_][A-Za-z0-9_.]*)\s*;/);
    if (cs) specs.push(cs[1]);
  }
  // Go: import "pkg/path" o línea dentro de bloque import (...)
  if (ext === '.go') {
    const goImp = line.match(/^\s*(?:import\s+)?(?:[A-Za-z_.]\s+)?"([^"]+)"\s*(?:\/\/.*)?$/);
    if (goImp) specs.push(goImp[1]);
  }
  // Rust: use crate::foo::bar;
  if (ext === '.rs') {
    const rs = line.match(/^\s*(?:pub\s+)?use\s+([A-Za-z0-9_:]+)/);
    if (rs) specs.push(rs[1]);
  }
  return specs;
}

const rulesPath = '.tbc-harness/rules.json';
if (existsSync(rulesPath)) {
  let rulesCfg = null;
  try {
    rulesCfg = JSON.parse(readFileSync(rulesPath, 'utf8'));
  } catch (err) {
    errors.push(`No se pudo parsear '${rulesPath}': ${err.message}. Corregí el JSON antes de commitear.`);
  }

  if (rulesCfg && typeof rulesCfg === 'object') {
    const forbiddenPatterns = Array.isArray(rulesCfg.forbiddenPatterns) ? rulesCfg.forbiddenPatterns : [];
    const importBoundaries = Array.isArray(rulesCfg.importBoundaries) ? rulesCfg.importBoundaries : [];

    for (const rule of forbiddenPatterns) {
      const id = rule.id ?? 'custom-pattern';
      let re;
      try {
        re = new RegExp(rule.regex, rule.flags ?? '');
      } catch (err) {
        errors.push(`Regla '${id}' en '${rulesPath}' tiene regex inválida: ${err.message}`);
        continue;
      }
      const include = rule.globs ?? rule.glob;
      const exclude = rule.excludeGlobs ?? rule.excludeGlob;
      const sev = rule.severity === 'warn' ? 'warn' : 'error';

      for (const f of files) {
        const norm = f.replaceAll('\\', '/');
        if (norm.startsWith('.tbc-harness/')) continue;
        if (!matchesAnyGlob(norm, include)) continue;
        if (exclude && matchesAnyGlob(norm, exclude)) continue;

        for (const line of addedLines(f)) {
          if (!re.test(line)) continue;
          const hint = rule.fixHint ? ` Sugerencia: ${rule.fixHint}` : '';
          const msg = `[${id}] ${rule.message ?? 'Patrón prohibido por regla del proyecto'} en '${norm}': ${line.trim()}.${hint}`;
          if (sev === 'warn') {
            warnings.push(msg);
          } else if (allowRules) {
            warnings.push(`TBC_ALLOW_RULES=1 activo: se permitió [${id}] en '${norm}'.`);
          } else {
            errors.push(`${msg} (Si fue aprobado por el usuario, usá TBC_ALLOW_RULES=1.)`);
          }
          break;
        }
      }
    }

    for (const rule of importBoundaries) {
      const id = rule.id ?? 'import-boundary';
      let forbidRe;
      try {
        forbidRe = new RegExp(rule.forbidImportRegex, rule.flags ?? '');
      } catch (err) {
        errors.push(`Regla '${id}' en '${rulesPath}' tiene forbidImportRegex inválida: ${err.message}`);
        continue;
      }
      const include = rule.fromGlobs ?? rule.fromGlob;
      const exclude = rule.excludeGlobs ?? rule.excludeGlob;
      const sev = rule.severity === 'warn' ? 'warn' : 'error';

      for (const f of files) {
        const norm = f.replaceAll('\\', '/');
        if (norm.startsWith('.tbc-harness/')) continue;
        if (!matchesAnyGlob(norm, include)) continue;
        if (exclude && matchesAnyGlob(norm, exclude)) continue;
        const ext = norm.match(/(\.[a-z0-9]+)$/i)?.[1]?.toLowerCase() ?? '';

        let matchedSpec = null;
        for (const line of addedLines(f)) {
          const specs = extractImportsFromLine(line, ext);
          const bad = specs.find((s) => forbidRe.test(s));
          if (bad) {
            matchedSpec = bad;
            break;
          }
        }
        if (matchedSpec) {
          const hint = rule.fixHint ? ` Sugerencia: ${rule.fixHint}` : '';
          const msg = `[${id}] ${rule.message ?? 'Import prohibido por frontera de arquitectura'} en '${norm}' (importa '${matchedSpec}').${hint}`;
          if (sev === 'warn') {
            warnings.push(msg);
          } else if (allowRules) {
            warnings.push(`TBC_ALLOW_RULES=1 activo: se permitió [${id}] en '${norm}'.`);
          } else {
            errors.push(`${msg} (Si fue aprobado por el usuario, usá TBC_ALLOW_RULES=1.)`);
          }
        }
      }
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
  { name: '.only() en JS/TS (saltea el resto de la suite)', re: /\b(it|test|describe)\.only\s*\(/ },
  { name: 'xit / xdescribe / xtest', re: /\b(xit|xdescribe|xtest)\s*\(/ },
  { name: 'fit / fdescribe / ftest (saltea el resto de la suite)', re: /\b(fit|fdescribe|ftest)\s*\(/ },
  { name: 't.skip() en node:test', re: /\bt\.skip\s*\(/ },
  { name: 't.Skip() en Go', re: /\bt\.Skip(?:f|Now)?\s*\(/ },
  { name: 'pytest skip / xfail', re: /pytest\.mark\.(skip|skipif|xfail)/ },
  { name: '@Disabled / @Ignore', re: /@(Disabled|Ignore)\b/ },
  { name: '#[ignore] en Rust', re: /#\[ignore\b/ },
];

const testFiles = files.filter(isTestFile);
for (const tf of testFiles) {
  for (const line of addedLines(tf)) {
    for (const pat of cheatPatterns) {
      if (pat.re.test(line)) {
        errors.push(
          `Posible trampa en test (${pat.name}) en '${tf}': ${line.trim()}. ` +
            `Repará el código de producción en lugar de saltear o aislar tests.`
        );
      }
    }
  }
}

// 5c. Bloquear supresiones nuevas de tipos/linter agregadas en el diff
const isDocOrData = (f) => /\.(md|txt|json|ya?ml|toml|csv|svg|lock)$/i.test(f);
const isHarnessInternal = (f) => /(^|\/)\.tbc-harness\/checks\//i.test(f.replaceAll('\\', '/'));
const suppressPatterns = [
  { name: '@ts-ignore / @ts-nocheck', re: /(?:^|[\s;])(?:\/\/|\/\*)\s*@ts-(?:ignore|nocheck)\b/ },
  {
    name: 'eslint-disable sin justificación',
    // Permite eslint-disable-next-line <regla> -- <motivo>; bloquea bloque entero o sin motivo.
    re: /(?:^|[\s;])(?:\/\/|\/\*)\s*eslint-disable\b/,
    allowIf: /(?:^|[\s;])(?:\/\/|\/\*)\s*eslint-disable-(?:next-line|line)\s+\S+(?:\s*,\s*\S+)*\s+--\s+\S+/,
  },
  { name: '#pragma warning disable', re: /^\s*#pragma\s+warning\s+disable\b/i },
  { name: '# type: ignore', re: /(?:^|[\s;])#\s*type:\s*ignore\b/ },
  { name: '# noqa', re: /(?:^|[\s;])#\s*noqa\b/ },
  { name: '//nolint', re: /(?:^|[\s;])\/\/\s*nolint\b/ },
];

for (const f of files) {
  if (isDocOrData(f) || isHarnessInternal(f)) continue;
  for (const line of addedLines(f)) {
    for (const pat of suppressPatterns) {
      if (!pat.re.test(line)) continue;
      if (pat.allowIf && pat.allowIf.test(line)) continue;
      const msg =
        `Supresión de análisis estático (${pat.name}) en '${f}': ${line.trim()}. ` +
        `Corregí el error de tipos/linter de raíz; si es inevitable y fue aprobado por el usuario, usá TBC_ALLOW_SUPPRESS=1.`;
      if (allowSuppress) warnings.push(`TBC_ALLOW_SUPPRESS=1 activo: se permitió ${pat.name} en '${f}'.`);
      else errors.push(msg);
      break;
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

// 7. Alerta de blast radius (configurable en .tbc-harness/config.json -> budgets)
const isLockOrGenerated = (f) => {
  const norm = f.replaceAll('\\', '/');
  return (
    /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|uv\.lock|go\.sum)$/i.test(norm) ||
    /\.lock$/i.test(norm) ||
    /(^|\/)graphify-out\//i.test(norm)
  );
};
const budgets = projectConfig?.budgets ?? {};
const maxFiles = Number.isFinite(budgets.maxFilesPerTask) ? budgets.maxFilesPerTask : 20;
const maxDiffLines = Number.isFinite(budgets.maxDiffLines) ? budgets.maxDiffLines : 800;

const countedFiles = files.filter((f) => !isLockOrGenerated(f));
if (maxFiles > 0 && countedFiles.length > maxFiles) {
  warnings.push(
    `Blast radius alto: ${countedFiles.length} archivo(s) tocados (umbral: ${maxFiles}). ` +
      `Revisá que no haya refactors fuera de alcance.`
  );
}
if (maxDiffLines > 0 && countedFiles.length > 0) {
  let totalChanged = 0;
  for (const f of countedFiles) {
    if (untracked.has(f)) {
      totalChanged += addedLines(f).length;
    } else {
      const d = diffOf(f);
      for (const l of d.split(/\r?\n/)) {
        if ((l.startsWith('+') && !l.startsWith('+++')) || (l.startsWith('-') && !l.startsWith('---'))) {
          totalChanged++;
        }
      }
    }
  }
  if (totalChanged > maxDiffLines) {
    warnings.push(
      `Blast radius alto: ${totalChanged} línea(s) cambiadas en ${countedFiles.length} archivo(s) (umbral: ${maxDiffLines}). ` +
        `Considerá dividir en tareas o commits más chicos.`
    );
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
