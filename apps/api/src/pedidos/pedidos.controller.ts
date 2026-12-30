import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { ConVersion, VersionLeida } from '../comun/version';
import { AnularDespachoSchema, DespachoSchema, DespachosService, GuiaTrasladoSchema, LibroGuiasSchema, ListarDespachosSchema } from './despachos.service';
import { FacturarGuiasSchema, FacturarPedidoSchema, FacturarService } from './facturar.service';
import {
  ActualizarPedidoSchema, AnularPedidoSchema, CalcularPedidoSchema, CerrarPedidoSchema, ConfirmarPedidoSchema, DesdeCotizacionSchema, ListarPedidosSchema, PedidoSchema, PedidosService,
} from './pedidos.service';
import { DeSucursal, DestinoLibre, SoloLee } from '../permisos/sucursales';

@ApiTags('Venta a empresas')
@Controller('pedidos')
export class PedidosController {
  constructor(
    private readonly pedidos: PedidosService,
    private readonly despachos: DespachosService,
    private readonly facturar: FacturarService,
  ) {}

  @Requiere('pedidos.ver')
  @Get()
  @Consulta(ListarPedidosSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.pedidos.listar(s, ListarPedidosSchema.parse(consulta));
  }

  @Requiere('pedidos.crear')
  @Post()
  @Cuerpo(PedidoSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.pedidos.crear(s, PedidoSchema.parse(cuerpo));
  }

  /** Precios, totales y existencias de un pedido, sin guardarlo. */
  @Requiere('pedidos.crear')
  @HttpCode(200)
  @SoloLee()
  @Post('calcular')
  @Cuerpo(CalcularPedidoSchema)
  calcular(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.pedidos.calcular(s, CalcularPedidoSchema.parse(cuerpo));
  }

  @Requiere('pedidos.crear')
  @Post('desde-cotizacion')
  @Cuerpo(DesdeCotizacionSchema)
  desdeCotizacion(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.pedidos.desdeCotizacion(s, DesdeCotizacionSchema.parse(cuerpo));
  }

  @Requiere('pedidos.ver')
  @DeSucursal('pedidos')
  @Get(':id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.pedidos.obtener(s, parsearId(id));
  }

  @Requiere('pedidos.crear')
  @DeSucursal('pedidos')
  @Put(':id')
  @Cuerpo(ActualizarPedidoSchema)
  @ConVersion()
  actualizar(@SesionActual() s: Sesion, @Param('id') id: string, @VersionLeida() version: string | undefined, @Body() cuerpo: unknown) {
    return this.pedidos.actualizar(s, parsearId(id), ActualizarPedidoSchema.parse(cuerpo), version);
  }

  @Requiere('pedidos.crear')
  @HttpCode(200)
  @DeSucursal('pedidos')
  @Post(':id/confirmar')
  @Cuerpo(ConfirmarPedidoSchema)
  @ConVersion()
  confirmar(@SesionActual() s: Sesion, @Param('id') id: string, @VersionLeida() version: string | undefined, @Body() cuerpo: unknown) {
    return this.pedidos.confirmar(s, parsearId(id), ConfirmarPedidoSchema.parse(cuerpo ?? {}), version);
  }

  @Requiere('pedidos.crear')
  @HttpCode(200)
  @DeSucursal('pedidos')
  @Post(':id/cerrar')
  @Cuerpo(CerrarPedidoSchema)
  cerrar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.pedidos.cerrar(s, parsearId(id), CerrarPedidoSchema.parse(cuerpo));
  }

  @Requiere('pedidos.crear')
  @HttpCode(200)
  @DeSucursal('pedidos')
  @Post(':id/anular')
  @Cuerpo(AnularPedidoSchema)
  anular(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.pedidos.anular(s, parsearId(id), AnularPedidoSchema.parse(cuerpo ?? {}));
  }

  /** Entrega todo o parte del pedido con una guía de despacho. */
  @Requiere('despachos.emitir')
  @DeSucursal('pedidos')
  @Post(':id/despachar')
  @Cuerpo(DespachoSchema)
  despachar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.despachos.despachar(s, parsearId(id), DespachoSchema.parse(cuerpo));
  }

  /** Factura directamente lo que falta entregar, sin guía. */
  @Requiere('pedidos.facturar')
  @DeSucursal('pedidos')
  @Post(':id/facturar')
  @Cuerpo(FacturarPedidoSchema)
  facturarPedido(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.facturar.pedido(s, parsearId(id), FacturarPedidoSchema.parse(cuerpo));
  }
}

@ApiTags('Venta a empresas')
@Controller('despachos')
export class DespachosController {
  constructor(
    private readonly despachos: DespachosService,
    private readonly facturar: FacturarService,
  ) {}

  @Requiere('pedidos.ver')
  @Get()
  @Consulta(ListarDespachosSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.despachos.listar(s, ListarDespachosSchema.parse(consulta));
  }

  @Requiere('pedidos.facturar')
  @Get('por-facturar')
  porFacturar(@SesionActual() s: Sesion) {
    return this.despachos.porFacturar(s);
  }

  @Requiere('despachos.emitir')
  @Get('transportes')
  transportes(@SesionActual() s: Sesion) {
    return this.despachos.transportes(s);
  }

  @Requiere('pedidos.ver')
  @Get('libro')
  @Consulta(LibroGuiasSchema)
  libro(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.despachos.libro(s, LibroGuiasSchema.parse(consulta));
  }

  @Requiere('pedidos.ver')
  @Get('libro.csv')
  @Consulta(LibroGuiasSchema)
  async libroCsv(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    const a = await this.despachos.libroCsv(s, LibroGuiasSchema.parse(consulta));
    return new StreamableFile(Buffer.from(a.contenido, 'utf8'), { type: 'text/csv; charset=utf-8', disposition: `attachment; filename="${a.nombre}"` });
  }

  /** Guía de despacho de un traslado entre sucursales que va en camino. */
  @Requiere('despachos.emitir')
  @DestinoLibre()
  @Post('traslado')
  @Cuerpo(GuiaTrasladoSchema)
  trasladar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.despachos.trasladar(s, GuiaTrasladoSchema.parse(cuerpo));
  }

  /** Una factura para varias guías del mismo cliente, sucursal y mes de entrega. */
  @Requiere('pedidos.facturar')
  @Post('facturar')
  @Cuerpo(FacturarGuiasSchema)
  facturarGuias(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.facturar.guias(s, FacturarGuiasSchema.parse(cuerpo));
  }

  @Requiere('pedidos.ver')
  @DeSucursal('despachos')
  @Get(':id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.despachos.obtener(s, parsearId(id));
  }

  @Requiere('despachos.emitir')
  @HttpCode(200)
  @DeSucursal('despachos')
  @Post(':id/anular')
  @Cuerpo(AnularDespachoSchema)
  anular(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.despachos.anular(s, parsearId(id), AnularDespachoSchema.parse(cuerpo));
  }
}
