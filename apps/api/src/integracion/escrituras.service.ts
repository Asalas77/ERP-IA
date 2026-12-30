import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { normalizarRut, parsearRut } from '@erpia/dominio';
import { z, ZodError } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { CategoriasService } from '../catalogo/categorias';
import { CODIGO_BARRA, type FilaProducto } from '../catalogo/productos.consultas';
import { ProductosService } from '../catalogo/productos.service';
import { CamposPropiosService } from '../campos-propios/campos-propios.service';
import { CobroSchema, CobrosService } from '../cobranza/cobros.service';
import { terminarOperacion } from '../comun/contexto-tx';
import { DbService, esReintentable, Q } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { parsearId } from '../comun/id';
import { AsientoManualSchema, ContabilidadService } from '../contabilidad/contabilidad.service';
import { asegurarPlan } from '../contabilidad/plan';
import { AnularPedidoSchema, PedidosService, PedidoSchema } from '../pedidos/pedidos.service';
import { bloquearProductos } from '../stock/movimientos';
import { LotesMovimientoSchema } from '../stock/lotes';
import { SeriesSchema } from '../stock/series';
import { MovimientoSchema, StockService } from '../stock/stock.service';
import { anotarEvento } from './anotar';
import { CamposClienteSchema, cambiosCliente, guardarClientePorRut, guardarIdExterno } from './clientes-sync';
import { exigirIgual } from './etag';
import { ASIENTOS, CLIENTES, COBROS, PEDIDOS, PRODUCTOS, uno } from './formas';
import { idPorSku } from './lecturas.service';
import type { LlaveIntegracion } from './llave.guard';
import type { PermisoIntegracion } from './permisos';
import { exigirResponsable, responsableDe, sesionDeLlave } from './responsable';

/* ------------------------------------------------------------------ lo que se recibe */

export const GuardarClienteSchema = CamposClienteSchema.extend({ externoId: z.string().trim().min(1).max(100) });

const Precio = z.number().int('El precio va en pesos, sin decimales').min(0).max(999_999_999).describe('Pesos enteros, con IVA');
const Texto = (max: number) => z.string().trim().max(max).nullish();

