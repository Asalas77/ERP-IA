import { Moneda, normalizarRut } from '@erpia/dominio';
import { Q } from '../comun/db.service';
import { fechaIso } from '../comun/fechas';
import type { Libro } from './motor';
import type { TipoAuxiliar, TipoCuenta } from './plan';

/** Respuestas de la API de contabilidad (contrato con la web). */
export interface CuentaCorta {
  id: string;
  codigo: string;
  nombre: string;
}
export interface Cuenta extends CuentaCorta {
  tipo: TipoCuenta;
  padreId: string | null;
  nivel: number;
  imputable: boolean;
  exigeAuxiliar: TipoAuxiliar | null;
  exigeCentroCosto: boolean;
  activa: boolean;
  conMovimientos: boolean;
}
export interface AsientoResumen {
  id: string;
  anio: number;
  numero: number;
  fecha: string;
  tipo: string;
  origen: string | null;
  origenId: string | null;
  glosa: string;
  total: number;
  reversaDe: string | null;
  reversadoPor: string | null;
  vigente: boolean;
}
export interface LineaAsiento {
  linea: number;
  cuenta: CuentaCorta;
  debe: number;
  haber: number;
  libro: Libro;
  centroCosto: { id: string; codigo: string; nombre: string } | null;
  dimensiones: { dimension: string; valor: string }[];
  auxiliar: { tipo: string; id: string; nombre: string; rut: string | null } | null;
  glosa: string | null;
}
export interface Asiento extends AsientoResumen {
  creadoPor: string;
  creadoEn: string;
  lineas: LineaAsiento[];
  enlace: { ruta: string; texto: string } | null;
}

/** Columnas de cuentas para aCuenta, con la marca de si tiene movimientos. */
export const CUENTA_SQL = `c.id, c.codigo, c.nombre, c.tipo, c.padre_id, c.nivel, c.imputable, c.exige_auxiliar, c.exige_centro_costo, c.activa,
  EXISTS (SELECT 1 FROM asiento_lineas l WHERE l.cuenta_id = c.id) AS con_movimientos`;

export function aCuenta(c: Record<string, any>): Cuenta {
  return {
    id: c.id, codigo: c.codigo, nombre: c.nombre, tipo: c.tipo, padreId: c.padre_id ?? null, nivel: Number(c.nivel), imputable: c.imputable,
    exigeAuxiliar: c.exige_auxiliar ?? null, exigeCentroCosto: c.exige_centro_costo, activa: c.activa, conMovimientos: Boolean(c.con_movimientos),
  };
}

export function aResumen(a: Record<string, any>): AsientoResumen {
  return {
    id: a.id, anio: Number(a.anio), numero: Number(a.numero), fecha: fechaIso(a.fecha)!, tipo: a.tipo, origen: a.origen ?? null, origenId: a.origen_id ?? null,
    glosa: a.glosa, total: Number(a.total), reversaDe: a.reversa_de ?? null, reversadoPor: a.reversado_por ?? null, vigente: a.vigente,
  };
}

/**
 * Asientos completos (líneas con cuenta, centro de costo, dimensiones y auxiliar, y el enlace al hecho de origen),
 * en el orden de `ids`. Con `libro`, solo las líneas de ese libro (ambos + el indicado).
 */
