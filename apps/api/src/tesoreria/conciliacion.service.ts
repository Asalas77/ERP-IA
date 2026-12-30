import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { CobrosService } from '../cobranza/cobros.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { sumarDias } from '../comun/fechas';
import { anularContabilizacion, contabilizar } from '../contabilidad/automaticos';
import { parametrosTributarios } from '../impuestos/parametros';
import { CandidatosCalce, DocumentoCalce, MovimientoCalce, normalizarGlosa, proponer, Propuesta, redondearConfianza, TipoDocumentoCalce, TIPOS_DOCUMENTO_CALCE } from './calce';
import { bancoPorDefecto, cuentaTesoreria } from './cuentas';
import { parametros } from '../parametros/parametros';
import { pesos } from '../comun/pesos';

export const ConfirmarSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) });
export const ConciliarSchema = z.union([
  z.object({
    referencia: z.object({
      tipo: z.enum(TIPOS_DOCUMENTO_CALCE),
      id: z.string().trim().min(1).max(80),
    }),
  }),
  z.object({
    cuentaId: z.string().uuid(),
    glosa: z.string().trim().min(1).max(300),
    aprender: z.boolean().default(true),
  }),
]);
export const IgnorarSchema = z.object({ motivo: z.string().trim().min(3).max(200) });

/** Movimiento del banco con su conciliación viva (forma `Movimiento` del contrato). */
export async function movimientosCompletos(q: Q, filas: Record<string, any>[]) {
  if (!filas.length) return [];
  const conciliaciones = await q<Record<string, any>>(
    `SELECT * FROM conciliaciones WHERE movimiento_id = ANY($1::uuid[]) AND estado IN ('propuesta', 'confirmada')`,
    [filas.map((m) => m.id)],
  );
  const salida = [];
  for (const m of filas) {
    const c = conciliaciones.find((x) => x.movimiento_id === m.id);
    salida.push({
      id: m.id as string,
      fecha: m.fecha_texto as string,
      glosa: m.glosa as string,
      documento: (m.documento ?? null) as string | null,
      monto: Number(m.monto),
      montoOrigen: m.monto_origen === null || m.monto_origen === undefined ? null : Number(m.monto_origen),
      tipoCambio: m.tipo_cambio === null || m.tipo_cambio === undefined ? null : Number(m.tipo_cambio),
      saldo: m.saldo === null ? null : Number(m.saldo),
      estado: m.estado as string,
      motivoIgnorado: (m.motivo_ignorado ?? null) as string | null,
      conciliacion: c
        ? {
            id: c.id as string,
            regla: c.regla as string,
            confianza: Number(c.confianza),
            estado: c.estado as string,
            referencia: await referenciaDe(q, c),
            asientoId: (c.asiento_id ?? null) as string | null,
          }
        : null,
    });
  }
  return salida;
}

export const SELECT_MOVIMIENTO = `SELECT mb.*, mb.fecha::text AS fecha_texto FROM movimientos_banco mb`;

/** Qué representa una conciliación, en palabras. */
async function referenciaDe(q: Q, c: Record<string, any>): Promise<{ tipo: string; id: string | null; texto: string }> {
  const tipo = c.referencia_tipo as string | null;
  const id = (c.referencia_id ?? null) as string | null;
  const d = (c.detalle ?? {}) as Record<string, any>;
  if (c.regla === 'rut_en_glosa' && tipo !== 'cobro') {
    const [cl] = await q<{ razon_social: string }>(`SELECT razon_social FROM clientes WHERE id = $1`, [d.clienteId]);
    return { tipo: 'cliente', id: d.clienteId ?? null, texto: `Cobro por transferencia de ${cl?.razon_social ?? 'cliente'} (se crea al confirmar)` };
  }
  if (tipo === 'transbank') {
    return { tipo, id, texto: `Ventas con tarjeta del ${d.fechaVentas} (comisión ${pesos(Number(d.comision ?? 0))})` };
  }
  if (tipo && id) {
    const doc = await documentoPorId(q, c.regla === 'cheque' && tipo === 'pago_proveedor' ? 'cheque_girado' : (tipo as TipoDocumentoCalce), id);
    if (doc) return { tipo, id, texto: doc.texto };
  }
  if (c.cuenta_id) {
    const [cu] = await q<{ codigo: string; nombre: string }>(`SELECT codigo, nombre FROM cuentas WHERE id = $1`, [c.cuenta_id]);
    return { tipo: tipo ?? 'asiento', id, texto: `${cu ? `${cu.codigo} ${cu.nombre}` : 'Cuenta'}${d.glosa ? `: ${d.glosa}` : ''}` };
  }
  return { tipo: tipo ?? c.regla, id, texto: c.regla };
}

/* ------------------------------------------------------------------------------------------- candidatos */

const SIN_CONCILIACION = (tipo: string, columna: string) =>
  `NOT EXISTS (SELECT 1 FROM conciliaciones co WHERE co.referencia_tipo = '${tipo}' AND co.referencia_id = ${columna}::text AND co.estado IN ('propuesta', 'confirmada'))`;

/**
 * Lo registrado que debería aparecer en la cartola de una cuenta: pagos (no en cheque), cobros por transferencia,
 * depósitos de cheques, cheques girados, anticipos devueltos y retiros de caja (depósitos del efectivo), sin conciliación
 * viva.
 */