/** Todos opcionales al editar: lo que no viene no se toca. Al crear hacen falta el nombre y el precio. */
export const GuardarProductoSchema = z.object({
  nombre: z.string().trim().min(2).max(120).optional(),
  precio: Precio.optional(),
  categoria: z
    .union([z.string().trim().min(1).max(60), z.object({ id: z.string().uuid().optional(), nombre: z.string().trim().min(1).max(60).optional() })])
    .nullable()
    .optional()
    .describe('Nombre o id de la categoría, o { id } o { nombre }. Una que no existe se crea; null la quita'),
  unidad: z.enum(['UN', 'KG', 'MT', 'LT']).optional(),
  exento: z.boolean().optional(),
  activo: z.boolean().optional(),
  codigosBarra: z.array(z.string().trim().regex(CODIGO_BARRA, 'Código de barras inválido')).max(20).optional().describe('Reemplazan a los que tenía'),
  stockMinimo: z.number().finite().min(0).max(1e9).optional(),
  camposPropios: z.record(z.string().max(60), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional().describe('Por nombre; los que no vienen no se tocan'),
});

const ClienteDelPedido = z
  .object({ id: z.string().uuid().optional(), rut: z.string().trim().max(20).optional() })
  .refine((c) => Boolean(c.id) !== Boolean(c.rut), 'Indica el cliente por su id o por su rut');
const LineaPedidoSchema = z
  .object({
    productoId: z.string().uuid().optional(),
    sku: z.string().trim().min(1).max(40).optional(),
    cantidad: z.number().min(0.001, 'Debe ser mayor que cero').max(1_000_000),
    precio: Precio.optional().describe('Precio unitario acordado, con IVA. Sin él, el que rige para ese cliente'),
    descuentoPorcentaje: z.number().min(0).max(100).default(0),
  })
  .refine((l) => Boolean(l.productoId) !== Boolean(l.sku), 'Indica el producto por productoId o por sku');
export const NuevoPedidoSchema = z.object({
  cliente: ClienteDelPedido,
  sucursalId: z.string().uuid().optional().describe('De dónde sale la mercadería. Por defecto, la primera sucursal activa'),
  condicion: z.enum(['contado', 'credito']).default('credito'),
  fechaEntrega: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD').nullish(),
  ordenCliente: Texto(18).describe('N° de la orden de compra del cliente'),
  entrega: z.object({ direccion: Texto(70), comuna: Texto(20), ciudad: Texto(20) }).optional().describe('Si no es en la dirección del cliente'),
  nota: Texto(500),
  lineas: z.array(LineaPedidoSchema).min(1, 'Agrega al menos un producto').max(300),
  confirmar: z.boolean().default(false).describe('Lo confirma de inmediato. Si no se puede (por ejemplo, por crédito), no se crea'),
});
export const SimularPedidoSchema = NuevoPedidoSchema.pick({ cliente: true, sucursalId: true, condicion: true, lineas: true });
export const SimulacionSchema = z.object({
  lineas: z.array(
    z.object({
      productoId: z.string().uuid(), sku: z.string(), descripcion: z.string(), unidad: z.string(), cantidad: z.number(),
      precioBase: z.number().int().describe('De góndola'), precio: z.number().int().describe('Unitario que se cobraría, con IVA'),
      descuentoPorcentaje: z.number(), total: z.number().int(),
      origen: z.object({ tipo: z.enum(['gondola', 'lista', 'cantidad', 'promocion', 'acordado']), id: z.string().uuid().nullable(), nombre: z.string().nullable() }),
      disponible: z.number().nullable().describe('Existencia menos lo comprometido; null si no lleva stock'),
      falta: z.number().describe('Cuánto no alcanza con lo disponible'),
    }),
  ),
  totales: z.object({ descuento: z.number().int(), neto: z.number().int(), exento: z.number().int(), iva: z.number().int(), impuestoAdicional: z.number().int(), total: z.number().int() }),
  problemas: z.array(z.object({ codigo: z.enum(['cliente_inactivo', 'faltan_datos', 'credito']), mensaje: z.string() })).describe('Lo que impediría confirmarlo'),
});

export const AjustesSchema = z
  .object({
    sucursalId: z.string().uuid(),
    tipo: z.enum(['ingreso', 'merma', 'ajuste', 'conteo']).describe('conteo: la cantidad es lo contado y se registra la diferencia'),
    motivo: z.string().trim().min(3, 'Indica el motivo').max(200),
    lineas: z
      .array(
        z
          .object({
            productoId: z.string().uuid().optional(),
            sku: z.string().trim().min(1).max(40).optional(),
            cantidad: z.number().finite().gt(-1e9).lt(1e9).describe('Positiva en un ingreso o una merma; en un ajuste, con su signo'),
            costoUnitario: z.number().min(0).max(1e9).optional().describe('Solo en un ingreso, sin IVA'),
            lotes: LotesMovimientoSchema.optional(),
            series: SeriesSchema.optional(),
          })
          .refine((l) => Boolean(l.productoId) !== Boolean(l.sku), 'Indica el producto por productoId o por sku'),
      )
      .min(1, 'Agrega al menos un producto')
      .max(500, 'Envía hasta 500 líneas por vez'),
  });
export const AjustesRespuestaSchema = z.object({
  sucursalId: z.string().uuid(),
  tipo: z.string(),
  datos: z.array(z.object({ productoId: z.string().uuid().describe('Un pack mueve su producto base'), cantidad: z.number().describe('Lo que cambió, con su signo'), saldo: z.number().describe('Existencia que quedó'), porAprobar: z.object({ id: z.string().uuid(), numero: z.number() }).optional().describe('La línea quedó esperando aprobación: el stock no cambió') })),
});

const CodigoCuenta = z.string().trim().regex(/^[0-9]+(\.[0-9]+)*$/, 'Usa un código como 1.1.01.001').max(30);
const Monto = z.number().int('Los montos son pesos enteros').min(0).max(1e13);
export const NuevoAsientoSchema = z.object({
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD'),
  glosa: z.string().trim().min(2).max(300),
  tipo: z.enum(['manual', 'ajuste']).default('manual'),
  lineas: z
    .array(
      z.object({
        cuenta: CodigoCuenta.describe('Código en el plan de cuentas'),
        debe: Monto.default(0),
        haber: Monto.default(0),
        libro: z.enum(['ambos', 'ifrs', 'tributario']).default('ambos'),
        centroCosto: z.string().trim().max(20).optional().describe('Código del centro de costo'),
        auxiliar: z.object({ tipo: z.enum(['cliente', 'proveedor']), rut: z.string().trim().max(20) }).optional().describe('Si la cuenta lo exige'),
        glosa: z.string().trim().max(300).optional(),
      }),
    )
    .min(2, 'Un asiento tiene al menos dos líneas')
    .max(500),
});

export const LoteSchema = z.object({
  operaciones: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(100).describe('Tu identificador de la operación: vuelve en la respuesta'),
        ruta: z.string().trim().max(300).describe('Método y ruta. Por ejemplo «PUT /productos/por-sku/ABC-1» o «POST /pedidos»'),
        cuerpo: z.unknown().optional().describe('Lo mismo que recibe esa ruta'),
      }),
    )
    .min(1, 'Envía al menos una operación')
    .max(50, 'Envía hasta 50 operaciones por vez')
    .refine((ops) => new Set(ops.map((o) => o.id)).size === ops.length, 'Hay un id repetido'),
});
export const LoteRespuestaSchema = z.object({ resultados: z.array(z.object({ id: z.string(), resultado: z.unknown().describe('Lo que respondería esa ruta') })) });

/* ------------------------------------------------------------------ servicio */

/** Una escritura con sus datos ya revisados. */
interface Operacion {
  /** Lo que va a bloquear: se toma antes de empezar, y siempre en el mismo orden (ver `bloquear`). */
  bloquea(q: Q): Promise<Bloqueos>;
  aplicar(q: Q, s: Sesion): Promise<unknown>;
}
interface Bloqueos {
  /** SKU o RUT que quizás todavía no existen: dos altas a la vez del mismo no chocan. */
  nombres?: string[];
  clientes?: string[];
  pedidos?: string[];
  productos?: string[];
  /** Correlativos de los que toma un número. */
  numeros?: string[];
}

