import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { totalConIva, calcularTotales, momentoEnChile, preciar, unidadAdmiteDecimales } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { contabilizar } from '../contabilidad/automaticos';
import { periodoCerrado } from '../contabilidad/motor';
import { FacturacionService } from '../facturacion/facturacion.service';
import { tipoDte } from '../facturacion/mapeo';
import { anotarEvento } from '../integracion/anotar';
import { cargarContextoPrecios } from '../precios/contexto';
import { descontarVenta } from '../produccion/consumo-venta';
import { notificar } from '../reportes-medida/notificaciones.service';
import { crearComandas } from '../restaurante/comandas';
import { resolverModificadores } from '../restaurante/restaurante';
import { SeriesSchema, venderSeries } from '../stock/series';
import { cobrarGarantias, garantiasActivas, totalGarantias } from './envases';
import { guardarLineas, guardarPagos } from './guardar-venta';
import { siguiente } from './lineas';
import { PagoSchema, redondeoAlContado, revisarPagos } from './pagos';
import { calcularEsperado } from './turnos.service';
import { consumirVenta } from '../contratos/consumo';
import { tasaIva } from '../impuestos/parametros';
import { parametros } from '../parametros/parametros';

const Pesos = z.number().int().min(0).max(1_000_000_000);

/** La venta tal como la cobró la caja: con sus precios, no con los del servidor. Solo boleta y al contado. */
export const VentaSinConexionSchema = z.object({
  id: z.string().uuid(),
  cajaId: z.string().uuid(),
  /** El turno que estaba abierto al vender; puede haberse cerrado después. */
  turnoId: z.string().uuid(),
  vendedorId: z.string().uuid(),
  /** Mesón: el cliente elegido, si ya estaba en pantalla antes del corte. */
  clienteId: z.string().uuid().nullable().default(null),
  /** Cuándo se cobró, con el reloj de la caja corregido con el del servidor. */
  ocurridaEn: z.string().datetime({ offset: true }),
  lineas: z
    .array(
      z.object({
        productoId: z.string().uuid(),
        descripcion: z.string().trim().min(1).max(200),
        cantidad: z.number().positive().max(1_000_000),
        precio: Pesos,
        precioBase: Pesos,
        descuentoPorcentaje: z.number().min(0).max(100).default(0),
        descuentoPromocion: Pesos.default(0),
        exento: z.boolean(),
        listaId: z.string().uuid().nullable().default(null),
        series: SeriesSchema.default([]),
        /** Restaurante: las opciones con el extra que se cobró, ya sumado en `precio`, y la nota para la cocina. */
        modificadores: z.array(z.object({ id: z.string().uuid(), nombre: z.string().trim().min(1).max(60), precioExtra: Pesos })).max(20).default([]),
        nota: z.string().trim().max(140).nullable().default(null),
        promocion: z.object({ id: z.string().uuid(), nombre: z.string().max(200) }).nullable().default(null),
      }),
    )
    .min(1)
    .max(300),
  /** Envases cobrados como garantía, fuera de la boleta. */
  garantias: z.array(z.object({ productoId: z.string().uuid(), descripcion: z.string().trim().min(1).max(200), cantidad: z.number().int().positive().max(10_000), precio: Pesos })).max(50).default([]),
  pagos: z.array(PagoSchema).max(6),
  /** El de la boleta: sin las garantías ni la propina. */
  total: Pesos,
  propina: Pesos.default(0),
  /** Restaurante: el número que dio la caja, con su letra. */
  pedido: z.object({ serie: z.string().regex(/^[A-Z]$/), numero: z.number().int().positive().max(1_000_000) }).nullable().default(null),
  /** Las comandas ya salieron en papel. Si no, al subir aparecen en la pantalla de cocina. */
  comandasImpresas: z.boolean().default(false),
});

export const ListarSinConexionSchema = z.object({
  porRevisar: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
  limite: z.coerce.number().int().min(1).max(200).default(50),
  desde: z.coerce.number().int().min(0).default(0),
});

