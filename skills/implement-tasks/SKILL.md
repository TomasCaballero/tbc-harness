---
name: implement-tasks
description: "Implementa el documento de tareas activo (docs/tareas_vX.Y.Z.md) de a una fase por vez: hace todas las tareas de la fase, corre los tests, pide las verificaciones manuales con instrucciones claras, commitea la fase en la rama de la versión y hace push al cerrar cada fase. Se usa cuando el usuario pide implementar, desarrollar, seguir con las tareas o con la próxima fase."
---

# Implement Tasks

Ejecuta el documento de tareas generado con `create-tasks-for-implementation`.
**Una fase por vez**: todas sus tareas, la verificación de la fase, el commit y
**parar**. El protocolo §0 del documento de tareas y `AGENTS.md` mandan; esta
skill dice cómo recorrerlos.

## Paso 0 — Elegir el documento

1. Listá `docs/tareas_v*.md`.
2. **Iniciado** = tiene alguna tarea `[/]` o `[x]` y todavía alguna `[ ]` o `[/]`.
   - Uno iniciado ⇒ ese.
   - Ninguno iniciado ⇒ el de versión más alta (comparando X.Y.Z como números)
     que tenga tareas pendientes.
   - Más de uno iniciado ⇒ **parar y preguntar** cuál.
   - Todos terminados ⇒ avisar que no hay nada pendiente.
3. Leé del documento: §0 (protocolo), §1 (estado), §2 (cómo retomar), §3 y §4.
   Si hay una tarea `[/]`, revisá qué quedó hecho antes de seguir.

## Paso 1 — Rama de la versión

- Se trabaja en **una sola rama por versión**: `v<X.Y.Z>` (ej. `v1.0.0`). Todas
  las fases se commitean ahí, una detrás de otra: cada fase arranca con lo que
  dejó la anterior. **Nunca** crear una rama por fase ni partir de `main` a mitad
  de la versión.
- Si la rama existe, `git switch v<X.Y.Z>`. Si no existe, crearla desde `main`
  actualizado: `git switch -c v<X.Y.Z> main`.
- Antes de cambiar de rama, `git status`: si hay cambios que no son de esta
  versión, **parar y preguntar**. Nada de `stash`, `reset` ni `checkout --` sin
  permiso.
- Anotá la rama en §1 ("Rama de trabajo").
- **Nunca** mergear a `main`: eso lo hace el usuario al terminar la versión.

## Paso 2 — Ejecutar la fase (Protocolo Coordinador → Subagentes)

La fase en curso es la primera con tareas `[ ]` o `[/]`. Recorré sus tareas en
orden, **sin parar entre tareas**, salvo que:

- tenga `⚠️ Confirmar P-xx` o `D-xx` sin respuesta en §5 o §4.2 ⇒ preguntar y
  esperar antes de escribir código;
- pida instalar algo, tocar un doc compartido (diff y aprobación) o datos del
  usuario (claves, cadenas) ⇒ preguntar y esperar;
- aparezca un bloqueo o una contradicción con PRD, plan o AGENTS ⇒ parar y avisar.

### Regla de protección de contexto (subagentes obligatorios)

Si tu entorno soporta subagentes (Claude Code con `.claude/agents/`, Antigravity
con `invoke_subagent` / `define_subagent`, etc.), el agente principal actúa
**solo como Coordinador**: **no** lee `graphify-out/`, **no** explora el código
fuente ni aplica ediciones masivas en su propia ventana de contexto.

Por cada tarea (o bloque atómico de tareas de la misma fase):
1. Marcar `[ ]` → `[/]` en `docs/tareas_vX.Y.Z.md`. Si la tarea tiene alguna ambigüedad no cubierta por su `Ref:`, resumir en máx. 5 líneas objetivo, alcance mínimo, qué queda fuera y `done-check` antes de editar.
2. **Despachar `tbc-builder`** (definición en `agents/tbc-builder.md` / `.claude/agents/tbc-builder.md`)
   pasándole únicamente: la tarea, su `Ref:`, las reglas relevantes de `AGENTS.md`
   y los comandos de test. El builder consulta el grafo, edita el código, corre
   `node .tbc-harness/cli.mjs verify --fast` (o los tests de la tarea) y devuelve un resumen corto.
