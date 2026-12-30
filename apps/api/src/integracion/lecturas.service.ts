import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { momentoEnChile, parsearRut, preciar, precioDeLista, redondear, unidadAdmiteDecimales } from '@erpia/dominio';
import { z } from 'zod';
import { DbService, Q } from '../comun/db.service';
import { asegurarPlan } from '../contabilidad/plan';
import { FacturacionService } from '../facturacion/facturacion.service';
import { aProductoPrecio } from '../precios/comun';
import { cargarContextoPrecios } from '../precios/contexto';
import { DefinicionSchema, PeriodoSchema } from '../reportes-medida/definicion';
import { ejecutarReporte, puedeVerConjunto } from '../reportes-medida/motor';
import type { PreciosSchema } from './esquemas';
import { ASIENTOS, CUENTAS, deudaDeCliente, type Forma, PaginaSchema, paginar, POR_COBRAR, POR_PAGAR, SE_DEBE_SQL, uno } from './formas';
import type { LlaveIntegracion } from './llave.guard';
import { type Responsable, responsableDe } from './responsable';

export const PorCobrarConsultaSchema = PaginaSchema.extend({ clienteId: z.string().uuid().optional().describe('Solo lo que debe este cliente, con su resumen') });
export const PorPagarConsultaSchema = PaginaSchema.extend({ proveedorId: z.string().uuid().optional() });
export const AsientosConsultaSchema = PaginaSchema.extend({
  periodo: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Usa el formato AAAA-MM').optional().describe('Mes AAAA-MM; sin él, todos'),
});
export const PreciosConsultaSchema = z.object({
  clienteRut: z.string().trim().max(20).optional().describe('Con su lista de precios; sin él, el precio de cualquier cliente'),
  sucursalId: z.string().uuid().optional().describe('Por defecto, la primera sucursal activa'),
  productoIds: z
    .string()
    .transform((v) => [...new Set(v.split(',').map((x) => x.trim()).filter(Boolean))])
    .pipe(z.array(z.string().uuid()).min(1, 'Indica al menos un producto').max(500))
    .describe('Hasta 500 ids, separados por coma'),
});
const Dia = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD').optional();
export const DatosReporteConsultaSchema = z.object({ desde: Dia.describe('Con `hasta`, reemplaza al período del reporte'), hasta: Dia });

const FILAS_REPORTE = 10_000;

/** Lo que otros sistemas leen con su llave, además de clientes, productos y stock (IntegracionService). */
@Injectable()
export class LecturasService {
  constructor(
    private readonly db: DbService,
    private readonly facturacion: FacturacionService,
  ) {}

  /** Una página de cualquier forma. */
  pagina<T>(l: LlaveIntegracion, forma: Forma<T>, consulta: unknown) {
    const f = PaginaSchema.parse(consulta);
    return this.db.tx(l.tenantId, (q) => paginar(q, forma, f));
  }

  uno<T>(l: LlaveIntegracion, forma: Forma<T>, id: string, noExiste: string): Promise<T> {
    return this.db.tx(l.tenantId, async (q) => {
      const r = await uno(q, forma, id);
      if (!r) throw new NotFoundException(noExiste);
      return r;
    });
  }

  productoPorSku<T>(l: LlaveIntegracion, forma: Forma<T>, sku: string): Promise<T> {
    return this.db.tx(l.tenantId, async (q) => {
      const id = await idPorSku(q, sku);
      if (!id) throw new NotFoundException('No hay un producto con ese SKU');
      return (await uno(q, forma, id))!;
    });
  }

  async foto(l: LlaveIntegracion, productoId: string): Promise<{ tipo: string; contenido: Buffer }> {
    const [f] = await this.db.tx(l.tenantId, (q) => q<{ tipo: string; contenido: Uint8Array }>(`SELECT tipo, contenido FROM producto_fotos WHERE producto_id = $1`, [productoId]));
    if (!f) throw new NotFoundException('El producto no existe o no tiene foto');
    return { tipo: f.tipo, contenido: Buffer.from(f.contenido) };
  }

  pdf(l: LlaveIntegracion, documentoId: string, formato?: string) {
    return this.facturacion.pdfDe(l.tenantId, documentoId, formato === 'carta' || formato === 'termica80' ? formato : undefined);
  }

