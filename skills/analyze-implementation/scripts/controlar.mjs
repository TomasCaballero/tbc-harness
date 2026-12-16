// Control mecánico de PRD, plan, DER y tareas. Solo lee y escribe en pantalla.
// Uso: node controlar.mjs [--prd X] [--plan X] [--der X] [--tareas X] [--ignore X] [--strict]
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

const args = {};
let strict = false;
for (let i = 2; i < process.argv.length; i++) {
  const token = process.argv[i];
  if (token === '--strict') {
    strict = true;
  } else if (token.startsWith('--') && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) {
    args[token.slice(2)] = process.argv[++i];
  }
}

const DOCS = 'docs';
const normal = (ruta) => ruta.replaceAll('\\', '/');
function porVersion(a, b) {
  const x = (a.match(/\d+/g) ?? []).map(Number), y = (b.match(/\d+/g) ?? []).map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return a.localeCompare(b);
}
function ultimo(re) {
  const f = existsSync(DOCS) ? readdirSync(DOCS).filter((n) => re.test(n)).sort(porVersion).pop() : undefined;
  return f && normal(join(DOCS, f));
}
function leer(ruta) {
  if (!ruta || !existsSync(ruta)) return null;
  const texto = readFileSync(ruta, 'utf8').replaceAll('\r\n', '\n');
  return { ruta, texto, lineas: texto.split('\n') };
}

const plan = leer(args.plan ?? ultimo(/^plan_implementacion_v.*\.md$/));
// Sin --prd ni --der se usan los que enlaza el encabezado del plan.
function enlazado(re) {
  const m = plan?.texto.match(re)?.[1];
  return m && normal(join(dirname(plan.ruta), m));
}
const prd = leer(args.prd ?? enlazado(/\]\(([^)]*PRD[^)]*\.md)\)/) ?? ultimo(/^PRD.*\.md$/i));
const der = leer(args.der ?? enlazado(/\]\(((?:[^)]*\/)?der[^)/]*\.md)\)/));
const tareas = leer(args.tareas ?? ultimo(/^tareas_v.*\.md$/));
if (!prd || !plan) { console.error('Falta el PRD o el plan. Usar --prd y --plan.'); process.exit(2); }
if ((args.der && !der) || (args.tareas && !tareas)) { console.error('No existe el archivo de --der o --tareas.'); process.exit(2); }

const candidatos = [];
const avisar = (doc, linea, msg) => candidatos.push(`${doc.ruta}:${linea}  ${msg}`);
const clave = (t, n) => `${t}-${String(Number(n)).padStart(2, '0')}`;
const lineaDe = (doc, re) => Math.max(doc.lineas.findIndex((l) => re.test(l)), 0) + 1;

// IDs con rangos y listas cortas: "RF-54 a RF-58", "AC-49 a 53", "RNF-11, 16".
function ids(texto) {
  const out = new Set();
  for (const m of texto.matchAll(/\b(RF|RNF|AC)-(\d+)((?:(?:\s*,\s*|\s+a\s+|\s+y\s+)(?:\1-)?\d{2,3}\b)*)/g)) {
    let previo = Number(m[2]);
    out.add(clave(m[1], previo));
    for (const p of m[3].matchAll(/(,|\ba\b|\by\b)\s*(?:[A-Z]+-)?(\d+)/g)) {
      const n = Number(p[2]);
      for (let k = p[1] === 'a' ? previo : n; k <= n; k++) out.add(clave(m[1], k));
      previo = n;
    }
  }
  return out;
}

// ---------- PRD ----------
const vigentes = new Map();
prd.lineas.forEach((l, i) => {
  const m = l.match(/^- \*\*(RF|RNF|AC)-(\d+)\b/);
  if (!m) return;
  const k = clave(m[1], m[2]);
  if (vigentes.has(k)) avisar(prd, i + 1, `${k} definido dos veces`);
  vigentes.set(k, i + 1);
});
const conAC = new Set();
for (const [k, n] of vigentes) {
  if (!k.startsWith('AC')) continue;
  for (const r of ids(prd.lineas[n - 1].match(/\(([^)]*)\)/)?.[1] ?? '')) {
    conAC.add(r);
    if (!vigentes.has(r)) avisar(prd, n, `${k} cita ${r}, que no está vigente`);
  }
}
for (const [k, n] of vigentes) if (k.startsWith('RF') && !conAC.has(k)) avisar(prd, n, `${k} no tiene ningún AC`);

