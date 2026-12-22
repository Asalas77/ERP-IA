import { finDeMes } from '../activos/depreciacion';
import { fechaIso } from '../comun/fechas';
import type { Borrador, Contexto } from './automaticos';
import type { Extras, Partida } from './motor';
import type { ClaveDeterminacion } from './plan';

/** Montos de un mismo concepto en cada libro. */
interface PorLibro {
  ifrs: number;
  tributario: number;
}

/**
 * Agrega un concepto con su monto en cada libro: una sola línea (ambos libros) si los montos coinciden, o una línea
 * IFRS y otra tributaria si difieren.
 */
async function porLibro(p: Partida, lado: 'debe' | 'haber', clave: ClaveDeterminacion, m: PorLibro, extras: Extras & { referenciaId?: string | null } = {}) {
  if (m.ifrs === m.tributario) {
    await p[lado](clave, m.ifrs, extras);
    return;
  }
  await p[lado](clave, m.ifrs, { ...extras, libro: 'ifrs' });
  await p[lado](clave, m.tributario, { ...extras, libro: 'tributario' });
}

/** Alta manual de un activo: Debe la cuenta de su clase (activo fijo) / Haber la contrapartida elegida. */
export async function deAltaActivo(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [a] = await ctx.q<{ codigo: string; descripcion: string; clase_id: string; valor_compra: string; fecha_alta: string; compra_id: string | null; contrapartida_cuenta_id: string | null }>(
    `SELECT codigo, descripcion, clase_id, valor_compra, fecha_alta::text AS fecha_alta, compra_id, contrapartida_cuenta_id FROM activos WHERE id = $1`,
    [id],
  );
  // El activo que viene de una compra ya quedó cargado en el asiento de la compra.
  if (!a || a.compra_id || !a.contrapartida_cuenta_id) return null;
  const p = ctx.partida();
  const valor = Number(a.valor_compra);
  await p.debe('activo_fijo', valor, { referenciaId: a.clase_id });
  await p.haber({ cuentaId: a.contrapartida_cuenta_id }, valor);
  return { fecha: a.fecha_alta, glosa: `Alta del activo ${a.codigo}: ${a.descripcion}`, partida: p };
}

/**
 * Baja de un activo: Debe depreciación acumulada por lo depreciado y pérdida en bajas por el valor libro; Haber activo
 * fijo por el valor. Lo depreciado (y el valor libro) difiere entre los libros: esas líneas se separan por libro.
 */