async function documentosDe(q: Q, cuentaId: string, desde: string, hasta: string): Promise<DocumentoCalce[]> {
  const [{ t }] = await q<{ t: string }>(`SELECT current_setting('app.tenant_id') AS t`);
  const banco = await bancoPorDefecto(q, t);
  const cuenta = await cuentaTesoreria(q, cuentaId);
  const esDefecto = banco.id === cuentaId;
  const filtroCuenta = (col: string) => (esDefecto ? `(${col} = $1 OR ${col} IS NULL)` : `${col} = $1`);
  const docs: DocumentoCalce[] = [];
  const pagos = await q<Record<string, any>>(
    `SELECT p.id, p.numero, p.fecha::text AS fecha, p.monto, p.referencia, p.medio, pr.rut, pr.razon_social
       FROM pagos_proveedores p JOIN proveedores pr ON pr.id = p.proveedor_id
      WHERE p.estado = 'vigente' AND p.medio IN ('transferencia', 'tarjeta') AND ${filtroCuenta('p.cuenta_tesoreria_id')}
        AND p.fecha BETWEEN $2 AND $3 AND ${SIN_CONCILIACION('pago_proveedor', 'p.id')}`,
    [cuentaId, desde, hasta],
  );
  for (const p of pagos) {
    docs.push({
      tipo: 'pago_proveedor', id: p.id, fecha: p.fecha, monto: -Number(p.monto), texto: `Pago N° ${p.numero} a ${p.razon_social}`,
      claves: [p.referencia, String(p.numero), p.rut === null ? null : String(p.rut)].filter(Boolean),
    });
  }
  const cobros = await q<Record<string, any>>(
    `SELECT c.id, c.numero, c.fecha::text AS fecha, c.monto, c.referencia, cl.rut, cl.razon_social
       FROM cobros c JOIN clientes cl ON cl.id = c.cliente_id
      WHERE c.estado = 'vigente' AND c.medio = 'transferencia' AND ${filtroCuenta('c.cuenta_tesoreria_id')}
        AND c.fecha BETWEEN $2 AND $3 AND ${SIN_CONCILIACION('cobro', 'c.id')}`,
    [cuentaId, desde, hasta],
  );
  for (const c of cobros) {
    docs.push({
      tipo: 'cobro', id: c.id, fecha: c.fecha, monto: Number(c.monto), texto: `Cobro N° ${c.numero} de ${c.razon_social}`,
      claves: [c.referencia, String(c.numero), String(c.rut)].filter(Boolean),
    });
  }
  const depositos = await q<Record<string, any>>(
    `SELECT ch.id, ch.numero, ch.fecha_deposito::text AS fecha, ch.monto, ch.librador_nombre FROM cheques ch
      WHERE ch.tipo = 'recibido' AND ch.estado = 'depositado' AND ch.cuenta_tesoreria_id = $1
        AND ch.fecha_deposito BETWEEN $2 AND $3 AND ${SIN_CONCILIACION('deposito_cheque', 'ch.id')}`,
    [cuentaId, desde, hasta],
  );
  for (const ch of depositos) {
    docs.push({
      tipo: 'deposito_cheque', id: ch.id, fecha: ch.fecha, monto: Number(ch.monto),
      texto: `Depósito del cheque N° ${ch.numero ?? 's/n'}${ch.librador_nombre ? ` de ${ch.librador_nombre}` : ''}`, claves: [ch.numero].filter(Boolean),
    });
  }
  const girados = await q<Record<string, any>>(
    `SELECT p.id, p.numero AS pago, p.fecha::text AS fecha, ch.monto, ch.numero, ch.librador_nombre FROM cheques ch JOIN pagos_proveedores p ON p.id = ch.pago_proveedor_id
      WHERE ch.tipo = 'girado' AND ch.estado = 'en_cartera' AND p.estado = 'vigente' AND ${filtroCuenta('p.cuenta_tesoreria_id')}
        AND p.fecha BETWEEN ($2::date - $4::int) AND $3 AND ${SIN_CONCILIACION('pago_proveedor', 'p.id')}`,
    [cuentaId, desde, hasta, (await parametros(q)).chequeDiasCobro],
  );
  for (const g of girados) {
    docs.push({
      tipo: 'cheque_girado', id: g.id, fecha: g.fecha, monto: -Number(g.monto),
      texto: `Cheque N° ${g.numero ?? 's/n'} a ${g.librador_nombre ?? 'proveedor'} (pago N° ${g.pago})`, claves: [g.numero].filter(Boolean),
    });
  }
  const reembolsos = await q<Record<string, any>>(
    `SELECT r.id, r.periodo, r.fecha::text AS fecha, r.monto FROM reembolsos_anticipo r
      WHERE r.estado = 'vigente' AND r.cuenta_tesoreria_id = $1 AND r.fecha BETWEEN $2 AND $3 AND ${SIN_CONCILIACION('reembolso_anticipo', 'r.id')}`,
    [cuentaId, desde, hasta],
  );
  docs.push(...reembolsos.map(aReembolso));
  const propinas = await q<Record<string, any>>(
    `${SELECT_PROPINAS} AND e.cuenta_tesoreria_id = $1 AND (e.creada_en AT TIME ZONE 'America/Santiago')::date BETWEEN $2 AND $3 AND ${SIN_CONCILIACION('propina', 'l.id')}`,
    [cuentaId, desde, hasta],
  );
  docs.push(...propinas.map(aPropina));
  const f29 = await q<Record<string, any>>(`${SELECT_F29} AND d.cuenta_tesoreria_id = $1 AND d.pagada_en BETWEEN $2 AND $3 AND ${SIN_CONCILIACION('pago_f29', 'd.id')}`, [cuentaId, desde, hasta]);
  docs.push(...f29.map(aPagoF29));
  const sueldos = await q<Record<string, any>>(`${SELECT_SUELDOS} AND p.cuenta_tesoreria_id = $1 AND p.fecha BETWEEN $2 AND $3 AND ${SIN_CONCILIACION('pago_sueldos', 'p.id')}`, [cuentaId, desde, hasta]);
  docs.push(...sueldos.map(aPagoSueldos));
  for (const tipo of ['anticipo_cliente_devuelto', 'anticipo_proveedor_devuelto'] as const) {
    const devueltos = await q<Record<string, any>>(`${SELECT_DEVUELTO[tipo]} AND u.cuenta_tesoreria_id = $1 AND u.fecha BETWEEN $2 AND $3 AND ${SIN_CONCILIACION(tipo, 'u.id')}`, [cuentaId, desde, hasta]);
    docs.push(...devueltos.map((u) => aDevuelto(tipo, u)));
  }
  if (cuenta.tipo === 'banco') {
    const retiros = await q<Record<string, any>>(
      `SELECT m.id::text AS id, (m.creado_en AT TIME ZONE 'America/Santiago')::date::text AS fecha, m.monto, m.motivo, c.nombre AS caja
         FROM movimientos_caja m JOIN turnos_caja t ON t.id = m.turno_id JOIN cajas c ON c.id = t.caja_id
        WHERE m.tipo = 'retiro' AND m.devolucion_id IS NULL AND m.garantia_id IS NULL AND m.propina_id IS NULL
          AND (m.creado_en AT TIME ZONE 'America/Santiago')::date BETWEEN $1 AND $2 AND ${SIN_CONCILIACION('movimiento_caja', 'm.id')}`,
      [desde, hasta],
    );
    for (const r of retiros) {
      docs.push({ tipo: 'movimiento_caja', id: r.id, fecha: r.fecha, monto: Number(r.monto), texto: `Retiro de ${r.caja}: ${r.motivo}`, claves: [] });
    }
  }
  return docs;
}

