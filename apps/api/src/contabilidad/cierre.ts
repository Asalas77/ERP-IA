import { calcularPeriodo } from '../activos/calculo';
import { finDeMes } from '../activos/depreciacion';
import { calcularAjustes } from '../ajustes/calculo';
import { Q } from '../comun/db.service';
import type { ResultadoCuadratura } from '../impuestos/rcv';
import { estadoDiferencias, usaMonedaExtranjera } from '../monedas/diferencias';

/**
 * Lista de verificación del cierre de un mes. Cada verificación lee las tablas reales y dice si impide cerrar
 * (`bloquea`). Una verificación que no aplica a la empresa (por ejemplo, sin cuentas de tesorería) queda ok con un
 * detalle neutro; las que llegan con hitos futuros quedan como no_aplica.
 */

export type EstadoVerificacion = 'ok' | 'pendiente' | 'advertencia' | 'no_aplica';

export interface Verificacion {
  clave: string;
  titulo: string;
  estado: EstadoVerificacion;
  bloquea: boolean;
  detalle: string;
  enlace: string | null;
}

const mesTexto = (anio: number, mes: number) => `${String(mes).padStart(2, '0')}-${anio}`;
const plural = (n: number, singular: string, varios: string) => `${n} ${n === 1 ? singular : varios}`;

/** Texto del aviso del F29 (el mismo de antes del hito C5.1). */
export const avisoF29 = (anio: number, mes: number) => `El F29 de ${mesTexto(anio, mes)} no está presentado: preséntalo en sii.cl y anótalo en Impuestos`;

/** La verificación pasa: ok o no_aplica. */
export const pasa = (v: Verificacion) => v.estado === 'ok' || v.estado === 'no_aplica';

export async function verificarCierre(q: Q, anio: number, mes: number): Promise<Verificacion[]> {
  const periodo = `${anio}-${String(mes).padStart(2, '0')}`;
  const desde = `${periodo}-01`;
  const hasta = finDeMes(periodo);
  const v: Verificacion[] = [];

  // Mes anterior: el primer mes anterior con asientos que sigue abierto (la regla de siempre de cerrarPeriodo).
  const [abierto] = await q<{ anio: number; mes: number }>(
    `SELECT p.anio, p.mes FROM periodos p
      WHERE p.estado = 'abierto' AND (p.anio * 100 + p.mes) < $1
        AND EXISTS (SELECT 1 FROM asientos a WHERE a.anio = p.anio AND extract(month FROM a.fecha) = p.mes)
      ORDER BY p.anio, p.mes LIMIT 1`,
    [anio * 100 + mes],
  );
  v.push({
    clave: 'mes_anterior', titulo: 'Meses anteriores cerrados', estado: abierto ? 'pendiente' : 'ok', bloquea: true,
    detalle: abierto ? `Antes cierra ${mesTexto(Number(abierto.anio), Number(abierto.mes))}: tiene asientos y sigue abierto` : 'Los meses anteriores con asientos están cerrados',
    enlace: '/contabilidad/cierre',
  });

  // Turnos de caja abiertos que empezaron en el mes o antes: sus ventas aún no tienen asiento.
  const [{ turnos }] = await q<{ turnos: number }>(
    `SELECT count(*)::int AS turnos FROM turnos_caja WHERE estado = 'abierto' AND (abierto_en AT TIME ZONE 'America/Santiago')::date <= $1::date`,
    [hasta],
  );
  v.push({
    clave: 'turnos', titulo: 'Cajas cerradas', estado: turnos ? 'pendiente' : 'ok', bloquea: true,
    detalle: turnos ? `${plural(turnos, 'turno sigue abierto', 'turnos siguen abiertos')}: ciérralos para contabilizar sus ventas` : 'No hay turnos de caja abiertos del mes',
    enlace: '/turnos',
  });

  // Documentos de proveedores del mes sin revisar.
  const [{ compras }] = await q<{ compras: number }>(
    `SELECT count(*)::int AS compras FROM compras WHERE estado = 'por_revisar' AND COALESCE(periodo_tributario, to_char(fecha_emision, 'YYYY-MM')) = $1`,
    [periodo],
  );
  v.push({
    clave: 'compras', titulo: 'Documentos de proveedores revisados', estado: compras ? 'advertencia' : 'ok', bloquea: false,
    detalle: compras ? `${plural(compras, 'documento de proveedor sigue por revisar', 'documentos de proveedores siguen por revisar')}` : 'No hay documentos del mes por revisar',
    enlace: '/compras?estado=por_revisar',
  });

  // Movimientos bancarios del mes sin conciliar, por cuenta de tesorería activa.
  const [{ cuentas }] = await q<{ cuentas: number }>(`SELECT count(*)::int AS cuentas FROM cuentas_tesoreria WHERE activa`);
  const bancos = await q<{ nombre: string; n: number }>(
    `SELECT ct.nombre, count(*)::int AS n FROM movimientos_banco m JOIN cuentas_tesoreria ct ON ct.id = m.cuenta_tesoreria_id
      WHERE ct.activa AND m.estado IN ('pendiente', 'propuesto') AND m.fecha BETWEEN $1::date AND $2::date
      GROUP BY ct.nombre ORDER BY ct.nombre`,
    [desde, hasta],
  );
  v.push({
    clave: 'bancos', titulo: 'Bancos conciliados', estado: bancos.length ? 'advertencia' : 'ok', bloquea: false,
    detalle: !cuentas
      ? 'La empresa no tiene cuentas de tesorería'
      : bancos.length
        ? `Movimientos sin conciliar: ${bancos.map((b) => `${b.nombre}, ${b.n}`).join('; ')}`
        : 'No hay movimientos del mes sin conciliar',
    enlace: '/tesoreria/conciliacion',
  });

  v.push(await verificarRcv(q, periodo));

  // Depreciación: si hay activos que deprecian en el mes, su asiento debe estar generado.
  const [generada] = await q<{ numero: number; anio: number }>(
    `SELECT numero, anio FROM asientos WHERE origen = 'depreciacion' AND origen_id = $1 AND vigente AND tipo <> 'reversa'`,
    [periodo],
  );
  const pendientes = generada ? [] : await calcularPeriodo(q, periodo);
  v.push({
    clave: 'depreciacion', titulo: 'Depreciación del mes', estado: pendientes.length ? 'pendiente' : 'ok', bloquea: true,
    detalle: generada
      ? `Generada en el asiento N° ${generada.numero}/${generada.anio}`
      : pendientes.length
        ? `${plural(pendientes.length, 'activo deprecia', 'activos deprecian')} en ${mesTexto(anio, mes)} y falta generar su depreciación`
        : 'No hay activos que depreciar en el mes',
    enlace: '/activos/depreciacion',
  });

  v.push(await verificarAjustes(q, periodo));

  const [f29] = await q(`SELECT 1 FROM declaraciones WHERE formulario = 'F29' AND periodo = $1 AND estado IN ('presentada', 'pagada')`, [periodo]);
  v.push({
    clave: 'f29', titulo: 'F29 presentado', estado: f29 ? 'ok' : 'advertencia', bloquea: false,
    detalle: f29 ? `El F29 de ${mesTexto(anio, mes)} está presentado` : avisoF29(anio, mes), enlace: `/impuestos/f29/${periodo}`,
  });

  v.push({ clave: 'remuneraciones', titulo: 'Remuneraciones contabilizadas', estado: 'no_aplica', bloquea: false, detalle: 'Llega con la integración de RRHH (C6)', enlace: null });
  v.push(await verificarDiferencias(q, periodo));
  return v;
}