/**
 * Lo que otros sistemas escriben con su llave. Pasa por los mismos servicios que la app, con la sesión de la persona
 * responsable, así las reglas, los asientos y la auditoría son iguales. Cada petición es una sola transacción: lo escrito, sus
 * avisos y la respuesta que se guarda para no repetirla quedan juntos o no queda nada.
 */
@Injectable()
export class EscriturasService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly productos: ProductosService,
    private readonly categorias: CategoriasService,
    private readonly campos: CamposPropiosService,
    private readonly pedidos: PedidosService,
    private readonly cobros: CobrosService,
    private readonly stock: StockService,
    private readonly contabilidad: ContabilidadService,
  ) {}

  /* ------------------------------------------------------------------ idempotencia */

  /**
   * Aplica una escritura una sola vez por Idempotency-Key. La clave se anota al empezar: si llegan dos iguales a la vez, la
   * segunda espera a la primera y devuelve su misma respuesta; si la primera falla, la segunda la aplica.
   */
  private unaVez<T>(l: LlaveIntegracion, clave: string | undefined, ruta: string, fn: (q: Q) => Promise<T>): Promise<T> {
    const idem = (clave ?? '').trim();
    if (!idem || idem.length > 200) throw new BadRequestException('Falta el encabezado Idempotency-Key (máximo 200 caracteres)');
    return this.db.txUnida(
      l.tenantId,
      async (q) => {
        const [nueva] = await q(
          `INSERT INTO peticiones_integracion (tenant_id, llave_id, clave, ruta, respuesta) VALUES ($1,$2,$3,$4,'null') ON CONFLICT (tenant_id, llave_id, clave) DO NOTHING RETURNING 1`,
          [l.tenantId, l.llaveId, idem, ruta],
        );
        if (!nueva) {
          const [previa] = await q<{ ruta: string; respuesta: T }>(`SELECT ruta, respuesta FROM peticiones_integracion WHERE llave_id = $1 AND clave = $2`, [l.llaveId, idem]);
          if (previa.ruta !== ruta) throw new ConflictException('Esa Idempotency-Key ya se usó en otra petición');
          return previa.respuesta;
        }
        const respuesta = await fn(q).catch((e) => {
          throw limpiar(e);
        });
        await q(`UPDATE peticiones_integracion SET respuesta = $3 WHERE llave_id = $1 AND clave = $2`, [l.llaveId, idem, JSON.stringify(respuesta)]);
        return respuesta;
      },
      { llave: { nombre: l.nombre, sistema: l.sistema } },
    );
  }

  private async sesion(l: LlaveIntegracion, permiso: PermisoIntegracion): Promise<Sesion> {
    const r = await responsableDe(this.db, l.tenantId, l.responsableId);
    exigirResponsable(r, permiso);
    return sesionDeLlave(l, r);
  }

  private async una(l: LlaveIntegracion, clave: string | undefined, ruta: string, permiso: PermisoIntegracion, op: Operacion): Promise<any> {
    const s = await this.sesion(l, permiso);
    return this.unaVez(l, clave, ruta, async (q) => {
      await this.bloquear(q, l.tenantId, [await op.bloquea(q)]);
      return op.aplicar(q, s);
    });
  }

  /**
   * Toma los bloqueos de una o varias operaciones, en el orden en que los toman las ventas: primero lo que quizás no existe (por
   * nombre), después los clientes, los pedidos, los productos y al final los correlativos, cada grupo ordenado.
   */
  private async bloquear(q: Q, tenantId: string, bloqueos: Bloqueos[]): Promise<void> {
    const juntar = (de: (b: Bloqueos) => string[] | undefined) => [...new Set(bloqueos.flatMap((b) => de(b) ?? []))].sort();
    for (const n of juntar((b) => b.nombres)) await q(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`integracion:${tenantId}:${n}`]);
    const [clientes, pedidos, numeros] = [juntar((b) => b.clientes), juntar((b) => b.pedidos), juntar((b) => b.numeros)];
    if (clientes.length) await q(`SELECT id FROM clientes WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [clientes]);
    if (pedidos.length) await q(`SELECT id FROM pedidos WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [pedidos]);
    await bloquearProductos(q, juntar((b) => b.productos));
    if (numeros.length > 1) await q(`SELECT nombre FROM correlativos WHERE nombre = ANY($1::text[]) ORDER BY nombre FOR UPDATE`, [numeros]);
  }

  /* ------------------------------------------------------------------ rutas */

  guardarCliente(l: LlaveIntegracion, rut: string, clave: string | undefined, cuerpo: unknown, ifMatch?: string) {
    return this.una(l, clave, `PUT /clientes/por-rut/${rutLeido(rut)}`, 'clientes.escribir', this.opCliente(l, rut, cuerpo, ifMatch));
  }
  guardarProducto(l: LlaveIntegracion, sku: string, clave: string | undefined, cuerpo: unknown, ifMatch?: string) {
    return this.una(l, clave, `PUT /productos/por-sku/${skuLeido(sku).toLowerCase()}`, 'productos.escribir', this.opProducto(sku, cuerpo, ifMatch));
  }
  crearPedido(l: LlaveIntegracion, clave: string | undefined, cuerpo: unknown) {
    return this.una(l, clave, 'POST /pedidos', 'pedidos.escribir', this.opPedido(cuerpo));
  }
  confirmarPedido(l: LlaveIntegracion, id: string, clave: string | undefined, ifMatch?: string) {
    return this.una(l, clave, `POST /pedidos/${id}/confirmar`, 'pedidos.escribir', this.opConfirmar(id, ifMatch));
  }
  anularPedido(l: LlaveIntegracion, id: string, clave: string | undefined, cuerpo: unknown, ifMatch?: string) {
    return this.una(l, clave, `POST /pedidos/${id}/anular`, 'pedidos.escribir', this.opAnular(id, cuerpo, ifMatch));
  }
  registrarCobro(l: LlaveIntegracion, clave: string | undefined, cuerpo: unknown) {
    return this.una(l, clave, 'POST /cobros', 'cobros.escribir', this.opCobro(cuerpo));
  }
  ajustar(l: LlaveIntegracion, clave: string | undefined, cuerpo: unknown) {
    return this.una(l, clave, 'POST /inventario/ajustes', 'inventario.ajustar', this.opAjustes(cuerpo));
  }
  registrarAsiento(l: LlaveIntegracion, clave: string | undefined, cuerpo: unknown) {
    return this.una(l, clave, 'POST /asientos', 'contabilidad.escribir', this.opAsiento(cuerpo));
  }

  /** Precios, existencias y crédito de un pedido, sin guardarlo. */
  async simularPedido(l: LlaveIntegracion, cuerpo: unknown): Promise<z.infer<typeof SimulacionSchema>> {
    const s = await this.sesion(l, 'pedidos.escribir');
    const d = SimularPedidoSchema.parse(cuerpo);
    try {
      return await this.db.txUnida(l.tenantId, async (q) => {
        const pedido = await this.leerPedido(q, d, s.sucursales);
        const r = await this.pedidos.simular(s, pedido);
        const skus = new Map((await q<{ id: string; sku: string }>(`SELECT id, sku FROM productos WHERE id = ANY($1::uuid[])`, [pedido.lineas.map((x) => x.productoId)])).map((p) => [p.id, p.sku]));
        return {
          lineas: r.lineas.map((x, i) => ({
            productoId: x.productoId, sku: skus.get(x.productoId)!, descripcion: x.descripcion, unidad: x.unidad, cantidad: x.cantidad, precioBase: x.precioBase, precio: x.precioUnitario,
            descuentoPorcentaje: x.descuentoPorcentaje, total: x.total, disponible: x.disponible, falta: x.falta,
            origen: pedido.lineas[i].precioAcordado !== undefined
              ? { tipo: 'acordado' as const, id: null, nombre: null }
              : x.promocion
                ? { tipo: 'promocion' as const, ...x.promocion }
                : x.lista && x.precioUnitario !== x.precioBase
                  ? { tipo: 'lista' as const, ...x.lista }
                  : { tipo: x.precioUnitario < x.precioBase ? ('cantidad' as const) : ('gondola' as const), id: null, nombre: null },
          })),
          totales: r.totales,
          problemas: r.problemas,
        };
      });
    } catch (e) {
      throw limpiar(e);
    }
  }

  /**
   * Varias operaciones en una transacción: todas o ninguna. Lo que van a tocar se bloquea primero, todo junto y en orden: dos
   * lotes a la vez, o un lote y una venta, no se traban. Si una falla se dice cuál y por qué.
   */
  async lote(l: LlaveIntegracion, clave: string | undefined, cuerpo: unknown) {
    const { operaciones } = LoteSchema.parse(cuerpo);
    const responsable = await responsableDe(this.db, l.tenantId, l.responsableId);
    const pasos = operaciones.map((o, i) => {
      try {
        const { permiso, armar } = this.rutaDeLote(l, o.ruta, o.cuerpo);
        if (!l.permisos.includes(permiso)) throw new ForbiddenException(`La llave no tiene el permiso ${permiso}`);
        exigirResponsable(responsable, permiso);
        return { ...o, op: armar() };
      } catch (e) {
        throw deOperacion(e, o, i);
      }
    });
    const s = sesionDeLlave(l, responsable!);
    return this.unaVez(l, clave, 'POST /lote', async (q) => {
      const bloqueos: Bloqueos[] = [];
      for (const [i, p] of pasos.entries()) {
        bloqueos.push(await p.op.bloquea(q).catch((e) => {
          throw deOperacion(e, p, i);
        }));
      }
      await this.bloquear(q, l.tenantId, bloqueos);
      const resultados: { id: string; resultado: unknown }[] = [];
      for (const [i, p] of pasos.entries()) {
        try {
          resultados.push({ id: p.id, resultado: await p.op.aplicar(q, s) });
          // Los avisos de cada operación salen con lo que quedó al terminarla.
          await terminarOperacion(q);
        } catch (e) {
          throw deOperacion(e, p, i);
        }
      }
      return { resultados };
    });
  }

  /** Qué permiso pide una línea del lote y cómo se arma su operación. */
  private rutaDeLote(l: LlaveIntegracion, ruta: string, cuerpo: unknown): { permiso: PermisoIntegracion; armar: () => Operacion } {
    const [, metodo, camino] = /^(PUT|POST)\s+(\/\S+)$/i.exec(ruta) ?? [];
    const patron = `${metodo?.toUpperCase()} ${camino}`;
    const parte = (exp: RegExp) => {
      const v = exp.exec(patron)?.[1];
      if (v === undefined) return null;
      try {
        return decodeURIComponent(v);
      } catch {
        return v;
      }
    };
    const rut = parte(/^PUT \/clientes\/por-rut\/([^/]+)$/);
    if (rut !== null) return { permiso: 'clientes.escribir', armar: () => this.opCliente(l, rut, cuerpo) };
    const sku = parte(/^PUT \/productos\/por-sku\/([^/]+)$/);
    if (sku !== null) return { permiso: 'productos.escribir', armar: () => this.opProducto(sku, cuerpo) };
    if (patron === 'POST /pedidos') return { permiso: 'pedidos.escribir', armar: () => this.opPedido(cuerpo) };
    const confirmar = parte(/^POST \/pedidos\/([^/]+)\/confirmar$/);
    if (confirmar !== null) return { permiso: 'pedidos.escribir', armar: () => this.opConfirmar(confirmar) };
    const anular = parte(/^POST \/pedidos\/([^/]+)\/anular$/);
    if (anular !== null) return { permiso: 'pedidos.escribir', armar: () => this.opAnular(anular, cuerpo) };
    if (patron === 'POST /inventario/ajustes') return { permiso: 'inventario.ajustar', armar: () => this.opAjustes(cuerpo) };
    throw new BadRequestException(
      'esa ruta no se puede usar en un lote. Se puede: PUT /clientes/por-rut/{rut}, PUT /productos/por-sku/{sku}, POST /pedidos, POST /pedidos/{id}/confirmar, POST /pedidos/{id}/anular y POST /inventario/ajustes',
    );
  }

  /* ------------------------------------------------------------------ clientes y productos */

  private opCliente(l: LlaveIntegracion, texto: string, cuerpo: unknown, ifMatch?: string): Operacion {
    const rut = parsearRut(rutLeido(texto))!;
    const { externoId, ...campos } = GuardarClienteSchema.parse(cuerpo);
    const buscar = async (q: Q) => (await q<{ id: string }>(`SELECT id FROM clientes WHERE rut = $1`, [rut.cuerpo]))[0]?.id ?? null;
    return {
      bloquea: async (q) => ({ nombres: [`rut:${rut.cuerpo}`], clientes: [(await buscar(q)) ?? []].flat() }),
      aplicar: async (q, s) => {
        const previo = ifMatch ? await buscar(q) : null;
        exigirIgual(ifMatch, previo ? await uno(q, CLIENTES, previo) : null, 'El cliente');
        const { id, antes } = await guardarClientePorRut(q, l.tenantId, rut, campos);
        await guardarIdExterno(q, l.tenantId, 'cliente', id, l.sistema, externoId);
        await this.auditoria.registrar(q, {
          tenantId: l.tenantId, actorId: s.usuarioId, entidad: 'cliente', entidadId: id, accion: antes ? 'editar' : 'crear', cambios: cambiosCliente(antes, campos), ip: l.ip,
        });
        // Al sistema de la llave no se le avisa lo que él mismo envió.
        anotarEvento(q, 'cliente.guardado', id, { excepto: l.sistema });
        return uno(q, CLIENTES, id);
      },
    };
  }

  private opProducto(texto: string, cuerpo: unknown, ifMatch?: string): Operacion {
    const sku = skuLeido(texto);
    const { categoria, unidad, camposPropios, ...d } = GuardarProductoSchema.parse(cuerpo);
    return {
      bloquea: async (q) => {
        const id = await idPorSku(q, sku);
        return { nombres: [`sku:${sku.toLowerCase()}`], productos: id ? [id] : [] };
      },
      aplicar: async (q, s) => {
        const previo = await idPorSku(q, sku);
        exigirIgual(ifMatch, ifMatch && previo ? await uno(q, PRODUCTOS, previo) : null, 'El producto');
        const categoriaId = categoria === undefined ? undefined : categoria === null ? null : await this.categoria(q, s, categoria);
        let id = previo;
        if (id) {
          const [p] = await q<FilaProducto>(`SELECT * FROM productos WHERE id = $1`, [id]);
          // La unidad y el tipo van solo si cambian: un pack o un servicio se vende por unidad y sigue siendo lo que es.
          const cambia = unidad !== undefined && unidad !== p.unidad;
          await this.productos.actualizar(s, id, { ...d, ...(categoriaId !== undefined ? { categoriaId } : {}), ...(cambia ? { unidad, tipo: unidad === 'UN' ? 'simple' : 'pesable' } : {}) });
        } else {
          const { nombre, precio } = d;
          const faltan = { ...(nombre ? {} : { nombre: ['Es obligatorio para crear el producto'] }), ...(precio === undefined ? { precio: ['Es obligatorio para crear el producto'] } : {}) };
          if (nombre === undefined || precio === undefined) throw new BadRequestException({ message: `No hay un producto con el SKU ${sku}: para crearlo faltan datos`, errores: faltan });
          id = (
            await this.productos.crear(s, {
              sku, nombre, precio, descripcion: null, categoriaId: categoriaId ?? null, tipo: unidad && unidad !== 'UN' ? 'pesable' : 'simple', unidad: unidad ?? 'UN', exento: d.exento ?? false,
              codigoImpuestoAdicional: null, esAlcohol: false, envaseId: null, esEnvase: false, packDe: null, packCantidad: null, stockMinimo: d.stockMinimo ?? 0, ubicacion: null,
              codigosBarra: d.codigosBarra ?? [], gruposModificadores: [], controlLotes: false, diasAvisoVencimiento: 30, vidaUtilDias: null, controlSeries: false, garantiaMeses: null,
            })
          ).id;
          if (d.activo === false) await this.productos.actualizar(s, id, { activo: false });
        }
        if (camposPropios) await this.campos.guardarPorNombre(q, s, 'producto', id, camposPropios);
        return uno(q, PRODUCTOS, id);
      },
    };
  }

  /** La categoría por id o por nombre. Una que no existe se crea, como al importar productos. */
  private async categoria(q: Q, s: Sesion, c: string | { id?: string; nombre?: string }): Promise<string> {
    const id = typeof c === 'string' ? (z.string().uuid().safeParse(c).success ? c : undefined) : c.id;
    const nombre = typeof c === 'string' ? c : c.nombre;
    if (id) {
      const [existe] = await q(`SELECT 1 FROM categorias WHERE id = $1`, [id]);
      if (!existe) throw new BadRequestException({ message: 'La categoría no existe', errores: { categoria: ['No existe una con ese id'] } });
      return id;
    }
    if (!nombre) throw new BadRequestException({ message: 'Revisa los datos ingresados', errores: { categoria: ['Indica su id o su nombre'] } });
    const [previa] = await q<{ id: string }>(`SELECT id FROM categorias WHERE lower(nombre) = lower($1) ORDER BY activa DESC, creado_en LIMIT 1`, [nombre]);
    return previa?.id ?? (await this.categorias.crear(s, { nombre, padreId: null, estacion: null })).id;
  }

  /* ------------------------------------------------------------------ pedidos */

  private async clienteDe(q: Q, c: { id?: string; rut?: string }): Promise<string | null> {
    const rut = c.rut ? parsearRut(c.rut) : null;
    if (c.rut && !rut) throw new BadRequestException({ message: 'Revisa los datos ingresados', errores: { 'cliente.rut': ['RUT inválido: revisa el dígito verificador'] } });
    const [cliente] = await q<{ id: string }>(`SELECT id FROM clientes WHERE id = $1::uuid OR rut = $2::int`, [c.id ?? null, rut?.cuerpo ?? null]);
    return cliente?.id ?? null;
  }

  /** El pedido como lo recibe la app: el cliente y los productos por su id. */
  private async leerPedido(q: Q, d: z.infer<typeof SimularPedidoSchema>, sucursales?: string[] | null) {
    const clienteId = await this.clienteDe(q, d.cliente);
    if (!clienteId) throw new BadRequestException({ message: 'El cliente no existe: créalo primero con PUT /clientes/por-rut/{rut}', errores: { cliente: ['No existe'] } });
    const [sucursal] = await q<{ id: string }>(`SELECT id FROM sucursales WHERE (($1::uuid IS NULL AND activa) OR id = $1) AND ($2::uuid[] IS NULL OR id = ANY($2)) ORDER BY creado_en LIMIT 1`, [d.sucursalId ?? null, sucursales ?? null]);
    if (!sucursal) throw new BadRequestException({ message: 'La sucursal no existe', errores: { sucursalId: ['No existe'] } });
    const ids = await this.productosDe(q, d.lineas);
    return {
      clienteId, sucursalId: sucursal.id, condicion: d.condicion,
      lineas: d.lineas.map((x, i) => ({ productoId: ids[i], cantidad: x.cantidad, descuentoPorcentaje: x.descuentoPorcentaje, ...(x.precio === undefined ? {} : { precioAcordado: x.precio }) })),
    };
  }

  /** El id del producto de cada línea, venga por id o por SKU. */
  private async productosDe(q: Q, lineas: { productoId?: string; sku?: string }[], todos = true): Promise<string[]> {
    const skus = [...new Set(lineas.flatMap((x) => x.sku?.toLowerCase() ?? []))];
    const filas = await q<{ id: string; sku: string }>(`SELECT id, sku FROM productos WHERE id = ANY($1::uuid[]) OR lower(sku) = ANY($2::text[])`, [lineas.flatMap((x) => x.productoId ?? []), skus]);
    const errores: Record<string, string[]> = {};
    const ids = lineas.map((x, i) => {
      const p = x.productoId ? filas.find((f) => f.id === x.productoId) : (filas.find((f) => f.sku === x.sku) ?? filas.find((f) => f.sku.toLowerCase() === x.sku!.toLowerCase()));
      if (!p) errores[`lineas.${i}.${x.sku ? 'sku' : 'productoId'}`] = ['No existe'];
      return p?.id ?? '';
    });
    if (todos && Object.keys(errores).length) throw new BadRequestException({ message: 'Uno de los productos no existe', errores });
    return ids.filter(Boolean);
  }

  private opPedido(cuerpo: unknown): Operacion {
    const d = NuevoPedidoSchema.parse(cuerpo);
    return {
      // En un lote el cliente puede crearse unas líneas antes: todavía no existe, y nadie más lo puede tener tomado.
      bloquea: async (q) => ({ clientes: [(await this.clienteDe(q, d.cliente)) ?? []].flat(), numeros: ['pedido'] }),
      aplicar: async (q, s) => {
        const leido = await this.leerPedido(q, d, s.sucursales);
        const { lineas, ...encabezado } = PedidoSchema.parse({
          ...leido, id: randomUUID(), fechaEntrega: d.fechaEntrega ?? null, ordenCliente: d.ordenCliente ?? null, entrega: d.entrega ?? {}, nota: d.nota ?? null,
        });
        const { id } = await this.pedidos.crear(s, { ...encabezado, lineas: lineas.map((x, i) => ({ ...x, precioAcordado: leido.lineas[i].precioAcordado })) });
        // Quien espera los dos avisos recibe el pedido como quedó en cada paso.
        await terminarOperacion(q);
        if (d.confirmar) await this.pedidos.confirmar(s, id, { autorizarSobreLimite: false });
        return uno(q, PEDIDOS, id);
      },
    };
  }

  /** El pedido, ya bloqueado, como lo leyó quien escribe. */
  private async exigirPedido(q: Q, id: string, ifMatch?: string): Promise<void> {
    const p = await uno(q, PEDIDOS, id);
    if (!p) throw new NotFoundException('El pedido no existe');
    exigirIgual(ifMatch, p, 'El pedido');
  }

  private opConfirmar(texto: string, ifMatch?: string): Operacion {
    const id = parsearId(texto);
    return {
      bloquea: async (q) => ({ pedidos: [id], clientes: (await q<{ cliente_id: string }>(`SELECT cliente_id FROM pedidos WHERE id = $1`, [id])).map((p) => p.cliente_id) }),
      aplicar: async (q, s) => {
        await this.exigirPedido(q, id, ifMatch);
        await this.pedidos.confirmar(s, id, { autorizarSobreLimite: false });
        return uno(q, PEDIDOS, id);
      },
    };
  }

  private opAnular(texto: string, cuerpo: unknown, ifMatch?: string): Operacion {
    const id = parsearId(texto);
    const d = AnularPedidoSchema.parse(cuerpo ?? {});
    return {
      bloquea: async () => ({ pedidos: [id] }),
      aplicar: async (q, s) => {
        await this.exigirPedido(q, id, ifMatch);
        await this.pedidos.anular(s, id, d);
        return uno(q, PEDIDOS, id);
      },
    };
  }

  /* ------------------------------------------------------------------ cobros, inventario y asientos */

  private opCobro(cuerpo: unknown): Operacion {
    const d = CobroSchema.parse(cuerpo);
    return { bloquea: async () => ({}), aplicar: async (q, s) => uno(q, COBROS, (await this.cobros.crear(s, d)).id) };
  }

  private opAjustes(cuerpo: unknown): Operacion {
    const { sucursalId, tipo, motivo, lineas } = AjustesSchema.parse(cuerpo);
    return {
      // Un producto que se crea unas líneas antes en el mismo lote todavía no existe.
      bloquea: async (q) => ({ productos: await this.productosDe(q, lineas, false), numeros: [`asiento:${hoyEnChile().slice(0, 4)}`] }),
      aplicar: async (q, s) => {
        const ids = await this.productosDe(q, lineas);
        const repetido = ids.findIndex((id, i) => ids.indexOf(id) < i);
        if (repetido >= 0) throw new BadRequestException({ message: 'Hay un producto repetido: júntalo en una línea', errores: { [`lineas.${repetido}`]: ['Repetido'] } });
        const movimientos = lineas.map(({ sku: _sku, productoId: _id, ...x }, i) => {
          const m = MovimientoSchema.safeParse({ ...x, productoId: ids[i], sucursalId, tipo, motivo });
          if (!m.success) throw enLinea(m.error, i);
          return m.data;
        });
        const datosLineas = [];
        for (const [i, m] of movimientos.entries()) {
          try {
            const r = (await this.stock.mover(s, m)) as { productoId?: string; cantidad?: number; saldo: number; porAprobar?: { id: string; numero: number } };
            if (r.porAprobar) {
              // Una regla de aprobación la retiene: el stock sigue igual.
              const [hay] = await q<{ cantidad: string }>(`SELECT cantidad FROM stock WHERE producto_id = $1 AND sucursal_id = $2`, [m.productoId, m.sucursalId]);
              datosLineas.push({ productoId: m.productoId, cantidad: 0, saldo: Number(hay?.cantidad ?? 0), porAprobar: { id: r.porAprobar.id, numero: r.porAprobar.numero } });
              continue;
            }
            datosLineas.push({ productoId: r.productoId ?? m.productoId, cantidad: r.cantidad ?? 0, saldo: r.saldo });
          } catch (e) {
            if (!(e instanceof HttpException)) throw e;
            const r = e.getResponse() as Record<string, unknown> | string;
            throw new HttpException({ ...(typeof r === 'string' ? {} : r), message: `Línea ${i + 1}: ${e.message}`, errores: { [`lineas.${i}`]: [e.message] } }, e.getStatus());
          }
        }
        return { sucursalId, tipo, datos: datosLineas };
      },
    };
  }

  private opAsiento(cuerpo: unknown): Operacion {
    const d = NuevoAsientoSchema.parse(cuerpo);
    return {
      bloquea: async () => ({}),
      aplicar: async (q, s) => {
        await asegurarPlan(q, s.tenantId);
        const porCodigo = async (tabla: 'cuentas' | 'centros_costo', codigos: (string | undefined)[]) =>
          new Map((await q<{ id: string; codigo: string }>(`SELECT id, codigo FROM ${tabla} WHERE codigo = ANY($1::text[])`, [codigos.filter(Boolean)])).map((x) => [x.codigo, x.id]));
        const cuentas = await porCodigo('cuentas', d.lineas.map((x) => x.cuenta));
        const centros = await porCodigo('centros_costo', d.lineas.map((x) => x.centroCosto));
        const errores: Record<string, string[]> = {};
        const lineas = [];
        for (const [i, x] of d.lineas.entries()) {
          const cuentaId = cuentas.get(x.cuenta);
          if (!cuentaId) errores[`lineas.${i}.cuenta`] = [`La cuenta ${x.cuenta} no existe en el plan de cuentas`];
          if (x.centroCosto && !centros.has(x.centroCosto)) errores[`lineas.${i}.centroCosto`] = [`El centro de costo ${x.centroCosto} no existe`];
          let auxiliarId: string | null = null;
          if (x.auxiliar) {
            const rut = parsearRut(x.auxiliar.rut);
            const [a] = rut ? await q<{ id: string }>(`SELECT id FROM ${x.auxiliar.tipo === 'cliente' ? 'clientes' : 'proveedores'} WHERE rut = $1`, [rut.cuerpo]) : [];
            if (!a) errores[`lineas.${i}.auxiliar`] = [`No hay un ${x.auxiliar.tipo} con ese RUT`];
            auxiliarId = a?.id ?? null;
          }
          lineas.push({
            cuentaId, debe: x.debe, haber: x.haber, libro: x.libro, centroCostoId: x.centroCosto ? centros.get(x.centroCosto) : null, auxiliarTipo: x.auxiliar?.tipo ?? null, auxiliarId, glosa: x.glosa,
          });
        }
        if (Object.keys(errores).length) throw new BadRequestException({ message: 'Revisa los datos ingresados', errores });
        const { id } = await this.contabilidad.crearAsiento(s, AsientoManualSchema.parse({ fecha: d.fecha, glosa: d.glosa, tipo: d.tipo, lineas }));
        return uno(q, ASIENTOS, id);
      },
    };
  }
}