const aReembolso = (r: Record<string, any>): DocumentoCalce => ({
  tipo: 'reembolso_anticipo', id: r.id, fecha: r.fecha, monto: Number(r.monto), texto: `Reembolso del IVA anticipado, F29 de ${r.periodo.slice(5, 7)}-${r.periodo.slice(0, 4)}`, claves: [],
});

/** Cada persona recibe su propia transferencia: el documento es la línea de la entrega. */
const SELECT_PROPINAS = `SELECT l.id, (e.creada_en AT TIME ZONE 'America/Santiago')::date::text AS fecha, l.monto, l.nombre
  FROM propinas_entrega_lineas l JOIN propinas_entregas e ON e.id = l.entrega_id WHERE e.estado = 'vigente' AND e.medio = 'transferencia'`;
const aPropina = (p: Record<string, any>): DocumentoCalce => ({ tipo: 'propina', id: p.id, fecha: p.fecha, monto: -Number(p.monto), texto: `Propinas de ${p.nombre}`, claves: [] });

const mesTexto = (periodo: string) => `${periodo.slice(5, 7)}-${periodo.slice(0, 4)}`;

/** Un F29 rectificado conserva su pago: el cargo sigue en la cartola. */
const SELECT_F29 = `SELECT d.id, d.periodo, d.pagada_en::text AS fecha, d.monto_pagado AS monto, d.folio, d.rectifica_id
  FROM declaraciones d WHERE d.formulario = 'F29' AND d.pagada_en IS NOT NULL AND d.monto_pagado > 0`;
const aPagoF29 = (d: Record<string, any>): DocumentoCalce => ({
  tipo: 'pago_f29', id: d.id, fecha: d.fecha, monto: -Number(d.monto), texto: `Pago del F29${d.rectifica_id ? ' rectificatorio' : ''} de ${mesTexto(d.periodo)}`, claves: [d.folio].filter(Boolean).map(String),
});

const SELECT_SUELDOS = `SELECT p.id, p.tipo, p.a_quien, p.fecha::text AS fecha, p.monto, s.periodo
  FROM sueldos_pagos p JOIN sueldos s ON s.id = p.sueldo_id WHERE p.estado = 'vigente'`;
const aPagoSueldos = (p: Record<string, any>): DocumentoCalce => ({
  tipo: 'pago_sueldos', id: p.id, fecha: p.fecha, monto: -Number(p.monto), claves: [],
  texto: p.tipo === 'imposiciones' ? `Imposiciones de ${mesTexto(p.periodo)}` : `Sueldo${p.a_quien ? ` de ${p.a_quien},` : 's de'} ${mesTexto(p.periodo)}`,
});

