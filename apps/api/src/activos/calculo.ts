import { Q } from '../comun/db.service';
import { fechaIso } from '../comun/fechas';
import { ActivoDepreciable, CuotaDepreciacion, depreciacionDelPeriodo, finDeMes, MetodoTributario, RevisionDepreciacion } from './depreciacion';

/** Un activo con lo necesario para depreciarlo, leído de la base. */
export interface ActivoCargado extends ActivoDepreciable {
  id: string;
  codigo: string;
  descripcion: string;
  claseId: string;
  /** Lo ya depreciado en todos los meses guardados. */
  ya: { ifrs: Record<string, number>; tributario: number };
}

/**
 * Hito C9.3: la última revisión vigente de cada activo que cambia su depreciación IFRS (las de vida útil y las que
 * cambiaron el valor; una prueba de deterioro sin pérdida no cuenta), con lo depreciado de cada componente hasta el mes
 * de la revisión, incluido.
 */
export async function revisionesVigentes(q: Q, ids: string[]): Promise<Map<string, RevisionDepreciacion>> {
  if (!ids.length) return new Map();
  const filas = await q<{ activo_id: string; periodo: string; componentes: { id: string; valorNuevo: number; mesesRestantes: number; valorResidual: number }[] }>(
    `SELECT DISTINCT ON (activo_id) activo_id, to_char(fecha, 'YYYY-MM') AS periodo, componentes
       FROM activo_revisiones
      WHERE activo_id = ANY($1::uuid[]) AND NOT anulada AND (tipo = 'vida_util' OR valor_nuevo <> valor_libros_antes)
      ORDER BY activo_id, fecha DESC, creado_en DESC`,
    [ids],
  );
  if (!filas.length) return new Map();
  const hechas = await q<{ activo_id: string; componente_id: string; monto: string }>(
    `SELECT d.activo_id, d.componente_id, sum(d.monto) AS monto
       FROM depreciaciones d JOIN jsonb_to_recordset($1::jsonb) AS r(activo_id uuid, periodo text) ON r.activo_id = d.activo_id
      WHERE d.libro = 'ifrs' AND d.periodo <= r.periodo GROUP BY d.activo_id, d.componente_id`,
    [JSON.stringify(filas.map((f) => ({ activo_id: f.activo_id, periodo: f.periodo })))],
  );
  const antes = new Map(hechas.map((h) => [`${h.activo_id}|${h.componente_id}`, Number(h.monto)]));
  return new Map(
    filas.map((f) => [
      f.activo_id,
      {
        periodo: f.periodo,
        componentes: f.componentes.map((c) => ({
          id: c.id, valorNuevo: Number(c.valorNuevo), mesesRestantes: Number(c.mesesRestantes), valorResidual: Number(c.valorResidual),
          depreciadoAntes: antes.get(`${f.activo_id}|${c.id}`) ?? 0,
        })),
      },
    ]),
  );
}

/** Activos con sus componentes, la vida tributaria de su clase y lo ya depreciado. */
export async function cargarActivos(q: Q, filtro: { ids?: string[]; altaHasta?: string; vigentesEn?: string } = {}): Promise<ActivoCargado[]> {
  const filas = await q<{
    id: string; codigo: string; descripcion: string; clase_id: string; fecha_alta: string; fecha_baja: string | null; valor_compra: string; metodo_tributario: MetodoTributario;
    vida_tributaria: number;
  }>(
    `SELECT a.id, a.codigo, a.descripcion, a.clase_id, a.fecha_alta::text AS fecha_alta, a.fecha_baja::text AS fecha_baja, a.valor_compra, a.metodo_tributario,
            c.vida_util_tributaria_meses AS vida_tributaria
       FROM activos a JOIN clases_activo c ON c.id = a.clase_id
      WHERE ($1::uuid[] IS NULL OR a.id = ANY($1::uuid[]))
        AND ($2::date IS NULL OR a.fecha_alta <= $2::date)
        AND ($3::text IS NULL OR a.fecha_baja IS NULL OR to_char(a.fecha_baja, 'YYYY-MM') > $3)
      ORDER BY a.codigo`,
    [filtro.ids ?? null, filtro.altaHasta ?? null, filtro.vigentesEn ?? null],
  );
  if (!filas.length) return [];
  const ids = filas.map((f) => f.id);
  const componentes = await q<{ id: string; activo_id: string; valor: string; vida_util_financiera_meses: number; valor_residual: string }>(
    `SELECT id, activo_id, valor, vida_util_financiera_meses, valor_residual FROM activo_componentes WHERE activo_id = ANY($1::uuid[]) ORDER BY orden, nombre`,
    [ids],
  );
  const hechas = await q<{ activo_id: string; componente_id: string | null; libro: 'ifrs' | 'tributario'; monto: string }>(
    `SELECT activo_id, componente_id, libro, sum(monto) AS monto FROM depreciaciones WHERE activo_id = ANY($1::uuid[]) GROUP BY activo_id, componente_id, libro`,
    [ids],
  );
  const revisiones = await revisionesVigentes(q, ids);
  return filas.map((f) => {
    const ya = { ifrs: {} as Record<string, number>, tributario: 0 };
    for (const h of hechas.filter((x) => x.activo_id === f.id)) {
      if (h.libro === 'tributario') ya.tributario += Number(h.monto);
      else if (h.componente_id) ya.ifrs[h.componente_id] = Number(h.monto);
    }
    return {
      id: f.id, codigo: f.codigo, descripcion: f.descripcion, claseId: f.clase_id, fechaAlta: fechaIso(f.fecha_alta)!, fechaBaja: fechaIso(f.fecha_baja),
      valor: Number(f.valor_compra), vidaTributariaMeses: Number(f.vida_tributaria), metodoTributario: f.metodo_tributario,
      componentes: componentes
        .filter((c) => c.activo_id === f.id)
        .map((c) => ({ id: c.id, valor: Number(c.valor), vidaUtilMeses: Number(c.vida_util_financiera_meses), valorResidual: Number(c.valor_residual) })),
      revision: revisiones.get(f.id) ?? null,
      ya,
    };
  });
}

export interface CuotaActivo {
  activo: ActivoCargado;
  cuota: CuotaDepreciacion;
  ifrs: number;
  tributario: number;
}

/**
 * Lo que se depreciaría en el período AAAA-MM: los activos dados de alta hasta ese mes, sin baja anterior, que aún no
 * tienen depreciación guardada en el período y a los que les toca algún monto.
 */
export async function calcularPeriodo(q: Q, periodo: string): Promise<CuotaActivo[]> {
  const activos = await cargarActivos(q, { altaHasta: finDeMes(periodo), vigentesEn: periodo });
  if (!activos.length) return [];
  const conFilas = new Set(
    (await q<{ activo_id: string }>(`SELECT DISTINCT activo_id FROM depreciaciones WHERE periodo = $1 AND activo_id = ANY($2::uuid[])`, [periodo, activos.map((a) => a.id)])).map(
      (f) => f.activo_id,
    ),
  );
  const salida: CuotaActivo[] = [];
  for (const activo of activos) {
    if (conFilas.has(activo.id)) continue;
    const cuota = depreciacionDelPeriodo(activo, periodo, activo.ya);
    const ifrs = cuota.ifrs.reduce((t, c) => t + c.monto, 0);
    if (ifrs > 0 || cuota.tributario > 0) salida.push({ activo, cuota, ifrs, tributario: cuota.tributario });
  }
  return salida;
}
