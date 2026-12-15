---
name: create-deployment-guide
description: >-
  Genera guías paso a paso de despliegue a producción —tanto instalación inicial
  desde cero como actualización entre versiones (vA.B.C → vX.Y.Z)— leyendo el
  código, la configuración, las migraciones y la documentación del proyecto. Se
  usa cuando el usuario pide crear una guía de despliegue, instructivo de
  deploy, paso a paso para subir a producción o actualizar una versión en el
  servidor, o documentar los problemas que surgieron en un despliegue
  (troubleshooting post-despliegue).
---

# Create Deployment Guide

Genera un runbook de despliegue **ejecutable paso a paso** (pensado para copiar,
pegar y verificar sin adivinar nada) adaptado al stack, rutas, servicios y
restricciones reales del repositorio.

Soporta tres modos:
- **Modo A — Despliegue inicial (desde cero):** para levantar el sistema por
  primera vez en un servidor limpio (`docs/guia-despliegue-v<X.Y.Z>.md` o la
  ruta que pida el usuario).
- **Modo B — Actualización de versión (`vA.B.C → vX.Y.Z`):** para actualizar un
  servidor que ya está en producción, con backup previo, migraciones y rollback
  (`docs/guia-despliegue-v<X.Y.Z>.md`).
- **Modo C — Troubleshooting post-despliegue:** para documentar los problemas
  reales que aparecieron al ejecutar una guía, con su causa raíz, solución y
  prevención (`walkthroughs/troubleshooting_despliegue-v<X.Y.Z>.md`, o la ruta
  que indique el `AGENTS.md` del proyecto).

Todos los modos aplican la sección **"Lecciones de despliegues anteriores"**:
son fallas que ya ocurrieron y se repiten en cualquier deploy si no se previenen.

---

## Paso 0 — Relevar el proyecto antes de preguntar

Nunca inventes comandos, rutas, puertos ni variables de entorno. Antes de hacer
preguntas o escribir, inspeccioná el repositorio:

1. **Documentación del proyecto:** leé `AGENTS.md` y, si existen, el PRD, el
   plan de implementación y las tareas para detectar:
   - Versión objetivo y artefactos que se publican.
   - Sistema operativo destino y requisitos no funcionales de infra (HTTPS/HSTS,
     ubicación de datos, respaldos, conservación, monitoreo de `/health`,
     restricciones de red).
   - Guías de despliegue previas en el repo (para conservar nombres de
     servicios, rutas del servidor, puertos SSH, nombre real de la base de
     datos y convenciones ya usadas).
   - Documentos de troubleshooting previos (`troubleshooting*`,
     `walkthroughs/troubleshooting_*`): cada problema ya ocurrido se convierte
     en un paso preventivo o una verificación de la nueva guía, no solo en una
     entrada de la sección de problemas comunes.
2. **Backend:** revisá archivos de proyecto (`*.csproj`, `global.json`,
   `package.json`, `pyproject.toml`), punto de entrada (`Program.cs`,
   `Composicion.cs` o equivalente) y configuración (`appsettings*.json`,
   `.env*`):
   - Runtime exacto requerido en producción y si necesita paquetes nativos para
     el SO destino (ej. `SkiaSharp.NativeAssets.Linux.NoDependencies`).
   - Todas las secciones de configuración y secretos necesarios (cadena de BD,
     SMTP, almacenamiento de archivos, claves HMAC/JWT, URLs públicas, captcha,
     etc.).
   - Si las migraciones de BD corren automáticamente al iniciar o de forma
     manual, y si alguna requiere privilegios elevados (`CREATE EXTENSION`,
     cambios de esquema o roles).
   - Dependencias del sistema operativo que el código asume y que un servidor
     mínimo no trae: fuentes tipográficas (generación de PDF/imágenes), ICU,
     zona horaria, librerías nativas.
   - Archivos no compilados que la app lee en tiempo de ejecución (plantillas,
     PDFs base, JSON de semillas) y si el `*.csproj` los copia al publish
     (`CopyToPublishDirectory`).
   - Todos los lugares donde está escrita la versión (`*.csproj`,
     `package.json`, `.env*`, constantes como `VersionInfo.cs`).
   - Diferencias de claves y valores entre `appsettings.Development.json` (o
     `.env.development`) y la configuración de producción.
   - Si usa `ForwardedHeaders` detrás de proxy inverso, cookies `Secure`,
     `IDataProtectionProvider` (requiere persistir claves), límites de tamaño de
     subida (`MaxRequestBodySize` / `client_max_body_size`) o workers en segundo
     plano.