/**
 * Diferencias de cambio del mes (hito C7.1): advertencia si hay un ajuste pendiente de registrar. No bloquea, como los
 * ajustes IFRS. Sin nada en moneda extranjera no aplica. Conserva la clave `tipo_cambio` de la lista original.
 */
async function verificarDiferencias(q: Q, periodo: string): Promise<Verificacion> {
  const base = { clave: 'tipo_cambio', titulo: 'Diferencias de cambio registradas', bloquea: false, enlace: `/contabilidad/diferencias-cambio?periodo=${periodo}` };
  if (!(await usaMonedaExtranjera(q, finDeMes(periodo)))) {
    return { ...base, estado: 'no_aplica', detalle: 'La empresa no tiene saldos en moneda extranjera ni en UF', enlace: null };
  }
  await q('SAVEPOINT verificar_diferencias');
  try {
    const r = await estadoDiferencias(q, periodo);
    await q('RELEASE SAVEPOINT verificar_diferencias');
    if (r.estado === 'registrado') return { ...base, estado: 'ok', detalle: `Registradas en el asiento N° ${r.asiento!.numero}/${r.asiento!.anio}` };
    if (r.estado === 'sin_cambios') {
      return { ...base, estado: r.advertencias.length ? 'advertencia' : 'ok', detalle: r.advertencias[0] ?? 'No hay diferencias de cambio que registrar' };
    }
    return { ...base, estado: 'advertencia', detalle: `Falta registrar el ajuste de diferencias de cambio del mes${r.advertencias.length ? ` (${r.advertencias[0]})` : ''}` };
  } catch (e) {
    await q('ROLLBACK TO SAVEPOINT verificar_diferencias');
    return { ...base, estado: 'advertencia', detalle: `No se pudieron calcular las diferencias de cambio: ${(e as Error).message}` };
  }
}