// ---------- Plan: a qué fase y paso pertenece cada línea ----------
const seccion = [];
let act = { h2: '', fase: null, paso: null, h3: '' }, enCodigo = false, cercos = 0;
for (const l of plan.lineas) {
  if (/^\s*```/.test(l)) { enCodigo = !enCodigo; cercos++; }
  if (!enCodigo && l.startsWith('## ')) {
    const f = l.match(/^## Fase (\d+)/);
    act = { h2: l.slice(3), fase: f ? Number(f[1]) : null, paso: null, h3: '' };
  } else if (!enCodigo && l.startsWith('### ')) {
    const p = l.match(/^### (\d+)\.(\d+)\b/);
    act = { ...act, h3: l.slice(4), paso: p ? [Number(p[1]), Number(p[2])] : null };
  }
  seccion.push(act);
}
if (cercos % 2) avisar(plan, 1, 'bloque de código sin cerrar');
const filtrar = (cond) => plan.lineas.filter((l, i) => cond(seccion[i], l)).join('\n');
const textoFases = filtrar((s) => s.fase !== null);

const cobertura = ids(filtrar((s) => s.h3.startsWith('Cobertura PRD')));
const marcados = ids(filtrar((s, l) => s.fase !== null && l.includes('←')));
const matriz = new Set();
plan.lineas.forEach((l, i) => {
  if (!seccion[i].h2.startsWith('Matriz') || !l.startsWith('|')) return;
  for (const k of ids(l.split('|')[1])) matriz.add(k);
  for (const m of l.matchAll(/`([A-Z][A-Za-z0-9_]+)`/g))
    if (!textoFases.includes('`' + m[1] + '`')) avisar(plan, i + 1, `test ${m[1]} está en la matriz y no en las fases`);
});
for (const [k, n] of vigentes) {
  if (!cobertura.has(k)) avisar(prd, n, `${k} no aparece en ninguna "Cobertura PRD" del plan`);
  if (!k.startsWith('RF') && !matriz.has(k)) avisar(prd, n, `${k} no está en la matriz del plan`);
  if (k.startsWith('AC') && !marcados.has(k)) avisar(prd, n, `${k} no tiene un test marcado con ← en las fases`);
}
plan.lineas.forEach((l, i) => {
  for (const m of l.matchAll(/\b(RF|RNF|AC)-(\d+)/g))
    if (!vigentes.has(clave(m[1], m[2]))) avisar(plan, i + 1, `${m[0]} no está vigente en el PRD`);
});

// ---------- Fases y pasos ----------
const fases = [...new Set(seccion.map((s) => s.fase).filter((f) => f !== null))];
const pasos = new Set();
fases.forEach((f, i) => {
  const ini = lineaDe(plan, new RegExp(`^## Fase ${f}\\b`));
  const txt = filtrar((s) => s.fase === f);
  if (i && f !== fases[i - 1] + 1) avisar(plan, ini, `salto de numeración antes de la Fase ${f}`);
  for (const req of ['### Objetivo', '### Cobertura PRD', 'Verificación:']) if (!txt.includes(req)) avisar(plan, ini, `Fase ${f} sin "${req}"`);
  let esperado = 0;
  for (const m of txt.matchAll(/^### (\d+)\.(\d+)\b/gm)) {
    const p = `${m[1]}.${m[2]}`;
    esperado++;
    if (pasos.has(p) || Number(m[1]) !== f || Number(m[2]) !== esperado) avisar(plan, ini, `paso ${p} repetido o fuera de secuencia en la Fase ${f}`);
    pasos.add(p);
  }
});

// ---------- Decisiones y puntos abiertos ----------
const defs = new Map();
plan.lineas.forEach((l, i) => {
  const m = l.match(/^\| ([DP]-\d+) \|/);
  if (!m) return;
  if (defs.has(m[1])) avisar(plan, i + 1, `${m[1]} definido dos veces`);
  defs.set(m[1], { linea: i + 1, confirmar: l.match(/Confirmar antes de (\d+\.\d+)/)?.[1] ?? null });
});
const antes = (a, b) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
const num = (c) => c.split('.').map(Number);
for (const [k, d] of defs) if (d.confirmar && !pasos.has(d.confirmar)) avisar(plan, d.linea, `${k} se confirma antes de ${d.confirmar}, que no existe`);
plan.lineas.forEach((l, i) => {
  for (const [c] of l.matchAll(/\b[DP]-\d{2}\b/g)) {
    const d = defs.get(c), s = seccion[i].paso;
    if (!d) avisar(plan, i + 1, `${c} citado y no definido`);
    else if (d.confirmar && s && antes(s, num(d.confirmar))) avisar(plan, i + 1, `${c} se usa en ${s.join('.')} y se confirma antes de ${d.confirmar}`);
  }
});

// ---------- Endpoints y permisos ----------
const rutas = new Map();
const lineaCatalogo = lineaDe(plan, /^\*\*Catálogo de permisos/);
const permisos = new Set((plan.lineas[lineaCatalogo - 1].replace(/\([^)]*\)/g, '').match(/`[a-z_]+\.[a-z_]+`/g) ?? []).map((p) => p.slice(1, -1)));
const usados = new Set();
plan.lineas.forEach((l, i) => {
  const m = seccion[i].fase !== null && l.match(/^(GET|POST|PUT|PATCH|DELETE) (\/[^\s?]*)/);
  if (m) {
    const k = `${m[1]} ${m[2].replace(/\{[^}]+\}/g, '{}')}`;
    if (!rutas.has(k)) rutas.set(k, i + 1);
    else if (!l.includes('(MOD')) avisar(plan, i + 1, `endpoint ${k} repetido (línea ${rutas.get(k)}) sin marcar (MOD)`);
  }
  for (const p of l.match(/perm: .*/)?.[0].matchAll(/\b[a-z]+\.[a-z_]+\b/g) ?? []) {
    usados.add(p[0]);
    if (permisos.size && !permisos.has(p[0])) avisar(plan, i + 1, `permiso ${p[0]} no está en el catálogo`);
  }
});
for (const p of permisos) if (!usados.has(p) && !textoFases.includes('`' + p + '`')) avisar(plan, lineaCatalogo, `permiso ${p} no lo usa ninguna fase`);

