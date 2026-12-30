import { Body, Controller, Get, Header, Headers, HttpCode, Param, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { AnularPedidoSchema } from '../pedidos/pedidos.service';
import { CobroSchema as NuevoCobroSchema } from '../cobranza/cobros.service';
import { EncabezadoIdempotencia, EncabezadoIfMatch, RespuestaArchivo, RespuestaIntegracion } from './documentacion-integracion';
import * as e from './esquemas';
import {
  AjustesRespuestaSchema, AjustesSchema, EscriturasService, GuardarClienteSchema, GuardarProductoSchema, LoteRespuestaSchema, LoteSchema, NuevoAsientoSchema, NuevoPedidoSchema, SimulacionSchema,
  SimularPedidoSchema,
} from './escrituras.service';
import { ConEtag } from './etag';
import { CATEGORIAS, COBROS, COMPRAS, DESPACHOS, DOCUMENTOS, LISTAS_PRECIOS, PaginaSchema, PAGOS_PROVEEDORES, PEDIDOS, PRODUCTOS, PROVEEDORES, VENTAS } from './formas';
import {
  AsientosConsultaSchema, DatosReporteConsultaSchema, LecturasService, PorCobrarConsultaSchema, PorPagarConsultaSchema, PreciosConsultaSchema,
} from './lecturas.service';
import { Integracion, LlaveActual, LlaveIntegracion } from './llave.guard';
import { DeSucursal, SoloLee } from '../permisos/sucursales';

const NO_EXISTE = { 404: 'No existe en esa empresa' };
const REPETIDA = { 409: 'La Idempotency-Key ya se usó en otra petición, o el estado actual no lo permite', 412: 'Con If-Match: el recurso cambió desde que lo leíste' };

/** Lo que leen otros sistemas con su llave: ventas, documentos, pedidos, cobranza, compras, precios, contabilidad y reportes. */
@ApiTags('Integraciones')
@Controller('integracion/v1')
export class ApiLecturasController {
  constructor(private readonly lecturas: LecturasService) {}

  /* ------------------------------------------------------------------ productos, categorías y precios */

  @Integracion('productos.leer')
  @Get('productos/por-sku/:sku')
  @ApiOperation({ summary: 'Un producto por su SKU, sin importar mayúsculas' })
  @RespuestaIntegracion(e.ProductoSchema, NO_EXISTE)
  @ConEtag()
  productoPorSku(@LlaveActual() l: LlaveIntegracion, @Param('sku') sku: string) {
    return this.lecturas.productoPorSku(l, PRODUCTOS, sku);
  }

  @Integracion('productos.leer')
  @Get('productos/:id')
  @ApiOperation({ summary: 'Un producto por su id' })
  @RespuestaIntegracion(e.ProductoSchema, NO_EXISTE)
  @ConEtag()
  producto(@LlaveActual() l: LlaveIntegracion, @Param('id') id: string) {
    return this.lecturas.uno(l, PRODUCTOS, parsearId(id), 'El producto no existe');
  }

  @Integracion('productos.leer')
  @Get('productos/:id/foto')
  @ApiOperation({ summary: 'La foto de un producto: JPG, PNG o WEBP' })
  @RespuestaArchivo(['image/jpeg', 'image/png', 'image/webp'], NO_EXISTE)
  @Header('Cache-Control', 'private, max-age=86400')
  async foto(@LlaveActual() l: LlaveIntegracion, @Param('id') id: string) {
    const f = await this.lecturas.foto(l, parsearId(id));
    return new StreamableFile(f.contenido, { type: f.tipo, disposition: 'inline', length: f.contenido.length });
  }

  @Integracion('productos.leer')
  @Get('categorias')
  @ApiOperation({ summary: 'Categorías de productos, por fecha de actualización y con cursor' })
  @RespuestaIntegracion(e.paginaDe(e.CategoriaSchema))
  @Consulta(PaginaSchema)
  categorias(@LlaveActual() l: LlaveIntegracion, @Query() query: unknown) {
    return this.lecturas.pagina(l, CATEGORIAS, query);
  }

  @Integracion('productos.leer')
  @Get('listas-precios')
  @ApiOperation({ summary: 'Listas de precios con sus ajustes y sus precios propios, por fecha de actualización y con cursor' })
  @RespuestaIntegracion(e.paginaDe(e.ListaPreciosSchema))
  @Consulta(PaginaSchema)
  listasPrecios(@LlaveActual() l: LlaveIntegracion, @Query() query: unknown) {
    return this.lecturas.pagina(l, LISTAS_PRECIOS, query);
  }

  @Integracion('productos.leer')
  @Get('precios')
  @ApiOperation({ summary: 'El precio que rige hoy para unos productos, un cliente y una sucursal, y de dónde sale' })
  @RespuestaIntegracion(e.PreciosSchema, { 404: 'No hay un cliente con ese RUT, o la sucursal no existe' })
  @Consulta(PreciosConsultaSchema)
  precios(@LlaveActual() l: LlaveIntegracion, @Query() query: unknown) {
    return this.lecturas.precios(l, PreciosConsultaSchema.parse(query));
  }

  /* ------------------------------------------------------------------ ventas y documentos */

  @Integracion('ventas.leer')
  @Get('ventas')
  @ApiOperation({ summary: 'Ventas de la caja y a empresas, con sus líneas y pagos, por fecha de actualización y con cursor' })
  @RespuestaIntegracion(e.paginaDe(e.VentaSchema))
  @Consulta(PaginaSchema)
  ventas(@LlaveActual() l: LlaveIntegracion, @Query() query: unknown) {
    return this.lecturas.pagina(l, VENTAS, query);
  }

  @Integracion('ventas.leer')
  @DeSucursal('ventas')
  @Get('ventas/:id')
  @ApiOperation({ summary: 'Una venta' })
  @RespuestaIntegracion(e.VentaSchema, NO_EXISTE)
  @ConEtag()
  venta(@LlaveActual() l: LlaveIntegracion, @Param('id') id: string) {
    return this.lecturas.uno(l, VENTAS, parsearId(id), 'La venta no existe');
  }

  @Integracion('documentos.leer')
  @Get('documentos')
  @ApiOperation({ summary: 'Boletas, facturas, guías y notas con su folio y su estado en el SII, por fecha de actualización y con cursor' })
  @RespuestaIntegracion(e.paginaDe(e.DocumentoSchema))
  @Consulta(PaginaSchema)
  documentos(@LlaveActual() l: LlaveIntegracion, @Query() query: unknown) {
    return this.lecturas.pagina(l, DOCUMENTOS, query);
  }

  @Integracion('documentos.leer')
  @DeSucursal('documentos')
  @Get('documentos/:id')
  @ApiOperation({ summary: 'Un documento tributario' })
  @RespuestaIntegracion(e.DocumentoSchema, NO_EXISTE)
  @ConEtag()
  documento(@LlaveActual() l: LlaveIntegracion, @Param('id') id: string) {
    return this.lecturas.uno(l, DOCUMENTOS, parsearId(id), 'El documento no existe');
  }

  @Integracion('documentos.leer')
  @DeSucursal('documentos')
  @Get('documentos/:id/pdf')
  @ApiOperation({ summary: 'El PDF de un documento con folio' })
  @ApiQuery({ name: 'formato', required: false, enum: ['carta', 'termica80'], description: 'Por defecto, térmica en una boleta y carta en los demás' })
  @RespuestaArchivo(['application/pdf'], { ...NO_EXISTE, 409: 'Todavía no tiene folio' })
  async pdf(@LlaveActual() l: LlaveIntegracion, @Param('id') id: string, @Query('formato') formato?: string) {
    const { pdf, nombre } = await this.lecturas.pdf(l, parsearId(id), formato);
    return new StreamableFile(pdf, { type: 'application/pdf', disposition: `inline; filename="${nombre}"` });
  }

  /* ------------------------------------------------------------------ pedidos y despachos */

  @Integracion('pedidos.leer')
  @Get('pedidos')
  @ApiOperation({ summary: 'Pedidos de venta con lo entregado y facturado de cada línea, por fecha de actualización y con cursor' })
  @RespuestaIntegracion(e.paginaDe(e.PedidoSchema))
  @Consulta(PaginaSchema)
  pedidos(@LlaveActual() l: LlaveIntegracion, @Query() query: unknown) {
    return this.lecturas.pagina(l, PEDIDOS, query);
  }

  @Integracion('pedidos.leer')
  @DeSucursal('pedidos')
  @Get('pedidos/:id')
  @ApiOperation({ summary: 'Un pedido de venta' })
  @RespuestaIntegracion(e.PedidoSchema, NO_EXISTE)
  @ConEtag()
  pedido(@LlaveActual() l: LlaveIntegracion, @Param('id') id: string) {
    return this.lecturas.uno(l, PEDIDOS, parsearId(id), 'El pedido no existe');
  }

  @Integracion('pedidos.leer')
  @Get('despachos')
  @ApiOperation({ summary: 'Guías de despacho, por fecha de actualización y con cursor' })
  @RespuestaIntegracion(e.paginaDe(e.DespachoSchema))
  @Consulta(PaginaSchema)
  despachos(@LlaveActual() l: LlaveIntegracion, @Query() query: unknown) {
    return this.lecturas.pagina(l, DESPACHOS, query);
  }

  @Integracion('pedidos.leer')
  @DeSucursal('despachos')
  @Get('despachos/:id')
  @ApiOperation({ summary: 'Una guía de despacho' })
  @RespuestaIntegracion(e.DespachoSchema, NO_EXISTE)
  @ConEtag()
  despacho(@LlaveActual() l: LlaveIntegracion, @Param('id') id: string) {
    return this.lecturas.uno(l, DESPACHOS, parsearId(id), 'La guía de despacho no existe');
  }

  /* ------------------------------------------------------------------ cobranza */

  @Integracion('cuentas_por_cobrar.leer')
  @Get('cuentas-por-cobrar')
  @ApiOperation({ summary: 'Lo que se debe hoy de cada venta a crédito; con clienteId, además su deuda y su crédito disponible' })
  @RespuestaIntegracion(e.CuentasPorCobrarSchema, { 404: 'El cliente no existe' })
  @Consulta(PorCobrarConsultaSchema)
  porCobrar(@LlaveActual() l: LlaveIntegracion, @Query() query: unknown) {
    return this.lecturas.porCobrar(l, PorCobrarConsultaSchema.parse(query));
  }

  @Integracion('cuentas_por_cobrar.leer')
  @Get('cobros')
  @ApiOperation({ summary: 'Cobros de clientes con lo que pagó cada uno, por fecha de actualización y con cursor' })
  @RespuestaIntegracion(e.paginaDe(e.CobroSchema))
  @Consulta(PaginaSchema)
  cobros(@LlaveActual() l: LlaveIntegracion, @Query() query: unknown) {
    return this.lecturas.pagina(l, COBROS, query);
  }

  @Integracion('cuentas_por_cobrar.leer')
  @Get('cobros/:id')
  @ApiOperation({ summary: 'Un cobro' })
  @RespuestaIntegracion(e.CobroSchema, NO_EXISTE)
  @ConEtag()
  cobro(@LlaveActual() l: LlaveIntegracion, @Param('id') id: string) {
    return this.lecturas.uno(l, COBROS, parsearId(id), 'El cobro no existe');
  }

  /* ------------------------------------------------------------------ compras */

  @Integracion('compras.leer')
  @Get('proveedores')
  @ApiOperation({ summary: 'Proveedores, por fecha de actualización y con cursor' })
  @RespuestaIntegracion(e.paginaDe(e.ProveedorSchema))
  @Consulta(PaginaSchema)
  proveedores(@LlaveActual() l: LlaveIntegracion, @Query() query: unknown) {
    return this.lecturas.pagina(l, PROVEEDORES, query);
  }

  @Integracion('compras.leer')
  @Get('compras')
  @ApiOperation({ summary: 'Documentos de proveedores con sus líneas y su saldo, por fecha de actualización y con cursor' })
  @RespuestaIntegracion(e.paginaDe(e.CompraSchema))
  @Consulta(PaginaSchema)
  compras(@LlaveActual() l: LlaveIntegracion, @Query() query: unknown) {
    return this.lecturas.pagina(l, COMPRAS, query);
  }

  @Integracion('compras.leer')
  @DeSucursal('compras')
  @Get('compras/:id')
  @ApiOperation({ summary: 'Un documento de un proveedor' })
  @RespuestaIntegracion(e.CompraSchema, NO_EXISTE)
  @ConEtag()
  compra(@LlaveActual() l: LlaveIntegracion, @Param('id') id: string) {
    return this.lecturas.uno(l, COMPRAS, parsearId(id), 'El documento no existe');
  }

  @Integracion('compras.leer')
  @Get('cuentas-por-pagar')
  @ApiOperation({ summary: 'Lo que se debe hoy de cada documento de proveedor' })
  @RespuestaIntegracion(e.paginaDe(e.PorPagarSchema))
  @Consulta(PorPagarConsultaSchema)
  porPagar(@LlaveActual() l: LlaveIntegracion, @Query() query: unknown) {
    return this.lecturas.porPagar(l, PorPagarConsultaSchema.parse(query));
  }

  @Integracion('compras.leer')
  @Get('pagos-proveedores')
  @ApiOperation({ summary: 'Pagos a proveedores, por fecha de actualización y con cursor' })
  @RespuestaIntegracion(e.paginaDe(e.PagoProveedorSchema))
  @Consulta(PaginaSchema)
  pagosProveedores(@LlaveActual() l: LlaveIntegracion, @Query() query: unknown) {
    return this.lecturas.pagina(l, PAGOS_PROVEEDORES, query);
  }

  /* ------------------------------------------------------------------ contabilidad y reportes */

  @Integracion('contabilidad.leer')
  @Get('plan-cuentas')
  @ApiOperation({ summary: 'Cuentas contables, por fecha de actualización y con cursor' })
  @RespuestaIntegracion(e.paginaDe(e.CuentaSchema))
  @Consulta(PaginaSchema)
  planCuentas(@LlaveActual() l: LlaveIntegracion, @Query() query: unknown) {
    return this.lecturas.planCuentas(l, query);
  }

  @Integracion('contabilidad.leer')
  @Get('asientos')
  @ApiOperation({ summary: 'Asientos contables con sus líneas, de un mes o de todos, por fecha de actualización y con cursor' })
  @RespuestaIntegracion(e.paginaDe(e.AsientoSchema))
  @Consulta(AsientosConsultaSchema)
  asientos(@LlaveActual() l: LlaveIntegracion, @Query() query: unknown) {
    return this.lecturas.asientos(l, AsientosConsultaSchema.parse(query));
  }

  @Integracion('reportes.leer')
  @Get('reportes')
  @ApiOperation({ summary: 'Reportes a medida marcados «Disponible por la API» por quien los creó' })
  @RespuestaIntegracion(e.ReportesSchema)
  reportes(@LlaveActual() l: LlaveIntegracion) {
    return this.lecturas.reportes(l);
  }

  @Integracion('reportes.leer')
  @Get('reportes/:id/datos')
  @ApiOperation({ summary: 'Los datos de un reporte, con los permisos que hoy tiene quien lo creó. Los costos piden además stock.leer o compras.leer' })
  @RespuestaIntegracion(e.DatosReporteSchema, { 404: 'No existe o ya no está disponible', 503: 'Hay varios reportes calculándose: intenta en unos segundos' })
  @Consulta(DatosReporteConsultaSchema)
  datosReporte(@LlaveActual() l: LlaveIntegracion, @Param('id') id: string, @Query() query: unknown) {
    return this.lecturas.datosReporte(l, parsearId(id), DatosReporteConsultaSchema.parse(query));
  }
}

/** Lo que otros sistemas escriben con su llave. Queda a nombre de la persona responsable de la llave. */
@ApiTags('Integraciones')
@Controller('integracion/v1')
export class ApiEscriturasController {
  constructor(private readonly escrituras: EscriturasService) {}

  @Integracion('clientes.escribir')
  @Put('clientes/por-rut/:rut')
  @ApiOperation({ summary: 'Crear o actualizar un cliente por RUT; los campos que no vienen no se tocan' })
  @EncabezadoIdempotencia()
  @EncabezadoIfMatch()
  @Cuerpo(GuardarClienteSchema)
  @RespuestaIntegracion(e.ClienteSchema, REPETIDA)
  @ConEtag()
  guardarCliente(@LlaveActual() l: LlaveIntegracion, @Param('rut') rut: string, @Headers('idempotency-key') clave: string | undefined, @Headers('if-match') version: string | undefined, @Body() cuerpo: unknown) {
    return this.escrituras.guardarCliente(l, rut, clave, cuerpo, version);
  }

  @Integracion('productos.escribir')
  @Put('productos/por-sku/:sku')
  @ApiOperation({ summary: 'Crear o actualizar un producto por SKU; los campos que no vienen no se tocan. No cambia el stock' })
  @EncabezadoIdempotencia()
  @EncabezadoIfMatch()
  @Cuerpo(GuardarProductoSchema)
  @RespuestaIntegracion(e.ProductoSchema, REPETIDA)
  @ConEtag()
  guardarProducto(@LlaveActual() l: LlaveIntegracion, @Param('sku') sku: string, @Headers('idempotency-key') clave: string | undefined, @Headers('if-match') version: string | undefined, @Body() cuerpo: unknown) {
    return this.escrituras.guardarProducto(l, sku, clave, cuerpo, version);
  }

  @Integracion('pedidos.escribir')
  @HttpCode(200)
  @Post('pedidos')
  @ApiOperation({ summary: 'Crear un pedido de venta y, si se pide, confirmarlo' })
  @EncabezadoIdempotencia()
  @Cuerpo(NuevoPedidoSchema)
  @RespuestaIntegracion(e.PedidoSchema, { 409: 'La Idempotency-Key ya se usó en otra petición, o no se puede confirmar (codigo sobre_limite): no se creó' })
  @ConEtag()
  crearPedido(@LlaveActual() l: LlaveIntegracion, @Headers('idempotency-key') clave: string | undefined, @Body() cuerpo: unknown) {
    return this.escrituras.crearPedido(l, clave, cuerpo);
  }

  @Integracion('pedidos.escribir')
  @HttpCode(200)
  @SoloLee()
  @Post('pedidos/simular')
  @ApiOperation({ summary: 'Precios, totales, stock y crédito de un pedido, sin guardarlo. No lleva Idempotency-Key' })
  @Cuerpo(SimularPedidoSchema)
  @RespuestaIntegracion(SimulacionSchema)
  simularPedido(@LlaveActual() l: LlaveIntegracion, @Body() cuerpo: unknown) {
    return this.escrituras.simularPedido(l, cuerpo);
  }

  @Integracion('pedidos.escribir')
  @HttpCode(200)
  @DeSucursal('pedidos')
  @Post('pedidos/:id/confirmar')
  @ApiOperation({ summary: 'Confirmar un pedido en borrador: su mercadería queda comprometida' })
  @EncabezadoIdempotencia()
  @EncabezadoIfMatch()
  @RespuestaIntegracion(e.PedidoSchema, { ...NO_EXISTE, ...REPETIDA })
  @ConEtag()
  confirmarPedido(@LlaveActual() l: LlaveIntegracion, @Param('id') id: string, @Headers('idempotency-key') clave: string | undefined, @Headers('if-match') version: string | undefined) {
    return this.escrituras.confirmarPedido(l, parsearId(id), clave, version);
  }

  @Integracion('pedidos.escribir')
  @HttpCode(200)
  @DeSucursal('pedidos')
  @Post('pedidos/:id/anular')
  @ApiOperation({ summary: 'Anular un pedido del que no se ha entregado ni facturado nada. Si ya estaba confirmado, con su motivo' })
  @EncabezadoIdempotencia()
  @EncabezadoIfMatch()
  @Cuerpo(AnularPedidoSchema)
  @RespuestaIntegracion(e.PedidoSchema, { ...NO_EXISTE, ...REPETIDA })
  @ConEtag()
  anularPedido(@LlaveActual() l: LlaveIntegracion, @Param('id') id: string, @Headers('idempotency-key') clave: string | undefined, @Headers('if-match') version: string | undefined, @Body() cuerpo: unknown) {
    return this.escrituras.anularPedido(l, parsearId(id), clave, cuerpo, version);
  }

  @Integracion('cobros.escribir')
  @HttpCode(200)
  @Post('cobros')
  @ApiOperation({ summary: 'Registrar el cobro de un cliente. Sin aplicaciones paga lo más antiguo; con saldoAFavor, lo que sobra queda a su favor' })
  @EncabezadoIdempotencia()
  @Cuerpo(NuevoCobroSchema)
  @RespuestaIntegracion(e.CobroSchema, { 404: 'El cliente no existe', 409: REPETIDA[409] })
  @ConEtag()
  registrarCobro(@LlaveActual() l: LlaveIntegracion, @Headers('idempotency-key') clave: string | undefined, @Body() cuerpo: unknown) {
    return this.escrituras.registrarCobro(l, clave, cuerpo);
  }

  @Integracion('inventario.ajustar')
  @HttpCode(200)
  @Post('inventario/ajustes')
  @ApiOperation({ summary: 'Hasta 500 ingresos, mermas, ajustes o conteos de una sucursal, con su asiento: todos o ninguno' })
  @EncabezadoIdempotencia()
  @Cuerpo(AjustesSchema)
  @RespuestaIntegracion(AjustesRespuestaSchema, { 409: REPETIDA[409] })
  ajustar(@LlaveActual() l: LlaveIntegracion, @Headers('idempotency-key') clave: string | undefined, @Body() cuerpo: unknown) {
    return this.escrituras.ajustar(l, clave, cuerpo);
  }

  @Integracion('contabilidad.escribir')
  @HttpCode(200)
  @Post('asientos')
  @ApiOperation({ summary: 'Registrar un asiento manual, con las cuentas por su código' })
  @EncabezadoIdempotencia()
  @Cuerpo(NuevoAsientoSchema)
  @RespuestaIntegracion(e.AsientoSchema, { 409: 'La Idempotency-Key ya se usó en otra petición, o el mes está cerrado' })
  @ConEtag()
  registrarAsiento(@LlaveActual() l: LlaveIntegracion, @Headers('idempotency-key') clave: string | undefined, @Body() cuerpo: unknown) {
    return this.escrituras.registrarAsiento(l, clave, cuerpo);
  }

  /** Cada operación pide el permiso de su ruta. */
  @Integracion()
  @HttpCode(200)
  @Post('lote')
  @ApiOperation({ summary: 'Hasta 50 escrituras de clientes, productos, pedidos y ajustes en una sola transacción: todas o ninguna' })
  @EncabezadoIdempotencia()
  @Cuerpo(LoteSchema)
  @RespuestaIntegracion(LoteRespuestaSchema, { 409: REPETIDA[409] })
  lote(@LlaveActual() l: LlaveIntegracion, @Headers('idempotency-key') clave: string | undefined, @Body() cuerpo: unknown) {
    return this.escrituras.lote(l, clave, cuerpo);
  }
}