3. **Frontend(s):** identificá **todas** las apps frontend (puede haber más de
   una, ej. interno y portal), su bundler, scripts de build, variables de
   entorno de compilación y carpeta de salida (`dist/`, `build/`).
4. **Base de datos y archivos persistentes:** identificá el motor, las
   migraciones existentes y cualquier carpeta de archivos que **no** vive en el
   código (uploads, imágenes, DICOM, plantillas, claves).
5. **Solo en Modo B (actualización):** revisá `git log` / `git diff` desde la
   versión anterior (o las tareas cerradas) para listar:
   - Cambios funcionales principales a verificar post-despliegue.
   - Nuevas migraciones de BD (nombre exacto de la última migración anterior y
     de la nueva, para generar script SQL si corresponde).
   - Nuevas variables de entorno, archivos estáticos/plantillas o roles/permisos.

---

## Paso 1 — Confirmar datos del entorno (en un solo bloque)

Si el usuario no dio los datos del servidor ni están en una guía previa del
repo, preguntá **todo junto en un solo bloque** antes de redactar:

1. **Modo y versión:** ¿despliegue inicial desde cero o actualización desde qué
   versión?
2. **Servidor destino:** SO y distribución (ej. Debian 12, Ubuntu 24.04),
   host/IP, usuario SSH y puerto SSH (si no es 22), y cómo se transfieren los
   archivos (SCP, SFTP, git en servidor, CI).
3. **Dominios y proxy:** dominio(s) o subdominio(s) de cada app/API, proxy
   inverso (Nginx, Caddy, IIS) y SSL (Certbot/Let's Encrypt o certificado
   propio).
4. **Rutas y servicio:** carpeta base en el servidor (ej. `/var/www/<app>`),
   nombre del servicio (`systemd`), puerto interno del backend y usuario del
   sistema (`www-data` u otro).
5. **Base de datos y servicios externos:** si la BD vive en el mismo servidor o
   en otro, nombre de la base, y cualquier dato confirmado de SMTP, carpeta de
   archivos o respaldos.

Si el usuario todavía no tiene algún dato (ej. IP o dominio definitivo), no
bloquees la guía: usá placeholders claros en MAYÚSCULAS (`<IP_SERVIDOR>`,
`<DOMINIO_PORTAL>`, `<CLAVE_SMTP>`) y listalos en una tabla **"Datos a
reemplazar antes de ejecutar"** al comienzo del documento.

---

## Paso 2 — Estructura de la guía

### Modo A — Despliegue inicial (desde cero)

Usá estas fases en orden (omití solo lo que realmente no aplique al proyecto):

1. **Encabezado y resumen:** versión, stack (`<Backend> + <Frontend(s)> → <SO> + <Proxy> + HTTPS`) y tabla de placeholders / prerequisitos.
2. **Fase 1 — Preparación en máquina local:**
   - Verificación previa (build Release y tests en verde).
   - Configuración de variables de build y compilación de cada frontend.
   - Publicación del backend (`dotnet publish -c Release ...` o equivalente).
   - Registros DNS necesarios (`A`/`CNAME` para cada dominio, y `SPF`/`DKIM`/`DMARC` si el sistema envía correos) + comandos para verificar propagación.
   - Transferencia de **solo los artefactos compilados** al servidor (ej. `scp` a `/tmp/...`).
3. **Fase 2 — Preparación del servidor:**
   - Actualización del SO e instalación de runtimes exactos (runtime, no SDK, si no se compila en el servidor), motor de BD, proxy inverso, Certbot/SSL y firewall (puertos exactos: 80, 443, SSH y salida SMTP si aplica).