// ---------- DER ----------
if (der) {
  const diagrama = new Map();
  let tabla = null;
  for (const l of der.lineas) {
    const a = l.match(/^\s+([a-z_]+) \{\s*$/);
    if (a) diagrama.set((tabla = a[1]), new Set());
    else if (/^\s+\}\s*$/.test(l)) tabla = null;
    else if (tabla) { const c = l.match(/^\s+\S+ ([a-z_]+)/); if (c) diagrama.get(tabla).add(c[1]); }
  }
  if (diagrama.size) {
    der.lineas.forEach((l, i) => {
      if (l.startsWith('### ')) for (const m of l.matchAll(/`([a-z_]+)`/g)) if (!diagrama.has(m[1])) avisar(der, i + 1, `tabla ${m[1]} no está en el diagrama`);
    });
    plan.lineas.forEach((l, i) => {
      for (const m of l.matchAll(/`([a-z_]+)\.([a-z_]+)`/g))
        if (diagrama.has(m[1]) && !diagrama.get(m[1]).has(m[2]) && !permisos.has(`${m[1]}.${m[2]}`)) avisar(plan, i + 1, `columna ${m[1]}.${m[2]} no está en el DER`);
    });
  }
}

// ---------- Tareas ----------
let resumenTareas = null;
if (tareas) {
  const ts = [];
  let abierta = null;
  tareas.lineas.forEach((l, i) => {
    const m = l.match(/^- \[([ x/])\] \*\*(\d+\.\d+)\b/);
    if (m) ts.push((abierta = { id: m[2], linea: i + 1, txt: l, hecha: m[1] === 'x' }));
    else if (/^(#|---|> )/.test(l)) abierta = null;
    else if (abierta) abierta.txt += '\n' + l;
  });
  const orden = new Map();
  ts.forEach((t, i) => { if (orden.has(t.id)) avisar(tareas, t.linea, `tarea ${t.id} repetida`); else orden.set(t.id, i); });
  ts.forEach((t, i) => {
    for (const campo of ['Ref', 'Verificación']) if (!t.txt.includes(`**${campo}:**`)) avisar(tareas, t.linea, `tarea ${t.id} sin ${campo}:`);
    for (const [d] of (t.txt.match(/\*\*Depende de:\*\*(.*)/)?.[1] ?? '').matchAll(/\b\d+\.\d+\b/g))
      if (!orden.has(d)) avisar(tareas, t.linea, `tarea ${t.id} depende de ${d}, que no existe`);
      else if (orden.get(d) >= i) avisar(tareas, t.linea, `tarea ${t.id} depende de ${d}, que no va antes`);
    for (const [c] of t.txt.matchAll(/\b[DP]-\d{2}\b/g)) if (!defs.has(c)) avisar(tareas, t.linea, `tarea ${t.id} cita ${c}, que el plan no define`);
  });
  const enTareas = ids(ts.map((t) => t.txt).join('\n'));
  for (const [k, n] of vigentes) if (!enTareas.has(k)) avisar(prd, n, `${k} no lo cita ninguna tarea`);
  resumenTareas = `${ts.length} (${ts.filter((t) => t.hecha).length} hechas)`;
}

// ---------- Marcas pendientes ----------
for (const doc of [prd, plan, tareas]) doc?.lineas.forEach((l, i) => {
  const m = l.match(/\bTODO:|\bTBD\b|\bTKTK\b|\?\?\?|\[a (?:validar|confirmar|definir)[^\]]*\]/);
  if (m) avisar(doc, i + 1, `marca pendiente: ${m[0]}`);
});

// ---------- Allowlist de falsos positivos ----------
function loadIgnoreRules(customPath) {
  const path = customPath ?? '.tbc-harness/controlar-ignore.json';
  if (!existsSync(path)) return [];
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.ignore) ? raw.ignore : [];
    return list
      .map((entry) => {
        if (typeof entry === 'string') return (line) => line.includes(entry);
        if (entry && typeof entry === 'object') {
          if (typeof entry.regex === 'string') {
            const re = new RegExp(entry.regex);
            return (line) => re.test(line);
          }
          const needle = entry.contains ?? entry.match;
          if (typeof needle === 'string') return (line) => line.includes(needle);
        }
        return null;
      })
      .filter(Boolean);
  } catch {
    console.error(`Aviso: no se pudo parsear '${path}'; se ignora la allowlist.`);
    return [];
  }
}