/** Por qué una venta queda por revisar. La web pone el texto. */
export type Motivo =
  | 'precio_distinto' | 'exencion_distinta' | 'producto_inactivo' | 'descuento' | 'vendedor_sin_acceso' | 'subida_por_otro' | 'caja_no_habilitada'
  | 'hora_corregida' | 'demora' | 'turno_cerrado' | 'periodo_cerrado' | 'repetida_distinta' | 'series' | 'modificadores' | 'contrato_excedido';

/** Margen antes de desconfiar del reloj de la caja. */
const TOLERANCIA_RELOJ = 2 * 60_000;

@Injectable()
export class SinConexionService {
  constructor(
    private readonly db: DbService,
    private readonly facturacion: FacturacionService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /**
   * Registra una venta que ya ocurrió. El cliente se fue con su compra, así que casi nada la rechaza: se guarda lo que se
   * cobró y lo que no calza queda por revisar. Solo falla lo que no se puede registrar (un producto o un turno que no
   * existen, o pagos que no cubren el total), y la caja la conserva.
   */
  async registrar(s: Sesion, d: z.infer<typeof VentaSinConexionSchema>) {
    const r = await this.db.tx(s.tenantId, (q) => this.registrarEn(q, s, d));
    if (r.documentoId) await this.facturacion.emitirSiSePuede(s.tenantId, r.documentoId);
    return { id: d.id, numero: r.numero, repetida: r.repetida, porRevisar: r.motivos.length > 0 };
  }

  private async registrarEn(q: Q, s: Sesion, d: z.infer<typeof VentaSinConexionSchema>) {
    // Primero el turno: si la misma venta está entrando por otro lado (un envío que tardó de más), esto la espera y
    // después la encuentra registrada.
    const [turno] = await q<{ id: string; estado: string; abierto_en: Date; cerrado_en: Date | null; fondo_inicial: string; declarado: Record<string, number> | null; sucursal_id: string; caja: string; sin_conexion: boolean }>(
      `SELECT t.id, t.estado, t.abierto_en, t.cerrado_en, t.fondo_inicial, t.declarado, c.sucursal_id, c.nombre AS caja, c.sin_conexion
         FROM turnos_caja t JOIN cajas c ON c.id = t.caja_id WHERE t.id = $1 AND t.caja_id = $2 FOR UPDATE OF t`,
      [d.turnoId, d.cajaId],
    );
    const [previa] = await q<{ numero: string; total: string }>(`SELECT numero, total FROM ventas WHERE id = $1`, [d.id]);
    if (previa) return this.repetida(q, s, d, previa);
    if (!turno) throw new BadRequestException('El turno de esta venta no existe en esa caja');
    const motivos = new Set<Motivo>();
    if (!turno.sin_conexion) motivos.add('caja_no_habilitada');

    // La hora de la caja manda, dentro de lo posible: ni antes de abrir el turno ni en el futuro.
    const dicha = Date.parse(d.ocurridaEn);
    const minimo = new Date(turno.abierto_en).getTime();
    const maximo = Math.min(Date.now(), turno.cerrado_en ? new Date(turno.cerrado_en).getTime() : Infinity);
    const ocurrida = new Date(Math.max(minimo, Math.min(dicha, maximo)));
    if (Math.abs(ocurrida.getTime() - dicha) > TOLERANCIA_RELOJ) motivos.add('hora_corregida');
    // Un corte muy largo se le avisa a quien revisa: mientras tanto las ventas estaban en un solo equipo.
    if (Date.now() - ocurrida.getTime() > (await parametros(q)).cajaHorasSinConexion * 3_600_000) motivos.add('demora');

    const [vendedor] = await q<{ activa: boolean; es_dueno: boolean; permisos: string[] }>(
      `SELECT m.activa, r.es_dueno, r.permisos FROM membresias m JOIN roles r ON r.id = m.rol_id WHERE m.usuario_id = $1 AND m.tenant_id = $2`,
      [d.vendedorId, s.tenantId],
    );
    if (!vendedor) throw new BadRequestException('Quien hizo la venta no es de esta empresa');
    const podia = (permiso: string) => vendedor.es_dueno || vendedor.permisos.includes(permiso);
    if (!vendedor.activa || !podia('ventas.crear')) motivos.add('vendedor_sin_acceso');
    if (d.vendedorId !== s.usuarioId) motivos.add('subida_por_otro');

    const productos = await this.productos(q, d.lineas.map((l) => l.productoId));
    for (const l of d.lineas) {
      const p = productos.get(l.productoId);
      if (!p) throw new BadRequestException(`«${l.descripcion}» no existe en el catálogo`);
      if (l.descuentoPorcentaje > 0 && l.descuentoPromocion > 0) throw new BadRequestException(`«${l.descripcion}» trae dos descuentos`);
      if (!unidadAdmiteDecimales(p.unidad) && !Number.isInteger(l.cantidad)) throw new BadRequestException(`«${l.descripcion}» se vende por unidades`);
      if (!p.activo) motivos.add('producto_inactivo');
      if (p.exento !== l.exento) motivos.add('exencion_distinta');
    }
    const totales = this.totales(d, await tasaIva(q, hoyEnChile(ocurrida)));
    if (d.propina > totales.total) throw new BadRequestException('La propina no puede superar el total de la venta');
    if (totales.total !== d.total) throw new BadRequestException(`El total de la venta no calza con sus líneas: suman $${totales.total.toLocaleString('es-CL')}`);
    const envases = await this.productos(q, d.garantias.map((g) => g.productoId));
    const activas = d.garantias.length > 0 && (await garantiasActivas(q, s.tenantId));
    for (const g of d.garantias) {
      const e = envases.get(g.productoId);
      if (!e) throw new BadRequestException(`«${g.descripcion}» no existe en el catálogo`);
      if (e.tipo !== 'simple') throw new BadRequestException(`«${g.descripcion}» no puede ser un envase`);
      if (!activas || !e.es_envase) motivos.add('exencion_distinta');
    }
    const garantia = totalGarantias(d.garantias);
    revisarPagos(d.pagos);
    const redondeo = redondeoAlContado(d.pagos, totales.total + garantia + d.propina);

    const [empresa] = await q<{ tope_descuento: string }>(`SELECT tope_descuento FROM tenants WHERE id = $1`, [s.tenantId]);
    const descuento = Math.max(...d.lineas.map((l) => l.descuentoPorcentaje));
    if (descuento > 0 && (!podia('descuentos.aplicar') || (descuento > Number(empresa.tope_descuento) && !podia('descuentos.sobre_tope')))) motivos.add('descuento');
    const [cliente] = d.clienteId ? await q<{ id: string }>(`SELECT id FROM clientes WHERE id = $1`, [d.clienteId]) : [];
    const garantiaServidor = d.garantias.reduce((t, g) => t + g.cantidad * Number(envases.get(g.productoId)!.precio), 0);
    const extras: number[] = [];
    for (const l of d.lineas) {
      const vigentes = await this.extrasVigentes(q, productos.get(l.productoId)!, l.modificadores.map((m) => m.id));
      if (vigentes === null) motivos.add('modificadores');
      extras.push(vigentes ?? l.modificadores.reduce((t, m) => t + m.precioExtra, 0));
    }
    const segun = await this.totalSegunServidor(q, d, productos, extras, { sucursalId: turno.sucursal_id, clienteId: cliente?.id ?? null }, ocurrida);
    const enServidor = garantiaServidor - garantia + segun.total;
    if (enServidor !== totales.total) motivos.add('precio_distinto');

    const numero = await siguiente(q, s.tenantId, 'venta');
    await q(
      `INSERT INTO ventas (id, tenant_id, numero, sucursal_id, caja_id, turno_id, vendedor_id, cliente_id, tipo_documento, descuento, neto, exento, iva, total, redondeo, creada_en, garantias, propina, pedido, pedido_serie)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'boleta',$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
      [d.id, s.tenantId, numero, turno.sucursal_id, d.cajaId, turno.id, d.vendedorId, cliente?.id ?? null, totales.descuento, totales.neto, totales.exento, totales.iva, totales.total, redondeo, ocurrida, garantia, d.propina, d.pedido?.numero ?? null, d.pedido?.serie ?? null],
    );
    // Una lista o promoción borrada durante el corte no impide registrar la venta: se conserva el nombre de la promoción.
    const existentes = await this.referencias(q, d);
    await guardarLineas(
      q, s.tenantId, d.id,
      d.lineas.map((l, i) => ({
        ...l, contratoLineaId: segun.contratos[i], descuento: totales.lineas[i].descuento, total: totales.lineas[i].total,
        listaId: l.listaId && existentes.has(l.listaId) ? l.listaId : null, promocion: l.promocion && existentes.has(l.promocion.id) ? l.promocion : null,
      })),
    );
    await guardarPagos(q, s.tenantId, d.id, d.pagos);
    const seriesCalzan = await venderSeries(
      q, { tenantId: s.tenantId, sucursalId: turno.sucursal_id, ventaId: d.id, usuarioId: d.vendedorId, fecha: momentoEnChile(ocurrida).fecha, estricto: false },
      d.lineas.map((l, i) => ({ linea: i + 1, productoId: l.productoId, descripcion: l.descripcion, cantidad: l.cantidad, series: l.series })),
    );
    if (!seriesCalzan) motivos.add('series');
    await descontarVenta(
      q,
      { tenantId: s.tenantId, sucursalId: turno.sucursal_id, origen: { tipo: 'venta', id: d.id }, motivo: `Venta ${numero}`, usuarioId: d.vendedorId },
      d.lineas.map((l, i) => ({ linea: i + 1, productoId: l.productoId, tipo: productos.get(l.productoId)!.tipo, cantidad: l.cantidad, modificadores: l.modificadores.map((m) => m.id) })),
    );
    // La venta ya ocurrió: consume aunque se pase del contrato, y entonces queda por revisar.
    if (await consumirVenta(q, s.tenantId, d.id, { sinTope: (lineaId) => segun.exigentes.has(lineaId) })) motivos.add('contrato_excedido');
    anotarEvento(q, 'venta.registrada', d.id);
    if (d.pedido) {
      await crearComandas(
        q, { tenantId: s.tenantId, ventaId: d.id, sucursalId: turno.sucursal_id, pedido: d.pedido.numero, creadaEn: ocurrida, hecha: d.comandasImpresas },
        d.lineas.map((l) => {
          const p = productos.get(l.productoId)!;
          return { estacion: p.estacion, descripcion: p.nombre, cantidad: l.cantidad, modificadores: l.modificadores.map((m) => m.nombre), nota: l.nota };
        }),
      );
    }

    await cobrarGarantias(q, { tenantId: s.tenantId, sucursalId: turno.sucursal_id, ventaId: d.id, turnoId: turno.id, usuarioId: d.vendedorId, numero, fecha: ocurrida }, d.garantias);

    let cuadreAntes: Record<string, number> | null = null;
    let fechaContable: string | null = null;
    if (turno.estado === 'cerrado') {
      motivos.add('turno_cerrado');
      fechaContable = momentoEnChile(ocurrida).fecha;
      if (await periodoCerrado(q, fechaContable)) {
        motivos.add('periodo_cerrado');
        fechaContable = hoyEnChile();
      }
      const { esperado } = await calcularEsperado(q, turno);
      const despues = Object.fromEntries(Object.entries(esperado).map(([m, e]) => [m, Number(turno.declarado?.[m] ?? 0) - e]));
      cuadreAntes = Object.fromEntries(Object.entries(despues).map(([m, dif]) => [m, dif + d.pagos.filter((p) => p.medio === m).reduce((t, p) => t + p.monto, 0)]));
      await q(`UPDATE turnos_caja SET esperado = $2, diferencia = $3 WHERE id = $1`, [turno.id, JSON.stringify(esperado), Object.values(despues).reduce((t, x) => t + x, 0)]);
    }
    await this.anotar(q, s, d.id, motivos, { totalServidor: enServidor === totales.total ? null : enServidor, cuadreAntes, fechaContable, caja: turno.caja });
    if (cuadreAntes) await contabilizar(q, s.tenantId, { tipo: 'venta_tardia', id: d.id }, s.usuarioId);

    // La facturación pudo activarse durante el corte: la boleta se emite con la fecha de la venta.
    const documentoId = (await this.facturacion.activa(q, s.tenantId))
      ? await this.facturacion.prepararDocumento(q, s.tenantId, { ventaId: d.id, tipoDte: tipoDte('boleta', d.lineas), total: totales.total })
      : null;
    return { numero, repetida: false, motivos: [...motivos], documentoId };
  }

  /** Ya estaba: se perdió la respuesta de un envío anterior. Si aquel decía otra cosa, alguien tiene que mirarlo. */
  private async repetida(q: Q, s: Sesion, d: z.infer<typeof VentaSinConexionSchema>, previa: { numero: string; total: string }) {
    // Un pedido que alcanzó a entrar en línea ya tenía otro número: vale el que se llevó el cliente. Y si la caja imprimió sus
    // comandas, la cocina ya lo tiene en papel.
    if (d.pedido) {
      await q(`UPDATE ventas SET pedido = $2, pedido_serie = $3 WHERE id = $1`, [d.id, d.pedido.numero, d.pedido.serie]);
      await q(`UPDATE comandas SET pedido = $2 WHERE venta_id = $1`, [d.id, d.pedido.numero]);
      if (d.comandasImpresas) await q(`UPDATE comandas SET estado = 'lista', lista_en = now() WHERE venta_id = $1 AND estado = 'pendiente'`, [d.id]);
    }
    const pagos = await q<{ medio: string; monto: string }>(`SELECT medio, monto FROM pagos WHERE venta_id = $1`, [d.id]);
    const clave = (ps: { medio: string; monto: number | string }[]) => ps.map((p) => `${p.medio}:${p.monto}`).sort().join();
    const motivos: Motivo[] = [];
    if (Number(previa.total) !== d.total || clave(pagos) !== clave(d.pagos)) {
      const [anotada] = await q(`SELECT 1 FROM ventas_sin_conexion WHERE venta_id = $1`, [d.id]);
      motivos.push('repetida_distinta');
      if (!anotada) await this.anotar(q, s, d.id, new Set(motivos), { totalServidor: d.total, cuadreAntes: null, fechaContable: null, caja: '' });
    }
    return { numero: Number(previa.numero), repetida: true, motivos, documentoId: null };
  }

  private async anotar(
    q: Q, s: Sesion, ventaId: string, motivos: Set<Motivo>,
    o: { totalServidor: number | null; cuadreAntes: Record<string, number> | null; fechaContable: string | null; caja: string },
  ) {
    // Un aviso por tanda: si ya hay otras esperando, a quien revisa ya se le avisó.
    const [pendiente] = motivos.size ? await q(`SELECT 1 FROM ventas_sin_conexion WHERE motivos <> '{}' AND revisada_en IS NULL LIMIT 1`) : [];
    await q(
      `INSERT INTO ventas_sin_conexion (tenant_id, venta_id, subida_por, total_servidor, motivos, cuadre_antes, fecha_contable) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [s.tenantId, ventaId, s.usuarioId, o.totalServidor, [...motivos], o.cuadreAntes && JSON.stringify(o.cuadreAntes), o.fechaContable],
    );
    await this.auditoria.registrar(q, {
      tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'venta', entidadId: ventaId, accion: 'subir_sin_conexion', cambios: { motivos: [...motivos], totalServidor: o.totalServidor }, ip: s.ip,
    });
    if (!motivos.size || pendiente) return;
    const quienes = await q<{ usuario_id: string }>(
      `SELECT m.usuario_id FROM membresias m JOIN roles r ON r.id = m.rol_id
        WHERE m.tenant_id = $1 AND m.activa AND (r.es_dueno OR r.permisos @> ARRAY['reportes.ver', 'ventas.anular'])`,
      [s.tenantId],
    );
    await notificar(q, s.tenantId, quienes.map((x) => x.usuario_id), {
      titulo: 'Ventas sin conexión por revisar', cuerpo: `${o.caja || 'Una caja'} subió ventas que no calzan con lo que tiene el sistema.`, enlace: '/ventas-sin-conexion',
    });
  }

  private async productos(q: Q, ids: string[]) {
    const filas = await q<{ id: string; nombre: string; estacion: 'cocina' | 'bar' | null; tipo: string; unidad: string; categoria_id: string | null; precio: string; exento: boolean; activo: boolean; es_envase: boolean }>(
      `SELECT p.id, p.nombre, c.estacion, p.tipo, p.unidad, p.categoria_id, p.precio, p.exento, p.activo, p.es_envase
         FROM productos p LEFT JOIN categorias c ON c.id = p.categoria_id WHERE p.id = ANY($1::uuid[])`,
      [[...new Set(ids)]],
    );
    return new Map(filas.map((p) => [p.id, p]));
  }

  private totales(d: z.infer<typeof VentaSinConexionSchema>, iva: number) {
    try {
      return calcularTotales(d.lineas.map((l) => ({ cantidad: l.cantidad, precioUnitario: l.precio, descuentoPorcentaje: l.descuentoPorcentaje, descuentoMonto: l.descuentoPromocion, exento: l.exento })), 'boleta', iva);
    } catch (e) {
      if (e instanceof RangeError) throw new BadRequestException(e.message);
      throw e;
    }
  }

  /** Lo que suman hoy las opciones elegidas; null si alguna ya no se ofrece con ese producto o falta una obligatoria. */
  private async extrasVigentes(q: Q, producto: { id: string; nombre: string }, opciones: string[]): Promise<number | null> {
    try {
      return (await resolverModificadores(q, producto, opciones)).reduce((t, o) => t + o.precioExtra, 0);
    } catch (e) {
      if (e instanceof BadRequestException) return null;
      throw e;
    }
  }

  /** El total con los precios de hoy y las promociones que corrían a la hora de la venta. */
  private async totalSegunServidor(q: Q, d: z.infer<typeof VentaSinConexionSchema>, productos: Awaited<ReturnType<SinConexionService['productos']>>, extras: number[], donde: { sucursalId: string; clienteId: string | null }, ocurrida: Date) {
    const contexto = await cargarContextoPrecios(q, { ...donde, productoIds: [...productos.keys()], momento: momentoEnChile(ocurrida) });
    /*
     * El contrato de cada línea lo decide el servidor, no la caja: es de contrato la que se cobró a su precio. A las demás se
     * les aplica mientras quede cantidad: si la caja no lo sabía, el total no calza y queda por revisar.
     */
    const de = (i: number) => contexto.contratos?.[d.lineas[i].productoId];
    const contratos = d.lineas.map((l, i) => (de(i) && !l.descuentoPromocion && l.precio === de(i)!.precio + extras[i] ? de(i)!.lineaId : null));
    const usado = new Map<string, number>();
    d.lineas.forEach((l, i) => { if (contratos[i]) usado.set(contratos[i]!, (usado.get(contratos[i]!) ?? 0) + l.cantidad); });
    const aplica = d.lineas.map((l, i) => {
      const c = de(i);
      if (!c) return undefined;
      if (contratos[i] || c.disponible === null) return c;
      const antes = usado.get(c.lineaId) ?? 0;
      if (antes + l.cantidad > c.disponible) return undefined;
      usado.set(c.lineaId, antes + l.cantidad);
      return c;
    });
    // Contratos donde pasarse se avisa: los que bloquean y aquellos cuyo precio no es el de la ficha.
    const exigentes = new Set(Object.entries(contexto.contratos ?? {}).filter(([p, c]) => c.alAgotar === 'bloquear' || c.precio !== Number(productos.get(p)?.precio)).map(([, c]) => c.lineaId));
    const precios = preciar(
      d.lineas.map((l, i) => {
        const p = productos.get(l.productoId)!;
        return {
          contrato: aplica[i],
          productoId: p.id, categoriaId: p.categoria_id, precio: Number(p.precio), extras: extras[i], cantidad: l.cantidad, porUnidad: !unidadAdmiteDecimales(p.unidad),
          // Si ganó una promoción, el descuento manual que se pidió ya no se sabe: la promoción se vuelve a calcular sola.
          descuentoPorcentaje: l.descuentoPorcentaje,
        };
      }),
      contexto,
    );
    const total = totalConIva(
      precios.map((p, i) => ({
        cantidad: d.lineas[i].cantidad, precioUnitario: p.precioUnitario, descuentoPorcentaje: p.descuentoPorcentaje, descuentoMonto: p.descuentoPromocion, exento: d.lineas[i].exento,
      })),
    );
    return { total, contratos, exigentes };
  }

  private async referencias(q: Q, d: z.infer<typeof VentaSinConexionSchema>) {
    const ids = d.lineas.flatMap((l) => [l.listaId, l.promocion?.id]).filter((x): x is string => Boolean(x));
    if (!ids.length) return new Set<string>();
    const filas = await q<{ id: string }>(`SELECT id FROM listas_precios WHERE id = ANY($1::uuid[]) UNION ALL SELECT id FROM promociones WHERE id = ANY($1::uuid[])`, [ids]);
    return new Set(filas.map((f) => f.id));
  }

  /** Ventas hechas sin conexión; por defecto, solo las que alguien tiene que mirar. */
  listar(s: Sesion, f: z.infer<typeof ListarSinConexionSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const donde = f.porRevisar ? `WHERE x.motivos <> '{}' AND x.revisada_en IS NULL` : '';
      const [{ total }] = await q<{ total: number }>(`SELECT count(*)::int AS total FROM ventas_sin_conexion x ${donde}`);
      const filas = await q<Record<string, any>>(
        `SELECT v.id, v.numero, v.total, v.creada_en, x.recibida_en, x.total_servidor, x.motivos, x.revisada_en, c.nombre AS caja, su.nombre AS sucursal,
                uv.nombre AS vendedor, us.nombre AS subida_por, ur.nombre AS revisada_por,
                (SELECT string_agg(l.descripcion, ', ' ORDER BY l.linea) FROM venta_lineas l WHERE l.venta_id = v.id AND l.linea <= 3) AS productos,
                (SELECT count(*)::int FROM venta_lineas l WHERE l.venta_id = v.id) AS lineas
           FROM ventas_sin_conexion x JOIN ventas v ON v.id = x.venta_id JOIN sucursales su ON su.id = v.sucursal_id LEFT JOIN cajas c ON c.id = v.caja_id
           JOIN usuarios uv ON uv.id = v.vendedor_id JOIN usuarios us ON us.id = x.subida_por LEFT JOIN usuarios ur ON ur.id = x.revisada_por
          ${donde} ORDER BY v.creada_en DESC, v.id LIMIT $1 OFFSET $2`,
        [f.limite, f.desde],
      );
      return {
        total,
        datos: filas.map((v) => ({
          id: v.id as string, referencia: referenciaSinConexion(v.id), numero: Number(v.numero), total: Number(v.total), totalServidor: v.total_servidor === null ? null : Number(v.total_servidor),
          creadaEn: v.creada_en as Date, recibidaEn: v.recibida_en as Date, caja: v.caja as string | null, sucursal: v.sucursal as string, vendedor: v.vendedor as string,
          subidaPor: v.subida_por as string, motivos: v.motivos as Motivo[], productos: v.productos as string, lineas: v.lineas as number,
          revisadaEn: v.revisada_en as Date | null, revisadaPor: v.revisada_por as string | null,
        })),
      };
    });
  }

  revisar(s: Sesion, ventaId: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [x] = await q<{ revisada_en: Date | null }>(`SELECT revisada_en FROM ventas_sin_conexion WHERE venta_id = $1 FOR UPDATE`, [ventaId]);
      if (!x) throw new NotFoundException('Esa venta no se hizo sin conexión');
      if (x.revisada_en) return { ok: true };
      await q(`UPDATE ventas_sin_conexion SET revisada_por = $2, revisada_en = now() WHERE venta_id = $1`, [ventaId, s.usuarioId]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'venta', entidadId: ventaId, accion: 'revisar_sin_conexion', cambios: {}, ip: s.ip });
      return { ok: true };
    });
  }
}

/** La que se imprime en el comprobante, mientras la venta no tiene número. */
export const referenciaSinConexion = (ventaId: string) => `SC-${ventaId.slice(0, 8).toUpperCase()}`;