4. **Fase 3 — Directorios, permisos, configuración y BD:**
   - Creación de estructura de carpetas (binarios, cada frontend, archivos persistentes/uploads fuera de webroot, claves de Data Protection si aplica) y copia de artefactos.
   - Permisos y dueño exactos (`chown` / `chmod`, diferenciando carpetas de solo lectura vs escritura).
   - Configuración de producción y secretos: preferir variables de entorno en un archivo protegido (`chmod 600` leído por `EnvironmentFile=` en `systemd`) o archivo de configuración con permisos restringidos; **nunca** incluir secretos reales en la guía.
   - Creación de base de datos, usuario de aplicación con privilegios mínimos (si aplica) y ejecución de migraciones iniciales.
5. **Fase 4 — Servicio, proxy inverso y HTTPS:**
   - Archivo completo de unidad `systemd` (con `Restart=always`, usuario, `WorkingDirectory`, `EnvironmentFile`, puerto interno) + comandos para habilitar y arrancar.
   - Archivo(s) completos de configuración del proxy inverso (Nginx/Caddy) para cada app y la API: `proxy_pass`, headers `X-Forwarded-For` / `X-Forwarded-Proto`, `try_files` para SPA, `client_max_body_size` acorde a los límites de subida reales del proyecto, headers de seguridad y restricciones de acceso si alguna ruta es interna.
   - Validación de sintaxis (`nginx -t`), emisión de certificados SSL con Certbot y prueba de renovación automática (`certbot renew --dry-run`).
6. **Fase 5 — Respaldos y monitoreo** *(si el proyecto tiene BD o archivos persistentes)*:
   - Script/cron de respaldo (BD + archivos persistentes + claves) y comando de prueba de restauración.
   - Verificación del endpoint de salud (`/health`).
7. **Fase 6 — Verificación post-despliegue:**
   - Comandos de estado (`systemctl status`, `journalctl`, `curl` a `/health` y cabeceras HTTPS/HSTS).
   - Checklist funcional mínimo en navegador (login, flujo principal, subida de archivos, envío de correo).
8. **Fase 7 — Troubleshooting (problemas comunes):**
   - 5 a 8 fallas concretas del stack del proyecto, cada una con **Síntoma**, **Causa** y **Solución** con comandos.

### Modo B — Actualización de versión (`vA.B.C → vX.Y.Z`)

Usá esta estructura:

1. **Encabezado y cambios de esta versión:** resumen concreto de lo nuevo, cambios de variables de entorno, nuevas migraciones, archivos estáticos nuevos o permisos/roles agregados.
2. **Paso 1 — Preparación local:**
   - Actualizar la versión en **todos** los lugares relevados en el Paso 0.
   - Verificar/actualizar variables de entorno y claves de configuración nuevas o cambiadas.
   - Compilar cada frontend desde un build limpio y publicar el backend.
   - Verificar los artefactos **antes** de transferir: el build contiene los cambios (hash nuevo de JS/CSS o `grep` de un texto nuevo) y la carpeta de publish contiene los archivos no compilados (plantillas, etc.).
   - Si hay migraciones de BD, generar el script SQL idempotente entre la migración de `vA.B.C` y la de `vX.Y.Z`.
3. **Paso 2 — Chequeo del servidor, respaldo previo y detención del servicio:**
   - Verificar que la configuración real del servidor coincide con la guía: `root` y `proxy_pass` de Nginx, `WorkingDirectory` del servicio y nombre de la base (`nginx -T`, `systemctl cat`, `\l` en psql). Si no coincide, corregir antes de seguir.
   - Backup obligatorio de BD (`pg_dump` o equivalente) **y** copia de seguridad de los binarios/frontends actuales para rollback rápido.
   - Detener el servicio del backend (aclarando si se ejecuta ya conectado por SSH o desde la máquina local).
