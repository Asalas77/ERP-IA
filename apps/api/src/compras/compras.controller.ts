import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { AceptarSchema, AcuseSchema, ClasificarSchema, CompraManualSchema, ComprasService, ListarComprasSchema, ReclamarSchema } from './compras.service';
import { ListarOrdenesSchema, OrdenesService, OrdenSchema, RecepcionSchema } from './ordenes.service';
import { ListarPagosSchema, PagoSchema, PagosService } from './pagos.service';

@Controller()
export class ComprasController {
  constructor(
    private readonly compras: ComprasService,
    private readonly ordenes: OrdenesService,
    private readonly pagos: PagosService,
  ) {}

  /* ------------------------------------------------------------ documentos de proveedores */

  @Requiere('compras.ver')
  @Get('compras')
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.compras.listar(s, ListarComprasSchema.parse(consulta));
  }

  @Requiere('compras.ver')
  @Get('compras/resumen')
  resumen(@SesionActual() s: Sesion) {
    return this.compras.resumen(s);
  }

  @Requiere('compras.editar')
  @HttpCode(200)
  @Post('compras/sincronizar')
  sincronizar(@SesionActual() s: Sesion) {
    return this.compras.sincronizar(s);
  }

  @Requiere('compras.ver')
  @Get('compras/:id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.compras.obtener(s, parsearId(id));
  }

  @Requiere('compras.editar')
  @Post('compras')
  registrar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.compras.registrarManual(s, CompraManualSchema.parse(cuerpo));
  }

  @Requiere('compras.editar')
  @Patch('compras/:id')
  clasificar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.compras.clasificar(s, parsearId(id), ClasificarSchema.parse(cuerpo));
  }

  @Requiere('compras.editar')
  @HttpCode(200)
  @Post('compras/:id/aceptar')
  aceptar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.compras.aceptar(s, parsearId(id), AceptarSchema.parse(cuerpo ?? {}));
  }

  @Requiere('compras.aprobar')
  @HttpCode(200)
  @Post('compras/:id/reclamar')
  reclamar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.compras.reclamar(s, parsearId(id), ReclamarSchema.parse(cuerpo));
  }

  @Requiere('compras.editar')
  @HttpCode(200)
  @Post('compras/:id/acuse')
  acuse(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.compras.acuse(s, parsearId(id), AcuseSchema.parse(cuerpo));
  }

  @Requiere('compras.editar')
  @HttpCode(200)
  @Post('compras/:id/anular')
  anular(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.compras.anular(s, parsearId(id));
  }

  /* ------------------------------------------------------------ órdenes de compra */

  @Requiere('compras.ver')
  @Get('ordenes-compra')
  listarOrdenes(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.ordenes.listar(s, ListarOrdenesSchema.parse(consulta));
  }

  @Requiere('compras.ver')
  @Get('ordenes-compra/:id')
  obtenerOrden(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.ordenes.obtener(s, parsearId(id));
  }

  @Requiere('compras.editar')
  @Post('ordenes-compra')
  crearOrden(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.ordenes.crear(s, OrdenSchema.parse(cuerpo));
  }

  @Requiere('compras.aprobar')
  @HttpCode(200)
  @Post('ordenes-compra/:id/aprobar')
  aprobarOrden(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.ordenes.aprobar(s, parsearId(id));
  }

  @Requiere('compras.editar')
  @HttpCode(200)
  @Post('ordenes-compra/:id/anular')
  anularOrden(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.ordenes.anular(s, parsearId(id));
  }

  @Requiere('compras.editar')
  @HttpCode(200)
  @Post('ordenes-compra/:id/cerrar')
  cerrarOrden(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.ordenes.cerrar(s, parsearId(id));
  }

  /** Recibir en bodega solo exige poder ingresar stock: lo hace quien recibe la mercadería. */
  @Requiere('stock.ajustar')
  @HttpCode(200)
  @Post('ordenes-compra/:id/recepciones')
  recibir(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.ordenes.recibir(s, parsearId(id), RecepcionSchema.parse(cuerpo));
  }

  /* ------------------------------------------------------------ cuentas por pagar */

  @Requiere('compras.ver')
  @Get('cuentas-por-pagar')
  cuentasPorPagar(@SesionActual() s: Sesion) {
    return this.pagos.resumen(s);
  }

  @Requiere('compras.ver')
  @Get('cuentas-por-pagar/:proveedorId')
  pendientes(@SesionActual() s: Sesion, @Param('proveedorId') proveedorId: string) {
    return this.pagos.pendientes(s, parsearId(proveedorId));
  }

  @Requiere('compras.ver')
  @Get('pagos-proveedores')
  listarPagos(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.pagos.listar(s, ListarPagosSchema.parse(consulta));
  }

  @Requiere('compras.ver')
  @Get('pagos-proveedores/:id')
  obtenerPago(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.pagos.obtener(s, parsearId(id));
  }

  @Requiere('pagos.crear')
  @Post('pagos-proveedores')
  pagar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.pagos.crear(s, PagoSchema.parse(cuerpo));
  }

  @Requiere('pagos.crear')
  @HttpCode(200)
  @Post('pagos-proveedores/:id/anular')
  anularPago(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    const { motivo } = z.object({ motivo: z.string().trim().min(3).max(120) }).parse(cuerpo);
    return this.pagos.anular(s, parsearId(id), motivo);
  }
}