/** Anticipos devueltos por transferencia: la empresa a un cliente, o un proveedor a la empresa. */
type TipoDevuelto = 'anticipo_cliente_devuelto' | 'anticipo_proveedor_devuelto';
const SELECT_DEVUELTO: Record<TipoDevuelto, string> = {
  anticipo_cliente_devuelto: `SELECT u.id, u.numero, u.fecha::text AS fecha, -u.monto AS monto, x.rut, x.razon_social
    FROM usos_anticipo_cliente u JOIN clientes x ON x.id = u.cliente_id WHERE u.tipo = 'devolucion' AND u.medio = 'transferencia' AND u.estado = 'vigente'`,
  anticipo_proveedor_devuelto: `SELECT u.id, u.numero, u.fecha::text AS fecha, u.monto, x.rut, x.razon_social
    FROM usos_anticipo_proveedor u JOIN proveedores x ON x.id = u.proveedor_id WHERE u.tipo = 'devolucion' AND u.medio = 'transferencia' AND u.estado = 'vigente'`,
};
const aDevuelto = (tipo: TipoDevuelto, u: Record<string, any>): DocumentoCalce => ({
  tipo, id: u.id, fecha: u.fecha, monto: Number(u.monto), claves: u.rut === null ? [] : [String(u.rut)],
  texto: tipo === 'anticipo_cliente_devuelto' ? `Saldo a favor devuelto a ${u.razon_social}` : `Anticipo devuelto por ${u.razon_social}`,
});

async function documentoPorId(q: Q, tipo: TipoDocumentoCalce, id: string): Promise<DocumentoCalce | null> {
  if (tipo === 'movimiento_caja') {
    if (!/^\d+$/.test(id)) return null;
    const [r] = await q<Record<string, any>>(
      `SELECT m.id::text AS id, m.tipo, COALESCE(m.devolucion_id, m.garantia_id, m.propina_id) AS devolucion_id, (m.creado_en AT TIME ZONE 'America/Santiago')::date::text AS fecha, m.monto, m.motivo, c.nombre AS caja
         FROM movimientos_caja m JOIN turnos_caja t ON t.id = m.turno_id JOIN cajas c ON c.id = t.caja_id WHERE m.id = $1::bigint`,
      [id],
    );
    if (!r || r.tipo !== 'retiro' || r.devolucion_id) return null;
    return { tipo, id: r.id, fecha: r.fecha, monto: Number(r.monto), texto: `Retiro de ${r.caja}: ${r.motivo}`, claves: [] };
  }
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  if (tipo === 'pago_proveedor' || tipo === 'cheque_girado') {
    const [p] = await q<Record<string, any>>(
      `SELECT p.id, p.numero, p.fecha::text AS fecha, p.monto, p.medio, p.estado, pr.razon_social, ch.numero AS cheque, ch.estado AS cheque_estado
         FROM pagos_proveedores p JOIN proveedores pr ON pr.id = p.proveedor_id LEFT JOIN cheques ch ON ch.pago_proveedor_id = p.id AND ch.tipo = 'girado'
        WHERE p.id = $1`,
      [id],
    );
    if (!p || p.estado !== 'vigente') return null;
    const esCheque = p.medio === 'cheque';
    if (esCheque !== (tipo === 'cheque_girado')) return null;
    return {
      tipo, id: p.id, fecha: p.fecha, monto: -Number(p.monto),
      texto: esCheque ? `Cheque N° ${p.cheque ?? 's/n'} a ${p.razon_social} (pago N° ${p.numero})` : `Pago N° ${p.numero} a ${p.razon_social}`, claves: [],
    };
  }
  if (tipo === 'reembolso_anticipo') {
    const [r] = await q<Record<string, any>>(`SELECT id, periodo, fecha::text AS fecha, monto FROM reembolsos_anticipo WHERE id = $1 AND estado = 'vigente'`, [id]);
    return r ? aReembolso(r) : null;
  }
  if (tipo === 'propina') {
    const [p] = await q<Record<string, any>>(`${SELECT_PROPINAS} AND l.id = $1`, [id]);
    return p ? aPropina(p) : null;
  }
  if (tipo === 'pago_f29') {
    const [d] = await q<Record<string, any>>(`${SELECT_F29} AND d.id = $1`, [id]);
    return d ? aPagoF29(d) : null;
  }
  if (tipo === 'pago_sueldos') {
    const [p] = await q<Record<string, any>>(`${SELECT_SUELDOS} AND p.id = $1`, [id]);
    return p ? aPagoSueldos(p) : null;
  }
  if (tipo === 'anticipo_cliente_devuelto' || tipo === 'anticipo_proveedor_devuelto') {
    const [u] = await q<Record<string, any>>(`${SELECT_DEVUELTO[tipo]} AND u.id = $1`, [id]);
    return u ? aDevuelto(tipo, u) : null;
  }
  if (tipo === 'cobro') {
    const [c] = await q<Record<string, any>>(
      `SELECT c.id, c.numero, c.fecha::text AS fecha, c.monto, c.estado, c.medio, cl.razon_social FROM cobros c JOIN clientes cl ON cl.id = c.cliente_id WHERE c.id = $1`,
      [id],
    );
    if (!c || c.estado !== 'vigente') return null;
    return { tipo, id: c.id, fecha: c.fecha, monto: Number(c.monto), texto: `Cobro N° ${c.numero} de ${c.razon_social}`, claves: [] };
  }
  const [ch] = await q<Record<string, any>>(
    `SELECT id, numero, fecha_deposito::text AS fecha, monto, estado, librador_nombre FROM cheques WHERE id = $1 AND tipo = 'recibido'`,
    [id],
  );
  if (!ch || !ch.fecha) return null;
  return {
    tipo, id: ch.id, fecha: ch.fecha, monto: Number(ch.monto),
    texto: `Depósito del cheque N° ${ch.numero ?? 's/n'}${ch.librador_nombre ? ` de ${ch.librador_nombre}` : ''}`, claves: [],
  };
}