4. **Paso 3 — Transferencia e instalación de archivos:**
   - Subir artefactos a carpetas temporales versionadas (`/tmp/publish_vXYZ`, `/tmp/dist_vXYZ`).
   - Reemplazar binarios y frontends cuidando explícitamente de **no borrar** configuración de producción, carpetas de uploads/imágenes ni claves persistentes.
   - Verificar archivos críticos nuevos (si aplica) y reaplicar permisos.
5. **Paso 4 — Migraciones de base de datos:**
   - Indicar claramente si se aplican automáticamente al arrancar o manualmente con el script SQL, con el comando exacto.
   - Si alguna migración necesita privilegios que el usuario de la app no tiene (ej. `CREATE EXTENSION`), ejecutar ese paso antes como `postgres` y verificarlo.
   - Si la versión requiere paquetes nuevos del SO, instalarlos en este paso.
6. **Paso 5 — Inicio de servicios:**
   - Arrancar backend, recargar proxy inverso y verificar `systemctl status` + logs recientes.
7. **Paso 6 — Verificación post-despliegue:**
   - Comprobar versión desplegada + checklist funcional específico para **cada** cambio relevante de esta versión.
8. **Paso 7 — Plan de rollback:**
   - Comandos exactos para volver a `vA.B.C` (detener servicio, restaurar backup de BD si hubo migración, restaurar binarios/frontends anteriores, arrancar).
9. **Paso 8 — Troubleshooting de esta versión:**
   - Problemas probables ligados a los cambios de esta versión (caché del navegador, nuevos archivos/permisos, configuración faltante, etc.).

### Modo C — Troubleshooting post-despliegue

Partí de lo que cuenta el usuario (errores, logs, comandos que corrió) y de la
guía que se ejecutó. No inventes problemas que no ocurrieron. Estructura:

1. **Encabezado:** versión, fecha y guía ejecutada.
2. **Un bloque por problema**, en el orden en que aparecieron:
   - **Síntoma:** mensaje de error textual o comportamiento observado.
   - **Diagnóstico:** qué se verificó y qué se descartó (incluí los falsos positivos, ej. "parecía CORS").
   - **Causa raíz:** la real, no el síntoma.
   - **Solución:** comandos exactos, indicando máquina y directorio.
3. **Tabla de lecciones:** problema → acción preventiva concreta.
4. **Retroalimentación:**
   - Corregir la guía de esa versión si tenía el error (ruta, nombre, comando).
   - Si la lección es genérica (se repetiría en cualquier deploy de cualquier proyecto), proponer al usuario agregarla a la sección "Lecciones de despliegues anteriores" de esta skill.

---

## Lecciones de despliegues anteriores (aplicar siempre)

Fallas que ya ocurrieron en despliegues reales. Cada guía debe prevenirlas con
un paso o una verificación explícita, y el troubleshooting debe considerarlas
primero.

**Versión y artefactos**
- Versión escrita en varios lugares: si se olvida uno, producción reporta la versión vieja. Listar y actualizar todos.
- Caché del bundler (ej. `node_modules/.vite`): el build puede salir sin los cambios. Build limpio y verificar hash nuevo o `grep` de un cambio.
- Desplegar backend **y** todos los frontends: si se sube solo uno, los cambios "no aparecen".
- Archivos no compilados (plantillas, PDFs base) que no llegan al publish: verificarlos en la carpeta local de publish y en el servidor después de copiar.

**Servidor y configuración**
- Nginx apuntando a una carpeta vieja (`root` distinto del destino de la copia): el navegador muestra la versión anterior aunque los archivos nuevos estén en el servidor y se limpie la caché. Verificar `root` antes de desplegar.
- `client_max_body_size` de Nginx (1 MB por defecto) por debajo del límite de subida de la app: devuelve 413 antes de llegar al backend.
- Configuración que existe en desarrollo y falta en producción (ej. un tipo MIME permitido): comparar las claves y valores de ambos entornos.
- Reemplazar binarios con `rm -rf <carpeta>/*` borra la configuración de producción si vive en la misma carpeta: excluirla o restaurarla explícitamente.
- Permisos: carpetas de estáticos `755` y archivos `644` legibles por el usuario del proxy; carpetas del usuario del servicio (`www-data`) solo se leen con `sudo`.