/**
 * Ajustes IFRS del mes (hito C5.2): advertencia si algún tipo tiene un ajuste distinto de 0 sin registrar. No bloquea:
 * el libro tributario no los necesita y el contador puede registrarlos antes de emitir los estados.
 */
async function verificarAjustes(q: Q, periodo: string): Promise<Verificacion> {
  const base = { clave: 'ajustes_ifrs', titulo: 'Ajustes IFRS registrados', bloquea: false, enlace: `/contabilidad/ajustes?periodo=${periodo}` };
  // Un punto de guardado: si el cálculo falla, la transacción del cierre sigue utilizable.
  await q('SAVEPOINT verificar_ajustes');
  try {
    const [{ tenant }] = await q<{ tenant: string }>(`SELECT current_setting('app.tenant_id', true) AS tenant`);
    const { ajustes } = await calcularAjustes(q, tenant, periodo, { simular: true });
    await q('RELEASE SAVEPOINT verificar_ajustes');
    const pendientes = ajustes.filter((a) => a.estado === 'pendiente');
    if (!pendientes.length) return { ...base, estado: 'ok', detalle: 'Los ajustes IFRS del mes están registrados o no hay ajustes que hacer' };
    return { ...base, estado: 'advertencia', detalle: `Falta registrar: ${pendientes.map((a) => a.titulo.toLowerCase()).join(', ')}` };
  } catch (e) {
    await q('ROLLBACK TO SAVEPOINT verificar_ajustes');
    // Sin una cuenta configurada (o cualquier dato que impida el cálculo) no se detiene el cierre.
    return { ...base, estado: 'advertencia', detalle: `No se pudieron calcular los ajustes IFRS: ${(e as Error).message}` };
  }
}

/**
 * Cuadratura del RCV del período: aplica a las compras si hay documentos de proveedores con folio, y a las ventas si
 * hay documentos tributarios emitidos. Sin importar: pendiente (no bloquea); con diferencias: advertencia.
 */
async function verificarRcv(q: Q, periodo: string): Promise<Verificacion> {
  const [usa] = await q<{ compras: boolean; ventas: boolean }>(
    // Rangos de fechas (no to_char) para que usen los índices por fecha.
    `SELECT EXISTS (SELECT 1 FROM compras WHERE folio IS NOT NULL AND estado <> 'anulada' AND tipo <> 'factura_extranjera'
                     AND (periodo_tributario = $1
                          OR (periodo_tributario IS NULL AND fecha_emision >= ($1::text || '-01')::date
                              AND fecha_emision < (($1::text || '-01')::date + interval '1 month')))) AS compras,
            EXISTS (SELECT 1 FROM documentos WHERE estado <> 'por_emitir' AND tipo_dte <> 52
                     AND fecha_emision >= ($1::text || '-01')::date AND fecha_emision < (($1::text || '-01')::date + interval '1 month')) AS ventas`,
    [periodo],
  );
  const base = { clave: 'rcv', titulo: 'Registro de Compras y Ventas cuadrado', bloquea: false, enlace: `/impuestos/rcv?periodo=${periodo}` };
  const tipos = (['compras', 'ventas'] as const).filter((t) => usa[t]);
  if (!tipos.length) return { ...base, estado: 'ok', detalle: 'Sin documentos tributarios en el período' };
  const sinImportar: string[] = [];
  const conDiferencias: string[] = [];
  for (const tipo of tipos) {
    const [c] = await q<{ resultado: ResultadoCuadratura }>(
      `SELECT resultado FROM rcv_cuadraturas WHERE tipo = $1 AND periodo = $2 ORDER BY calculada_en DESC, id LIMIT 1`,
      [tipo, periodo],
    );
    if (!c) {
      sinImportar.push(tipo);
      continue;
    }
    const r = c.resultado.resumen;
    const boletas = (c.resultado.boletas ?? []).filter((b) => b.sii.cantidad !== b.erp.cantidad || b.sii.total !== b.erp.total).length;
    const n = r.soloSii + r.soloErp + r.distintos + boletas;
    if (n) conDiferencias.push(`${tipo}: ${plural(n, 'diferencia', 'diferencias')}`);
  }
  if (sinImportar.length) {
    return { ...base, estado: 'pendiente', detalle: `No se ha importado el RCV de ${sinImportar.join(' ni de ')}${conDiferencias.length ? `; ${conDiferencias.join('; ')}` : ''}` };
  }
  if (conDiferencias.length) return { ...base, estado: 'advertencia', detalle: `Con diferencias en ${conDiferencias.join('; ')}` };
  return { ...base, estado: 'ok', detalle: 'Compras y ventas cuadradas con el SII' };
}