3. **Verificación por niveles (evitar gasto inútil de tokens):**
   - **Siempre por tarea:** gate determinista (`node .tbc-harness/cli.mjs verify --fast` o `check-phase.mjs`, 0 tokens de LLM revisor).
   - **Despachar `tbc-verifier`** (definición en `agents/tbc-verifier.md` / `.claude/agents/tbc-verifier.md`) en **contexto limpio** (sin el historial del builder) de forma **obligatoria** en:
     - tareas de **alto riesgo** (auth, permisos, dinero, migraciones, concurrencia, cambios transversales o ACs complejos), y
     - el **cierre de cada fase** (verificando el diff acumulado de la fase antes del commit).
   - En tareas mecánicas/scaffolding de bajo riesgo dentro de la misma fase, podés omitir el subagente `tbc-verifier` intermedio si `verify --fast` pasó en verde, y dejar la auditoría limpia para el cierre de la fase.
4. Si `tbc-verifier` devuelve `RECHAZADO`: reenviar sus hallazgos al `tbc-builder`
   y volver a verificar (máximo **3 intentos**, aplicando *Attack the Premise* tras el 2.º fallo; si sigue fallando, parar y escalar
   al usuario dejando la tarea en `[/]`).
5. Si pasa la verificación (`verify --fast` en bajo riesgo, o `APROBADO` de `tbc-verifier`): marcar `[/]` → `[x]` con la línea
   `**Hecho (AAAA-MM-DD):**` usando el resumen recibido, y actualizar el Resumen
   y §1. No adelantar tareas de otra fase.

*(Si el entorno no dispone de subagentes, ejecutá los mismos pasos en esta sesión
aplicando el Paso Ponytail de AGENTS §3.2 y corriendo `verify --fast` / `check-phase.mjs` antes de
cerrar cada tarea.)*

## Paso 3 — Verificar la fase

1. Correr `node .tbc-harness/cli.mjs verify --full` (si existe `.tbc-harness/config.json`), el **Verde base** completo (§0 del documento) y los tests de la fase
   según indique la tarea (ej. `--filter "Fase=N"` o su equivalente en el test
   runner), más la cobertura si la fase la exige. Si no corriste `tbc-verifier` en la última tarea, ejecutalo ahora sobre el diff de la fase.
2. Si algo falla ⇒ Paso 5 (reparar). No se pasa al commit en rojo.
3. Revisar la `✅ Definition of Done` y marcar sus casillas.
4. **Evidencia observable antes de pedir manuales:** si existe `docs/feature-map.md`, consultalo para levantar y probar los flujos afectados que tu entorno pueda comprobar (CLI, `curl`/HTTP, consulta de solo lectura, navegador/CDP) y adjuntá la evidencia real (comando + resultado observado). Solo pedí a la persona lo que tu entorno no puede observar.
5. Si la fase tiene verificaciones **manuales** pendientes, presentarlas así y **esperar**:

   ```
   ## Verificación manual — Fase N
   Necesito que pruebes esto (los tests automáticos ya pasan: X/X y Y/Y).

   ### 1. <qué se prueba> (AC-xx)
   Preparación: <comando exacto para levantar lo necesario>
   Pasos:
     1. <acción concreta: abrir tal URL, cargar tal dato, tal ancho de pantalla>
     2. …
   Tenés que ver: <resultado esperado, observable y binario>

   Respondé por cada punto: "ok", o qué viste distinto (mensaje, captura, paso).
   ```

   Una sola tanda por fase, con todo lo manual junto. Lo que puedas comprobar
   vos (un comando, un `curl`, una consulta de solo lectura), comprobalo: no se
   lo pidas a la persona.