export async function cargarAsientos(q: Q, ids: string[], libro?: 'ifrs' | 'tributario'): Promise<Asiento[]> {
  if (!ids.length) return [];
  const cabeceras = await q(
    `SELECT a.*, u.nombre AS creado_por_nombre FROM asientos a LEFT JOIN usuarios u ON u.id = a.creado_por WHERE a.id = ANY($1::uuid[])`,
    [ids],
  );
  const lineas = await q(
    `SELECT l.*, c.codigo, c.nombre AS cuenta_nombre, cc.codigo AS cc_codigo, cc.nombre AS cc_nombre
       FROM asiento_lineas l JOIN cuentas c ON c.id = l.cuenta_id LEFT JOIN centros_costo cc ON cc.id = l.centro_costo_id
      WHERE l.asiento_id = ANY($1::uuid[]) AND ($2::text IS NULL OR l.libro IN ('ambos', $2))
      ORDER BY l.asiento_id, l.linea`,
    [ids, libro ?? null],
  );
  const auxiliares = await nombresAuxiliares(q, lineas.filter((l) => l.auxiliar_id).map((l) => ({ tipo: l.auxiliar_tipo, id: l.auxiliar_id })));
  const valores = [...new Set(lineas.flatMap((l) => Object.values((l.dimensiones ?? {}) as Record<string, string>)))];
  const dims = valores.length
    ? new Map(
        (
          await q<{ id: string; nombre: string; dimension: string }>(
            `SELECT v.id, v.nombre, d.nombre AS dimension FROM dimension_valores v JOIN dimensiones d ON d.id = v.dimension_id WHERE v.id = ANY($1::uuid[])`,
            [valores],
          )
        ).map((v) => [v.id, v]),
      )
    : new Map<string, { nombre: string; dimension: string }>();
  const enlaces = await enlacesDe(q, cabeceras);
  const porAsiento = new Map<string, LineaAsiento[]>();
  for (const l of lineas) {
    const lista = porAsiento.get(l.asiento_id) ?? [];
    lista.push({
      linea: Number(l.linea),
      cuenta: { id: l.cuenta_id, codigo: l.codigo, nombre: l.cuenta_nombre },
      debe: Number(l.debe),
      haber: Number(l.haber),
      libro: l.libro,
      centroCosto: l.centro_costo_id ? { id: l.centro_costo_id, codigo: l.cc_codigo, nombre: l.cc_nombre } : null,
      dimensiones: Object.values((l.dimensiones ?? {}) as Record<string, string>)
        .map((v) => dims.get(v))
        .filter((v): v is { nombre: string; dimension: string } => !!v)
        .map((v) => ({ dimension: v.dimension, valor: v.nombre })),
      auxiliar: l.auxiliar_id
        ? { tipo: l.auxiliar_tipo, id: l.auxiliar_id, ...(auxiliares.get(`${l.auxiliar_tipo}:${l.auxiliar_id}`) ?? { nombre: 'Sin nombre', rut: null }) }
        : null,
      glosa: l.glosa ?? null,
      ...origenDeLinea(l),
    });
    porAsiento.set(l.asiento_id, lista);
  }
  const porId = new Map(cabeceras.map((a) => [a.id, a]));
  return ids
    .map((id) => porId.get(id))
    .filter((a): a is Record<string, any> => !!a)
    .map((a) => ({
      ...aResumen(a),
      creadoPor: a.creado_por_nombre ?? 'Sistema',
      creadoEn: new Date(a.creado_en).toISOString(),
      lineas: porAsiento.get(a.id) ?? [],
      enlace: enlaces.get(a.id) ?? null,
    }));
}

/** Nombre y RUT de clientes y proveedores, por "tipo:id". */
export async function nombresAuxiliares(q: Q, refs: { tipo: string; id: string }[]) {
  const mapa = new Map<string, { nombre: string; rut: string | null }>();
  for (const [tipo, tabla] of [['cliente', 'clientes'], ['proveedor', 'proveedores']] as const) {
    const ids = [...new Set(refs.filter((r) => r.tipo === tipo).map((r) => r.id))];
    if (!ids.length) continue;
    const filas = await q<{ id: string; rut: number | null; dv: string | null; razon_social: string }>(`SELECT id, rut, dv, razon_social FROM ${tabla} WHERE id = ANY($1::uuid[])`, [ids]);
    for (const f of filas) mapa.set(`${tipo}:${f.id}`, { nombre: f.razon_social, rut: f.rut === null || !f.dv ? null : normalizarRut({ cuerpo: f.rut, dv: f.dv }) });
  }
  for (const r of refs) if (r.tipo === 'banco' && !mapa.has(`banco:${r.id}`)) mapa.set(`banco:${r.id}`, { nombre: 'Cuenta bancaria', rut: null });
  return mapa;
}

