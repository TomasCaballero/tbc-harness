---
name: security-review
description: "Audita el código real del repositorio (una fase, un diff o el proyecto completo antes de release) contra OWASP Top 10, control de acceso, inyección, autenticación, criptografía y manejo de datos sensibles. Es de solo lectura durante el análisis y devuelve hallazgos con archivo:línea, severidad calibrada y escenario concreto. Se usa al cerrar fases críticas (auth, permisos, pagos, uploads) o antes de release-check y despliegue."
---

# Security Review (OWASP Top 10)

Audita el **código real** del proyecto buscando vulnerabilidades explotables y
violaciones de seguridad antes de que lleguen a producción. Es de **solo
lectura** durante el análisis: informa con evidencia (`archivo:línea`), no
corrige sin aprobación.

No reemplaza un pentest externo ni los tests automáticos: es una revisión
defensiva sistemática con foco en riesgo real, sin inflar hallazgos teóricos.

---

## Paso 0 — Contexto y alcance

1. **Definí el alcance** según lo que pidió el usuario:
   - **Incremental (una fase o PR):** usá `git diff` / archivos tocados de la fase.
   - **Pre-release (repo completo):** relevá endpoints/rutas, autenticación,
     autorización, acceso a datos, subida de archivos, configuración y frontend.
2. **Contexto del proyecto:** leé `AGENTS.md` (reglas inmutables, logging/datos
   sensibles, normativa si aplica) y el PRD/plan solo para conocer roles,
   límites de acceso y datos críticos. Si existe `graphify-out/GRAPH_REPORT.md`,
   usalo para ubicar módulos de auth, API y persistencia antes de abrir código.
3. **Sesgo de autor:** si en esta misma conversación escribiste el código que vas
   a auditar, avisalo en el informe (conviene repetir en contexto limpio o en un
   subagente).
4. **No leas secretos reales:** nunca abras ni copies el contenido de `.env`
   reales, claves privadas ni `appsettings.Production.json` al informe; auditá
   el código y plantillas (`.env.example`, `appsettings.json`).

---

## Paso 1 — Controles automáticos de solo lectura (si aplican al stack)