/* ------------------------------------------------------------------ apoyo */

const rutLeido = (texto: string): string => {
  const rut = parsearRut(texto);
  if (!rut) throw new BadRequestException('RUT inválido: revisa el dígito verificador');
  return normalizarRut(rut);
};
const skuLeido = (texto: string): string => {
  const sku = texto.trim();
  if (!sku || sku.length > 40 || /\s/.test(sku)) throw new BadRequestException('El SKU no es válido: hasta 40 caracteres, sin espacios');
  return sku;
};

const enLinea = (e: ZodError, i: number) =>
  new BadRequestException({ message: `Línea ${i + 1}: ${e.issues[0].message}`, errores: { [`lineas.${i}${e.issues[0].path.length ? `.${e.issues[0].path.join('.')}` : ''}`]: e.issues.map((x) => x.message) } });

/** Lo que un error le dice a otro sistema: sin los nombres con que la app pide una autorización en pantalla. */
function limpiar(e: unknown): unknown {
  if (!(e instanceof HttpException)) return e;
  const r = e.getResponse();
  if (typeof r === 'string') return e;
  const { permiso: _p, referencia: _r, detalle: _d, valor: _v, ...resto } = r as Record<string, unknown>;
  return new HttpException({ ...resto, ...(resto.codigo === 'requiere_autorizacion' ? { codigo: 'sin_permiso' } : {}) }, e.getStatus());
}

