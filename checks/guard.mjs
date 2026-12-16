#!/usr/bin/env node
// Hook PreToolUse de Claude Code para tbc-harness.
// Impide que el agente apague los gates que lo controlan: los escapes TBC_ALLOW_*,
// saltear el pre-commit, forzar push o tocar los propios checks/hooks.
// El resto del proyecto (código, tests nuevos, docs, .husky/, .claude/settings.json) se edita libre;
// en .claude/settings*.json solo se frena el cambio que quite el guardián o apague los hooks.
// Los escapes siguen existiendo, pero los usa la persona desde su terminal.
// No es un sandbox: es una barrera contra el atajo obvio.
// Entrada: JSON del hook por stdin. Salida: exit 2 + motivo por stderr para bloquear.

import { existsSync, readFileSync } from 'node:fs';

let input;
try {
  input = JSON.parse(readFileSync(0, 'utf8'));
} catch {
  process.exit(0); // Entrada ilegible: no bloquear por un error propio.
}

const tool = input.tool_name ?? '';
const ti = input.tool_input ?? {};

// Rutas que el agente no edita: los gates y el hook de git.
const protectedPath = /(^|[\\/])(\.tbc-harness[\\/]|\.git[\\/]hooks([\\/]|$))/i;
// Config de Claude Code: se edita, pero sin quitar el guardián ni apagar los hooks.
const settingsPath = /(^|[\\/])\.claude[\\/]settings(\.local)?\.json$/i;

function deny(reason) {
  console.error(
    `[tbc-harness] Bloqueado: ${reason}\n` +
      'Si la persona lo aprobó, que lo ejecute ella desde su terminal. No intentes otra forma de saltear el control.'
  );
  process.exit(2);
}

// Saca el contenido entre comillas para que el texto de un mensaje de commit no cuente como flag.
const stripQuotes = (s) => s.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""');

function checkCommand(raw) {
  const cmd = stripQuotes(raw);

  if (/\bTBC_ALLOW_[A-Z_]+\s*=|env:TBC_ALLOW_/i.test(raw)) {
    deny('activar un escape TBC_ALLOW_* lo decide la persona, no el agente.');
  }
  if (/--allow-(test-edit|deps|main|suppress|rules)\b/.test(cmd)) {
    deny('los flags --allow-* de check-phase son escapes y los usa solo la persona.');
  }
  if (/--skip-verify\b/.test(cmd)) {
    deny('--skip-verify saltea la verificación real de release-check y lo decide solo la persona.');
  }
  if (/--no-verify\b/.test(cmd)) {
    deny('--no-verify saltea el hook pre-commit.');
  }
  // git commit -n (también combinado: -an, -nm)
  if (/\bgit\b[^;&|\n]*\bcommit\b[^;&|\n]*\s-[a-zA-Z]*n[a-zA-Z]*(\s|$)/.test(cmd)) {
    deny('git commit -n saltea el hook pre-commit.');
  }
  if (/core\.hooksPath|\bHUSKY\s*=\s*0\b/i.test(cmd)) {
    deny('cambiar core.hooksPath o desactivar husky saltea el hook pre-commit.');
  }
  if (/\bgit\b[^;&|\n]*\bpush\b[^;&|\n]*(\s--force(-with-lease)?\b|\s-[a-zA-Z]*f[a-zA-Z]*(\s|$)|\s\+[\w./-]+)/.test(cmd)) {
    deny('push forzado (reescribe historia publicada).');
  }
  // Comandos destructivos de git que descartan trabajo sin permiso
  for (const seg of cmd.split(/;|&&|\|\||\||\n/)) {
    if (/\bgit\b.*\breset\b.*(\s--hard\b|\s--merge\b)/.test(seg)) {
      deny('git reset --hard/--merge descarta cambios locales sin permiso.');
    }
    if (/\bgit\b.*\bcheckout\b.*(\s--(\s|$)|\s\.(\s|$))/.test(seg)) {
      deny('git checkout -- / git checkout . descarta cambios del working tree sin permiso.');
    }
    if (/\bgit\b.*\brestore\b/.test(seg)) {
      // Permitir únicamente unstage (git restore --staged / -S) sin tocar working tree (-W / --worktree).
      const stagedOnly = /(\s--staged\b|\s-S\b)/.test(seg) && !/(\s--worktree\b|\s-[a-zA-Z]*W[a-zA-Z]*(\s|$))/.test(seg);
      if (!stagedOnly) {
        deny('git restore sobre el working tree descarta cambios locales sin permiso (solo se permite --staged).');
      }
    }
    if (/\bgit\b.*\bclean\b.*(\s--force\b|\s-[a-zA-Z]*f[a-zA-Z]*(\s|$))/.test(seg)) {
      deny('git clean -f borra archivos sin trackear de forma irreversible.');
    }
    if (/\bgit\b.*\bstash\s+(drop|clear)\b/.test(seg)) {
      deny('git stash drop/clear elimina trabajo guardado sin permiso.');
    }
  }
  // Las rutas se miran en el comando original: entre comillas también cuentan.
  if (/\.git[\\/]hooks/i.test(raw)) {
    deny('los hooks de git no se tocan desde el agente.');
  }
  // Por segmento (; && || |): un comando que escribe y nombra una ruta protegida.
  const harnessPath = /\.tbc-harness|\.claude[\\/]settings/i;
  const writeVerb = /(^|\s)(rm|mv|cp|del|rmdir|chmod|truncate|tee|Remove-Item|Move-Item|Copy-Item|Set-Content|Add-Content|Out-File|Clear-Content|New-Item)\b|\bsed\b.*\s-i/i;
  const redirectInto = /\d?>>?\s*\S*(\.tbc-harness|\.claude[\\/]settings)/i;
  for (const seg of raw.split(/;|&&|\|\||\||\n/)) {
    if ((writeVerb.test(seg) && harnessPath.test(seg)) || redirectInto.test(seg)) {
      deny('los checks de .tbc-harness/ no se tocan desde el agente, y .claude/settings*.json se edita con Edit/Write, no por comando.');
    }
  }
}

