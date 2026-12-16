---
name: tbc-router
description: "Router ligero bajo demanda de tbc-harness: elige el carril mínimo según el tipo de pedido (versión planificada con PRD, bugfix/cambio acotado repro-first o spike/prototipo en worktree) y aplica alineación breve de intención antes de editar código. Se usa al iniciar un pedido nuevo cuando no está claro qué skill corresponde."
---

# TBC Router (bajo demanda)

Elegí el **carril mínimo** que resuelve el pedido. No cargues skills que no correspondan al carril elegido.

## Paso 1 — Clasificar el pedido en 1 de 3 carriles

| Carril | Cuándo usarlo | Flujo |
|---|---|---|
| **A. Versión / Feature planificada** | Nuevo producto, versión `vX.Y.Z`, varios RF/AC o cambios de arquitectura/modelo de datos | Correr `node .tbc-harness/cli.mjs status` y seguir la cadena canónica: `create-prd` → `create-agents-md` → `create-implementation-plan` → `analyze-implementation` → `create-tasks-for-implementation` → `implement-tasks` → `security-review` → `release-check` → `create-deployment-guide`. |
| **B. Bugfix / Cambio acotado (*repro-first*)** | Error puntual, ajuste chico o mejora bien acotada que no requiere un PRD/plan nuevo | Alineación breve (Paso 2) → reproducir primero (test o comando) → cambio mínimo (Escalera Ponytail) → `node .tbc-harness/cli.mjs verify --fast` + evidencia observable (`docs/feature-map.md` si existe) → `conventional-commit`. |
| **C. Spike / Prototipo exploratorio** | Incertidumbre técnica, validar librería/arquitectura o comparar alternativas antes de decidir `D-xx` | Aislar en worktree: `node .tbc-harness/cli.mjs worktree add <nombre>` → prototipo acotado → devolver evidencia y recomendación `D-xx` → limpiar con `worktree remove <nombre> --delete-branch` (no mergear código descartable sin pasarlo a limpio). |

## Paso 2 — Alineación breve de intención (Carriles B y C, o si hay ambigüedad)

Antes de tocar archivos, respondé en **máx. 8 líneas** con estas 5 viñetas:
- **Objetivo:** 1 oración de qué problema queda resuelto.
- **Alcance mínimo:** archivos o flujos que sí se tocan.
- **Fuera de alcance:** qué NO se toca (sin refactors adyacentes).
- **Done-check verificable:** comando exacto y/o flujo observable (`docs/feature-map.md`) que prueba el cierre.
- **Dudas bloqueantes:** solo si existen (si hay dudas, esperá respuesta; si no hay dudas y el pedido es claro, ejecutá).

## Reglas duras

- Nunca trabajes directo sobre `main`/`master` ni saltees los gates deterministas (`check-phase.mjs`, `verify`, `guard.mjs`).
- Si un cambio que empezó como Carril B crece en alcance o toca arquitectura/modelo de datos, frená y proponé pasarlo a Carril A (PRD/plan) o `D-xx`.
- Tras **2 intentos fallidos** con la misma hipótesis, aplicá *Attack the Premise* (explicitá y probá la premisa contra la realidad antes del 3.er intento).
- Si descubrís un error repetido de agentes o una falla técnica prevenible, sugerí `promote-rule` al cerrar.
