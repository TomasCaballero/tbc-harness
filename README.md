# tbc-kit

Kit de skills para desarrollo guiado por PRD, trazabilidad estricta y entrega por fases con agentes de IA (Antigravity, Claude Code, Cursor, etc.).

## Instalación

Desde la raíz del proyecto donde quieras usar el flujo:

```bash
npx skills add TomasCaballero/tbc-kit
```

Para instalarlas de forma global en tu máquina (disponibles en todos tus proyectos):

```bash
npx skills add TomasCaballero/tbc-kit -g
```

Para actualizar a la última versión:

```bash
npx skills update
```

## Flujo de trabajo (orden de uso)

```text
create-prd
  → create-agents-md
  → create-implementation-plan
  → analyze-implementation          (1.ª pasada: PRD + DER + AGENTS + plan)
  → create-tasks-for-implementation
  → analyze-implementation          (2.ª pasada: todo + tareas)
  → [ loop por fase: implement-tasks (+ use-graphify + conventional-commit) ]
  → create-agents-md                (actualización de comandos/rutas reales, opcional)
  → create-deployment-guide         (instalación inicial / upgrade / post-deploy)
```

### Skills incluidas

| Skill | Etapa | Qué hace |
|---|---|---|
| `create-prd` | Definición | Crea o audita el PRD en loop hasta que quede firme. |
| `create-agents-md` | Definición / Actualización | Genera o actualiza `AGENTS.md` con stack, comandos, reglas inmutables e invariantes desde el PRD. |
| `create-implementation-plan` | Planificación | Genera `docs/plan_implementacion_vX.Y.Z.md` con fases, decisiones `D-xx`, tests y matriz de trazabilidad. |
| `analyze-implementation` | Auditoría (×2) | Cruza en solo lectura PRD, DER, `AGENTS.md`, plan y tareas (incluye script mecánico `scripts/controlar.mjs`). |
| `create-tasks-for-implementation` | Planificación | Desglosa el plan en `docs/tareas_vX.Y.Z.md` con tareas atómicas y Definition of Done por fase. |
| `implement-tasks` | Construcción (loop) | Ejecuta `docs/tareas_vX.Y.Z.md` una fase por vez: código, tests, verificación manual, commit y push en `vX.Y.Z`. |
| `use-graphify` | Transversal | Consulta y actualiza `graphify-out/` para ubicar módulos antes de leer código. |
| `conventional-commit` | Transversal | Redacta mensajes en formato Conventional Commits a partir de los cambios staged. |
| `create-deployment-guide` | Despliegue | Genera guías paso a paso de instalación inicial, actualización entre versiones y troubleshooting post-despliegue. |

## Requisitos opcionales

- **Node.js 18+**: para el control mecánico de `analyze-implementation` (`scripts/controlar.mjs`, sin dependencias externas).
- **`graphifyy`**: solo si el proyecto usa `use-graphify`.
