import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { finDeMes } from '../activos/depreciacion';
import {
  acumuladoAl, ContratoArriendo, derechoUsoNetoDe, mesesRestantes, periodoDe, tablaArrendamiento, TablaArrendamiento, tratamientoPorDefecto,
} from '../ajustes/arrendamientos';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { siguiente } from '../caja/lineas';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { fechaIso, hoyEnChile } from '../comun/fechas';
import { politicaVigente } from '../contabilidad/estados.service';
import { periodoCerrado } from '../contabilidad/motor';
import { asegurarPlan } from '../contabilidad/plan';
import { contratoDe, FilaArrendamiento, leerArrendamientos, tablaCon, ValoresMoneda, valoresMoneda } from './datos';
import { parcial } from '../comun/parcial';

const Fecha = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD')
  .refine((f) => !Number.isNaN(Date.parse(`${f}T00:00:00Z`)), 'La fecha no es válida');
const IdOpcional = z.string().uuid().nullable().optional();

export const ArrendamientoSchema = z.object({
  descripcion: z.string().trim().min(2).max(200),
  tipo: z.enum(['local', 'bodega', 'vehiculo', 'equipo', 'otro']),
  /** El arrendador (opcional). */
  proveedorId: IdOpcional,
  sucursalId: IdOpcional,
  centroCostoId: IdOpcional,
  fechaInicio: Fecha,
  /** Incluye las renovaciones razonablemente ciertas. */
  plazoMeses: z.number().int().min(1).max(600),
  moneda: z.enum(['CLP', 'UF', 'USD']),
  /** Cuota mensual en la moneda del contrato. */
  cuota: z.number().positive().max(1e12),
  /** true: anticipada (al inicio de cada mes); false: vencida. */
  pagoAlInicio: z.boolean(),
  /** Tasa incremental de endeudamiento anual (%). */
  tasaAnual: z.number().gt(0).lt(100),
  /** Pesos; suman al derecho de uso. */
  costosDirectos: z.number().int().min(0).max(1e13).optional(),
  /** Por defecto la fecha de inicio; en contratos que venían de antes, el día desde el que se reconoce. */
  fechaReconocimiento: Fecha.nullable().optional(),
  /** Sin indicar: derecho de uso con NIIF completas; gasto con NIIF para las pymes o con un plazo de 12 meses o menos. */
  tratamiento: z.enum(['derecho_uso', 'gasto']).nullable().optional(),
  /** Cuenta donde se registra hoy la cuota en los dos libros (por defecto, la de la categoría de gasto Arriendo). */
  cuentaGastoId: IdOpcional,
  opciones: z.string().trim().max(500).nullable().optional(),
});
export const EditarArrendamientoSchema = parcial(ArrendamientoSchema);
export const TerminarArrendamientoSchema = z.object({ fecha: Fecha, motivo: z.string().trim().min(3).max(300) });

type Datos = z.infer<typeof ArrendamientoSchema>;

/** Con asientos registrados solo se pueden cambiar estos campos. */
const EDITABLES_CON_ASIENTOS = ['descripcion', 'opciones', 'sucursalId', 'centroCostoId'] as const;
const AVISO_PYMES = 'NIIF para las pymes: la sección 20 vigente trata el arriendo operativo como gasto lineal; la tercera edición de la NIIF para las pymes incorpora el derecho de uso';
const AVISO_CORTO_PLAZO = 'Plazo de 12 meses o menos: exención de corto plazo (gasto)';
const AVISO_VALIDAR = 'Reglas de arrendamientos por validar con el contador';

/**
 * Arrendamientos (hito C9.3): contratos con derecho de uso (NIIF 16) o tratados como gasto. Los asientos los arma el
 * ajuste IFRS mensual 'arrendamientos', solo en el libro IFRS.
 */
