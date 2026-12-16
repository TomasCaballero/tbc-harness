# tbc-harness

**Harness ejecutable** basado en [tbc-kit](https://github.com/TomasCaballero/tbc-kit) para desarrollo guiado por PRD, con **orquestación obligatoria por subagentes** (para no saturar el contexto de la sesión principal), **verificadores deterministas** y **git hooks**.

> Si solo querés las skills en Markdown sin CLI, hooks ni subagentes, usá `tbc-kit` (`npx skills add TomasCaballero/tbc-kit`).

## Qué suma respecto a `tbc-kit`

1. **Protección de contexto mediante subagentes (`agents/`):**
   - **Agente principal (Coordinador):** solo lee `docs/tareas_vX.Y.Z.md` y los resúmenes finales; no carga el grafo ni recorre el código fuente.
   - **`tbc-builder`:** consulta `graphify-out/`, edita el código, corre los tests de la tarea y devuelve un resumen compacto.
   - **`tbc-verifier`:** audita el `git diff` en **contexto limpio** (sin ver la conversación del builder), corre el gate determinista y los tests, y emite un veredicto binario (`APROBADO` / `RECHAZADO`).
2. **Gates deterministas en Node 18+ (`checks/`):**
   - `check-phase.mjs`: bloquea commits en `main`/`master`, archivos sensibles (`.env`, claves, certificados), **secretos hardcodeados en el diff** (API keys, private keys, contraseñas en connection strings), **dependencias nuevas sin aprobación** en `package.json`, `*.csproj`, `Directory.Packages.props`, `requirements*.txt`, `pyproject.toml`, `Cargo.toml` y `go.mod` (compara contra `HEAD`: un manifiesto nuevo cuenta entero y subir una versión no cuenta; escape: `TBC_ALLOW_DEPS=1`), trampas en tests (`Skip`, `.skip`, `xfail`, `@Disabled`, `@Ignore`) y **protección *append-only* sobre tests existentes** (escape: `TBC_ALLOW_TEST_EDIT=1`).
   - `controlar.mjs`: verificación mecánica de cobertura y trazabilidad entre PRD, DER, plan y tareas.
3. **Git hook `pre-commit` (`hooks/`):** ejecuta `check-phase.mjs --staged` automáticamente antes de cada commit.
4. **Guardián para Claude Code (`checks/guard.mjs`):** hook `PreToolUse` que `init` registra en `.claude/settings.json`. Impide que el agente apague los gates: escapes `TBC_ALLOW_*` y flags `--allow-*`, `--no-verify` / `commit -n`, `core.hooksPath` / `HUSKY=0`, push forzado y editar `.tbc-harness/` o `.git/hooks/`. El agente programa normalmente y puede editar `.husky/` y `.claude/settings*.json`: solo se frena el cambio que quite el guardián, ponga `disableAllHooks` o deje el JSON inválido. Los escapes siguen disponibles, pero los usa la persona desde su terminal. No es un sandbox: corta los atajos obvios.
5. **CLI sin dependencias (`bin/cli.mjs`):** `init`, `status`, `check` y `release-check`.

## Instalación en un proyecto

Desde la raíz del proyecto destino (requiere Node 18.17+):

```bash
npx github:TomasCaballero/tbc-harness init
```

Esto instala:
- `.agents/skills/` y `.claude/skills/` (las 10 skills)
- `.agents/agents/` y `.claude/agents/` (`tbc-builder.md` y `tbc-verifier.md`)
- `.tbc-harness/checks/` (`check-phase.mjs`, `controlar.mjs` y `guard.mjs`)
- `.claude/settings.json` (se agrega el hook `PreToolUse`; el resto del archivo se respeta)
- `.git/hooks/pre-commit`

Si el proyecto ya tiene una skill o un subagente con el mismo nombre y su contenido cambió, `init` lo conserva y lo lista al final. Para reemplazarlos por la versión del harness: `init --force-skills`.

## Comandos

Una vez inicializado, podés correrlo **en local y al instante** (sin consultar GitHub):

```bash
# Ver estado del proyecto y qué skill sigue
node .tbc-harness/cli.mjs status

# Correr los verificadores deterministas manualmente
node .tbc-harness/cli.mjs check

# Semáforo pre-release antes de mergear a main
node .tbc-harness/cli.mjs release-check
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

```text
create-prd
  → create-agents-md
  → create-implementation-plan
  → analyze-implementation          (1.ª pasada: PRD + DER + AGENTS + plan)
  → create-tasks-for-implementation
  → analyze-implementation          (2.ª pasada: todo + tareas)
  → [ loop por fase: implement-tasks ]
        Coordinador → tbc-builder (grafo + código + tests)
                    → tbc-verifier (contexto limpio + diff + OWASP + check-phase)
                    → Coordinador actualiza tareas y commitea (pre-commit hook)
  → security-review                 (auditoría OWASP Top 10 sobre código real)
  → release-check                   (semáforo pre-release antes de mergear a main)
  → create-deployment-guide
```

## Licencia

MIT
