import { BadRequestException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { CampoPropio, conCamposPropios, conCamposUsados, visibles as camposVisibles } from '../campos-propios/en-reportes';
import { veCostos } from '../catalogo/productos.service';
import { Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { diasEntre, hoyEnChile, sumarDias } from '../comun/fechas';
import { tienePermiso } from '../permisos/catalogo';
import { Campo, CATALOGO, Conjunto, Entidad, Medida, repartir, TipoDato } from './catalogo';
import { ClaveConjunto, CONJUNTOS, Definicion, esFecha, Filtro, MAX_DIAS, Operador, Periodo } from './definicion';

/**
 * Motor de los reportes a medida: convierte una definición en una sola consulta. Las claves se buscan en el catálogo y los
 * valores van como parámetros; nada de lo que escribe la persona llega al texto del SQL. Los permisos se revisan aquí, con
 * los de quien ejecuta, para todo lo que se mide, filtra u ordena.
 */

export interface Columna {
  clave: string;
  nombre: string;
  tipo: TipoDato;
  esMedida: boolean;
}

export interface ResultadoReporte {
  columnas: Columna[];
  filas: Record<string, unknown>[];
  /** Del período completo, aunque se muestren menos filas o se filtre por una medida. */
  totales: Record<string, number>;
  periodo: { desde: string; hasta: string };
  anterior?: { desde: string; hasta: string };
  truncado: boolean;
}

type SesionReporte = Pick<Sesion, 'esDueno' | 'permisos' | 'sinCostos'>;

/* ------------------------------------------------------------------ catálogo según permisos */

/** Las claves llegan de fuera: `constructor` y similares no son del catálogo. */
const propio = <T>(xs: Record<string, T> | undefined, clave: string): T | undefined => (xs && Object.hasOwn(xs, clave) ? xs[clave] : undefined);

export const puedeVerConjunto = (s: SesionReporte, clave: ClaveConjunto) => tienePermiso(s, CATALOGO[clave].permiso);
const puedeVerMedida = (s: SesionReporte, m: Medida) => !m.costos || veCostos(s as Sesion);

export function conjuntoDe(s: SesionReporte, clave: ClaveConjunto): Conjunto {
  if (!puedeVerConjunto(s, clave)) throw new ForbiddenException(`Tu rol no puede ver los datos de «${CATALOGO[clave].nombre}»`);
  return CATALOGO[clave];
}

export function medidaDe(s: SesionReporte, c: Conjunto, clave: string): Medida {
  const m = propio(c.medidas, clave);
  if (!m) {
    const visibles = Object.keys(c.medidas).filter((k) => puedeVerMedida(s, c.medidas[k]));
    throw new BadRequestException(`«${c.nombre}» no tiene la medida «${clave}». Tiene: ${visibles.join(', ')}`);
  }
  if (!puedeVerMedida(s, m) && s.sinCostos) throw new ForbiddenException('Este reporte muestra costos: la llave necesita también el permiso stock.leer o compras.leer');
  if (!puedeVerMedida(s, m)) throw new ForbiddenException(`Tu rol no puede ver costos ni márgenes: «${m.nombre}» no está disponible`);
  return m;
}

function dimensionDe(c: Conjunto, clave: string): Campo {
  const d = propio(c.dimensiones, clave);
  if (!d) throw new BadRequestException(`«${c.nombre}» no se puede agrupar por «${clave}». Se agrupa por: ${Object.keys(c.dimensiones).join(', ')}`);
  return d;
}

const COMPARAN: Operador[] = ['mayor', 'mayor_igual', 'menor', 'menor_igual', 'entre'];

export function operadoresDe(c: Pick<Campo, 'tipo' | 'entidad' | 'valores' | 'ordenada' | 'tiempo' | 'condicion'>): Operador[] {
  if (c.condicion || c.tipo === 'booleano') return ['igual'];
  if (c.valores) return ['igual', 'distinto', 'en', ...(c.ordenada ? COMPARAN : [])];
  if (c.tiempo) return [];
  if (c.entidad || c.tipo === 'texto') return ['igual', 'distinto', 'en', 'contiene', 'vacio', 'no_vacio'];
  if (c.tipo === 'fecha') return ['igual', 'distinto', ...COMPARAN, 'vacio', 'no_vacio'];
  return ['igual', 'distinto', ...COMPARAN];
}

/** Lo que esta persona puede medir, agrupar y filtrar. Lo leen el armador de reportes y el asistente. */
export function describirCatalogo(s: SesionReporte, propios: CampoPropio[]) {
  return CONJUNTOS.filter((clave) => puedeVerConjunto(s, clave)).map((clave) => {
    const c = conCamposPropios(clave, CATALOGO[clave], camposVisibles(s, propios));
    const campos = (xs: Record<string, Campo> = {}) =>
      Object.entries(xs).map(([k, x]) => ({
        clave: k, nombre: x.nombre, descripcion: x.descripcion, tipo: x.tipo, operadores: operadoresDe(x), esTiempo: Boolean(x.tiempo), esEntidad: Boolean(x.entidad),
        ...(x.valores ? { valores: x.valores } : {}), ...(x.porDefecto ? { porDefecto: x.porDefecto } : {}),
      }));
    return {
      clave, nombre: c.nombre, descripcion: c.descripcion, foto: Boolean(c.foto),
      medidas: Object.entries(c.medidas).filter(([, m]) => puedeVerMedida(s, m)).map(([k, m]) => ({ clave: k, nombre: m.nombre, descripcion: m.descripcion, tipo: m.tipo, operadores: operadoresDe(m) })),
      dimensiones: campos(c.dimensiones),
      filtros: campos(c.filtros),
    };
  });
}

/* ------------------------------------------------------------------ períodos */

/** La misma fecha n meses antes; si ese mes es más corto, su último día. */
function restarMeses(fecha: string, meses: number): string {
  const [anio, mes, dia] = fecha.split('-').map(Number);
  const ultimo = new Date(Date.UTC(anio, mes - meses, 0)).getUTCDate();
  return new Date(Date.UTC(anio, mes - 1 - meses, Math.min(dia, ultimo))).toISOString().slice(0, 10);
}

export function rangoDe(p: Periodo, hoy: string): { desde: string; hasta: string } {
  const inicioMes = `${hoy.slice(0, 7)}-01`;
  switch (p.tipo) {
    case 'hoy': return { desde: hoy, hasta: hoy };
    case 'ayer': return { desde: sumarDias(hoy, -1), hasta: sumarDias(hoy, -1) };
    case 'esta_semana': return { desde: sumarDias(hoy, -((new Date(`${hoy}T00:00:00Z`).getUTCDay() + 6) % 7)), hasta: hoy };
    case 'este_mes': return { desde: inicioMes, hasta: hoy };
    case 'mes_pasado': return { desde: restarMeses(inicioMes, 1), hasta: sumarDias(inicioMes, -1) };
    case 'este_anio': return { desde: `${hoy.slice(0, 4)}-01-01`, hasta: hoy };
    case 'ultimos_dias': return { desde: sumarDias(hoy, 1 - p.dias!), hasta: hoy };
    case 'rango': return { desde: p.desde!, hasta: p.hasta! };
  }
}

/** El período con que se compara y cuánto se corre para calzar con el actual. Un mes en curso se compara hasta el mismo día, como en el panel. */
export function anteriorDe(d: Pick<Definicion, 'periodo' | 'comparar'>, { desde, hasta }: { desde: string; hasta: string }) {
  const { tipo } = d.periodo;
  const meses = d.comparar === 'anio_anterior' || tipo === 'este_anio' ? 12 : tipo === 'este_mes' || tipo === 'mes_pasado' ? 1 : 0;
  if (meses) {
    return { desde: restarMeses(desde, meses), hasta: tipo === 'mes_pasado' ? sumarDias(restarMeses(sumarDias(hasta, 1), meses), -1) : restarMeses(hasta, meses), corre: `${meses} months` };
  }
  const dias = tipo === 'esta_semana' ? 7 : diasEntre(desde, hasta) + 1;
  return { desde: sumarDias(desde, -dias), hasta: sumarDias(hasta, -dias), corre: `${dias} days` };
}

/* ------------------------------------------------------------------ filtros */

type TipoSql = 'text' | 'text[]' | 'uuid[]' | 'numeric' | 'date' | 'boolean' | 'interval' | 'int';
/** Agrega un valor a los parámetros de la consulta y devuelve su lugar en el SQL. */
type Parametro = (valor: unknown, tipo: TipoSql) => string;

const SIN_TILDES = (columna: string) => `translate(lower(${columna}), 'áéíóúüñ', 'aeiouun')`;
const normalizar = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const comoPatron = (t: string) => `%${normalizar(t).replace(/[\\%_]/g, '\\$&')}%`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMPARADOR: Partial<Record<Operador, string>> = { igual: '=', mayor: '>', mayor_igual: '>=', menor: '<', menor_igual: '<=' };

const nombresBuscables = (de: Entidad, e: string) => [de.nombre(e), ...(de.busca?.(e) ?? [])];

/** Opciones de una entidad para elegir en un filtro, por una parte de su nombre o por su id. */
export function buscarOpciones(q: Q, s: SesionReporte, clave: ClaveConjunto, campo: string, f: { buscar?: string; ids?: string[] }) {
  const c = conjuntoDe(s, clave);
  const x = propio(c.dimensiones, campo);
  if (!x?.entidad) throw new BadRequestException(`«${campo}» no tiene opciones para elegir`);
  const de = x.entidad;
  return q<{ id: string; nombre: string }>(
    `SELECT e.id, ${de.nombre('e')} AS nombre FROM ${de.tabla} e
      WHERE (${nombresBuscables(de, 'e').map((n) => `${SIN_TILDES(n)} LIKE $1`).join(' OR ')}) AND ($2::uuid[] IS NULL OR e.id = ANY($2::uuid[]))${de.visible ? ` AND ${de.visible('e')}` : ''}
      ORDER BY 2 LIMIT 50`,
    [comoPatron(f.buscar ?? ''), f.ids ?? null],
  );
}

/** Lee los valores de un filtro según el operador y el tipo del campo, o explica qué se espera. */
function leerValores<T>(f: Filtro, nombre: string, leer: (v: string | number | boolean) => T | undefined, espera: string): T[] {
  const crudos = f.valor === undefined ? [] : Array.isArray(f.valor) ? f.valor : [f.valor];
  const cuantos = f.operador === 'entre' ? 2 : f.operador === 'en' ? crudos.length : 1;
  const valores = crudos.map((v) => leer(v)).filter((v): v is T => v !== undefined);
  if (!crudos.length || crudos.length !== cuantos || valores.length !== crudos.length) {
    const forma = f.operador === 'entre' ? `dos valores (desde y hasta), cada uno ${espera}` : f.operador === 'en' ? `una lista, y en ella ${espera}` : espera;
    throw new BadRequestException(`El filtro de «${nombre}» necesita ${forma}`);
  }
  return valores;
}

/** Comparación de números y fechas. Lo vacío solo calza con "distinto". */
function comparar(par: Parametro, sql: string, tipo: 'numeric' | 'text', operador: Operador, valores: (number | string)[]): string {
  if (operador === 'entre') {
    const [a, b] = valores[0] <= valores[1] ? valores : [valores[1], valores[0]];
    return `${sql} BETWEEN ${par(a, tipo)} AND ${par(b, tipo)}`;
  }
  return operador === 'distinto' ? `${sql} IS DISTINCT FROM ${par(valores[0], tipo)}` : `${sql} ${COMPARADOR[operador]} ${par(valores[0], tipo)}`;
}

const numero = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && /^-?\d{1,15}(\.\d{1,6})?$/.test(v) ? Number(v) : undefined);
const texto = (v: unknown) => (typeof v !== 'boolean' && String(v).trim() ? String(v).trim() : undefined);

/** Ids de lo que se nombró, por id o por nombre. Falla si algo no existe: un reporte vacío haría creer que no hubo datos. */
async function idsDe(q: Q, x: Campo, valores: string[]): Promise<string[]> {
  const de = x.entidad!;
  const nombres = `ARRAY[${nombresBuscables(de, 'e').map(SIN_TILDES).join(', ')}]`;
  const filas = await q<{ id: string; nombres: (string | null)[] }>(
    `SELECT e.id, ${nombres} AS nombres FROM ${de.tabla} e WHERE (e.id = ANY($1::uuid[]) OR ${nombres} && $2::text[])${de.visible ? ` AND ${de.visible('e')}` : ''}`,
    [valores.filter((v) => UUID.test(v)), valores.map(normalizar)],
  );
  const falta = valores.find((v) => !filas.some((f) => f.id === v.toLowerCase() || f.nombres.includes(normalizar(v))));
  if (falta) throw new BadRequestException(UUID.test(falta) ? `El filtro de «${x.nombre}» usa algo que ya no existe` : `No existe «${falta}» en «${x.nombre}». Para buscar por una parte del nombre usa «contiene»`);
  return filas.map((f) => f.id);
}

async function condicionDe(q: Q, par: Parametro, x: Campo, f: Filtro): Promise<string> {
  const permitidos = operadoresDe(x);
  if (!permitidos.length) throw new BadRequestException(`«${x.nombre}» no se usa como filtro: elige las fechas en el período`);
  if (!permitidos.includes(f.operador)) throw new BadRequestException(`El filtro de «${x.nombre}» no admite «${f.operador}». Admite: ${permitidos.join(', ')}`);
  if (f.operador === 'vacio' || f.operador === 'no_vacio') return `(${x.sql}) IS ${f.operador === 'vacio' ? '' : 'NOT '}NULL`;

  if (x.tipo === 'booleano') {
    const [v] = leerValores(f, x.nombre, (y) => (typeof y === 'boolean' ? y : undefined), 'verdadero o falso (true o false)');
    return `${x.sql} = ${par(v, 'boolean')}`;
  }
  if (x.valores) {
    const codigos = Object.keys(x.valores);
    const v = leerValores(
      f, x.nombre, (y) => codigos.find((k) => k === String(y) || normalizar(x.valores![k]) === normalizar(String(y))), `una de estas opciones: ${Object.entries(x.valores).map(([k, n]) => (k === n ? k : `${k} (${n})`)).join(', ')}`,
    );
    if (x.condicion) return x.condicion(par(v[0], 'text'));
    const [i, j] = v.map((k) => codigos.indexOf(k));
    const cumple: Partial<Record<Operador, (n: number) => boolean>> = {
      mayor: (n) => n > i, mayor_igual: (n) => n >= i, menor: (n) => n < i, menor_igual: (n) => n <= i, entre: (n) => n >= Math.min(i, j) && n <= Math.max(i, j),
    };
    if (f.operador === 'distinto') return `(${x.sql}) IS DISTINCT FROM ${par(v[0], 'text')}`;
    return `(${x.sql}) = ANY(${par(cumple[f.operador] ? codigos.filter((_, n) => cumple[f.operador]!(n)) : v, 'text[]')})`;
  }
  if (x.tipo === 'fecha') return comparar(par, x.sql, 'text', f.operador, leerValores(f, x.nombre, (y) => (typeof y === 'string' && esFecha(y) ? y : undefined), 'una fecha AAAA-MM-DD'));
  if (x.tipo === 'numero') return comparar(par, x.sql, 'numeric', f.operador, leerValores(f, x.nombre, numero, 'un número'));

  const v = leerValores(f, x.nombre, texto, 'un texto');
  if (x.entidad) {
    const { tabla, arbol, visible } = x.entidad;
    const base = f.operador === 'contiene'
      ? `SELECT e.id FROM ${tabla} e WHERE ${SIN_TILDES(x.entidad.nombre('e'))} LIKE ${par(comoPatron(v[0]), 'text')}${visible ? ` AND ${visible('e')}` : ''}`
      : `SELECT unnest(${par(await idsDe(q, x, v), 'uuid[]')}) AS id`;
    const ids = arbol ? `WITH RECURSIVE rama AS (${base} UNION SELECT hijo.id FROM ${tabla} hijo JOIN rama ON hijo.padre_id = rama.id) SELECT id FROM rama` : base;
    return `(${x.sql}) IN (${ids})${f.operador === 'distinto' ? ' IS NOT TRUE' : ''}`;
  }
  const limpio = SIN_TILDES(x.sql);
  if (f.operador === 'contiene') return `${limpio} LIKE ${par(comoPatron(v[0]), 'text')}`;
  return `${limpio} = ANY(${par(v.map(normalizar), 'text[]')})${f.operador === 'distinto' ? ' IS NOT TRUE' : ''}`;
}

/* ------------------------------------------------------------------ ejecución */

/**
 * Revisa la definición contra el catálogo y los permisos de `s`, y arma su consulta sin correrla. Falla con un mensaje que
 * sirve para corregirla: la usan también el guardado y el asistente.
 */
export async function prepararReporte(q: Q, s: SesionReporte, d: Definicion, opciones: { limite?: number } = {}) {
  const c = await conCamposUsados(q, s, d.conjunto, conjuntoDe(s, d.conjunto), [...d.dimensiones, ...d.filtros.map((f) => f.campo)]);
  const hoy = hoyEnChile();
  const limite = opciones.limite ?? d.limite;
  if (c.foto && d.comparar) throw new BadRequestException(`«${c.nombre}» muestra cómo está hoy: no se puede comparar con otro período`);
  const periodo = c.foto ? { desde: hoy, hasta: hoy } : rangoDe(d.periodo, hoy);
  if (diasEntre(periodo.desde, periodo.hasta) >= MAX_DIAS) throw new BadRequestException('El período puede tener hasta 5 años: acórtalo');
  const anterior = d.comparar ? anteriorDe(d, periodo) : null;

  const valores: unknown[] = [];
  const par: Parametro = (valor, tipo) => `$${valores.push(valor)}::${tipo}`;

  const dims = d.dimensiones.map((clave) => ({ clave, ...dimensionDe(c, clave) }));
  /** Medidas que se calculan: las pedidas y las que hacen falta para filtrar, ordenar o calcular otras. */
  const medidas: { clave: string; m: Medida }[] = [];
  const usar = (clave: string): number => {
    const i = medidas.findIndex((x) => x.clave === clave);
    if (i >= 0) return i;
    const m = medidaDe(s, c, clave);
    m.de?.forEach(usar);
    return medidas.push({ clave, m }) - 1;
  };
  const pedidas = d.medidas.map(usar);

  const condiciones: string[] = [];
  /** Se aplican a las filas ya sumadas; el total sigue siendo el del período. */
  const condicionesFila: string[] = dims.flatMap((x, i) => (x.tiempo ? [`g.d${i} IS NOT NULL`] : []));
  const implicitos = Object.entries(c.filtros ?? {}).filter(([k, x]) => x.porDefecto && !d.filtros.some((f) => f.campo === k));
  for (const f of [...d.filtros, ...implicitos.map(([campo, x]): Filtro => ({ campo, operador: 'igual', valor: x.porDefecto }))]) {
    const campo = propio(c.dimensiones, f.campo) ?? propio(c.filtros, f.campo);
    if (campo) {
      condiciones.push(await condicionDe(q, par, campo, f));
      continue;
    }
    if (!propio(c.medidas, f.campo)) {
      throw new BadRequestException(`«${c.nombre}» no se puede filtrar por «${f.campo}». Se filtra por: ${[...Object.keys(c.dimensiones).filter((k) => !c.dimensiones[k].tiempo), ...Object.keys(c.filtros ?? {})].join(', ')} o una medida`);
    }
    const i = usar(f.campo);
    const { m } = medidas[i];
    if (!dims.length) throw new BadRequestException(`Para filtrar por «${m.nombre}» agrupa por algo: el filtro elige qué filas mostrar`);
    if (!operadoresDe(m).includes(f.operador)) throw new BadRequestException(`El filtro de «${m.nombre}» no admite «${f.operador}». Admite: ${operadoresDe(m).join(', ')}`);
    condicionesFila.push(comparar(par, `g.m${i}`, 'numeric', f.operador, leerValores(f, m.nombre, numero, 'un número')));
  }

  const alfabetico = (i: number) =>
    dims[i].entidad ? SIN_TILDES(dims[i].entidad!.nombre(`e${i}`)) : dims[i].valores ? `array_position(${par(Object.keys(dims[i].valores!), 'text[]')}, g.d${i})` : `g.d${i}`;
  const campoOrden = d.orden?.campo;
  const enDims = campoOrden ? dims.findIndex((x) => x.clave === campoOrden) : dims[0]?.tiempo || dims[0]?.ordenada ? 0 : -1;
  if (campoOrden && enDims < 0 && propio(c.dimensiones, campoOrden)) throw new BadRequestException(`Para ordenar por «${c.dimensiones[campoOrden].nombre}» agrupa también por eso`);
  const orden =
    enDims >= 0
      ? [`${alfabetico(enDims)} ${d.orden?.direccion === 'desc' ? 'DESC' : 'ASC'}`, `g.m${pedidas[0]} DESC`]
      : [`g.m${campoOrden ? usar(campoOrden) : pedidas[0]} ${d.orden?.direccion === 'asc' ? 'ASC' : 'DESC'}`];
  dims.forEach((_, i) => i !== enDims && orden.push(`${alfabetico(i)} ASC`, `g.d${i} ASC`));

  /* La consulta, por etapas: hechos -> filas agrupadas y total -> costo repartido -> medidas calculadas -> nombres y orden. */
  const lados = anterior ? (['m', 'a'] as const) : (['m'] as const);
  const deLado = (lado: 'm' | 'a') => (lado === 'm' ? 0 : 1);
  const cadaUna = (fn: (x: { m: Medida }, i: number, lado: 'm' | 'a') => string | null) => medidas.flatMap((x, i) => lados.map((l) => fn(x, i, l)).filter((t): t is string => t !== null));
  const claves = dims.map((_, i) => `d${i}`);
  const contables = medidas.flatMap(({ m }, i) => (m.contable ? lados.map((l) => ({ i, l })) : []));
  const etapas: string[] = [];
  if (!c.foto) {
    const filas = [`(0, ${par(periodo.desde, 'date')}, ${par(periodo.hasta, 'date')}, interval '0')`];
    if (anterior) filas.push(`(1, ${par(anterior.desde, 'date')}, ${par(anterior.hasta, 'date')}, ${par(anterior.corre, 'interval')})`);
    etapas.push(`periodos AS (
    SELECT x.*, x.dia_desde::timestamp AT TIME ZONE 'America/Santiago' AS desde, (x.dia_hasta + 1)::timestamp AT TIME ZONE 'America/Santiago' AS hasta
      FROM (VALUES ${filas.join(', ')}) x(p, dia_desde, dia_hasta, corre))`);
  }
  // Un parámetro sin usar es un error en Postgres: `hoy` se agrega solo si el conjunto lo pide.
  etapas.push(c.sql({ get hoy() { return par(hoy, 'date'); }, costos: medidas.some(({ m }) => m.costos) }));
  etapas.push(`base AS (SELECT h.*${dims.map((x, i) => `, ${x.sql} AS d${i}`).join('')} FROM hechos h${c.dimensiones.producto ? ' LEFT JOIN productos pr ON pr.id = h.producto_id' : ''}
    ${condiciones.length ? `WHERE ${condiciones.map((x) => `(${x})`).join(' AND ')}` : ''})`);
  etapas.push(`agrupado AS (
    SELECT ${[dims.length ? 'grouping(h.d0) = 1 AS es_total' : 'true AS es_total', ...claves.map((k) => `h.${k}`), ...cadaUna(({ m }, i, l) => (m.sql ? `${m.sql(`h.p = ${deLado(l)}`)} AS ${m.contable ? 'exacto_' : ''}${l}${i}` : null))].join(', ')}
      FROM base h GROUP BY ${dims.length ? `GROUPING SETS ((${claves.map((k) => `h.${k}`).join(', ')}), ())` : '()'})`);
  let desde = 'agrupado';
  if (contables.length) {
    // Cada asiento redondea su costo por categoría y omite los que no suman a favor (los de una devolución, en contra).
    etapas.push(`contable AS (
    SELECT x.p, sum(CASE WHEN x.signo < 0 THEN LEAST(x.costo, 0) ELSE GREATEST(x.costo, 0) END) AS total
      FROM (SELECT h.p, h.signo, h.grupo, round(sum(h.costo)) AS costo FROM base h WHERE h.costo IS NOT NULL GROUP BY h.p, h.signo, h.grupo) x GROUP BY x.p)`);
    etapas.push(`por_repartir AS (SELECT g.*, ${lados.map((l) => `COALESCE((SELECT total FROM contable WHERE p = ${deLado(l)}), 0) AS total_${l}`).join(', ')} FROM agrupado g)`);
    etapas.push(`repartido AS (${repartir('por_repartir', 'es_total', claves.join(', ') || 'es_total', Object.fromEntries(contables.map(({ i, l }) => [`${l}${i}`, [`total_${l}`, `exacto_${l}${i}`]])))})`);
    desde = 'repartido';
  }
  const formulas = cadaUna(({ m }, i, l) => (m.formula ? `${m.formula(...m.de!.map((k) => `g.${l}${usar(k)}`))} AS ${l}${i}` : null));
  etapas.push(`calculado AS (SELECT ${['g.*', ...formulas].join(', ')} FROM ${desde} g)`);
  const entidades = dims.flatMap((x, i) => (x.entidad ? [{ i, de: x.entidad }] : []));
  const sql = `WITH ${etapas.join(',\n  ')}
  SELECT ${['g.*', ...entidades.map(({ i, de }) => `${de.nombre(`e${i}`)} AS n${i}`)].join(', ')}
    FROM calculado g ${entidades.map(({ i, de }) => `LEFT JOIN ${de.tabla} e${i} ON e${i}.id = g.d${i}`).join(' ')}
   ${condicionesFila.length ? `WHERE g.es_total OR (${condicionesFila.join(' AND ')})` : ''}
   ORDER BY g.es_total DESC, ${orden.map((x) => `${x} NULLS LAST`).join(', ')} LIMIT ${par(limite + 2, 'int')}`;

  const lados2 = lados.map((l) => ({ l, sufijo: l === 'm' ? '' : '_anterior' }));
  const cifras = (r: Record<string, unknown>) =>
    Object.fromEntries(pedidas.flatMap((i) => lados2.map(({ l, sufijo }) => [`${medidas[i].clave}${sufijo}`, r[`${l}${i}`] === null ? null : Number(r[`${l}${i}`])])));
  const mostrar = (x: Campo, valor: unknown): unknown => {
    if (valor === null || valor === undefined) return x.vacio ?? 'Sin dato';
    if (x.tipo === 'booleano') return valor ? 'Sí' : 'No';
    return x.valores ? (propio(x.valores, String(valor)) ?? valor) : valor;
  };
  const leer = ([total, ...detalle]: Record<string, unknown>[]): ResultadoReporte => ({
    columnas: [
      ...dims.map((x) => ({ clave: x.clave, nombre: x.nombre, tipo: x.tipo, esMedida: false })),
      ...pedidas.flatMap((i) =>
        lados2.map(({ sufijo }) => ({
          clave: `${medidas[i].clave}${sufijo}`, nombre: `${medidas[i].m.nombre}${sufijo && (d.comparar === 'anio_anterior' ? ' (año anterior)' : ' (período anterior)')}`, tipo: medidas[i].m.tipo, esMedida: true,
        })),
      ),
    ],
    filas: (dims.length ? detalle.slice(0, limite) : [total]).map((r) => ({
      ...Object.fromEntries(dims.flatMap((x, i) => [[x.clave, mostrar(x, r[x.entidad ? `n${i}` : `d${i}`])], ...(x.entidad ? [[`${x.clave}_id`, r[`d${i}`] ?? null]] : [])])),
      ...cifras(r),
    })),
    totales: cifras(total) as Record<string, number>,
    periodo,
    ...(anterior ? { anterior: { desde: anterior.desde, hasta: anterior.hasta } } : {}),
    truncado: dims.length > 0 && detalle.length > limite,
  });
  return { sql, valores, leer };
}

/** El margen por producto de un año con 60.000 ventas demora entre 7 y 14 segundos en PostgreSQL. */
const MAX_SEGUNDOS = 30;
/** Cada reporte ocupa una conexión (son 10 por defecto): los largos no deben dejar sin ninguna a las cajas. */
const MAX_A_LA_VEZ = 4;
let enCurso = 0;

/**
 * Ejecuta un reporte con los permisos de `s`. Deja la transacción de solo lectura y con un tiempo límite por sentencia: quien
 * lo llame no debe escribir después en ella. `limite` reemplaza al de la definición (exportar lleva más filas).
 */
export async function ejecutarReporte(q: Q, s: SesionReporte, d: Definicion, opciones: { limite?: number } = {}): Promise<ResultadoReporte> {
  if (enCurso >= MAX_A_LA_VEZ) throw new ServiceUnavailableException('Hay varios reportes calculándose en este momento. Intenta de nuevo en unos segundos');
  enCurso++;
  try {
    await q(`SET LOCAL transaction_read_only = on`);
    await q(`SET LOCAL statement_timeout = ${MAX_SEGUNDOS * 1000}`);
    const { sql, valores, leer } = await prepararReporte(q, s, d, opciones);
    return leer(await q<Record<string, unknown>>(sql, valores));
  } catch (e) {
    if ((e as { code?: string })?.code === '57014') {
      throw new BadRequestException(`El reporte demoró más de ${MAX_SEGUNDOS} segundos. Acorta el período, agrega un filtro o agrupa por menos cosas`);
    }
    throw e;
  } finally {
    enCurso--;
  }
}