/** Todo lo que el calce automático necesita para los movimientos de una cuenta entre dos fechas. */
async function candidatosDe(q: Q, cuentaId: string, desde: string, hasta: string): Promise<CandidatosCalce> {
  const documentos = await documentosDe(q, cuentaId, sumarDias(desde, -10), sumarDias(hasta, 5));
  const tarjetas = await q<{ fecha: string; debito: string; credito: string }>(
    `SELECT (v.creada_en AT TIME ZONE 'America/Santiago')::date::text AS fecha,
            COALESCE(sum(pg.monto) FILTER (WHERE pg.medio = 'debito'), 0) AS debito,
            COALESCE(sum(pg.monto) FILTER (WHERE pg.medio = 'credito'), 0) AS credito
       FROM pagos pg JOIN ventas v ON v.id = pg.venta_id JOIN turnos_caja t ON t.id = v.turno_id
      WHERE pg.medio IN ('debito', 'credito') AND v.estado = 'pagada' AND t.estado = 'cerrado'
        AND (v.creada_en AT TIME ZONE 'America/Santiago')::date BETWEEN ($1::date - 14) AND $2
        AND NOT EXISTS (SELECT 1 FROM conciliaciones co WHERE co.referencia_tipo = 'transbank'
                          AND co.referencia_id = (v.creada_en AT TIME ZONE 'America/Santiago')::date::text AND co.estado IN ('propuesta', 'confirmada'))
      GROUP BY 1`,
    [desde, hasta],
  );
  const ventas = await q<{ cliente_id: string; rut: number; razon_social: string; venta_id: string; saldo: string }>(
    `SELECT v.cliente_id, c.rut, c.razon_social, v.id AS venta_id, v.saldo FROM ventas v JOIN clientes c ON c.id = v.cliente_id
      WHERE v.condicion = 'credito' AND v.estado = 'pagada' AND v.estado_cobro = 'pendiente' AND v.saldo > 0
      ORDER BY v.vencimiento, v.creada_en, v.numero`,
  );
  const deudores = new Map<string, CandidatosCalce['deudores'][number]>();
  for (const v of ventas) {
    let d = deudores.get(v.cliente_id);
    if (!d) {
      d = { clienteId: v.cliente_id, rut: Number(v.rut), nombre: v.razon_social, ventas: [] };
      deudores.set(v.cliente_id, d);
    }
    d.ventas.push({ ventaId: v.venta_id, saldo: Number(v.saldo) });
  }
  const reglas = await q<{ id: string; patron: string; cuenta_id: string; veces: number }>(`SELECT id, patron, cuenta_id, veces FROM reglas_conciliacion`);
  return {
    documentos,
    tarjetas: tarjetas.map((t) => ({ fecha: t.fecha, debito: Number(t.debito), credito: Number(t.credito) })),
    deudores: [...deudores.values()],
    iva: (await parametrosTributarios(q)).iva,
    limites: await parametros(q),
    reglas: reglas.map((r) => ({ id: r.id, patron: r.patron, cuentaId: r.cuenta_id, veces: Number(r.veces) })),
  };
}

/** Cómo se guarda cada propuesta: regla, referencia y detalle. */
function fila(p: Propuesta): { regla: string; referenciaTipo: string | null; referenciaId: string | null; cuentaId: string | null; detalle: Record<string, unknown> } {
  switch (p.regla) {
    case 'exacta': {
      const { tipo, id } = p.referencia;
      if (tipo === 'cheque_girado') return { regla: 'cheque', referenciaTipo: 'pago_proveedor', referenciaId: id, cuentaId: null, detalle: {} };
      if (tipo === 'deposito_cheque') return { regla: 'cheque', referenciaTipo: 'deposito_cheque', referenciaId: id, cuentaId: null, detalle: {} };
      if (tipo === 'movimiento_caja') return { regla: 'deposito', referenciaTipo: 'movimiento_caja', referenciaId: id, cuentaId: null, detalle: {} };
      return { regla: 'exacta', referenciaTipo: tipo, referenciaId: id, cuentaId: null, detalle: {} };
    }
    case 'transbank':
      return { regla: 'transbank', referenciaTipo: 'transbank', referenciaId: p.detalle.fechaVentas, cuentaId: null, detalle: p.detalle };
    case 'rut_en_glosa':
      return { regla: 'rut_en_glosa', referenciaTipo: null, referenciaId: p.detalle.clienteId, cuentaId: null, detalle: p.detalle };
    case 'regla':
      return { regla: 'regla', referenciaTipo: 'regla', referenciaId: p.detalle.reglaId, cuentaId: p.detalle.cuentaId, detalle: p.detalle };
  }
}

