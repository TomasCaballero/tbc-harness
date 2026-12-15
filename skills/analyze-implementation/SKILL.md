---
name: analyze-implementation
description: Analiza, sin modificar nada, la coherencia entre el PRD, el DER, el plan de implementación (plan_implementacion_vX.Y.Z.md), las tareas (tareas_vX.Y.Z.md, si existen) y AGENTS.md, e informa contradicciones, requisitos sin cubrir, ambigüedades, decisiones usadas antes de confirmarse y escenarios adversos sin resolver. Se usa cuando el usuario pide analizar, auditar o cruzar el plan o las tareas contra el PRD, o antes de generar tareas o empezar a implementar.
---

# Analyze Implementation

Cruza los documentos que definen qué se construye y cómo, y dice si se puede
seguir. Es de **solo lectura**: informa, no corrige. Inspirada en el comando
`analyze` de GitHub Spec Kit, adaptada al formato PRD → plan → tareas.

No es un contrato ni reemplaza a los tests: es un control que hay que ejecutar.

## Paso 0 — Contexto

1. Ubicá los documentos: PRD y plan (obligatorios) y, si existen, tareas, DER,
   decisiones de diseño y `AGENTS.md` / `CLAUDE.md`. Si hay varias versiones del
   plan, usá la última o la que pida el usuario. Si falta el PRD o el plan,
   **pará** e indicá con qué skill se crea.
2. Si en esta misma conversación escribiste o corregiste esos documentos,
   avisalo en el informe: conviene repetir el análisis en una conversación
   nueva, porque el autor tiende a no ver sus propios errores.
3. Precedencia: PRD > plan > tareas. Las reglas inmutables e invariantes de
   `AGENTS.md` no se negocian: si algo las rompe, es CRÍTICO. Si la que está mal
   es la regla, informalo; no la reinterpretes.

## Paso 1 — Control mecánico

Ejecutá `scripts/controlar.mjs` (ubicado dentro de la carpeta donde quedó instalada esta skill, ej. `.agents/skills/analyze-implementation/` o `.claude/skills/analyze-implementation/`) desde la raíz del repo (Node 18 o superior, sin dependencias):

```bash
node <ruta-de-la-skill>/scripts/controlar.mjs
# con otras rutas (todas opcionales):
node <ruta-de-la-skill>/scripts/controlar.mjs --prd <ruta> --plan <ruta> --der <ruta> --tareas <ruta>
```

El script solo lee. Cuenta IDs y referencias, así el resultado no depende de
cómo leas. Cada línea `[M-xx]` es un **candidato**: abrí la cita, confirmala y
descartá los falsos positivos diciendo por qué. Si el script falla, decilo y
seguí con el Paso 2; no informes como verificado lo que no se pudo correr.

## Paso 2 — Análisis de criterio

Leé los documentos completos, por secciones. Buscá:

- **A. Contradicciones:** PRD contra plan; `D-xx` o `P-xx` entre sí; una tabla
  de estados contra un endpoint; prosa contra matriz; maquetas contra PRD.
- **B. Reglas inmutables:** cada ❌ e invariante de AGENTS contra el plan.
- **C. Ambigüedades:** adjetivos sin medida, AC que no se pueden probar, reglas
  que dos personas implementarían distinto.
- **D. Cobertura real:** el test citado, ¿prueba el AC entero? Un ID puede estar
  en la matriz y cubrir la mitad. Controlá cada cláusula "Dado…" del AC.
- **E. Alcance:** pasos, endpoints o tablas que ningún RF, RNF, AC o `D-xx`
  pide, o que el PRD deja fuera de alcance.
- **F. Datos:** datos que el plan usa y el DER no tiene, obligatorios que en
  algún flujo no existen todavía, restricciones que chocan con un flujo.
- **G. Orden:** algo usado en un paso anterior al que lo crea, o una decisión
  usada antes de confirmarse.
- **H. Escenarios adversos**, solo en lo que toca permisos, identidad, dinero,
  concurrencia, estados o datos sensibles. Recorré cada flujo preguntando:
  - ¿Y si lo hace otra persona, o alguien que ya perdió el vínculo?
  - ¿Y si se repite, queda por la mitad o vence entre dos pasos?
  - ¿Y si dos lo hacen a la vez?
  - ¿Y si un dato fue cambiado antes por otro flujo?
  - ¿Qué pasa en los bordes: cero, vacío, último, redondeo, medianoche?
  - ¿Se puede salir de cada estado? ¿Se puede entrar por un camino no previsto?
- **I. Entorno:** versiones, SDK, herramientas y rutas que el plan da por
  hechas, comprobadas con comandos de **solo lectura**. No instales nada ni
  consultes servicios externos sin permiso.

Con tareas, sumá: requisitos sin tarea, tareas sin `Ref:`, dependencias
imposibles y tareas que agregan alcance al plan.

## Paso 3 — Severidad