const ignoreRules = loadIgnoreRules(args.ignore);
const ignorados = [];
const activos = [];
for (const c of candidatos) {
  if (ignoreRules.some((fn) => fn(c))) ignorados.push(c);
  else activos.push(c);
}

// ---------- Salida ----------
console.log(`PRD: ${prd.ruta}\nPlan: ${plan.ruta}\nDER: ${der?.ruta ?? '—'}\nTareas: ${tareas?.ruta ?? '—'}${resumenTareas ? ' · ' + resumenTareas : ''}\n`);
for (const t of ['RF', 'RNF', 'AC']) {
  const v = [...vigentes.keys()].filter((k) => k.startsWith(t + '-'));
  console.log(`${t}: ${v.length} vigentes · ${v.filter((k) => cobertura.has(k)).length} en fases${t === 'RF' ? '' : ` · ${v.filter((k) => matriz.has(k)).length} en matriz`}`);
}
console.log(`Fases: ${fases.length} · Pasos: ${pasos.size} · Endpoints: ${rutas.size} · D-xx y P-xx: ${defs.size}`);
const sinConfirmar = [...defs].filter(([, d]) => d.confirmar).sort(([, a], [, b]) => (antes(num(a.confirmar), num(b.confirmar)) ? -1 : 1));
console.log(`\nSin confirmar (${sinConfirmar.length}): ${sinConfirmar.map(([k, d]) => `${k} antes de ${d.confirmar}`).join(' · ') || 'ninguno'}`);
if (ignorados.length > 0) console.log(`Ignorados por allowlist: ${ignorados.length}`);
console.log(`\nCandidatos (${activos.length}):`);
activos.forEach((c, i) => console.log(`[M-${String(i + 1).padStart(2, '0')}] ${c}`));

if (strict && activos.length > 0) {
  process.exit(1);
}
