import { Body, Controller, Get, HttpCode, Param, Post, type Provider, Query, type Type } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Requiere, type Sesion, SesionActual } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { DevolucionesProveedorService, DevolucionProveedorSchema, ListarDevolucionesProveedorSchema, MotivoDevolucionSchema } from './devoluciones-proveedor.service';
import { DeSucursal } from '../permisos/sucursales';

@ApiTags('Devoluciones a proveedores')
@Controller()
export class DevolucionesProveedorController {
  constructor(private readonly devoluciones: DevolucionesProveedorService) {}

  @Requiere('compras.ver')
  @Get('devoluciones-proveedor')
  @Consulta(ListarDevolucionesProveedorSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.devoluciones.listar(s, ListarDevolucionesProveedorSchema.parse(consulta));
  }

  @Requiere('compras.ver')
  @DeSucursal('devoluciones_proveedor')
  @Get('devoluciones-proveedor/:id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.devoluciones.obtener(s, parsearId(id));
  }

  /** La mercadería de una compra, con lo que ya se devolvió y lo que hay en su sucursal. */
  @Requiere('compras.ver')
  @DeSucursal('compras')
  @Get('compras/:id/devolvible')
  devolvible(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.devoluciones.devolvible(s, parsearId(id));
  }

  @Requiere('compras.editar')
  @Post('devoluciones-proveedor')
  @Cuerpo(DevolucionProveedorSchema)
  emitir(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.devoluciones.emitir(s, DevolucionProveedorSchema.parse(cuerpo));
  }

  /** Cierra la devolución sin nota de crédito: lo pendiente pasa a mermas. */
  @Requiere('compras.aprobar')
  @HttpCode(200)
  @DeSucursal('devoluciones_proveedor')
  @Post('devoluciones-proveedor/:id/cerrar')
  @Cuerpo(MotivoDevolucionSchema)
  cerrar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.devoluciones.cerrar(s, parsearId(id), MotivoDevolucionSchema.parse(cuerpo).motivo);
  }

  @Requiere('compras.editar')
  @HttpCode(200)
  @DeSucursal('devoluciones_proveedor')
  @Post('devoluciones-proveedor/:id/anular')
  @Cuerpo(MotivoDevolucionSchema)
  anular(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.devoluciones.anular(s, parsearId(id), MotivoDevolucionSchema.parse(cuerpo).motivo);
  }
}

/** Devolución de mercadería a proveedores, con su guía de despacho y su nota de crédito. */
export const controladores: Type[] = [DevolucionesProveedorController];
export const proveedores: Provider[] = [DevolucionesProveedorService];