**Base de datos**
- El nombre de la base en el servidor puede no coincidir con el que se supone (mayúsculas/minúsculas): tomarlo de la cadena de conexión de producción o de la guía anterior y usarlo igual en `pg_dump`, `psql` y restauración.
- Migraciones que crean extensiones (`unaccent`, `pg_trgm`, `citext`) fallan o quedan sin aplicar si el usuario no tiene privilegios: crear la extensión como `postgres` y verificar con `SELECT * FROM pg_extension`.

**Sistema operativo**
- Un servidor Linux mínimo no trae fuentes tipográficas: las librerías de PDF/imagen fallan con 500 (ej. "No Fonts installed"). Instalar `fonts-liberation fonts-dejavu-core` si el proyecto genera PDF o imágenes con texto.
- Paquetes nativos de NuGet para el SO destino (ej. `SkiaSharp.NativeAssets.Linux`).

**Conexión y ejecución de comandos**
- Puerto SSH no estándar: usar `ssh -p` / `scp -P` en todos los comandos.
- Ejecutar `ssh <servidor>` estando ya dentro del servidor: cada bloque dice si corre en local o en el servidor, con variantes para ambos si hace falta.
- Rutas relativas de `scp` que no coinciden con el directorio actual: indicar siempre desde qué carpeta se ejecuta.

**Diagnóstico**
- Un "error CORS" en el navegador suele ser un 500 del backend o un 413/502 de Nginx (esas respuestas no traen cabeceras CORS). Mirar primero el status real en la pestaña Network y los logs (`journalctl`, `/var/log/nginx/error.log`).
- Si algunos pedidos funcionan y otros no, el problema no es de configuración general: aislar el parámetro o la funcionalidad que difiere.

---

## Paso 3 — Estándares de escritura

- **Dónde corre cada comando:** indicá siempre la máquina (`Local — PowerShell` vs `Servidor — bash`) y el directorio de trabajo antes de cada bloque.
- **Comandos explicados y copiables:** agregá comentarios breves explicando qué hace cada comando y cerrá los pasos importantes con `✅ Resultado esperado:`.
- **Configuraciones completas:** en archivos críticos (`systemd`, Nginx, `.env`), escribí la configuración completa lista para usar, no fragmentos recortados con `...`.
- **Alertas visibles:** usá `> [!WARNING]` o `> [!CAUTION]` antes de pasos destructivos (`rm -rf`, migraciones, reemplazo de archivos) o requisitos fáciles de olvidar (puertos, permisos, placeholders).
- **Sin duplicar teoría innecesaria:** explicá *por qué* solo cuando evita un error real en producción (ej. por qué `ForwardedHeaders`, por qué puerto `587` STARTTLS, por qué persistir claves de Data Protection).

---

## Paso 4 — Validar antes de entregar

Revisá este checklist antes de dar por terminada la guía:

- [ ] ¿Ninguna contraseña, API key, token ni cadena de conexión real quedó escrita en el archivo?
- [ ] ¿Todos los nombres de proyectos, rutas, puertos, variables de entorno y migraciones coinciden exactamente con el repo?
- [ ] ¿Cada bloque aclara si se ejecuta en local o en el servidor y en qué carpeta?
- [ ] ¿Se contemplaron **todas** las apps frontend, archivos persistentes, migraciones, correo/SMTP y claves que usa el proyecto?
- [ ] En Modo B, ¿hay backup previo (BD + artefactos) y plan de rollback ejecutable?
- [ ] ¿Los placeholders no confirmados están listados al principio para que no se pase ninguno por alto?
- [ ] ¿Cada punto de "Lecciones de despliegues anteriores" que aplica al proyecto tiene su paso o verificación en la guía?
- [ ] ¿Los problemas de los troubleshooting previos del repo quedaron prevenidos?
- [ ] En Modo C, ¿cada problema tiene causa raíz y acción preventiva, y se corrigió la guía de esa versión si tenía el error?

Al entregar, indicá la ruta del archivo generado, qué modo se usó y qué placeholders (si quedaron) debe completar el usuario antes de ejecutarla.