/** Ruta de la web al hecho que originó cada asiento automático. */
async function enlacesDe(q: Q, asientos: Record<string, any>[]) {
  const mapa = new Map<string, { ruta: string; texto: string }>();
  const ids = (origen: string) => [...new Set(asientos.filter((a) => a.origen === origen && a.origen_id).map((a) => a.origen_id as string))];
  const asignar = (origen: string, porOrigen: Map<string, { ruta: string; texto: string }>) => {
    for (const a of asientos) if (a.origen === origen && porOrigen.has(a.origen_id)) mapa.set(a.id, porOrigen.get(a.origen_id)!);
  };
  const consultas: [string, string, (f: Record<string, any>) => { ruta: string; texto: string }][] = [
    ['venta', `SELECT id::text AS id, numero FROM ventas WHERE id = ANY($1::uuid[])`, (f) => ({ ruta: '/documentos', texto: `Venta N° ${f.numero}` })],
    ['propina_entregada', `SELECT id::text AS id FROM propinas_entregas WHERE id = ANY($1::uuid[])`, () => ({ ruta: '/propinas', texto: 'Propinas' })],
    ['sueldos', `SELECT id::text AS id FROM sueldos WHERE id = ANY($1::uuid[])`, () => ({ ruta: '/sueldos', texto: 'Sueldos' })],
    ['pago_sueldos', `SELECT id::text AS id FROM sueldos_pagos WHERE id = ANY($1::uuid[])`, () => ({ ruta: '/sueldos', texto: 'Sueldos' })],
    [
      'uso_anticipo_cliente',
      `SELECT id::text AS id, numero, cliente_id FROM usos_anticipo_cliente WHERE id = ANY($1::uuid[])`,
      (f) => ({ ruta: `/cobranza/clientes/${f.cliente_id}`, texto: `Uso N° ${f.numero} de un saldo a favor` }),
    ],
    [
      'uso_anticipo_proveedor',
      `SELECT id::text AS id, numero FROM usos_anticipo_proveedor WHERE id = ANY($1::uuid[])`,
      (f) => ({ ruta: '/cuentas-por-pagar', texto: `Uso N° ${f.numero} de un anticipo` }),
    ],
    ...(['devolucion_proveedor', 'cierre_devolucion_proveedor'] as const).map((origen): (typeof consultas)[number] => [
      origen,
      `SELECT id::text AS id, numero FROM devoluciones_proveedor WHERE id = ANY($1::uuid[])`,
      (f) => ({ ruta: `/devoluciones-proveedor/${f.id}`, texto: `Devolución a proveedor N° ${f.numero}` }),
    ]),
    [
      'garantia_devuelta',
      `SELECT id::text AS id FROM garantias_envases WHERE id = ANY($1::uuid[])`,
      () => ({ ruta: '/configuracion/empresa#envases', texto: 'Garantías de envases' }),
    ],
    [
      'devolucion',
      `SELECT d.id::text AS id, v.numero FROM devoluciones d JOIN ventas v ON v.id = d.venta_id WHERE d.id = ANY($1::uuid[])`,
      (f) => ({ ruta: '/documentos', texto: `Devolución de la venta N° ${f.numero}` }),
    ],
    [
      'movimiento_stock',
      `SELECT m.id::text AS id, m.producto_id, p.nombre FROM movimientos_stock m JOIN productos p ON p.id = m.producto_id WHERE m.id = ANY($1::bigint[])`,
      (f) => ({ ruta: `/productos/${f.producto_id}`, texto: `Kardex de ${f.nombre}` }),
    ],
    [
      'recepcion',
      `SELECT r.id::text AS id, r.numero, r.orden_compra_id, o.numero AS oc FROM recepciones r LEFT JOIN ordenes_compra o ON o.id = r.orden_compra_id WHERE r.id = ANY($1::uuid[])`,
      (f) => ({ ruta: f.orden_compra_id ? `/ordenes-compra/${f.orden_compra_id}` : '/ordenes-compra', texto: `Recepción N° ${f.numero}${f.oc ? ` (OC N° ${f.oc})` : ''}` }),
    ],
    [
      'compra',
      `SELECT id::text AS id, tipo, folio FROM compras WHERE id = ANY($1::uuid[])`,
      (f) => ({ ruta: `/compras/${f.id}`, texto: `Documento de proveedor${f.folio ? ` N° ${f.folio}` : ''}` }),
    ],
    ['pago_proveedor', `SELECT id::text AS id, numero FROM pagos_proveedores WHERE id = ANY($1::uuid[])`, (f) => ({ ruta: '/cuentas-por-pagar', texto: `Pago N° ${f.numero}` })],
    [
      'pago_f29',
      `SELECT id::text AS id, periodo FROM declaraciones WHERE id = ANY($1::uuid[])`,
      (f) => ({ ruta: `/impuestos/f29/${f.periodo}`, texto: `F29 de ${String(f.periodo).slice(5, 7)}-${String(f.periodo).slice(0, 4)}` }),
    ],
    [
      'iva_proporcional',
      `SELECT id::text AS id, periodo FROM declaraciones WHERE id = ANY($1::uuid[])`,
      (f) => ({ ruta: `/impuestos/f29/${f.periodo}`, texto: `F29 de ${String(f.periodo).slice(5, 7)}-${String(f.periodo).slice(0, 4)}` }),
    ],
    [
      'ila_credito',
      `SELECT id::text AS id, periodo FROM declaraciones WHERE id = ANY($1::uuid[])`,
      (f) => ({ ruta: `/impuestos/f29/${f.periodo}`, texto: `F29 de ${String(f.periodo).slice(5, 7)}-${String(f.periodo).slice(0, 4)}` }),
    ],
    [
      'reembolso_anticipo',
      `SELECT id::text AS id, periodo FROM reembolsos_anticipo WHERE id = ANY($1::uuid[])`,
      (f) => ({ ruta: `/impuestos/f29/${f.periodo}`, texto: `F29 de ${String(f.periodo).slice(5, 7)}-${String(f.periodo).slice(0, 4)}` }),
    ],
    ['despacho', `SELECT id::text AS id, numero FROM despachos WHERE id = ANY($1::uuid[])`, (f) => ({ ruta: `/despachos/${f.id}`, texto: `Guía de despacho N° ${f.numero}` })],
    ['traslado', `SELECT id::text AS id, numero FROM traslados WHERE id = ANY($1::uuid[])`, (f) => ({ ruta: `/inventario/traslados/${f.id}`, texto: `Traslado N° ${f.numero}` })],
    ['alta_activo', `SELECT id::text AS id, codigo FROM activos WHERE id = ANY($1::uuid[])`, (f) => ({ ruta: `/activos/${f.id}`, texto: `Alta del activo ${f.codigo}` })],
    ['baja_activo', `SELECT id::text AS id, codigo FROM activos WHERE id = ANY($1::uuid[])`, (f) => ({ ruta: `/activos/${f.id}`, texto: `Baja del activo ${f.codigo}` })],
  ];
  // Orígenes sin tabla propia: el origen_id es el período o el año.
  for (const a of asientos) {
    if (a.origen === 'depreciacion' && a.origen_id) mapa.set(a.id, { ruta: '/activos/depreciacion', texto: `Depreciación de ${String(a.origen_id).slice(5, 7)}-${String(a.origen_id).slice(0, 4)}` });
    if (a.origen === 'cierre_anual' && a.origen_id) mapa.set(a.id, { ruta: '/contabilidad/cierre', texto: `Cierre del ejercicio ${a.origen_id}` });
    if (a.origen === 'apertura_anual' && a.origen_id) mapa.set(a.id, { ruta: '/contabilidad/cierre', texto: `Apertura del ejercicio ${a.origen_id}` });
    if (a.origen === 'ajuste_ifrs' && a.origen_id) {
      const periodo = String(a.origen_id).split(':')[1] ?? '';
      mapa.set(a.id, { ruta: `/contabilidad/ajustes?periodo=${periodo}`, texto: `Ajustes IFRS de ${periodo.slice(5, 7)}-${periodo.slice(0, 4)}` });
    }
    if (a.origen === 'ingreso_diferido') mapa.set(a.id, { ruta: '/contabilidad/ingresos-diferidos', texto: 'Ingreso diferido' });
    if (a.origen === 'transicion_ifrs') mapa.set(a.id, { ruta: '/contabilidad/transicion', texto: 'Transición a IFRS' });
    // Hito C9.1: provisión de la renta anual y corrección monetaria (origen_id = año comercial).
    if (a.origen === 'renta_anual' && a.origen_id) mapa.set(a.id, { ruta: `/impuestos/renta?anio=${a.origen_id}`, texto: `Renta anual ${a.origen_id}` });
    if (a.origen === 'correccion_monetaria' && a.origen_id) mapa.set(a.id, { ruta: `/impuestos/renta?anio=${a.origen_id}`, texto: `Corrección monetaria ${a.origen_id}` });
  }
  for (const [origen, sql, enlace] of consultas) {
    const lista = ids(origen);
    if (!lista.length) continue;
    const filas = await q(sql, [lista]);
    asignar(origen, new Map(filas.map((f) => [f.id as string, enlace(f)])));
  }
  return mapa;
}

/** Moneda de origen de una línea (hito C7.1): monto con signo (+ debe, − haber); null en pesos. */
export function origenDeLinea(l: Record<string, any>): { moneda: Moneda | null; montoOrigen: number | null; tipoCambio: number | null } {
  if (!l.moneda || l.moneda === 'CLP' || l.monto_origen === null || l.monto_origen === undefined) return { moneda: null, montoOrigen: null, tipoCambio: null };
  const monto = Number(l.monto_origen);
  return { moneda: l.moneda as Moneda, montoOrigen: monto === 0 ? 0 : Number(l.debe) > 0 ? monto : -monto, tipoCambio: Number(l.tipo_cambio) };
}