| Severidad | Cuándo |
|---|---|
| CRÍTICO | Rompe una regla inmutable o el PRD, expone datos, pierde dinero o registros, o deja un RF/AC vigente sin cubrir |
| ALTO | Contradicción o hueco que obliga a rehacer trabajo, AC que no se puede probar, decisión usada antes de confirmarse |
| MEDIO | Caso borde sin definir, RNF sin medición, término usado con dos sentidos |
| BAJO | Redacción o redundancia que no cambia lo que se construye |

Antes de marcar un CRÍTICO o un ALTO, respondé por escrito las dos preguntas
de su fila. Si alguna da "no", bajalo a MEDIO:

| Severidad | Preguntas |
|---|---|
| CRÍTICO | ¿Hay un escenario concreto y probable, no solo posible? ¿El daño es real (datos de otra persona, dinero, registros) y no solo para quien provoca el caso? |
| ALTO | Si se implementa tal como está escrito, ¿hay que rehacer código ya escrito o migrar datos? ¿O la resolución es una decisión que no puede tomar quien implementa, porque cambia el PRD o una regla de AGENTS? |

Además:

- Una decisión usada antes de confirmarse es ALTO solo si confirmarla distinto
  obliga a rehacer el paso. Si se arregla adelantando la fecha de
  confirmación, es MEDIO.
- Si el texto se puede leer bien y solo un fragmento de código o una frase lo
  contradice, es MEDIO: se corrige con una palabra.
- Los detalles de implementación (bloqueos, límites de archivos, validaciones,
  interbloqueos) son MEDIO aunque toquen concurrencia o seguridad, salvo que
  pasen las dos preguntas del CRÍTICO. Se resuelven al implementar la fase,
  con su test.

Ante la duda entre dos, elegí la menor y explicá por qué.

## Paso 4 — Informe

En pantalla, sin crear archivos, en este orden:

1. **Veredicto** en una línea: `SEGUIR`, `SEGUIR CON CAMBIOS` (hay ALTO) o
   `CORREGIR ANTES` (hay CRÍTICO), y cuántos hallazgos hay de cada severidad.
   `SEGUIR` quiere decir que el documento está listo para el paso siguiente
   (tareas o implementación). Los MEDIO y BAJO no lo frenan: pasan como notas
   a la tarea de su fase y no justifican otra vuelta de análisis.
2. **Hallazgos**, como máximo 50, del más grave al más leve. Si hay más, resumí
   el resto por categoría.

   | ID | Categoría | Severidad | Dónde | Problema | Sugerencia |
   |---|---|---|---|---|---|
   | H-1 | Escenarios | CRÍTICO | `docs/plan.md:123` | … | … |

   El ID es la letra del Paso 2 más un número, o `M-xx` si vino del script.
3. **Escenario concreto** de cada CRÍTICO y ALTO: quién hace qué, en qué orden,
   y qué sale mal.
4. **Cobertura:** totales de RF, RNF y AC, y cuántos están cubiertos en fases,
   matriz, tests y tareas. Detallá solo los que faltan.
5. **Pendientes:** `P-xx` y `D-xx` sin confirmar, ordenados por el paso que frenan.
6. **Qué no se revisó** y por qué.
7. **Próximo paso.** Preguntá si el usuario quiere propuestas de corrección, una
   por una. No apliques ninguna sin su confirmación.

## Paso 5 — Propuestas, de a una

Si el usuario quiere ver los hallazgos caso por caso, presentá **uno solo por
mensaje**, del más grave al más leve, y esperá su respuesta antes de pasar al
siguiente. Cada uno, corto y en lenguaje simple:

- **El problema:** dos o tres oraciones con un ejemplo concreto de quién hace
  qué y qué sale mal. Sin IDs, nombres de tablas ni jerga técnica, salvo que
  sin ellos no se entienda.
- **Opciones:** dos o tres, una o dos oraciones cada una, con qué se gana y
  qué cambia (código, base de datos, PRD o AGENTS). La recomendada va primero,
  marcada "(recomendada)".
- **Cierre:** preguntá cuál elige. Aplicá solo lo que elija.

Si no hay hallazgos, decilo y mostrá igual la cobertura y lo no revisado.

## Reglas duras (siempre)

- **Solo lectura durante el análisis (Pasos 0–4):** no edites, crees ni borres
  archivos del proyecto, ni hagas commits. Solo aplicás cambios en el Paso 5
  cuando el usuario elige una opción explícitamente.
- **Sin cita no hay hallazgo:** cada uno lleva `archivo:línea` que abriste.
- Separá lo **verificado** (cita o comando) de lo **inferido** (decí que lo es).
- No inventes secciones ni requisitos: si algo falta, informá que falta.
- No reabras decisiones ya confirmadas, salvo que rompan el PRD o una regla
  inmutable.
- No propongas alcance nuevo. Si hace falta, va primero al PRD.
- No infles el informe: tres hallazgos reales valen más que cuarenta de estilo.
- **Corte:** la búsqueda de escenarios (H) no tiene fondo. Ninguna corrida va a
  dar cero hallazgos, y eso no es motivo para repetir el análisis. Volvé a
  correrlo solo si cambió el alcance (PRD), el modelo de datos o una decisión
  `D-xx`, no por correcciones de MEDIO o BAJO.
- No copies datos personales, claves ni cadenas de conexión al informe.
