import { Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { fechaIso, hoyEnChile } from '../comun/fechas';
import { aCuenta, cargarAsientos, CUENTA_SQL, nombresAuxiliares } from './consultas';
import { asegurarPlan, TipoCuenta } from './plan';

const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD');
const LibroConsulta = z.enum(['ifrs', 'tributario']).default('ifrs');

export const DiarioSchema = z.object({ desde: Fecha.optional(), hasta: Fecha.optional(), libro: LibroConsulta });
export const MayorSchema = z.object({
  cuentaId: z.string().uuid(),
  desde: Fecha.optional(),
  hasta: Fecha.optional(),
  libro: LibroConsulta,
  centroCostoId: z.string().uuid().optional(),
  auxiliarId: z.string().uuid().optional(),
});
export const BalanceSchema = z.object({ desde: Fecha.optional(), hasta: Fecha.optional(), libro: LibroConsulta, centroCostoId: z.string().uuid().optional() });

const MAXIMO_DIARIO = 500;

/** Columnas del balance de 8 columnas. */
interface Columnas {
  debitos: number;
  creditos: number;
  deudor: number;
  acreedor: number;
  activo: number;
  pasivo: number;
  perdida: number;
  ganancia: number;
}

/** Libros y reportes: diario, mayor y balance de 8 columnas, del libro IFRS (por defecto) o del tributario. */
@Injectable()
export class LibrosService {
  constructor(private readonly db: DbService) {}

  private tx<T>(s: Sesion, fn: (q: Q) => Promise<T>): Promise<T> {
    return this.db.tx(s.tenantId, async (q) => {
      await asegurarPlan(q, s.tenantId);
      return fn(q);
    });
  }

  /** Libro diario: los asientos del rango (por defecto, el mes actual) en orden, con sus líneas del libro pedido. */
  diario(s: Sesion, f: z.infer<typeof DiarioSchema>) {
    const hoy = hoyEnChile();
    const desde = f.desde ?? `${hoy.slice(0, 7)}-01`;
    const hasta = f.hasta ?? hoy;
    return this.tx(s, async (q) => {
      const filas = await q<{ id: string }>(
        `SELECT a.id FROM asientos a
          WHERE a.fecha BETWEEN $1 AND $2 AND EXISTS (SELECT 1 FROM asiento_lineas l WHERE l.asiento_id = a.id AND l.libro IN ('ambos', $3))
          ORDER BY a.fecha, a.anio, a.numero LIMIT $4`,
        [desde, hasta, f.libro, MAXIMO_DIARIO + 1],
      );
      const truncado = filas.length > MAXIMO_DIARIO;
      const asientos = await cargarAsientos(q, filas.slice(0, MAXIMO_DIARIO).map((x) => x.id), f.libro);
      let totalDebe = 0, totalHaber = 0;
      for (const a of asientos) {
        for (const l of a.lineas) {
          totalDebe += l.debe;
          totalHaber += l.haber;
        }
      }
      return { asientos, totalDebe, totalHaber, truncado };
    });
  }

  /**
   * Libro mayor de una cuenta (si agrupa otras, de todas sus subcuentas): saldo inicial antes de `desde` (por defecto,
   * el 1 de enero), movimientos con su saldo acumulado y saldo final. El saldo es deudor positivo.
   */
  mayor(s: Sesion, f: z.infer<typeof MayorSchema>) {
    const hoy = hoyEnChile();
    const hasta = f.hasta ?? hoy;
    const desde = f.desde ?? `${hasta.slice(0, 4)}-01-01`;
    return this.tx(s, async (q) => {
      const [c] = await q(`SELECT ${CUENTA_SQL} FROM cuentas c WHERE c.id = $1`, [f.cuentaId]);
      if (!c) throw new NotFoundException('La cuenta no existe');
      const arbol = `WITH RECURSIVE arbol AS (SELECT id FROM cuentas WHERE id = $1 UNION ALL SELECT h.id FROM cuentas h JOIN arbol ON h.padre_id = arbol.id)`;
      const filtro = `l.cuenta_id IN (SELECT id FROM arbol) AND l.libro IN ('ambos', $2)
        AND ($3::uuid IS NULL OR l.centro_costo_id = $3) AND ($4::uuid IS NULL OR l.auxiliar_id = $4)`;
      const params = [f.cuentaId, f.libro, f.centroCostoId ?? null, f.auxiliarId ?? null];
      const [{ saldo }] = await q<{ saldo: string }>(
        `${arbol} SELECT COALESCE(sum(l.debe - l.haber), 0) AS saldo FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id WHERE ${filtro} AND a.fecha < $5`,
        [...params, desde],
      );
      const filas = await q(
        `${arbol}
         SELECT l.asiento_id, l.debe, l.haber, l.glosa, l.auxiliar_tipo, l.auxiliar_id, a.numero, a.fecha, a.glosa AS asiento_glosa, a.tipo
           FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id
          WHERE ${filtro} AND a.fecha BETWEEN $5 AND $6
          ORDER BY a.fecha, a.anio, a.numero, l.linea`,
        [...params, desde, hasta],
      );
      const auxiliares = await nombresAuxiliares(q, filas.filter((x) => x.auxiliar_id).map((x) => ({ tipo: x.auxiliar_tipo, id: x.auxiliar_id })));
      const saldoInicial = Number(saldo);
      let acumulado = saldoInicial, totalDebe = 0, totalHaber = 0;
      const movimientos = filas.map((m) => {
        const debe = Number(m.debe), haber = Number(m.haber);
        acumulado += debe - haber;
        totalDebe += debe;
        totalHaber += haber;
        return {
          asientoId: m.asiento_id as string,
          numero: Number(m.numero),
          fecha: fechaIso(m.fecha)!,
          glosa: (m.glosa ?? m.asiento_glosa) as string,
          debe,
          haber,
          saldo: acumulado,
          auxiliar: m.auxiliar_id ? (auxiliares.get(`${m.auxiliar_tipo}:${m.auxiliar_id}`)?.nombre ?? null) : null,
          tipo: m.tipo as string,
        };
      });
      return { cuenta: aCuenta(c), saldoInicial, movimientos, totalDebe, totalHaber, saldoFinal: saldoInicial + totalDebe - totalHaber };
    });
  }

  /**
   * Balance de 8 columnas (tributario o IFRS), acumulado desde el 1 de enero del año de `hasta`: sumas, saldos, inventario (activo y pasivo) y resultados (pérdida y ganancia). El resultado del ejercicio
   * se suma a la columna que corresponda en los totales para que activo = pasivo y pérdida = ganancia.
   */
  balance(s: Sesion, f: z.infer<typeof BalanceSchema>) {
    const hoy = hoyEnChile();
    const hasta = f.hasta ?? hoy;
    // Siempre acumulado del ejercicio: si empezara a mitad de año, el activo y el pasivo perderían los movimientos
    // anteriores. Los movimientos de un rango parcial se ven en el diario y el mayor. Los saldos de años anteriores
    // entran con el asiento de apertura (y desde el hito C5, con el cierre anual). El asiento de cierre (y su reversa)
    // no se cuenta: dejaría en cero los resultados del año.
    const desde = `${hasta.slice(0, 4)}-01-01`;
    return this.tx(s, async (q) => {
      const cuentas = await q<{ id: string; codigo: string; nombre: string; tipo: TipoCuenta; debitos: string; creditos: string }>(
        `SELECT c.id, c.codigo, c.nombre, c.tipo, sum(l.debe) AS debitos, sum(l.haber) AS creditos
           FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id JOIN cuentas c ON c.id = l.cuenta_id
          WHERE a.fecha BETWEEN $1 AND $2 AND l.libro IN ('ambos', $3) AND ($4::uuid IS NULL OR l.centro_costo_id = $4)
            AND a.tipo <> 'cierre' AND COALESCE(a.origen, '') <> 'cierre_anual'
          GROUP BY c.id, c.codigo, c.nombre, c.tipo
          ORDER BY c.codigo`,
        [desde, hasta, f.libro, f.centroCostoId ?? null],
      );
      const totales: Columnas = { debitos: 0, creditos: 0, deudor: 0, acreedor: 0, activo: 0, pasivo: 0, perdida: 0, ganancia: 0 };
      const filas = cuentas.map((c) => {
        const debitos = Number(c.debitos), creditos = Number(c.creditos);
        const deudor = Math.max(debitos - creditos, 0), acreedor = Math.max(creditos - debitos, 0);
        const balance = ['activo', 'pasivo', 'patrimonio'].includes(c.tipo);
        const col: Columnas = {
          debitos, creditos, deudor, acreedor,
          activo: balance ? deudor : 0, pasivo: balance ? acreedor : 0,
          perdida: balance ? 0 : deudor, ganancia: balance ? 0 : acreedor,
        };
        for (const k of Object.keys(totales) as (keyof Columnas)[]) totales[k] += col[k];
        return { cuenta: { id: c.id, codigo: c.codigo, nombre: c.nombre, tipo: c.tipo }, ...col };
      });
      const resultado = totales.ganancia - totales.perdida;
      // Utilidad: va al pasivo (patrimonio) y a la pérdida para igualar; pérdida: al activo y a la ganancia.
      if (resultado > 0) {
        totales.pasivo += resultado;
        totales.perdida += resultado;
      } else if (resultado < 0) {
        totales.activo += -resultado;
        totales.ganancia += -resultado;
      }
      const cuadra =
        totales.debitos === totales.creditos && totales.deudor === totales.acreedor && totales.activo === totales.pasivo && totales.perdida === totales.ganancia;
      return { filas, totales, resultado, cuadra };
    });
  }
}
