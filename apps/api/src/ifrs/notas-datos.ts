import { Q } from '../comun/db.service';
import { SIN_CIERRES } from '../contabilidad/estados.service';
import type { ArrendamientosNota, DatosNotas, InversionNota, RevisionNota } from '../contabilidad/notas';

/** Cuenta por defecto de una clave de la determinación (null si la clave aún no tiene cuenta). */
async function cuentaDe(q: Q, clave: string): Promise<string | null> {
  const [f] = await q<{ cuenta_id: string }>(`SELECT cuenta_id FROM determinacion_cuentas WHERE clave = $1 AND referencia_id IS NULL LIMIT 1`, [clave]);
  return f?.cuenta_id ?? null;
}

/** Saldo deudor IFRS de una cuenta al cierre de `hasta` y su movimiento deudor desde `desde` (0 sin cuenta). */
async function saldoIfrs(q: Q, cuentaId: string | null, desde: string, hasta: string): Promise<{ saldo: number; movimiento: number }> {
  if (!cuentaId) return { saldo: 0, movimiento: 0 };
  const [r] = await q<{ saldo: string; movimiento: string }>(
    `SELECT COALESCE(sum(l.debe - l.haber), 0) AS saldo, COALESCE(sum(l.debe - l.haber) FILTER (WHERE a.fecha >= $2::date), 0) AS movimiento
       FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id
      WHERE l.cuenta_id = $1 AND l.libro IN ('ambos', 'ifrs') AND a.fecha <= $3::date AND ${SIN_CIERRES}`,
    [cuentaId, desde, hasta],
  );
  return { saldo: Number(r.saldo), movimiento: Number(r.movimiento) };
}

const existe = async (q: Q, tabla: string) => !!(await q<{ t: string | null }>(`SELECT to_regclass($1) AS t`, [tabla]))[0]?.t;

/** Arrendamientos para la nota (tablas de la parte A del hito C9.3). null si la base aún no las tiene. */
async function arrendamientos(q: Q, desde: string, hasta: string): Promise<ArrendamientosNota | null> {
  if (!(await existe(q, 'arrendamientos'))) return null;
  const contratos = await q<{
    codigo: string; descripcion: string; tipo: string; tratamiento: 'derecho_uso' | 'gasto'; fecha_inicio: string; fecha_reconocimiento: string; plazo_meses: number; moneda: string;
    cuota: string; estado: string; fecha_termino: string | null;
  }>(
    `SELECT codigo, descripcion, tipo, tratamiento, fecha_inicio::text AS fecha_inicio, fecha_reconocimiento::text AS fecha_reconocimiento, plazo_meses, moneda, cuota, estado,
            fecha_termino::text AS fecha_termino
       FROM arrendamientos
      WHERE fecha_inicio <= $2::date AND (fecha_termino IS NULL OR fecha_termino >= $1::date)
      ORDER BY codigo`,
    [desde, hasta],
  );
  const mes = (f: string) => Number(f.slice(0, 4)) * 12 + Number(f.slice(5, 7)) - 1;
  const [derecho, depAcumulada, corriente, noCorriente, depGasto] = await Promise.all(
    ['activo_derecho_uso', 'depreciacion_acumulada_derecho_uso', 'pasivo_arrendamiento_corriente', 'pasivo_arrendamiento_no_corriente', 'depreciacion_derecho_uso'].map(async (c) =>
      saldoIfrs(q, await cuentaDe(q, c), desde, hasta),
    ),
  );
  let intereses = 0;
  if (await existe(q, 'arrendamiento_ajustes')) {
    const [r] = await q<{ interes: string }>(
      `SELECT COALESCE(sum(x.interes), 0) AS interes FROM arrendamiento_ajustes x JOIN asientos a ON a.id = x.asiento_id
        WHERE a.vigente AND x.periodo BETWEEN $1 AND $2`,
      [desde.slice(0, 7), hasta.slice(0, 7)],
    );
    intereses = Number(r.interes);
  }
  return {
    contratos: contratos.map((c) => ({
      codigo: c.codigo, descripcion: c.descripcion, tipo: c.tipo, tratamiento: c.tratamiento, inicio: c.fecha_inicio, plazoMeses: Number(c.plazo_meses), moneda: c.moneda,
      cuota: Number(c.cuota), estado: c.estado,
    })),
    derechoUso: { bruto: derecho.saldo, depreciacion: -depAcumulada.saldo },
    pasivo: { corriente: -corriente.saldo, noCorriente: -noCorriente.saldo },
    gastoAnio: { depreciacion: depGasto.movimiento, intereses },
    gastos: contratos
      .filter((c) => c.tratamiento === 'gasto')
      .map((c) => {
        // Meses del ejercicio con cuota: desde el reconocimiento (o el 1-1) hasta el fin del plazo, el término o la fecha.
        const inicio = Math.max(mes(c.fecha_reconocimiento), mes(desde));
        const fin = Math.min(mes(c.fecha_inicio) + Number(c.plazo_meses) - 1, mes(c.fecha_termino ?? hasta), mes(hasta));
        return { codigo: c.codigo, descripcion: c.descripcion, moneda: c.moneda, cuota: Number(c.cuota), meses: Math.max(0, fin - inicio + 1) };
      }),
  };
}