6. Si responde que algo no anda ⇒ Paso 5 y, al terminar, volver a pedir **solo**
   los puntos afectados.

## Paso 4 — Commit y push

Con todo en verde y lo manual aprobado:

1. `git status` y agregar **por ruta** los archivos de la fase más el documento
   de tareas. Nunca `user-secrets`, `.env`, claves ni cadenas de conexión.
2. Un commit por fase con la skill `conventional-commit`, por ejemplo
   `feat(fase-3): alta de usuarios, roles y permisos`. En el cuerpo: las
   tareas cerradas, el conteo de tests y los desvíos anotados en los `Hecho`.
   El hook o la verificación no se saltean (`--no-verify` prohibido).
3. **Push al cerrar cada fase**, después del commit: `git push -u origin v<X.Y.Z>`.
   El proyecto lo pueden retomar otras personas en otras máquinas: lo que no
   está pusheado no lo ven. Anotá en §1
   "Último push: Fase N". Si el push falla por credenciales, pedile a la persona
   que corra `git push -u origin v<X.Y.Z>`.
4. Informar: fase cerrada, commit, si hubo push, próxima fase y si arranca con
   un `⚠️ Confirmar`. **Parar** hasta que la persona diga que sigas.

## Paso 5 — Reparar

- Se repara el **código de producción**, no el test. Buscá la causa raíz.
- ***Attack the Premise*:** tras **2 intentos fallidos** que compartan la misma
  hipótesis, pará antes del 3.er intento, escribí qué premisa estabas dando por
  cierta y comprobala directamente contra la realidad (log, query, estado real).
- Error técnico no trivial ⇒ `walkthroughs/troubleshooting_<tema>.md` (síntoma,
  causa raíz, solución), como pide AGENTS §3.6. Si el error se repitió o es
  prevenible mecánicamente, evaluá la skill `promote-rule` para bajarlo a
  arquitectura/tipos o a `.tbc-harness/rules.json`.
- Si a los tres intentos sobre la misma falla sigue en rojo, **parar**: explicar
  qué probaste, qué creés que pasa y qué necesitás. La tarea queda `[/]` y el
  bloqueo va a §1.

## Tests: no se hace trampa

Un test escrito según el plan es la especificación del AC: si falla, el que está
mal es el código hasta que se demuestre lo contrario. Gran parte de estas
prohibiciones ya se aplican mecánicamente con `check-phase.mjs` y `guard.mjs`
(no intentes esquivarlos):

- ❌ **Prohibido** para que un test pase: cambiar valores esperados o
  aserciones, borrar o comentar tests, saltearlos (`Skip`, `.skip`, `xfail`),
  cambiar etiquetas o filtros (`Trait`, tags, `--filter`), bajar umbrales de
  cobertura, atrapar la excepción en el test, meter lógica especial "si es test"
  en el código de producción o tocar el arnés para esconder la falla.
- ✅ Permitido: crear los tests que pide la tarea, y cambios mecánicos que no
  alteran lo que se verifica (un `import`/`using`, un renombre que pide la
  tarea), mencionados en el informe.
- Si un test parece mal (contradice el AC, el plan o otro test), **parar**:
  mostrar el test, la cita del PRD o del plan y por qué no coinciden, y esperar
  la decisión de la persona. Si aprueba el cambio, anotarlo en el `Hecho`.
- Al informar, nunca decir "pasa" sin la salida del comando que lo muestra.

## Reglas duras

- Una fase por vez; dentro de la fase, todas las tareas seguidas.
- Nunca commitear en rojo, sin lo manual aprobado, ni en `main`.
- Nunca mergear, forzar push (`--force`) ni reescribir historia publicada.
- Las reglas inmutables de AGENTS §6 y del §0 del documento ganan sobre esta
  skill. Si chocan, parar y avisar.
