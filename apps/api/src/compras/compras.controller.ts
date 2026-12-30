import { Consulta, Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { AceptarSchema, AcuseSchema, ClasificarSchema, CompraManualSchema, ComprasService, ListarComprasSchema, ReclamarSchema, UsoIvaSchema } from './compras.service';
import { AnularUsoSchema } from '../comun/anticipos';
import { AnticiposProveedorService, AplicarAnticipoProveedorSchema, DevolverAnticipoProveedorSchema, ListarAnticiposProveedorSchema } from './anticipos.service';
import { AprobarOrdenSchema, ListarOrdenesSchema, OrdenesService, OrdenSchema, RecepcionSchema } from './ordenes.service';
import { ListarPagosSchema, PagoSchema, PagosService } from './pagos.service';
import { DeSucursal } from '../permisos/sucursales';

const AnularPagoSchema = z.object({ motivo: z.string().trim().min(3).max(120) });

@ApiTags('Compras')
@Controller()
export class ComprasController {
  constructor(
    private readonly compras: ComprasService,
    private readonly ordenes: OrdenesService,
    private readonly pagos: PagosService,
    private readonly anticipos: AnticiposProveedorService,
  ) {}

  /* ------------------------------------------------------------ documentos de proveedores */

  @Requiere('compras.ver')
  @Get('compras')
  @Consulta(ListarComprasSchema)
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
  @DeSucursal('compras')
  @Get('compras/:id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.compras.obtener(s, parsearId(id));
  }

  @Requiere('compras.editar')
  @Post('compras')
  @Cuerpo(CompraManualSchema)
  registrar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.compras.registrarManual(s, CompraManualSchema.parse(cuerpo));
  }

  @Requiere('compras.editar')
  @DeSucursal('compras')
  @Patch('compras/:id')
  @Cuerpo(ClasificarSchema)
  clasificar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.compras.clasificar(s, parsearId(id), ClasificarSchema.parse(cuerpo));
  }

  @Requiere('compras.editar')
  @HttpCode(200)
  @DeSucursal('compras')
  @Post('compras/:id/aceptar')
  @Cuerpo(AceptarSchema)
  aceptar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.compras.aceptar(s, parsearId(id), AceptarSchema.parse(cuerpo ?? {}));
  }

  @Requiere('compras.aprobar')
  @HttpCode(200)
  @DeSucursal('compras')
  @Post('compras/:id/reclamar')
  @Cuerpo(ReclamarSchema)
  reclamar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.compras.reclamar(s, parsearId(id), ReclamarSchema.parse(cuerpo));
  }

  @Requiere('compras.editar')
  @HttpCode(200)
  @DeSucursal('compras')
  @Post('compras/:id/acuse')
  @Cuerpo(AcuseSchema)
  acuse(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.compras.acuse(s, parsearId(id), AcuseSchema.parse(cuerpo));
  }

  /** Para qué se usa la compra: ventas afectas, uso común o ventas exentas. */
  @Requiere('compras.editar')
  @DeSucursal('compras')
  @Put('compras/:id/uso-iva')
  @Cuerpo(UsoIvaSchema)
  usoIva(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.compras.cambiarUsoIva(s, parsearId(id), UsoIvaSchema.parse(cuerpo).uso);
  }

  @Requiere('compras.editar')
  @HttpCode(200)
  @DeSucursal('compras')
  @Post('compras/:id/anular')
  anular(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.compras.anular(s, parsearId(id));
  }

  /* ------------------------------------------------------------ órdenes de compra */

  @Requiere('compras.ver')
  @Get('ordenes-compra')
  @Consulta(ListarOrdenesSchema)
  listarOrdenes(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.ordenes.listar(s, ListarOrdenesSchema.parse(consulta));
  }

  @Requiere('compras.ver')
  @DeSucursal('ordenes_compra')
  @Get('ordenes-compra/:id')
  obtenerOrden(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.ordenes.obtener(s, parsearId(id));
  }

  @Requiere('compras.editar')
  @Post('ordenes-compra')
  @Cuerpo(OrdenSchema)
  crearOrden(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.ordenes.crear(s, OrdenSchema.parse(cuerpo));
  }

  @Requiere('compras.aprobar')
  @HttpCode(200)
  @DeSucursal('ordenes_compra')
  @Post('ordenes-compra/:id/aprobar')
  @Cuerpo(AprobarOrdenSchema)
  aprobarOrden(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.ordenes.aprobar(s, parsearId(id), AprobarOrdenSchema.parse(cuerpo ?? {}));
  }

  @Requiere('compras.editar')
  @HttpCode(200)
  @DeSucursal('ordenes_compra')
  @Post('ordenes-compra/:id/anular')
  anularOrden(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.ordenes.anular(s, parsearId(id));
  }

  @Requiere('compras.editar')
  @HttpCode(200)
  @DeSucursal('ordenes_compra')
  @Post('ordenes-compra/:id/cerrar')
  cerrarOrden(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.ordenes.cerrar(s, parsearId(id));
  }

  /** Recibir en bodega solo exige poder ingresar stock: lo hace quien recibe la mercadería. */
  @Requiere('stock.ajustar')
  @HttpCode(200)
  @DeSucursal('ordenes_compra')
  @Post('ordenes-compra/:id/recepciones')
  @Cuerpo(RecepcionSchema)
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
  @Consulta(ListarPagosSchema)
  listarPagos(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.pagos.listar(s, ListarPagosSchema.parse(consulta));
  }

  /** Los anticipos de cada proveedor que aún no se usan. */
  @Requiere('compras.ver')
  @Get('pagos-proveedores/anticipos')
  @Consulta(ListarAnticiposProveedorSchema)
  listarAnticipos(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.anticipos.listar(s, ListarAnticiposProveedorSchema.parse(consulta));
  }

  @Requiere('pagos.crear')
  @Post('pagos-proveedores/anticipos/aplicar')
  @Cuerpo(AplicarAnticipoProveedorSchema)
  aplicarAnticipo(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.anticipos.aplicar(s, AplicarAnticipoProveedorSchema.parse(cuerpo));
  }

  @Requiere('pagos.crear')
  @Post('pagos-proveedores/anticipos/devolver')
  @Cuerpo(DevolverAnticipoProveedorSchema)
  devolverAnticipo(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.anticipos.devolver(s, DevolverAnticipoProveedorSchema.parse(cuerpo));
  }

  @Requiere('pagos.crear')
  @HttpCode(200)
  @Post('pagos-proveedores/anticipos/usos/:id/anular')
  @Cuerpo(AnularUsoSchema)
  anularUsoAnticipo(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.anticipos.anular(s, parsearId(id), AnularUsoSchema.parse(cuerpo).motivo);
  }

  @Requiere('compras.ver')
  @DeSucursal('pagos_proveedores')
  @Get('pagos-proveedores/:id')
  obtenerPago(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.pagos.obtener(s, parsearId(id));
  }

  @Requiere('pagos.crear')
  @Post('pagos-proveedores')
  @Cuerpo(PagoSchema)
  async pagar(@SesionActual() s: Sesion, @Body() cuerpo: unknown, @Res({ passthrough: true }) res: Response) {
    const r = await this.pagos.crear(s, PagoSchema.parse(cuerpo));
    if ('porAprobar' in r) res.status(202);
    return r;
  }

  @Requiere('pagos.crear')
  @HttpCode(200)
  @DeSucursal('pagos_proveedores')
  @Post('pagos-proveedores/:id/anular')
  @Cuerpo(AnularPagoSchema)
  anularPago(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    const { motivo } = AnularPagoSchema.parse(cuerpo);
    return this.pagos.anular(s, parsearId(id), motivo);
  }
}
