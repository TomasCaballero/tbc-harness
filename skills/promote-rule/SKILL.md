---
name: promote-rule
description: "Convierte un error repetido de agentes, un hallazgo recurrente o una lección de troubleshooting en la barrera determinista más baja posible (arquitectura/tipos → .tbc-harness/rules.json o budgets → último recurso: 1 línea en AGENTS.md o docs/feature-map.md). Se usa cuando un agente repite un error, al cerrar un troubleshooting importante o al podar reglas redundantes de AGENTS.md."
---

# Promote Rule (de prosa a determinismo)

Cada vez que un agente repite un error o aparece un fallo técnico prevenible, **no sumes automáticamente otro párrafo a `AGENTS.md`**. Bajalo al nivel más determinista posible que cueste 0 tokens en futuras sesiones.

## Escalera de promoción (quedate en el primer nivel viable)

1. **Arquitectura, tipos o API (nivel más fuerte):**
   - ¿Se puede hacer imposible el error por diseño (tipo estricto, helper único, encapsular API propensa a mal uso)?
   - Si exige cambiar estructura o contratos, proponelo como decisión `D-xx` en el plan.
2. **Gate determinista en `.tbc-harness/` o test de regresión:**
   - **Patrón prohibido en código** (ej. API riesgosa, `localStorage` para tokens, CDN en app offline): regla en `.tbc-harness/rules.json` → `forbiddenPatterns` con `glob`, `excludeGlob`, `regex`, `message` y **`fixHint` instructivo** (qué usar en su lugar).
   - **Frontera de capas / imports ilegales** (ej. `domain` importando `infra` u ORM): regla en `.tbc-harness/rules.json` → `importBoundaries` con `fromGlob`, `forbidImportRegex` y `fixHint`.
   - **Regresión de tamaño / runtime:** entrada en `.tbc-harness/config.json` → `budgets.maxAssetBytes` o `commands.smoke`.
   - **Regresión funcional:** test automático que reproduzca el fallo y falle si reaparece.
3. **Prosa mínima (último recurso):**
   - Solo si el problema requiere criterio de negocio o contexto operativo que no se puede chequear por código/regex/tests: agregá **1 viñeta** en `AGENTS.md` §6 (trazada a RF/RNF o decisión) o un *gotcha* corto en `docs/feature-map.md`.

## Protocolo de ejecución

1. **Identificá el patrón exacto del error:** cita real (`archivo:línea` o `walkthroughs/troubleshooting_*.md`) y 1 ejemplo malo vs. 1 ejemplo bueno.
2. **Elegí el nivel más bajo** de la escalera de arriba y justificá en 1 línea por qué.
3. **Si aplica `.tbc-harness/rules.json` o `config.json`:** recordá que `guard.mjs` protege `.tbc-harness/` frente a ediciones directas del agente. Entregá el **bloque JSON listo para pegar** (con `id`, `glob`, `regex`, `message` y `fixHint`) y el comando para probarlo (`node .tbc-harness/checks/check-phase.mjs`) para que la persona lo incorpore.
4. **Podá prosa redundante:** si la regla nueva ya queda cubierta mecánicamente por `rules.json`, tipos o linter, proponé recortar las líneas duplicadas de `AGENTS.md` (sin borrar reglas de negocio ni convenciones del proyecto sin confirmación).

## Reglas duras

- Toda regla en `rules.json` debe incluir un `fixHint` accionable para que el agente sepa cómo corregir sin reintentos ciegos.
- Calibrá `glob` y `excludeGlob` para evitar falsos positivos (si una regla genera ruido constante, se termina salteando).
- Nunca borres reglas existentes de `AGENTS.md` sin aprobación explícita del usuario.