export async function deBajaActivo(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [a] = await ctx.q<{ codigo: string; descripcion: string; clase_id: string; valor_compra: string; fecha_baja: string | null; estado: string; centro_costo_id: string | null; sucursal_id: string; motivo_baja: string | null }>(
    `SELECT codigo, descripcion, clase_id, valor_compra, fecha_baja::text AS fecha_baja, estado, centro_costo_id, sucursal_id, motivo_baja FROM activos WHERE id = $1`,
    [id],
  );
  if (!a || a.estado !== 'dado_de_baja' || !a.fecha_baja) return null;
  const [d] = await ctx.q<{ ifrs: string; tributario: string }>(
    `SELECT COALESCE(sum(monto) FILTER (WHERE libro = 'ifrs'), 0) AS ifrs, COALESCE(sum(monto) FILTER (WHERE libro = 'tributario'), 0) AS tributario
       FROM depreciaciones WHERE activo_id = $1`,
    [id],
  );
  const valor = Number(a.valor_compra);
  const acumulada = { ifrs: Number(d.ifrs), tributario: Number(d.tributario) };
  // Hito C9.3: el valor libros IFRS incluye el deterioro acumulado neto y la revaluación neta del activo (solo IFRS). El
  // superávit de revaluación queda en el patrimonio (su traspaso a resultados acumulados lo decide el contador).
  const [r] = await ctx.q<{ deterioro: string; revaluacion: string }>(
    `SELECT COALESCE(sum(valor_libros_antes - valor_nuevo) FILTER (WHERE tipo IN ('deterioro', 'reversion')), 0) AS deterioro,
            COALESCE(sum(valor_nuevo - valor_libros_antes) FILTER (WHERE tipo = 'revaluacion'), 0) AS revaluacion
       FROM activo_revisiones WHERE activo_id = $1 AND NOT anulada`,
    [id],
  );
  const deterioro = Number(r?.deterioro ?? 0), revaluacion = Number(r?.revaluacion ?? 0);
  const centroCostoId = a.centro_costo_id ?? (await ctx.centroDeSucursal(a.sucursal_id));
  const p = ctx.partida();
  await porLibro(p, 'debe', 'depreciacion_acumulada', acumulada, { referenciaId: a.clase_id });
  if (deterioro) await p.debe('deterioro_acumulado_ppe', deterioro, { libro: 'ifrs' });
  if (revaluacion) await p.haber('revaluacion_ppe', revaluacion, { libro: 'ifrs' });
  await porLibro(p, 'debe', 'perdida_activos', { ifrs: valor - acumulada.ifrs - deterioro + revaluacion, tributario: valor - acumulada.tributario }, { centroCostoId });
  await p.haber('activo_fijo', valor, { referenciaId: a.clase_id });
  return { fecha: fechaIso(a.fecha_baja)!, glosa: `Baja del activo ${a.codigo}: ${a.descripcion}${a.motivo_baja ? ` (${a.motivo_baja})` : ''}`.slice(0, 300), partida: p };
}

/**
 * Depreciación de un mes (id = AAAA-MM), desde las filas guardadas en `depreciaciones`: Debe el gasto por depreciación
 * (con el centro de costo de cada activo) / Haber la depreciación acumulada de cada clase, con líneas IFRS y tributarias
 * separadas cuando los montos difieren. Fechado el último día del mes.
 */
export async function deDepreciacion(ctx: Contexto, periodo: string): Promise<Borrador | null> {
  const filas = await ctx.q<{ activo_id: string; clase_id: string; centro_costo_id: string | null; sucursal_id: string; libro: 'ifrs' | 'tributario'; monto: string }>(
    `SELECT d.activo_id, a.clase_id, a.centro_costo_id, a.sucursal_id, d.libro, sum(d.monto) AS monto
       FROM depreciaciones d JOIN activos a ON a.id = d.activo_id
      WHERE d.periodo = $1 GROUP BY d.activo_id, a.clase_id, a.centro_costo_id, a.sucursal_id, d.libro`,
    [periodo],
  );
  if (!filas.length) return null;
  const gasto = new Map<string, PorLibro>();
  const acumulada = new Map<string, PorLibro>();
  const sumar = (mapa: Map<string, PorLibro>, llave: string, libro: 'ifrs' | 'tributario', monto: number) => {
    const m = mapa.get(llave) ?? { ifrs: 0, tributario: 0 };
    m[libro] += monto;
    mapa.set(llave, m);
  };
  for (const f of filas) {
    const centro = f.centro_costo_id ?? (await ctx.centroDeSucursal(f.sucursal_id)) ?? '';
    sumar(gasto, centro, f.libro, Number(f.monto));
    sumar(acumulada, f.clase_id, f.libro, Number(f.monto));
  }
  const p = ctx.partida();
  for (const [centro, m] of [...gasto.entries()].sort()) await porLibro(p, 'debe', 'depreciacion', m, { centroCostoId: centro || null });
  for (const [clase, m] of [...acumulada.entries()].sort()) await porLibro(p, 'haber', 'depreciacion_acumulada', m, { referenciaId: clase });
  const activos = new Set(filas.map((f) => f.activo_id)).size;
  return {
    fecha: finDeMes(periodo),
    glosa: `Depreciación de ${periodo.slice(5, 7)}-${periodo.slice(0, 4)} (${activos} activo${activos === 1 ? '' : 's'})`,
    partida: p,
  };
}
