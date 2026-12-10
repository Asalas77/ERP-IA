import { Injectable, Logger } from '@nestjs/common';
import { normalizarRut } from '@erpia/dominio';
import { finDeMes } from '../activos/depreciacion';
import { calcularAjustes, periodoTexto } from '../ajustes/calculo';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { cargarSesion } from '../comun/sesion';
import { pasa, verificarCierre } from '../contabilidad/cierre';
import { pesos } from '../contabilidad/motor';
import { asegurarPlan } from '../contabilidad/plan';
import { LineaF29, montoDe, periodoAnterior } from '../impuestos/f29';
import { tienePermiso } from '../permisos/catalogo';
import { compararGravedad, Gravedad, ordenarAlertas } from './alertas';

/** Empresas que revisa la bandeja como máximo, en serie. */
export const MAX_EMPRESAS_BANDEJA = 50;

export type ClavePendiente = 'cierre_mes' | 'f29' | 'ajustes_ifrs' | 'compras' | 'bancos' | 'notas';

export interface PendienteBandeja {
  clave: ClavePendiente;
  texto: string;
  cantidad?: number;
  monto?: number;
  gravedad: Gravedad;
  enlace: string;
}

export interface EmpresaBandeja {
  empresaId: string;
  nombre: string;
  rut: string;
  rubro: string;
  rol: string;
  activa: boolean;
  gravedad: Gravedad | null;
  pendientes: PendienteBandeja[];
  ultimoPeriodoCerrado: string | null;
  f29: { periodo: string; estado: 'borrador' | 'presentada' | 'pagada' | null };
  error?: string;
}

const plural = (n: number, singular: string, varios: string) => `${n} ${n === 1 ? singular : varios}`;
const PESO: Record<Gravedad, number> = { alta: 100, media: 10, baja: 1 };

/** Puntaje para ordenar las empresas: más pendientes graves primero (un error cuenta como alta). */
export function puntajeEmpresa(e: Pick<EmpresaBandeja, 'pendientes' | 'error'>): number {
  return (e.error ? PESO.alta : 0) + e.pendientes.reduce((t, p) => t + PESO[p.gravedad], 0);
}

/** La mayor gravedad de los pendientes de una empresa (alta si hubo error), o null. */
export function gravedadEmpresa(e: Pick<EmpresaBandeja, 'pendientes' | 'error'>): Gravedad | null {
  if (e.error) return 'alta';
  return e.pendientes.map((p) => p.gravedad).sort(compararGravedad)[0] ?? null;
}

/** Ordena las empresas por la gravedad de sus pendientes y luego por nombre. */
export const ordenarEmpresas = <T extends Pick<EmpresaBandeja, 'pendientes' | 'error' | 'nombre'>>(xs: T[]): T[] =>
  [...xs].sort((a, b) => puntajeEmpresa(b) - puntajeEmpresa(a) || a.nombre.localeCompare(b.nombre, 'es'));

/**
 * Bandeja del contador (hito C5.3): recorre las empresas activas del usuario donde su rol tiene `contabilidad.ver`, cada
 * una en su propia transacción con su tenant (así la RLS aplica y los datos de una no se mezclan con los de otra), en
 * serie y con un tope de 50.
 */
@Injectable()
export class BandejaService {
  private readonly log = new Logger('Bandeja');

  constructor(private readonly db: DbService) {}

  async bandeja(s: Sesion) {
    // membresias y tenants no tienen RLS: el filtro por usuario es explícito.
    const membresias = await this.db.query<{ tenant_id: string; rut: number; dv: string; razon_social: string; nombre_fantasia: string | null; rubro: string }>(
      `SELECT t.id AS tenant_id, t.rut, t.dv, t.razon_social, t.nombre_fantasia, t.rubro
         FROM membresias m JOIN tenants t ON t.id = m.tenant_id
        WHERE m.usuario_id = $1 AND m.activa AND t.estado <> 'suspendida'
        ORDER BY t.razon_social`,
      [s.usuarioId],
    );
    const empresas: EmpresaBandeja[] = [];
    let conPermiso = 0;
    for (const m of membresias) {
      // El rol de la persona en esa empresa, leído dentro de su propia transacción.
      const sesion = await cargarSesion(this.db, s.usuarioId, m.tenant_id);
      if (!sesion || !tienePermiso(sesion, 'contabilidad.ver')) continue;
      conPermiso++;
      if (empresas.length >= MAX_EMPRESAS_BANDEJA) continue;
      const base = {
        empresaId: m.tenant_id, nombre: m.nombre_fantasia || m.razon_social, rut: normalizarRut({ cuerpo: m.rut, dv: m.dv }), rubro: m.rubro, rol: sesion.rolNombre,
        activa: m.tenant_id === s.tenantId,
      };
      let datos: Omit<EmpresaBandeja, keyof typeof base | 'gravedad'>;
      try {
        datos = await this.db.tx(m.tenant_id, (q) => this.pendientesEn(q, m.tenant_id));
      } catch (e) {
        this.log.warn(`La bandeja no pudo revisar la empresa ${m.tenant_id}: ${(e as Error).message}`);
        const periodo = periodoAnterior(hoyEnChile().slice(0, 7));
        datos = { pendientes: [], ultimoPeriodoCerrado: null, f29: { periodo, estado: null }, error: 'No se pudo revisar esta empresa' };
      }
      empresas.push({ ...base, ...datos, gravedad: gravedadEmpresa(datos) });
    }
    const advertencias = conPermiso > MAX_EMPRESAS_BANDEJA ? [`Tienes ${conPermiso} empresas: se muestran las primeras ${MAX_EMPRESAS_BANDEJA}`] : [];
    return { empresas: ordenarEmpresas(empresas), advertencias };
  }

