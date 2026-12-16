#!/usr/bin/env node
// Wrapper determinista para ejecutar comandos con salida compacta y log completo en disco.
// Cero dependencias externas. Node 18+.
// Uso CLI: node run-compact.mjs [--label <nombre>] [--max-lines <n>] [--cwd <dir>] -- <comando...>

import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ANSI_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1B\\))/g;

export function stripAnsi(text) {
  return String(text ?? '')
    .replace(ANSI_RE, '')
    .replace(/\r\n/g, '\n')
    .replace(/[^\n]*\r/g, '');
}

function sanitizeLabel(label) {
  return String(label || 'cmd')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'cmd';
}

// Asegura que .tbc-harness/logs/ esté excluido en git (.git/info/exclude) para no ensuciar git status.
function ensureLogsGitExcluded(cwd) {
  try {
    execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd, stdio: 'pipe' });
  } catch {
    return; // No es repo git
  }
  try {
    execFileSync('git', ['check-ignore', '-q', '.tbc-harness/logs'], { cwd, stdio: 'pipe' });
    return; // Ya está ignorado por .gitignore o info/exclude
  } catch {
    // No está ignorado todavía; agregarlo a info/exclude (local, no ensucia .gitignore).
  }
  try {
    const relExclude = execFileSync('git', ['rev-parse', '--git-path', 'info/exclude'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    const excludePath = resolve(cwd, relExclude);
    mkdirSync(dirname(excludePath), { recursive: true });
    const current = existsSync(excludePath) ? readFileSync(excludePath, 'utf8') : '';
    if (!current.split(/\r?\n/).some((l) => l.trim() === '.tbc-harness/logs/')) {
      const prefix = current.length > 0 && !current.endsWith('\n') ? '\n' : '';
      appendFileSync(excludePath, `${prefix}.tbc-harness/logs/\n`);
    }
  } catch {
    // Mejor esfuerzo: no fallar el comando por no poder actualizar exclude.
  }
}

export function detectSummary(cleanOutput) {
  const lines = cleanOutput.split('\n').map((l) => l.trim()).filter(Boolean);

  // node --test (TAP)
  const tapTests = cleanOutput.match(/^# tests (\d+)/m)?.[1];
  const tapPass = cleanOutput.match(/^# pass (\d+)/m)?.[1];
  const tapFail = cleanOutput.match(/^# fail (\d+)/m)?.[1];
  if (tapTests !== undefined) {
    return `tests: ${tapTests}, pass: ${tapPass ?? '?'}, fail: ${tapFail ?? '?'}`;
  }

  // Jest / Vitest
  const jestLine = lines.findLast((l) => /^Tests:\s+/.test(l));
  if (jestLine) return jestLine;

  // dotnet test
  const dotnetLine = lines.findLast((l) => /^(Passed!|Failed!)\s+-\s+Failed:/i.test(l));
  if (dotnetLine) return dotnetLine;

  // pytest
  const pytestLine = lines.findLast((l) => /\b\d+\s+(passed|failed|error)\b/.test(l) && /in\s+[\d.]+s/.test(l));
  if (pytestLine) return pytestLine.replace(/^=+\s*|\s*=+$/g, '');

  // Cargo test
  const cargoLine = lines.findLast((l) => /^test result:\s+/.test(l));
  if (cargoLine) return cargoLine;

  // Go test
  const goFail = lines.filter((l) => /^FAIL\s+/.test(l));
  const goOk = lines.filter((l) => /^ok\s+/.test(l));
  if (goFail.length > 0) return `FAIL en ${goFail.length} paquete(s)`;
  if (goOk.length > 0) return `ok en ${goOk.length} paquete(s)`;

  return lines.at(-1)?.slice(0, 140) ?? '';
}

function filterFailureLines(cleanOutput, maxLines) {
  const noiseFrame = /^\s*at\s+.*(node_modules[\\/]|node:internal\/|processTicksAndRejections)/;
  const rawLines = cleanOutput.split('\n');
  const filtered = [];
  let prevBlank = false;
  for (const raw of rawLines) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      if (!prevBlank && filtered.length > 0) filtered.push('');
      prevBlank = true;
      continue;
    }
    prevBlank = false;
    if (noiseFrame.test(line)) continue;
    filtered.push(line);
  }
  while (filtered.length > 0 && filtered.at(-1) === '') filtered.pop();

  if (filtered.length <= maxLines) {
    return { lines: filtered, omitted: 0 };
  }
  const headCount = Math.max(1, Math.ceil(maxLines * 0.65));
  const tailCount = Math.max(1, maxLines - headCount);
  const omitted = filtered.length - headCount - tailCount;
  return {
    lines: [
      ...filtered.slice(0, headCount),
      `... (${omitted} línea(s) omitidas — ver log completo) ...`,
      ...filtered.slice(-tailCount),
    ],
    omitted,
  };
}

function quoteShellArg(arg) {
  if (/^[A-Za-z0-9_./:=+-]+$/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '\\"')}"`;
}

function executeCommand(command, cwd) {
  const opts = { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 };
  if (typeof command === 'string') {
    return spawnSync(command, { ...opts, shell: true });
  }
  if (!Array.isArray(command) || command.length === 0) {
    throw new Error('Comando vacío.');
  }
  const [bin, ...rest] = command;
  let res = spawnSync(bin, rest, { ...opts, shell: false });
  // En Windows, wrappers .cmd (npm, npx, pnpm, yarn) fallan con ENOENT si shell=false.
  if (res.error?.code === 'ENOENT' && process.platform === 'win32') {
    const joined = command.map(quoteShellArg).join(' ');
    res = spawnSync(joined, { ...opts, shell: true });
  }
  return res;
}

export function runCompact(command, options = {}) {
  const cwd = resolve(options.cwd ?? process.cwd());
  const label = sanitizeLabel(options.label ?? (typeof command === 'string' ? command.split(/\s+/)[0] : command[0]));
  const maxLines = Number.isFinite(options.maxLines) && options.maxLines > 0 ? options.maxLines : 60;
  const silent = Boolean(options.silent);

  const started = Date.now();
  const res = executeCommand(command, cwd);
  const durationMs = Date.now() - started;

  const status = res.status ?? (res.error ? 1 : 0);
  const rawStdout = res.stdout ?? '';
  const rawStderr = res.stderr ?? '';
  const errorLine = res.error ? `${res.error.message}\n` : '';
  const combinedRaw = [rawStdout, rawStderr, errorLine].filter(Boolean).join(rawStdout && !rawStdout.endsWith('\n') ? '\n' : '');
  const cleanOutput = stripAnsi(combinedRaw);

  ensureLogsGitExcluded(cwd);
  const logsDir = join(cwd, '.tbc-harness', 'logs');
  mkdirSync(logsDir, { recursive: true });
  const logPath = join(logsDir, `last-${label}.log`);
  const cmdDisplay = typeof command === 'string' ? command : command.join(' ');
  writeFileSync(
    logPath,
    `# cmd: ${cmdDisplay}\n# cwd: ${cwd}\n# exit: ${status}\n# duration_ms: ${durationMs}\n\n${cleanOutput}`
  );

  const relLog = relative(cwd, logPath).replaceAll('\\', '/');
  const secs = (durationMs / 1000).toFixed(2);
  const summary = detectSummary(cleanOutput);

  if (!silent) {
    if (status === 0) {
      const detail = summary ? ` — ${summary}` : '';
      console.log(`  ✓ [${label}] PASS (${secs}s)${detail} (log: ${relLog})`);
    } else {
      console.error(`  ✖ [${label}] FAIL (exit ${status}, ${secs}s) — log completo: ${relLog}`);
      const { lines } = filterFailureLines(cleanOutput, maxLines);
      if (lines.length > 0) {
        console.error(lines.map((l) => `    ${l}`).join('\n'));
      }
    }
  }

  return { status, durationMs, logPath, relLog, summary, output: cleanOutput };
}

// Ejecución directa por CLI
const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const argv = process.argv.slice(2);
  let label;
  let maxLines = 60;
  let cwd = process.cwd();
  let cmdStart = -1;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      cmdStart = i + 1;
      break;
    } else if (a === '--label' && argv[i + 1]) {
      label = argv[++i];
    } else if (a === '--max-lines' && argv[i + 1]) {
      maxLines = Number(argv[++i]);
    } else if (a === '--cwd' && argv[i + 1]) {
      cwd = argv[++i];
    } else {
      cmdStart = i;
      break;
    }
  }

  const cmdArgs = cmdStart >= 0 ? argv.slice(cmdStart) : [];
  if (cmdArgs.length === 0) {
    console.error('Uso: node run-compact.mjs [--label <nombre>] [--max-lines <n>] [--cwd <dir>] -- <comando...>');
    process.exit(2);
  }
  const r = runCompact(cmdArgs, { label, maxLines, cwd });
  process.exit(r.status);
}