/** Quita de los candidatos lo que ya tomó una propuesta, para que dos movimientos no calcen con lo mismo. */
function consumir(c: CandidatosCalce, p: Propuesta, monto: number) {
  if (p.regla === 'exacta') c.documentos = c.documentos.filter((d) => !(d.tipo === p.referencia.tipo && d.id === p.referencia.id));
  if (p.regla === 'transbank') c.tarjetas = c.tarjetas.filter((t) => t.fecha !== p.detalle.fechaVentas);
  if (p.regla === 'rut_en_glosa') {
    const d = c.deudores.find((x) => x.clienteId === p.detalle.clienteId);
    if (d) {
      let resto = monto;
      for (const v of d.ventas) {
        const m = Math.min(resto, v.saldo);
        v.saldo -= m;
        resto -= m;
      }
      d.ventas = d.ventas.filter((v) => v.saldo > 0);
    }
  }
}

@Injectable()
export class ConciliacionService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly cobros: CobrosService,
  ) {}

  calzar(s: Sesion, cuentaId: string) {
    return this.db.tx(s.tenantId, async (q) => ({ propuestas: await this.calzarEn(q, cuentaId) }));
  }

  /** Corre el calce automático sobre los movimientos pendientes de la cuenta. Devuelve cuántas propuestas creó. */
  async calzarEn(q: Q, cuentaId: string): Promise<number> {
    await cuentaTesoreria(q, cuentaId);
    const movimientos = await q<{ id: string; fecha: string; glosa: string; documento: string | null; monto: string }>(
      `SELECT id, fecha::text AS fecha, glosa, documento, monto FROM movimientos_banco WHERE cuenta_tesoreria_id = $1 AND estado = 'pendiente' ORDER BY fecha, orden`,
      [cuentaId],
    );
    if (!movimientos.length) return 0;
    const descartadas = await q<{ movimiento_id: string; regla: string; referencia_id: string | null }>(
      `SELECT movimiento_id, regla, referencia_id FROM conciliaciones WHERE estado = 'descartada' AND movimiento_id = ANY($1::uuid[])`,
      [movimientos.map((m) => m.id)],
    );
    const vetadas = new Set(descartadas.map((d) => `${d.movimiento_id}|${d.regla}|${d.referencia_id ?? ''}`));
    const candidatos = await candidatosDe(q, cuentaId, movimientos[0].fecha, movimientos[movimientos.length - 1].fecha);
    let propuestas = 0;
    for (const m of movimientos) {
      const mov: MovimientoCalce = { id: m.id, fecha: m.fecha, glosa: m.glosa, documento: m.documento, monto: Number(m.monto) };
      const p = proponer(mov, candidatos);
      if (!p) continue;
      const f = fila(p);
      if (vetadas.has(`${m.id}|${f.regla}|${f.referenciaId ?? ''}`)) continue;
      consumir(candidatos, p, mov.monto);
      await q(
        `INSERT INTO conciliaciones (tenant_id, movimiento_id, regla, referencia_tipo, referencia_id, confianza, detalle, cuenta_id)
         VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, $6, $7)`,
        [m.id, f.regla, f.referenciaTipo, f.referenciaId, redondearConfianza(p.confianza), JSON.stringify(f.detalle), f.cuentaId],
      );
      await q(`UPDATE movimientos_banco SET estado = 'propuesto' WHERE id = $1`, [m.id]);
      propuestas++;
    }
    return propuestas;
  }

  /** Candidatos para conciliar a mano un movimiento: lo registrado con el mismo signo, del monto más parecido. */
  candidatos(s: Sesion, movimientoId: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const m = await this.movimiento(q, movimientoId);
      const docs = await documentosDe(q, m.cuenta_tesoreria_id, sumarDias(m.fecha, -60), sumarDias(m.fecha, 30));
      const monto = Number(m.monto);
      const datos = docs
        .filter((d) => Math.sign(d.monto) === Math.sign(monto))
        .sort((a, b) => Math.abs(a.monto - monto) - Math.abs(b.monto - monto) || a.fecha.localeCompare(b.fecha))
        .slice(0, 50)
        .map((d) => ({ tipo: d.tipo, id: d.id, fecha: d.fecha, monto: d.monto, texto: d.texto }));
      return { datos };
    });
  }

  private async movimiento(q: Q, id: string) {
    const [m] = await q<{ id: string; cuenta_tesoreria_id: string; fecha: string; glosa: string; documento: string | null; monto: string; estado: string }>(
      `SELECT id, cuenta_tesoreria_id, fecha::text AS fecha, glosa, documento, monto, estado FROM movimientos_banco WHERE id = $1 FOR UPDATE`,
      [id],
    );
    if (!m) throw new NotFoundException('El movimiento no existe');
    return m;
  }

  /** Confirma en bloque. Devuelve los movimientos que quedaron conciliados. */
  confirmar(s: Sesion, ids: string[]) {
    return this.db.tx(s.tenantId, async (q) => {
      const movimientos: string[] = [];
      for (const id of [...new Set(ids)]) movimientos.push(await this.confirmarEn(q, s, id));
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'conciliacion', entidadId: ids[0], accion: 'confirmar', cambios: { conciliaciones: ids.length }, ip: s.ip,
      });
      const filas = await q(`${SELECT_MOVIMIENTO} WHERE mb.id = ANY($1::uuid[]) ORDER BY mb.fecha, mb.orden`, [movimientos]);
      return { confirmadas: movimientos.length, datos: await movimientosCompletos(q, filas) };
    });
  }

  /** Confirma una conciliación propuesta y aplica su efecto. Devuelve el id del movimiento. */
  async confirmarEn(q: Q, s: Sesion, id: string): Promise<string> {
    const [c] = await q<Record<string, any>>(`SELECT * FROM conciliaciones WHERE id = $1 FOR UPDATE`, [id]);
    if (!c) throw new NotFoundException('La conciliación no existe');
    if (c.estado !== 'propuesta') throw new ConflictException(`La conciliación ya está ${c.estado}`);
    const m = await this.movimiento(q, c.movimiento_id);
    const monto = Number(m.monto);
    let referenciaTipo = c.referencia_tipo as string | null;
    let referenciaId = c.referencia_id as string | null;

    if (c.regla === 'exacta' || c.regla === 'cheque' || c.regla === 'deposito') {
      const tipo: TipoDocumentoCalce = c.regla === 'cheque' && referenciaTipo === 'pago_proveedor' ? 'cheque_girado' : (referenciaTipo as TipoDocumentoCalce);
      const doc = await documentoPorId(q, tipo, referenciaId ?? '');
      if (!doc) throw new ConflictException('Lo que calzaba con el movimiento ya no está vigente: descarta la propuesta');
      if (doc.monto !== monto) throw new ConflictException(`El monto no calza: el movimiento es de ${pesos(monto)} y el documento de ${pesos(doc.monto)}`);
      if (tipo === 'deposito_cheque') await q(`UPDATE cheques SET estado = 'cobrado', actualizado_en = now() WHERE id = $1 AND estado = 'depositado'`, [doc.id]);
      if (tipo === 'cheque_girado') {
        await q(`UPDATE cheques SET estado = 'cobrado', actualizado_en = now() WHERE pago_proveedor_id = $1 AND tipo = 'girado' AND estado = 'en_cartera'`, [doc.id]);
      }
    } else if (c.regla === 'rut_en_glosa') {
      const clienteId = (c.detalle as Record<string, any>).clienteId as string;
      const cobroId = await this.cobros.crearEn(q, s, {
        clienteId, fecha: m.fecha, medio: 'transferencia', cuentaTesoreriaId: m.cuenta_tesoreria_id, monto,
        referencia: (m.documento ?? undefined)?.slice(0, 60), nota: `Conciliación bancaria: ${m.glosa}`.slice(0, 300),
      });
      referenciaTipo = 'cobro';
      referenciaId = cobroId;
    } else if (c.regla === 'regla') {
      await q(`UPDATE reglas_conciliacion SET veces = veces + 1 WHERE id = $1`, [referenciaId]);
    }
    await q(
      `UPDATE conciliaciones SET estado = 'confirmada', confirmada_por = $2, confirmada_en = now(), referencia_tipo = $3, referencia_id = $4 WHERE id = $1`,
      [id, s.usuarioId, referenciaTipo, referenciaId],
    );
    await q(`UPDATE movimientos_banco SET estado = 'conciliado' WHERE id = $1`, [m.id]);
    const asientoId = await contabilizar(q, s.tenantId, { tipo: 'conciliacion', id }, s.usuarioId);
    if (asientoId) await q(`UPDATE conciliaciones SET asiento_id = $2 WHERE id = $1`, [id, asientoId]);
    return m.id;
  }

  /** Conciliación manual: con un documento o contra una cuenta contable (y aprende la regla). Queda confirmada. */
  conciliar(s: Sesion, movimientoId: string, d: z.infer<typeof ConciliarSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const m = await this.movimiento(q, movimientoId);
      if (m.estado === 'conciliado') throw new ConflictException('El movimiento ya está conciliado');
      await q(`UPDATE conciliaciones SET estado = 'descartada' WHERE movimiento_id = $1 AND estado = 'propuesta'`, [m.id]);
      let valores: [string, string | null, string | null, string | null, Record<string, unknown>];
      if ('referencia' in d) {
        const doc = await documentoPorId(q, d.referencia.tipo, d.referencia.id);
        if (!doc) throw new NotFoundException('El documento no existe o ya no está vigente');
        if (doc.monto !== Number(m.monto)) {
          throw new BadRequestException(`El monto no calza: el movimiento es de ${pesos(Number(m.monto))} y el documento de ${pesos(doc.monto)}`);
        }
        const tipoRef = doc.tipo === 'cheque_girado' ? 'pago_proveedor' : doc.tipo;
        const [usado] = await q(
          `SELECT 1 FROM conciliaciones WHERE referencia_tipo = $1 AND referencia_id = $2 AND estado IN ('propuesta', 'confirmada')`,
          [tipoRef, doc.id],
        );
        if (usado) throw new ConflictException('Ese documento ya está conciliado con otro movimiento');
        const regla = doc.tipo === 'cheque_girado' || doc.tipo === 'deposito_cheque' ? 'cheque' : doc.tipo === 'movimiento_caja' ? 'deposito' : 'manual';
        valores = [regla, tipoRef, doc.id, null, {}];
      } else {
        const [cuenta] = await q<{ imputable: boolean; activa: boolean; codigo: string }>(`SELECT imputable, activa, codigo FROM cuentas WHERE id = $1`, [d.cuentaId]);
        if (!cuenta) throw new NotFoundException('La cuenta contable no existe');
        if (!cuenta.imputable || !cuenta.activa) throw new BadRequestException(`La cuenta ${cuenta.codigo} no es imputable o está inactiva`);
        valores = ['manual', 'asiento', null, d.cuentaId, { glosa: d.glosa }];
        const patron = normalizarGlosa(m.glosa);
        if (d.aprender && patron.length >= 2) {
          await q(
            `INSERT INTO reglas_conciliacion (tenant_id, patron, cuenta_id) VALUES (current_setting('app.tenant_id')::uuid, $1, $2)
             ON CONFLICT (tenant_id, patron) DO UPDATE SET cuenta_id = EXCLUDED.cuenta_id, veces = reglas_conciliacion.veces + 1`,
            [patron.slice(0, 200), d.cuentaId],
          );
        }
      }
      const [c] = await q<{ id: string }>(
        `INSERT INTO conciliaciones (tenant_id, movimiento_id, regla, referencia_tipo, referencia_id, cuenta_id, detalle, confianza)
         VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, $6, 1) RETURNING id`,
        [m.id, valores[0], valores[1], valores[2], valores[3], JSON.stringify(valores[4])],
      );
      await this.confirmarEn(q, s, c.id);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'conciliacion', entidadId: c.id, accion: 'conciliar_manual',
        cambios: { movimientoId: m.id, regla: valores[0], referencia: valores[2], cuentaId: valores[3] }, ip: s.ip,
      });
      const filas = await q(`${SELECT_MOVIMIENTO} WHERE mb.id = $1`, [m.id]);
      return (await movimientosCompletos(q, filas))[0];
    });
  }

  descartar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [c] = await q<{ estado: string; movimiento_id: string }>(`SELECT estado, movimiento_id FROM conciliaciones WHERE id = $1 FOR UPDATE`, [id]);
      if (!c) throw new NotFoundException('La conciliación no existe');
      if (c.estado !== 'propuesta') throw new ConflictException('Solo se descarta una propuesta: si ya está confirmada, deshazla');
      await q(`UPDATE conciliaciones SET estado = 'descartada' WHERE id = $1`, [id]);
      await q(`UPDATE movimientos_banco SET estado = 'pendiente' WHERE id = $1 AND estado = 'propuesto'`, [c.movimiento_id]);
      const filas = await q(`${SELECT_MOVIMIENTO} WHERE mb.id = $1`, [c.movimiento_id]);
      return (await movimientosCompletos(q, filas))[0];
    });
  }

  /**
   * Deshace una conciliación confirmada: reversa el asiento que haya creado, devuelve los cheques a su estado anterior y
   * deja el movimiento pendiente. El cobro creado desde un RUT en la glosa se mantiene (es un cobro real); se anula en
   * Cobranza si corresponde.
   */
  deshacer(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [c] = await q<Record<string, any>>(`SELECT * FROM conciliaciones WHERE id = $1 FOR UPDATE`, [id]);
      if (!c) throw new NotFoundException('La conciliación no existe');
      if (c.estado !== 'confirmada') throw new ConflictException('Solo se deshace una conciliación confirmada');
      await q(`UPDATE conciliaciones SET estado = 'descartada' WHERE id = $1`, [id]);
      if (c.asiento_id) {
        await anularContabilizacion(q, s.tenantId, { tipo: 'conciliacion', id }, { glosa: 'Conciliación bancaria deshecha', usuarioId: s.usuarioId });
      }
      if (c.regla === 'cheque' && c.referencia_tipo === 'deposito_cheque') {
        await q(`UPDATE cheques SET estado = 'depositado', actualizado_en = now() WHERE id = $1 AND estado = 'cobrado'`, [c.referencia_id]);
      }
      if (c.regla === 'cheque' && c.referencia_tipo === 'pago_proveedor') {
        await q(`UPDATE cheques SET estado = 'en_cartera', actualizado_en = now() WHERE pago_proveedor_id = $1 AND tipo = 'girado' AND estado = 'cobrado'`, [c.referencia_id]);
      }
      if (c.regla === 'regla') await q(`UPDATE reglas_conciliacion SET veces = GREATEST(veces - 1, 1) WHERE id = $1`, [c.referencia_id]);
      await q(`UPDATE movimientos_banco SET estado = 'pendiente' WHERE id = $1`, [c.movimiento_id]);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'conciliacion', entidadId: id, accion: 'deshacer', cambios: { regla: c.regla, asientoId: c.asiento_id }, ip: s.ip,
      });
      const filas = await q(`${SELECT_MOVIMIENTO} WHERE mb.id = $1`, [c.movimiento_id]);
      return (await movimientosCompletos(q, filas))[0];
    });
  }

  ignorar(s: Sesion, movimientoId: string, motivo: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const m = await this.movimiento(q, movimientoId);
      if (m.estado === 'conciliado') throw new ConflictException('El movimiento está conciliado: deshaz la conciliación antes de ignorarlo');
      await q(`UPDATE conciliaciones SET estado = 'descartada' WHERE movimiento_id = $1 AND estado = 'propuesta'`, [m.id]);
      await q(`UPDATE movimientos_banco SET estado = 'ignorado', motivo_ignorado = $2 WHERE id = $1`, [m.id, motivo]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'movimiento_banco', entidadId: m.id, accion: 'ignorar', cambios: { motivo }, ip: s.ip });
      const filas = await q(`${SELECT_MOVIMIENTO} WHERE mb.id = $1`, [m.id]);
      return (await movimientosCompletos(q, filas))[0];
    });
  }
}