Ejecutá solo los comandos de auditoría de dependencias que existan en el stack
del proyecto (si la máquina no tiene red o falla el comando, informalo en "Qué
no se revisó" y seguí con el Paso 2):

- **Node.js:** `npm audit --omit=dev` (o `pnpm audit` / `yarn audit`)
- **.NET:** `dotnet list package --vulnerable --include-transitive`
- **Python:** `pip-audit` (si está instalado)

---

## Paso 2 — Auditoría OWASP Top 10 sobre código real

Revisá el código fuente por categoría, enfocándote en los flujos reales del
proyecto:

- **A01 — Broken Access Control (Control de acceso):**
  - Endpoints o acciones sin autenticación o sin verificación de rol/permiso.
  - **IDOR / acceso horizontal:** endpoints que reciben un ID (`/:id`, query,
    body) y devuelven o modifican el recurso sin verificar que pertenezca al
    usuario/tenant autenticado.
  - **Mass Assignment / Over-posting:** bind directo del body HTTP a entidades
    de base de datos (permitiendo cambiar `role`, `isAdmin`, `price`, `ownerId`).
  - Rutas internas o administrativas accesibles desde portales públicos; falta
    de control de acceso al servir archivos/descargas (rutas predecibles o sin
    validar vínculo).
- **A02 — Cryptographic Failures (Criptografía y datos sensibles):**
  - Contraseñas, tokens o códigos guardados en texto plano o con hashes débiles
    (MD5, SHA-1, SHA-256 sin sal/KDF como Argon2/bcrypt/PBKDF2).
  - Generadores no criptográficos (`Math.random()`, `System.Random`, `random`
    de Python) usados para tokens, OTPs, códigos de recuperación o IDs secretos.
  - Secretos, tokens o PII (DNI, email, teléfono, datos de salud, contraseñas)
    escritos en logs, mensajes de error, URLs (query strings) o `localStorage`
    cuando corresponde cookie `HttpOnly`.
- **A03 — Injection (SQL, XSS, Command, Path Traversal):**
  - **SQL Injection:** concatenación o interpolación de entrada de usuario en
    queries (`FromSqlRaw($"...")`, template literals en SQL, `$queryRawUnsafe`).
  - **XSS:** renderizado de HTML sin sanitizar (`v-html`,
    `dangerouslySetInnerHTML`, `innerHTML`, `document.write`) con datos no
    confiables.
  - **Command / Path Traversal:** `exec`/`spawn` con shell interpolado, o rutas
    de archivo armadas con nombres subidos por el usuario sin normalizar ni
    verificar que queden dentro del directorio permitido.
- **A04 — Insecure Design (Diseño inseguro):**
  - Falta de validación server-side (confiar solo en validaciones del frontend
    para precios, estados, cupos, límites o roles).
  - Condiciones de carrera en operaciones críticas (doble reserva, doble cobro,
    uso simultáneo de un cupón o código de un solo uso sin transacción/lock).
- **A05 — Security Misconfiguration:**
  - CORS permisivo (`*` o `AllowAnyOrigin` combinado con credenciales/cookies).
  - Stack traces, mensajes internos de BD o detalles de versión/infra expuestos
    en respuestas HTTP o portales públicos.
  - Cookies de sesión sin `HttpOnly`, `Secure` y `SameSite` adecuado.
  - Falta de límites de tamaño en subidas de archivos o payloads (`bodySize`).
- **A06 — Vulnerable & Outdated Components:**
  - Paquetes con CVEs conocidos detectados en el Paso 1.
- **A07 — Identification & Authentication Failures:**
  - Enumeración de cuentas (mensajes o códigos distintos según exista o no el
    usuario en login, registro o recuperación).
  - Ausencia de rate limiting / bloqueo ante fuerza bruta en login, códigos OTP
    o endpoints públicos sensibles.
  - Tokens/sesiones sin expiración, sin invalidación al cambiar contraseña o
    con firma débil/sin verificar (`alg: none`).
- **A08 — Software & Data Integrity Failures:**
  - Deserialización insegura de datos no confiables (`BinaryFormatter`,
    `pickle.loads`, `yaml.load` sin `SafeLoader`, `eval`/`new Function`).
  - Webhooks externos sin verificación de firma HMAC.
- **A09 — Security Logging & Monitoring Failures:**
  - Acciones críticas (login fallido, cambios de permisos, acceso a datos
    sensibles) sin registro de auditoría, o logs sin correlation ID.
- **A10 — Server-Side Request Forgery (SSRF):**
  - Llamadas HTTP desde el backend hacia URLs controladas por el usuario sin
    allowlist ni bloqueo de redes internas (`127.0.0.1`, `169.254.169.254`,
    RFC 1918).

---

## Paso 3 — Severidad calibrada (anti-humo)

| Severidad | Cuándo |
|---|---|
| CRÍTICO | Explotable sin privilegios o con usuario común para leer/modificar datos ajenos, ejecutar código, bypass de auth o exponer secretos/PII |
| ALTO | Requiere condición específica o rol intermedio, pero produce pérdida de datos, escalada de privilegios, inyección o incumplimiento de regla inmutable de `AGENTS.md` |
| MEDIO | Defensa en profundidad faltante (headers, rate limit secundario, configuración endurecible) sin explotación directa inmediata |
| BAJO | Mejora preventiva menor o limpieza que no representa riesgo explotable hoy |

Antes de marcar un **CRÍTICO** o **ALTO**, verificá por escrito dos preguntas. Si
alguna da "no", bajalo a **MEDIO**:
1. ¿Existe una ruta real en el código (con `archivo:línea`) por donde un actor
   no autorizado alcanza ese punto?
2. ¿El impacto real afecta a otros usuarios, a la integridad del sistema o a
   datos protegidos (no solo al propio atacante sobre sus propios datos)?

Ante la duda entre dos severidades, elegí la menor y explicá por qué.

---

## Paso 4 — Informe

En pantalla, sin modificar archivos, en este orden:

1. **Veredicto** en una línea: `SEGUIR`, `SEGUIR CON CAMBIOS` (hay ALTO) o
   `CORREGIR ANTES` (hay CRÍTICO), indicando el conteo por severidad.
2. **Hallazgos** (del más grave al más leve, máx. 30):

   | ID | OWASP | Severidad | Dónde | Problema | Remediación |
   |---|---|---|---|---|---|
   | S-1 | A01 | CRÍTICO | `src/api/orders.ts:42` | … | … |

3. **Escenario concreto** de cada CRÍTICO y ALTO: qué actor, qué acción hace y
   qué dato/estado compromete (descripción conceptual para motivar la corrección,
   sin generar payloads ni scripts de ataque).
4. **Resumen de superficie revisada:** qué módulos/endpoints se auditaron y
   resultado del Paso 1 (dependencias).
5. **Qué no se revisó** y por qué.
6. **Próximo paso:** preguntá si el usuario quiere aplicar las remediaciones,
   una por una. No edites nada sin su confirmación.

---

## Paso 5 — Remediaciones, de a una (solo si el usuario lo pide)

Si el usuario pide corregir hallazgos, presentá **uno por mensaje** (del más
grave al más leve) con el cambio defensivo concreto y el test de regresión que
prueba que el hueco quedó cerrado. Aplicá solo lo que apruebe.

---

## Reglas duras (siempre)

- **Solo lectura durante el análisis (Pasos 0–4):** no edites, crees ni borres
  archivos del proyecto, ni hagas commits. Solo aplicás cambios en el Paso 5
  con aprobación explícita del usuario.
- **Sin cita no hay hallazgo:** todo hallazgo lleva `archivo:línea` leído en el
  repo.
- **Enfoque estrictamente defensivo:** describí el riesgo y la corrección; nunca
  generes scripts de explotación ni payloads maliciosos.
- **Sin secretos en el informe:** nunca pegues claves, tokens, contraseñas ni
  datos personales reales.
- **Calidad sobre volumen:** tres vulnerabilidades reales y verificadas valen
  más que treinta advertencias genéricas de manual.