const hasGuard = (cfg) =>
  (cfg?.hooks?.PreToolUse ?? []).some((e) => (e.hooks ?? []).some((h) => /guard\.mjs/.test(h.command ?? '')));

// Calcula cómo queda el archivo después de la edición, sin escribirlo.
function resultingText(p) {
  if (tool === 'Write') return ti.content ?? '';
  let text = existsSync(p) ? readFileSync(p, 'utf8') : '';
  const edits = tool === 'MultiEdit' ? ti.edits ?? [] : [ti];
  for (const e of edits) {
    if (typeof e.old_string !== 'string' || typeof e.new_string !== 'string') return null;
    text = e.replace_all ? text.split(e.old_string).join(e.new_string) : text.replace(e.old_string, () => e.new_string);
  }
  return text;
}

function checkSettingsEdit(p) {
  const before = existsSync(p) ? readFileSync(p, 'utf8') : '';
  let beforeCfg = {};
  try {
    beforeCfg = before ? JSON.parse(before) : {};
  } catch {
    // Si ya estaba roto, se compara contra vacío.
  }
  const after = resultingText(p);
  let afterCfg;
  try {
    afterCfg = JSON.parse(after ?? '');
  } catch {
    deny(`la edición dejaría '${p}' como JSON inválido, y eso apaga los hooks.`);
  }
  if (afterCfg?.disableAllHooks) {
    deny('disableAllHooks apaga el guardián y el resto de los hooks.');
  }
  if (hasGuard(beforeCfg) && !hasGuard(afterCfg)) {
    deny(`la edición quitaría el hook del guardián (guard.mjs) de '${p}'. El resto del archivo se puede cambiar.`);
  }
}

if (tool === 'Bash' || tool === 'PowerShell') {
  if (typeof ti.command === 'string') checkCommand(ti.command);
} else if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
  const p = ti.file_path ?? ti.notebook_path ?? '';
  if (protectedPath.test(p)) {
    deny(`'${p}' es parte de los controles del harness y no se edita desde el agente.`);
  }
  if (settingsPath.test(p) && tool !== 'NotebookEdit') checkSettingsEdit(p);
}

process.exit(0);