  /* ------------------------------------------------------------------ cobranza y compras */

  porCobrar(l: LlaveIntegracion, f: z.infer<typeof PorCobrarConsultaSchema>) {
    return this.db.tx(l.tenantId, async (q) => {
      const cliente = f.clienteId ? await deudaDeCliente(q, f.clienteId) : null;
      if (f.clienteId && !cliente) throw new NotFoundException('El cliente no existe');
      const pagina = await paginar(q, POR_COBRAR, f, {
        donde: `x.condicion = 'credito' AND x.estado = 'pagada' AND x.estado_cobro = 'pendiente' AND x.saldo > 0 AND ($5::uuid IS NULL OR x.cliente_id = $5)`, params: [f.clienteId ?? null],
      });
      return { ...pagina, cliente };
    });
  }

  porPagar(l: LlaveIntegracion, f: z.infer<typeof PorPagarConsultaSchema>) {
    return this.db.tx(l.tenantId, (q) =>
      paginar(q, POR_PAGAR, f, { donde: `x.estado = 'aceptada' AND ($5::uuid IS NULL OR x.proveedor_id = $5) AND ${SE_DEBE_SQL()}`, params: [f.proveedorId ?? null] }),
    );
  }

  /* ------------------------------------------------------------------ precios */

  /** El precio que se cobraría hoy por una unidad de cada producto, y de dónde sale. El mismo cálculo de la caja y de los pedidos. */
  precios(l: LlaveIntegracion, f: z.infer<typeof PreciosConsultaSchema>): Promise<z.infer<typeof PreciosSchema>> {
    return this.db.tx(l.tenantId, async (q) => {
      let clienteId: string | null = null;
      if (f.clienteRut) {
        const rut = parsearRut(f.clienteRut);
        if (!rut) throw new BadRequestException('RUT inválido: revisa el dígito verificador');
        const [c] = await q<{ id: string }>(`SELECT id FROM clientes WHERE rut = $1`, [rut.cuerpo]);
        if (!c) throw new NotFoundException('No hay un cliente con ese RUT');
        clienteId = c.id;
      }
      const [sucursal] = await q<{ id: string }>(`SELECT id FROM sucursales WHERE (($1::uuid IS NULL AND activa) OR id = $1) AND ($2::uuid[] IS NULL OR id = ANY($2)) ORDER BY creado_en LIMIT 1`, [f.sucursalId ?? null, l.sucursales ?? null]);
      if (!sucursal) throw new NotFoundException('La sucursal no existe');
      const filas = await q(`SELECT id, sku, nombre, unidad, categoria_id, precio, exento FROM productos WHERE id = ANY($1::uuid[]) ORDER BY lower(nombre), id`, [f.productoIds]);
      const productos = filas.map(aProductoPrecio);
      const ahora = new Date();
      const contexto = await cargarContextoPrecios(q, { sucursalId: sucursal.id, clienteId, productoIds: productos.map((p) => p.id), momento: momentoEnChile(ahora) });
      return {
        fecha: ahora.toISOString(),
        datos: productos.map((p) => {
          // Cada producto por su cuenta: la cantidad de uno no debe darle precio por volumen a otra línea.
          const [r] = preciar([{ productoId: p.id, categoriaId: p.categoriaId, precio: p.precio, cantidad: 1, porUnidad: !unidadAdmiteDecimales(p.unidad), contrato: contexto.contratos?.[p.id] }], contexto, 'unitario');
          const deLista = precioDeLista(p, contexto.lista);
          const origen = r.promocion
            ? { tipo: 'promocion' as const, ...r.promocion }
            : r.precioUnitario < deLista
              ? { tipo: 'cantidad' as const, id: null, nombre: null }
              : contexto.lista && deLista !== p.precio
                ? { tipo: 'lista' as const, id: contexto.lista.id, nombre: contexto.lista.nombre }
                : { tipo: 'gondola' as const, id: null, nombre: null };
          return { productoId: p.id, sku: p.sku, precioBase: p.precio, precio: redondear(r.precioUnitario * (1 - r.descuentoPorcentaje / 100)), origen };
        }),
      };
    });
  }

  /* ------------------------------------------------------------------ contabilidad */