@Injectable()
export class ArrendamientosService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  private tx<T>(s: Sesion, fn: (q: Q) => Promise<T>): Promise<T> {
    return this.db.tx(s.tenantId, async (q) => {
      await asegurarPlan(q, s.tenantId);
      return fn(q);
    });
  }

  /** Derecho de uso neto, pasivo y porción corriente al día de hoy (con el último valor conocido de la moneda). */
  private alDia(r: FilaArrendamiento, v: ValoresMoneda) {
    if (r.tratamiento === 'gasto') return { derechoUsoNeto: null, pasivo: null, corriente: null, noCorriente: null };
    const hoy = hoyEnChile();
    const c = contratoDe(r);
    const valorInicial = v.al(c.moneda, c.fechaReconocimiento, false);
    const tabla = tablaArrendamiento(c, valorInicial, (p) => v.al(c.moneda, finDeMes(p) < hoy ? finDeMes(p) : hoy, false));
    const a = acumuladoAl(c, tabla, valorInicial, periodoDe(hoy));
    if (!a.ok) return { derechoUsoNeto: null, pasivo: null, corriente: null, noCorriente: null };
    return { derechoUsoNeto: derechoUsoNetoDe(a.montos), pasivo: a.pasivoFinal, corriente: a.montos.corriente, noCorriente: a.pasivoFinal - a.montos.corriente };
  }

  private resumen(r: FilaArrendamiento, v: ValoresMoneda) {
    const d = this.alDia(r, v);
    return {
      id: r.id, codigo: r.codigo, descripcion: r.descripcion, tipo: r.tipo, proveedor: r.proveedor, fechaInicio: r.fechaInicio, plazoMeses: r.plazoMeses, moneda: r.moneda,
      cuota: r.cuota, tratamiento: r.tratamiento, estado: r.estado, derechoUsoNeto: d.derechoUsoNeto, pasivo: d.pasivo, conAsientos: r.conAsientos,
    };
  }

  private async detalle(q: Q, tenantId: string, id: string) {
    const [r] = await leerArrendamientos(q, { id });
    if (!r) throw new NotFoundException('El arrendamiento no existe');
    const v = await valoresMoneda(q);
    const { tabla } = tablaCon(contratoDe(r), v);
    const d = this.alDia(r, v);
    const asientos = await q<{ id: string; numero: number; anio: number; fecha: Date | string; glosa: string }>(
      `SELECT DISTINCT a.id, a.numero, a.anio, a.fecha, a.glosa FROM arrendamiento_ajustes x JOIN asientos a ON a.id = x.asiento_id
        WHERE x.arrendamiento_id = $1 AND a.vigente ORDER BY a.fecha, a.numero`,
      [id],
    );
    const advertencias = await this.advertencias(q, tenantId, r);
    return {
      ...this.resumen(r, v), sucursal: r.sucursal, centroCosto: r.centroCosto, pagoAlInicio: r.pagoAlInicio, tasaAnual: r.tasaAnual, costosDirectos: r.costosDirectos,
      fechaReconocimiento: r.fechaReconocimiento, cuentaGasto: r.cuentaGasto, opciones: r.opciones, fechaTermino: r.fechaTermino, motivoTermino: r.motivoTermino, tabla,
      pasivoCorriente: d.corriente, pasivoNoCorriente: d.noCorriente,
      asientos: asientos.map((a) => ({ id: a.id, numero: Number(a.numero), anio: Number(a.anio), fecha: fechaIso(a.fecha)!, glosa: a.glosa })),
      advertencias: [...advertencias, ...tabla.advertencias],
    };
  }

  private async advertencias(q: Q, tenantId: string, r: Pick<FilaArrendamiento, 'tratamiento' | 'plazoMeses' | 'fechaReconocimiento'>) {
    const salida: string[] = [];
    const norma = (await politicaVigente(q, tenantId, r.fechaReconocimiento)).norma;
    if (r.tratamiento === 'gasto') {
      if (r.plazoMeses <= 12) salida.push(AVISO_CORTO_PLAZO);
      else if (norma === 'niif_pymes') salida.push(AVISO_PYMES);
      salida.push('Tratado como gasto: el contrato queda registrado para la nota y no genera asientos');
    }
    salida.push('Los cambios del contrato no se remiden: para cambiar plazo, cuota o tasa, termina el contrato y crea uno nuevo');
    salida.push(AVISO_VALIDAR);
    return salida;
  }

  listar(s: Sesion) {
    return this.tx(s, async (q) => {
      const v = await valoresMoneda(q);
      return (await leerArrendamientos(q)).map((r) => this.resumen(r, v));
    });
  }

  obtener(s: Sesion, id: string) {
    return this.tx(s, (q) => this.detalle(q, s.tenantId, id));
  }

  /** La tabla de amortización del cuerpo, sin guardar nada. */
  simular(s: Sesion, d: Datos): Promise<TablaArrendamiento> {
    return this.tx(s, async (q) => {
      const c = this.contratoValido(d);
      return tablaCon(c, await valoresMoneda(q)).tabla;
    });
  }

  private contratoValido(d: Datos): ContratoArriendo {
    const fechaReconocimiento = d.fechaReconocimiento ?? d.fechaInicio;
    if (fechaReconocimiento < d.fechaInicio) throw new BadRequestException('La fecha de reconocimiento no puede ser anterior al inicio del contrato');
    const c: ContratoArriendo = {
      fechaInicio: d.fechaInicio, plazoMeses: d.plazoMeses, moneda: d.moneda, cuota: d.cuota, pagoAlInicio: d.pagoAlInicio, tasaAnual: d.tasaAnual,
      costosDirectos: d.costosDirectos ?? 0, fechaReconocimiento, fechaTermino: null,
    };
    if (mesesRestantes(c) < 1) throw new BadRequestException('El plazo del contrato ya terminó a la fecha de reconocimiento');
    return c;
  }

  /** Valida las referencias y completa la cuenta de gasto y el tratamiento por defecto. */
  private async completar(q: Q, tenantId: string, d: Datos) {
    const c = this.contratoValido(d);
    if (d.proveedorId) {
      const [p] = await q(`SELECT 1 FROM proveedores WHERE id = $1`, [d.proveedorId]);
      if (!p) throw new BadRequestException('El proveedor no existe');
    }
    if (d.sucursalId) {
      const [x] = await q(`SELECT 1 FROM sucursales WHERE id = $1`, [d.sucursalId]);
      if (!x) throw new BadRequestException('La sucursal no existe');
    }
    if (d.centroCostoId) {
      const [x] = await q(`SELECT 1 FROM centros_costo WHERE id = $1`, [d.centroCostoId]);
      if (!x) throw new BadRequestException('El centro de costo no existe');
    }
    const cuentaGastoId = d.cuentaGastoId ?? (await cuentaArriendoPorDefecto(q));
    if (!cuentaGastoId) throw new BadRequestException('Indica la cuenta de gasto donde se registra hoy la cuota del arriendo');
    const [k] = await q<{ codigo: string; nombre: string; tipo: string; imputable: boolean; activa: boolean }>(
      `SELECT codigo, nombre, tipo, imputable, activa FROM cuentas WHERE id = $1`,
      [cuentaGastoId],
    );
    if (!k) throw new BadRequestException('La cuenta de gasto no existe');
    if (!k.imputable) throw new BadRequestException(`La cuenta ${k.codigo} ${k.nombre} agrupa otras cuentas y no recibe movimientos`);
    if (!k.activa) throw new BadRequestException(`La cuenta ${k.codigo} ${k.nombre} está inactiva`);
    if (k.tipo !== 'gasto' && k.tipo !== 'costo') throw new BadRequestException(`La cuenta ${k.codigo} ${k.nombre} no es de gastos`);
    const norma = (await politicaVigente(q, tenantId, c.fechaReconocimiento)).norma;
    const tratamiento = d.tratamiento ?? tratamientoPorDefecto(norma, d.plazoMeses);
    return { c, cuentaGastoId, tratamiento };
  }

  crear(s: Sesion, d: Datos) {
    return this.tx(s, async (q) => {
      const { c, cuentaGastoId, tratamiento } = await this.completar(q, s.tenantId, d);
      const codigo = `AR-${String(await siguiente(q, s.tenantId, 'arrendamiento')).padStart(4, '0')}`;
      const [r] = await q<{ id: string }>(
        `INSERT INTO arrendamientos (tenant_id, codigo, descripcion, tipo, proveedor_id, sucursal_id, centro_costo_id, fecha_inicio, plazo_meses, moneda, cuota,
                                     pago_al_inicio, tasa_anual, costos_directos, fecha_reconocimiento, tratamiento, cuenta_gasto_id, opciones, creado_por)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING id`,
        [
          s.tenantId, codigo, d.descripcion, d.tipo, d.proveedorId ?? null, d.sucursalId ?? null, d.centroCostoId ?? null, c.fechaInicio, c.plazoMeses, c.moneda, c.cuota,
          c.pagoAlInicio, c.tasaAnual, c.costosDirectos, c.fechaReconocimiento, tratamiento, cuentaGastoId, d.opciones || null, s.usuarioId,
        ],
      );
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'arrendamiento', entidadId: r.id, accion: 'crear', cambios: { ...d, codigo, tratamiento, cuentaGastoId }, ip: s.ip,
      });
      return this.detalle(q, s.tenantId, r.id);
    });
  }

  /** Edita el contrato; con asientos registrados, solo la descripción, las opciones, la sucursal y el centro de costo. */
  editar(s: Sesion, id: string, cambios: z.infer<typeof EditarArrendamientoSchema>) {
    return this.tx(s, async (q) => {
      const [r] = await leerArrendamientos(q, { id });
      if (!r) throw new NotFoundException('El arrendamiento no existe');
      await q(`SELECT 1 FROM arrendamientos WHERE id = $1 FOR UPDATE`, [id]);
      const actual: Datos = {
        descripcion: r.descripcion, tipo: r.tipo, proveedorId: r.proveedor?.id ?? null, sucursalId: r.sucursal?.id ?? null, centroCostoId: r.centroCosto?.id ?? null,
        fechaInicio: r.fechaInicio, plazoMeses: r.plazoMeses, moneda: r.moneda, cuota: r.cuota, pagoAlInicio: r.pagoAlInicio, tasaAnual: r.tasaAnual,
        costosDirectos: r.costosDirectos, fechaReconocimiento: r.fechaReconocimiento, tratamiento: r.tratamiento, cuentaGastoId: r.cuentaGasto.id, opciones: r.opciones,
      };
      const cambiados = (Object.keys(cambios) as (keyof Datos)[]).filter((k) => cambios[k] !== undefined && (cambios[k] ?? null) !== (actual[k] ?? null));
      if (r.conAsientos && cambiados.some((k) => !(EDITABLES_CON_ASIENTOS as readonly string[]).includes(k))) {
        throw new ConflictException('El contrato ya tiene asientos registrados: solo puedes cambiar la descripción, las opciones, la sucursal y el centro de costo');
      }
      if (r.estado === 'terminado' && cambiados.some((k) => !(EDITABLES_CON_ASIENTOS as readonly string[]).includes(k))) {
        throw new ConflictException('El contrato está terminado: solo puedes cambiar la descripción, las opciones, la sucursal y el centro de costo');
      }
      const nuevo: Datos = { ...actual };
      for (const k of cambiados) (nuevo as Record<string, unknown>)[k] = cambios[k] ?? null;
      // El tratamiento se conserva; con `tratamiento: null` vuelve al de por defecto según la norma y el plazo.
      const { c, cuentaGastoId, tratamiento } = await this.completar(q, s.tenantId, nuevo);
      await q(
        `UPDATE arrendamientos SET descripcion = $2, tipo = $3, proveedor_id = $4, sucursal_id = $5, centro_costo_id = $6, fecha_inicio = $7, plazo_meses = $8, moneda = $9,
                cuota = $10, pago_al_inicio = $11, tasa_anual = $12, costos_directos = $13, fecha_reconocimiento = $14, tratamiento = $15, cuenta_gasto_id = $16, opciones = $17
          WHERE id = $1`,
        [
          id, nuevo.descripcion, nuevo.tipo, nuevo.proveedorId ?? null, nuevo.sucursalId ?? null, nuevo.centroCostoId ?? null, c.fechaInicio, c.plazoMeses, c.moneda, c.cuota,
          c.pagoAlInicio, c.tasaAnual, c.costosDirectos, c.fechaReconocimiento, tratamiento, cuentaGastoId, nuevo.opciones || null,
        ],
      );
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'arrendamiento', entidadId: id, accion: 'editar',
        cambios: Object.fromEntries(cambiados.map((k) => [k, { antes: actual[k] ?? null, despues: nuevo[k] ?? null }])), ip: s.ip,
      });
      return this.detalle(q, s.tenantId, id);
    });
  }

  /**
   * Término anticipado: en el ajuste del mes de `fecha` se dan de baja el derecho de uso neto y el pasivo restante, y la
   * diferencia va a otros ingresos u otros gastos; después ya no hay cuotas.
   */
  terminar(s: Sesion, id: string, d: z.infer<typeof TerminarArrendamientoSchema>) {
    return this.tx(s, async (q) => {
      const [r] = await leerArrendamientos(q, { id });
      if (!r) throw new NotFoundException('El arrendamiento no existe');
      if (r.estado === 'terminado') throw new ConflictException('El contrato ya está terminado');
      if (d.fecha < r.fechaReconocimiento) throw new BadRequestException('La fecha de término no puede ser anterior a la fecha de reconocimiento');
      const tabla = tablaArrendamiento(contratoDe(r), 1, () => 1);
      const ultimo = tabla.filas[tabla.filas.length - 1]?.periodo;
      if (ultimo && periodoDe(d.fecha) > ultimo) throw new BadRequestException('La fecha de término es posterior al fin del plazo del contrato');
      if (await periodoCerrado(q, d.fecha)) throw new ConflictException(`El período de ${d.fecha.slice(5, 7)}-${d.fecha.slice(0, 4)} está cerrado: reábrelo para terminar el contrato en esa fecha`);
      const [posterior] = await q(
        `SELECT 1 FROM arrendamiento_ajustes x JOIN asientos a ON a.id = x.asiento_id WHERE x.arrendamiento_id = $1 AND a.vigente AND x.periodo > $2`,
        [id, periodoDe(d.fecha)],
      );
      if (posterior) throw new ConflictException('El contrato tiene ajustes registrados después de esa fecha: reversa esos asientos primero');
      await q(`UPDATE arrendamientos SET estado = 'terminado', fecha_termino = $2, motivo_termino = $3 WHERE id = $1`, [id, d.fecha, d.motivo]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'arrendamiento', entidadId: id, accion: 'terminar', cambios: d, ip: s.ip });
      return this.detalle(q, s.tenantId, id);
    });
  }

  eliminar(s: Sesion, id: string) {
    return this.tx(s, async (q) => {
      const [r] = await leerArrendamientos(q, { id });
      if (!r) throw new NotFoundException('El arrendamiento no existe');
      if (r.conAsientos) throw new ConflictException('El contrato tiene asientos registrados: reversa los ajustes de arrendamientos o termínalo');
      await q(`DELETE FROM arrendamientos WHERE id = $1`, [id]);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'arrendamiento', entidadId: id, accion: 'eliminar', cambios: { codigo: r.codigo, descripcion: r.descripcion }, ip: s.ip,
      });
    });
  }
}

/** La cuenta de la categoría de gasto Arriendo en la determinación, o la cuenta imputable de gasto llamada Arriendo. */
export async function cuentaArriendoPorDefecto(q: Q): Promise<string | null> {
  const [d] = await q<{ cuenta_id: string }>(
    `SELECT d.cuenta_id FROM determinacion_cuentas d JOIN categorias_gasto g ON g.id = d.referencia_id
      WHERE d.clave = 'gasto' AND lower(g.nombre) LIKE 'arriendo%' ORDER BY g.nombre LIMIT 1`,
  );
  if (d) return d.cuenta_id;
  const [k] = await q<{ id: string }>(`SELECT id FROM cuentas WHERE imputable AND activa AND tipo = 'gasto' AND lower(nombre) LIKE 'arriendo%' ORDER BY codigo LIMIT 1`);
  return k?.id ?? null;
}
