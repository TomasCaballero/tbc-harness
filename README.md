# tbc-harness

**Harness ejecutable** basado en [tbc-kit](https://github.com/TomasCaballero/tbc-kit) para desarrollo guiado por PRD, con **orquestación obligatoria por subagentes** (para no saturar el contexto de la sesión principal), **verificadores deterministas** y **git hooks**.

> Si solo querés las skills en Markdown sin CLI, hooks ni subagentes, usá `tbc-kit` (`npx skills add TomasCaballero/tbc-kit`).

## Qué suma respecto a `tbc-kit`

1. **Protección de contexto mediante subagentes (`agents/`) y salida compacta:**
   - **Agente principal (Coordinador):** solo lee `docs/tareas_vX.Y.Z.md` y los resúmenes finales; no carga el grafo ni recorre el código fuente.
   - **`tbc-builder`:** consulta `graphify-out/`, edita el código, corre `tbc-harness verify --fast` (con logs completos en `.tbc-harness/logs/` y salida compacta), aplica *Attack the Premise* tras 2 fallos con la misma hipótesis y devuelve un resumen corto.
   - **`tbc-verifier`:** audita el `git diff` en **contexto limpio** (sin ver la conversación del builder), corre `verify` y evidencia real (`docs/feature-map.md` si existe) y emite un veredicto binario (`APROBADO` / `RECHAZADO`). Es obligatorio en cierre de fase y tareas de alto riesgo, y opcional en cableado mecánico de bajo riesgo dentro de la fase.
2. **Gates deterministas en Node 18+ (`checks/`):**
   - `check-phase.mjs`: bloquea commits en `main`/`master`, archivos sensibles (`.env`, claves, certificados), **secretos hardcodeados en el diff**, **dependencias nuevas sin aprobación** en `package.json`, `*.csproj`, `Directory.Packages.props`, `requirements*.txt`, `pyproject.toml`, `Cargo.toml` y `go.mod` (`TBC_ALLOW_DEPS=1`), trampas en tests (`Skip`, `.skip`, `.only`, `fit`, `t.skip`, `t.Skip`, `xfail`, `@Disabled`, `@Ignore`, `#[ignore]`), **protección *append-only* sobre tests existentes** (`TBC_ALLOW_TEST_EDIT=1`), **supresiones nuevas de tipos/linter** (`@ts-ignore`, `@ts-nocheck`, `eslint-disable` sin justificación, `#pragma warning disable`, `# type: ignore`, `# noqa`, `//nolint`; escape `TBC_ALLOW_SUPPRESS=1`), **reglas declarativas del proyecto** en `.tbc-harness/rules.json` (`forbiddenPatterns` e `importBoundaries` con `fixHint`; escape `TBC_ALLOW_RULES=1`) y alertas de **blast radius** configurables.
   - `run-compact.mjs`: ejecuta comandos de test/build/lint guardando el log completo en `.tbc-harness/logs/` (excluido automáticamente vía `.git/info/exclude`) y devolviendo un resumen compacto truncado para no saturar el contexto del agente.
   - `controlar.mjs`: verificación mecánica de cobertura y trazabilidad entre PRD, DER, plan y tareas, con modo `--strict` y allowlist de falsos positivos en `.tbc-harness/controlar-ignore.json`.
3. **Git hook `pre-commit` (`hooks/`):** ejecuta `check-phase.mjs --staged` automáticamente antes de cada commit (compatible con repos normales y Git worktrees vía `git rev-parse --git-path hooks`).
4. **Guardián para Claude Code (`checks/guard.mjs`):** hook `PreToolUse` que `init` registra en `.claude/settings.json`. Impide que el agente apague los gates: escapes `TBC_ALLOW_*` y flags `--allow-*` / `--skip-verify`, `--no-verify` / `commit -n`, `core.hooksPath` / `HUSKY=0`, push forzado, comandos git destructivos (`reset --hard/--merge`, `checkout --`/`.`, `restore` sobre working tree, `clean -f`, `stash drop/clear`) y editar `.tbc-harness/` o `.git/hooks/`. El agente programa normalmente y puede editar `.husky/` y `.claude/settings*.json`: solo se frena el cambio que quite el guardián, ponga `disableAllHooks` o deje el JSON inválido. Los escapes siguen disponibles, pero los usa la persona desde su terminal. No es un sandbox: corta los atajos obvios.
5. **CLI sin dependencias (`bin/cli.mjs`):** `init`, `status`, `check`, `run`, `verify`, `release-check` y `worktree`.

## Instalación en un proyecto

Desde la raíz del proyecto destino (requiere Node 18.17+):

```bash
npx github:TomasCaballero/tbc-harness init
```

Esto instala:
- `.agents/skills/` y `.claude/skills/` (las 12 skills, incluyendo `tbc-router` y `promote-rule`)
- `.agents/agents/` y `.claude/agents/` (`tbc-builder.md` y `tbc-verifier.md`)
- `.tbc-harness/checks/` (`check-phase.mjs`, `controlar.mjs`, `guard.mjs` y `run-compact.mjs`)
- `.claude/settings.json` (se agrega el hook `PreToolUse`; el resto del archivo se respeta)
- `.git/hooks/pre-commit` (resuelto con `git rev-parse --git-path hooks`, compatible con worktrees)

Si el proyecto ya tiene una skill o un subagente con el mismo nombre y su contenido cambió, `init` lo conserva y lo lista al final. Para reemplazarlos por la versión del harness: `init --force-skills`. Los archivos de configuración propios del proyecto (`.tbc-harness/config.json`, `rules.json`, `controlar-ignore.json`) nunca se sobrescriben.

## Comandos

Una vez inicializado, podés correrlo **en local y al instante** (sin consultar GitHub):

```bash
# Ver estado del proyecto y qué skill sigue
node .tbc-harness/cli.mjs status

# Correr los verificadores deterministas manualmente (con --strict falla ante [M-xx] no ignorados)
node .tbc-harness/cli.mjs check

# Ejecutar cualquier comando con salida compacta y log completo en .tbc-harness/logs/
node .tbc-harness/cli.mjs run --label tests -- npm test

# Verificación integrada: check-phase + comandos de .tbc-harness/config.json (+ budgets en --full)
node .tbc-harness/cli.mjs verify --fast
node .tbc-harness/cli.mjs verify --full --strict

# Semáforo pre-release antes de mergear a main (incluye verify --full y controlar.mjs)
node .tbc-harness/cli.mjs release-check

# Aislar spikes, prototipos o tareas independientes en un Git worktree hermano
node .tbc-harness/cli.mjs worktree add spike-cache
node .tbc-harness/cli.mjs worktree list
node .tbc-harness/cli.mjs worktree remove spike-cache --delete-branch
```

O vía `npx` / instalación global:

```bash
# Sin instalar nada globalmente
npx github:TomasCaballero/tbc-harness status
npx github:TomasCaballero/tbc-harness check
npx github:TomasCaballero/tbc-harness init --force-hook

# O instalalo una vez en tu máquina para usar `tbc-harness` directo:
npm install -g github:TomasCaballero/tbc-harness
tbc-harness status
```

## Flujo de trabajo

Podés arrancar por **`tbc-router`** para elegir entre 3 carriles (versión planificada, bugfix *repro-first* o spike en worktree). Para una versión planificada:

```text
create-prd
  → create-agents-md
  → create-implementation-plan
  → analyze-implementation          (1.ª pasada: PRD + DER + AGENTS + plan)
  → create-tasks-for-implementation
  → analyze-implementation          (2.ª pasada: todo + tareas)
  → [ loop por fase: implement-tasks ]
        Coordinador → tbc-builder (grafo + código + verify --fast)
                    → tbc-verifier (contexto limpio + diff + OWASP + Feature Map;
                                    obligatorio en alto riesgo y cierre de fase)
                    → Coordinador actualiza tareas y commitea (pre-commit hook)
  → security-review                 (auditoría OWASP Top 10 sobre código real)
  → release-check                   (semáforo pre-release con verify --full)
  → create-deployment-guide
```

Ante un error repetido de agentes o un troubleshooting importante, usá **`promote-rule`** para bajar la corrección a arquitectura/tipos o a `.tbc-harness/rules.json`.

## Configuración opcional por proyecto

- **`.tbc-harness/config.json`** (comandos y presupuestos para `verify` y `release-check`):
  ```json
  {
    "commands": {
      "typecheck": "npm run typecheck",
      "lint": "npm run lint",
      "test": "npm test",
      "testFiltered": "npm test -- --test-name-pattern {filter}",
      "build": "npm run build",
      "smoke": "node scripts/smoke.mjs"
    },
    "budgets": {
      "maxFilesPerTask": 20,
      "maxDiffLines": 800,
      "maxAssetBytes": { "dist/assets/*.js": 350000 }
    }
  }
  ```
- **`.tbc-harness/rules.json`** (reglas deterministas propias en `check-phase.mjs`):
  ```json
  {
    "forbiddenPatterns": [
      {
        "id": "no-localstorage-token",
        "glob": "src/**/*.{ts,tsx}",
        "regex": "localStorage\\.setItem\\([^)]*token",
        "flags": "i",
        "message": "No guardar tokens en localStorage",
        "fixHint": "Usá cookie HttpOnly gestionada por el backend."
      }
    ],
    "importBoundaries": [
      {
        "id": "domain-no-infra",
        "fromGlob": "src/domain/**",
        "forbidImportRegex": "(?:^|/)infra(?:/|$)",
        "message": "La capa domain no puede importar infra",
        "fixHint": "Definí una interfaz en src/domain/ports/."
      }
    ]
  }
  ```
- **`docs/feature-map.md`** (guía corta para verificación empírica): una entrada por flujo crítico con **Cómo levantar/llegar** (URL/comando/usuario seed), **Evidencia observable** (HTTP/DOM/stdout esperado) y **Gotchas conocidos**.

## Licencia

MIT