  /** Pendientes de la empresa de la transacción. Cada revisión va en un punto de guardado: si una falla, las otras siguen. */
  async pendientesEn(q: Q, tenantId: string): Promise<Omit<EmpresaBandeja, 'empresaId' | 'nombre' | 'rut' | 'rubro' | 'rol' | 'activa' | 'gravedad'>> {
    const hoy = hoyEnChile();
    const dia = Number(hoy.slice(8, 10));
    const periodo = periodoAnterior(hoy.slice(0, 7));
    const [anio, mes] = periodo.split('-').map(Number);
    const pendientes: PendienteBandeja[] = [];
    const errores: string[] = [];
    const paso = async <T>(nombre: string, fn: () => Promise<T>): Promise<T | null> => {
      await q('SAVEPOINT bandeja');
      try {
        const r = await fn();
        await q('RELEASE SAVEPOINT bandeja');
        return r;
      } catch (e) {
        await q('ROLLBACK TO SAVEPOINT bandeja');
        this.log.warn(`La bandeja no pudo revisar ${nombre} de la empresa ${tenantId}: ${(e as Error).message}`);
        errores.push(nombre);
        return null;
      }
    };
    await asegurarPlan(q, tenantId);

    const [ultimo] = await q<{ anio: number; mes: number }>(`SELECT anio, mes FROM periodos WHERE estado = 'cerrado' ORDER BY anio DESC, mes DESC LIMIT 1`);
    const ultimoPeriodoCerrado = ultimo ? `${ultimo.anio}-${String(ultimo.mes).padStart(2, '0')}` : null;

    // Mes anterior sin cerrar (si la empresa ya tenía asientos hasta ese mes), con lo que bloquea su cierre.
    await paso('el cierre del mes anterior', async () => {
      const [p] = await q<{ estado: string }>(`SELECT estado FROM periodos WHERE anio = $1 AND mes = $2`, [anio, mes]);
      if (p?.estado === 'cerrado') return;
      const [{ hay }] = await q<{ hay: boolean }>(`SELECT EXISTS (SELECT 1 FROM asientos WHERE fecha <= $1::date) AS hay`, [finDeMes(periodo)]);
      if (!hay) return;
      const bloqueos = (await verificarCierre(q, anio, mes)).filter((v) => v.bloquea && !pasa(v));
      pendientes.push({
        clave: 'cierre_mes',
        texto: bloqueos.length
          ? `${periodoTexto(periodo)} sin cerrar: ${bloqueos.map((v) => v.detalle).join('; ')}`
          : `${periodoTexto(periodo)} sin cerrar: está listo para cerrarse`,
        cantidad: bloqueos.length,
        gravedad: dia > 20 ? 'alta' : 'media',
        enlace: '/contabilidad/cierre',
      });
    });

    // F29 del mes anterior: sin presentar o sin pagar.
    let estadoF29: 'borrador' | 'presentada' | 'pagada' | null = null;
    await paso('el F29', async () => {
      const [d] = await q<{ estado: 'borrador' | 'presentada' | 'pagada'; lineas: LineaF29[] }>(
        `SELECT estado, lineas FROM declaraciones WHERE formulario = 'F29' AND periodo = $1 AND estado <> 'rectificada'
          ORDER BY CASE estado WHEN 'borrador' THEN 1 ELSE 0 END LIMIT 1`,
        [periodo],
      );
      estadoF29 = d?.estado ?? null;
      const enlace = `/impuestos/f29/${periodo}`;
      if (!d || d.estado === 'borrador') {
        pendientes.push({ clave: 'f29', texto: `F29 de ${periodoTexto(periodo)} sin presentar`, gravedad: dia > 12 ? 'alta' : 'media', enlace });
      } else if (d.estado === 'presentada' && montoDe(d.lineas, 91) > 0) {
        const monto = montoDe(d.lineas, 91);
        pendientes.push({ clave: 'f29', texto: `F29 de ${periodoTexto(periodo)} presentado y sin pagar (${pesos(monto)})`, monto, gravedad: dia > 20 ? 'alta' : 'media', enlace });
      }
    });

    // Ajustes IFRS pendientes del último mes cerrado y del anterior a ese.
    if (ultimoPeriodoCerrado) {
      for (const p of [ultimoPeriodoCerrado, periodoAnterior(ultimoPeriodoCerrado)]) {
        await paso(`los ajustes IFRS de ${periodoTexto(p)}`, async () => {
          const { ajustes } = await calcularAjustes(q, tenantId, p, { simular: true });
          const faltan = ajustes.filter((a) => a.estado === 'pendiente');
          if (!faltan.length) return;
          pendientes.push({
            clave: 'ajustes_ifrs', texto: `Ajustes IFRS de ${periodoTexto(p)} sin registrar: ${faltan.map((a) => a.titulo.toLowerCase()).join(', ')}`,
            cantidad: faltan.length, gravedad: 'media', enlace: `/contabilidad/ajustes?periodo=${p}`,
          });
        });
      }
    }

    // Documentos de proveedores por revisar (alta si a alguno se le vence el plazo de reclamo en 2 días o menos).
    await paso('las compras', async () => {
      const [c] = await q<{ cantidad: number; monto: string; pronto: number }>(
        `SELECT count(*)::int AS cantidad, COALESCE(sum(total), 0) AS monto,
                count(*) FILTER (WHERE estado_sii = 'pendiente' AND plazo_reclamo BETWEEN $1::date AND $1::date + 2)::int AS pronto
           FROM compras WHERE estado = 'por_revisar'`,
        [hoy],
      );
      if (!c.cantidad) return;
      const pronto = c.pronto ? `; ${plural(c.pronto, 'vence', 'vencen')} su plazo de reclamo en 2 días o menos` : '';
      pendientes.push({
        clave: 'compras', texto: `${plural(c.cantidad, 'documento de proveedor', 'documentos de proveedores')} por revisar${pronto}`,
        cantidad: c.cantidad, monto: Number(c.monto), gravedad: c.pronto ? 'alta' : 'media', enlace: '/compras?estado=por_revisar',
      });
    });

    // Movimientos bancarios sin conciliar en cuentas de tesorería activas.
    await paso('los bancos', async () => {
      const cuentas = await q<{ id: string; n: number; monto: string }>(
        `SELECT ct.id, count(*)::int AS n, COALESCE(sum(abs(m.monto)), 0) AS monto
           FROM movimientos_banco m JOIN cuentas_tesoreria ct ON ct.id = m.cuenta_tesoreria_id
          WHERE ct.activa AND m.estado IN ('pendiente', 'propuesto') GROUP BY ct.id`,
      );
      const n = cuentas.reduce((t, c) => t + c.n, 0);
      if (!n) return;
      pendientes.push({
        clave: 'bancos', texto: `${plural(n, 'movimiento bancario', 'movimientos bancarios')} sin conciliar`, cantidad: n,
        monto: cuentas.reduce((t, c) => t + Number(c.monto), 0), gravedad: 'baja',
        enlace: cuentas.length === 1 ? `/tesoreria/cuentas/${cuentas[0].id}/conciliacion` : '/tesoreria',
      });
    });

    // Notas a los estados del último ejercicio cerrado, sin emitir.
    await paso('las notas', async () => {
      const [e] = await q<{ anio: number }>(`SELECT anio FROM ejercicios WHERE estado = 'cerrado' ORDER BY anio DESC LIMIT 1`);
      if (!e) return;
      const fecha = `${e.anio}-12-31`;
      const [emitida] = await q(`SELECT 1 FROM notas_eeff WHERE fecha_cierre = $1::date AND estado = 'emitida' LIMIT 1`, [fecha]);
      if (emitida) return;
      pendientes.push({ clave: 'notas', texto: `Notas a los estados financieros de ${e.anio} sin emitir`, gravedad: 'media', enlace: `/contabilidad/notas?hasta=${fecha}` });
    });

    return {
      pendientes: ordenarAlertas(pendientes),
      ultimoPeriodoCerrado,
      f29: { periodo, estado: estadoF29 },
      ...(errores.length ? { error: `No se pudo revisar ${errores.join(', ')}` } : {}),
    };
  }
}