/** Supuestos vigentes de la indemnización (parte A), si hay trabajadores con indemnización. */
async function indemnizacion(q: Q, hasta: string): Promise<DatosNotas['indemnizacion']> {
  if (!(await existe(q, 'indemnizacion_trabajadores'))) return null;
  const [{ n }] = await q<{ n: number }>(
    `SELECT count(*)::int AS n FROM indemnizacion_trabajadores WHERE fecha_ingreso <= $1::date AND (fecha_retiro IS NULL OR fecha_retiro > $1::date)`,
    [hasta],
  );
  if (!n) return null;
  const [s] = await q<{ tasa_descuento: string; rotacion: string; crecimiento_salarial: string; edad_retiro: number }>(
    `SELECT tasa_descuento, rotacion, crecimiento_salarial, edad_retiro FROM indemnizacion_supuestos WHERE vigente_desde <= $1::date ORDER BY vigente_desde DESC, creado_en DESC LIMIT 1`,
    [hasta],
  );
  return s
    ? { tasaDescuento: Number(s.tasa_descuento), rotacion: Number(s.rotacion), crecimientoSalarial: Number(s.crecimiento_salarial), edadRetiro: Number(s.edad_retiro), porDefecto: false, trabajadores: n }
    : { tasaDescuento: 5, rotacion: 10, crecimientoSalarial: 2, edadRetiro: 65, porDefecto: true, trabajadores: n };
}

/**
 * Datos del hito C9.3 para las notas: revisiones de activos (nota ppe), arrendamientos, supuestos de la indemnización
 * (nota provisiones) y mediciones a valor razonable.
 */
export async function datosIfrsNotas(q: Q, desde: string, hasta: string): Promise<Pick<DatosNotas, 'revisiones' | 'arrendamientos' | 'indemnizacion' | 'valorRazonable'>> {
  const revisiones = await q<{ clase: string; tipo: RevisionNota['tipo']; fecha: string; diferencia: string; vigente: boolean }>(
    `SELECT c.nombre AS clase, r.tipo, r.fecha::text AS fecha, r.valor_nuevo - r.valor_libros_antes AS diferencia,
            (a.fecha_baja IS NULL OR a.fecha_baja > $1::date) AS vigente
       FROM activo_revisiones r JOIN activos a ON a.id = r.activo_id JOIN clases_activo c ON c.id = a.clase_id
      WHERE NOT r.anulada AND r.tipo <> 'vida_util' AND r.valor_nuevo <> r.valor_libros_antes AND r.fecha <= $1::date
      ORDER BY r.fecha`,
    [hasta],
  );
  const inversiones = await q<{ id: string; nombre: string; tipo: string; nivel: number; tecnica: string | null; cambios_en: 'resultado' | 'ori'; fecha: string | null; valor: string | null }>(
    `SELECT i.id, i.nombre, i.tipo, i.nivel, i.tecnica, i.cambios_en, v.fecha::text AS fecha, v.valor_razonable AS valor
       FROM inversiones_valor_razonable i
       LEFT JOIN LATERAL (SELECT fecha, valor_razonable FROM inversion_valorizaciones x WHERE x.inversion_id = i.id AND NOT x.anulada AND x.fecha <= $1::date
                           ORDER BY x.fecha DESC, x.creado_en DESC LIMIT 1) v ON true
      WHERE i.estado = 'vigente' AND v.fecha IS NOT NULL
      ORDER BY i.nivel, i.nombre`,
    [hasta],
  );
  // Activos en uso cuya última revaluación vigente es hasta la fecha.
  const revaluados = await q<{ activo: string; clase: string; nivel: number | null; fecha: string; valor: string; fuente: string | null }>(
    `SELECT DISTINCT ON (a.id) a.codigo || ' ' || a.descripcion AS activo, c.nombre AS clase, r.nivel_valor_razonable AS nivel, r.fecha::text AS fecha, r.valor_nuevo AS valor, r.fuente
       FROM activo_revisiones r JOIN activos a ON a.id = r.activo_id JOIN clases_activo c ON c.id = a.clase_id
      WHERE NOT r.anulada AND r.tipo = 'revaluacion' AND r.fecha <= $1::date AND (a.fecha_baja IS NULL OR a.fecha_baja > $1::date)
      ORDER BY a.id, r.fecha DESC, r.creado_en DESC`,
    [hasta],
  );
  return {
    revisiones: revisiones.map((r) => ({ clase: r.clase, tipo: r.tipo, fecha: r.fecha, diferencia: Number(r.diferencia), vigente: r.vigente })),
    arrendamientos: await arrendamientos(q, desde, hasta),
    indemnizacion: await indemnizacion(q, hasta),
    valorRazonable: {
      inversiones: inversiones.map(
        (i): InversionNota => ({ nombre: i.nombre, tipo: i.tipo, nivel: Number(i.nivel), tecnica: i.tecnica, cambiosEn: i.cambios_en, valor: Number(i.valor), fecha: i.fecha }),
      ),
      activos: revaluados
        .sort((a, b) => a.activo.localeCompare(b.activo, 'es'))
        .map((a) => ({ activo: a.activo, clase: a.clase, nivel: a.nivel === null ? null : Number(a.nivel), fecha: a.fecha, valor: Number(a.valor), fuente: a.fuente })),
    },
  };
}