  planCuentas(l: LlaveIntegracion, consulta: unknown) {
    const f = PaginaSchema.parse(consulta);
    return this.db.tx(l.tenantId, async (q) => {
      await asegurarPlan(q, l.tenantId);
      return paginar(q, CUENTAS, f);
    });
  }

  asientos(l: LlaveIntegracion, f: z.infer<typeof AsientosConsultaSchema>) {
    const desde = f.periodo ? `${f.periodo}-01` : null;
    return this.db.tx(l.tenantId, (q) =>
      paginar(q, ASIENTOS, f, { donde: `($5::date IS NULL OR (x.fecha >= $5 AND x.fecha < $5::date + interval '1 month'))`, params: [desde] }),
    );
  }

  /* ------------------------------------------------------------------ reportes a medida */

  /** Los que su dueño dejó disponibles, si todavía puede verlos. */
  async reportes(l: LlaveIntegracion) {
    const filas = await this.db.tx(l.tenantId, (q) => q<FilaReporte>(`${REPORTES} ORDER BY lower(r.nombre), r.id`));
    const duenos = new Map<string, Responsable | null>();
    for (const id of new Set(filas.map((r) => r.creado_por))) duenos.set(id, await responsableDe(this.db, l.tenantId, id));
    return {
      datos: filas
        .filter((r) => {
          const d = duenos.get(r.creado_por);
          return d?.activo && puedeVerConjunto(d as never, r.definicion.conjunto as never);
        })
        .map((r) => ({ id: r.id, nombre: r.nombre, descripcion: r.descripcion, creador: r.creador, actualizadoEn: new Date(r.actualizado_en).toISOString() })),
    };
  }

  /** Corre el reporte con los permisos que hoy tiene su dueño. Los costos, además, solo con una llave que los incluya. */
  async datosReporte(l: LlaveIntegracion, id: string, f: z.infer<typeof DatosReporteConsultaSchema>) {
    if (Boolean(f.desde) !== Boolean(f.hasta)) throw new BadRequestException('Indica las dos fechas, desde y hasta, o ninguna');
    const [r] = await this.db.tx(l.tenantId, (q) => q<FilaReporte>(`${REPORTES} AND r.id = $1`, [id]));
    const dueno = r ? await responsableDe(this.db, l.tenantId, r.creado_por) : null;
    if (!r || !dueno?.activo) throw new NotFoundException('El reporte no existe o ya no está disponible por la API');
    const definicion = DefinicionSchema.parse(r.definicion);
    if (f.desde) definicion.periodo = PeriodoSchema.parse({ tipo: 'rango', desde: f.desde, hasta: f.hasta });
    if (!puedeVerConjunto(dueno as never, definicion.conjunto)) throw new ForbiddenException(`${r.creador}, que creó este reporte, ya no puede ver sus datos`);
    if (['compras', 'por_pagar'].includes(definicion.conjunto) && !l.permisos.includes('compras.leer')) throw new ForbiddenException('Este reporte muestra compras: la llave necesita también el permiso compras.leer');
    const sinCostos = !l.permisos.includes('stock.leer') && !l.permisos.includes('compras.leer');
    const { columnas, filas, totales, periodo, truncado } = await this.db.tx(l.tenantId, (q) =>
      ejecutarReporte(q, { esDueno: dueno.esDueno, permisos: dueno.permisos as never, sinCostos }, definicion, { limite: FILAS_REPORTE }),
    );
    return { id: r.id, nombre: r.nombre, periodo, columnas, filas, totales, truncado };
  }
}

interface FilaReporte {
  id: string;
  nombre: string;
  descripcion: string | null;
  definicion: { conjunto: string };
  creado_por: string;
  creador: string;
  actualizado_en: Date;
}
const REPORTES = `SELECT r.id, r.nombre, r.descripcion, r.definicion, r.creado_por, r.actualizado_en, u.nombre AS creador
  FROM reportes_medida r JOIN usuarios u ON u.id = r.creado_por WHERE r.disponible_api`;

/** Un SKU se busca igual aunque cambien las mayúsculas; si hay dos que solo difieren en eso, gana el idéntico. */
export async function idPorSku(q: Q, sku: string): Promise<string | null> {
  const [p] = await q<{ id: string }>(`SELECT id FROM productos WHERE lower(sku) = lower($1) ORDER BY sku = $1 DESC LIMIT 1`, [sku.trim()]);
  return p?.id ?? null;
}