/** El error de una operación del lote, con cuál fue. Un choque de bloqueos se deja pasar: la transacción completa se repite sola. */
function deOperacion(e: unknown, o: { id: string; ruta: string }, indice: number): unknown {
  if (esReintentable(e)) return e;
  const operacion = { id: o.id, indice, ruta: o.ruta };
  if (e instanceof ZodError) {
    const errores: Record<string, string[]> = {};
    for (const x of e.issues) (errores[x.path.join('.') || '_'] ??= []).push(x.message);
    return new BadRequestException({ message: `La operación «${o.id}» tiene datos inválidos: no se aplicó ninguna`, errores, operacion });
  }
  if (e instanceof HttpException) {
    const r = (limpiar(e) as HttpException).getResponse();
    return new HttpException({ ...(typeof r === 'string' ? {} : r), message: `La operación «${o.id}» falló y no se aplicó ninguna: ${e.message}`, operacion }, e.getStatus());
  }
  // Lo que rechazó la base de datos, con las mismas palabras de FiltroErrores.
  const rechazo = { '23505': [409, 'ya existe un registro con ese valor'], '23503': [400, 'el registro relacionado no existe'], '23514': [400, 'hay un valor no permitido'], '22P02': [400, 'hay un valor no permitido'] }[
    String((e as { code?: string })?.code)
  ] as [number, string] | undefined;
  return rechazo ? new HttpException({ message: `La operación «${o.id}» falló y no se aplicó ninguna: ${rechazo[1]}`, operacion }, rechazo[0]) : e;
}
