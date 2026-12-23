import { Consulta, Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { CotizacionesService, CotizacionSchema, ListarCotizacionesSchema } from './cotizaciones.service';
import { DevolucionesService, DevolucionSchema } from './devoluciones.service';
import { AbrirTurnoSchema, CerrarTurnoSchema, MovimientoCajaSchema, TurnosService } from './turnos.service';
import { VentaSchema, VentasService } from './ventas.service';

@ApiTags('Caja y ventas')
@Controller()
export class CajaController {
  constructor(
    private readonly turnos: TurnosService,
    private readonly ventas: VentasService,
    private readonly devoluciones: DevolucionesService,
    private readonly cotizaciones: CotizacionesService,
  ) {}

  @Requiere('ventas.crear')
  @Post('cotizaciones')
  @Cuerpo(CotizacionSchema)
  cotizar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.cotizaciones.crear(s, CotizacionSchema.parse(cuerpo));
  }

  @Requiere('ventas.crear')
  @Get('cotizaciones')
  @Consulta(ListarCotizacionesSchema)
  listarCotizaciones(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.cotizaciones.listar(s, ListarCotizacionesSchema.parse(consulta));
  }

  @Requiere('ventas.crear')
  @Get('cotizaciones/:id')
  cotizacion(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.cotizaciones.obtener(s, parsearId(id));
  }

  @Requiere('ventas.crear')
  @HttpCode(200)
  @Post('cotizaciones/:id/anular')
  anularCotizacion(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.cotizaciones.anular(s, parsearId(id));
  }

  /** Con ventas.crear o devoluciones.crear (se revisa en el servicio). */
  @SoloSesion()
  @Get('ventas')
  ventaPorNumero(@SesionActual() s: Sesion, @Query('numero') numero: unknown) {
    return this.devoluciones.ventaPorNumero(s, z.coerce.number().int().positive().parse(numero));
  }

  /** Sin devoluciones.crear, necesita la autorización de alguien que lo tenga. */
  @SoloSesion()
  @Post('ventas/:id/devoluciones')
  @Cuerpo(DevolucionSchema)
  devolver(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.devoluciones.registrar(s, parsearId(id), DevolucionSchema.parse(cuerpo));
  }

  @Requiere('ventas.crear')
  @Get('cajas/:id/turno')
  actual(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.turnos.actual(s, parsearId(id));
  }

  @Requiere('caja.abrir')
  @Post('cajas/:id/turnos')
  @Cuerpo(AbrirTurnoSchema)
  abrir(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.turnos.abrir(s, parsearId(id), AbrirTurnoSchema.parse(cuerpo));
  }

  /** Ingresos de efectivo con caja.abrir; los retiros exigen además caja.retirar, propio o prestado con una autorización. */
  @Requiere('caja.abrir')
  @Post('turnos/:id/movimientos')
  @Cuerpo(MovimientoCajaSchema)
  movimiento(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.turnos.movimiento(s, parsearId(id), MovimientoCajaSchema.parse(cuerpo));
  }

  @Requiere('caja.cerrar')
  @HttpCode(200)
  @Post('turnos/:id/cerrar')
  @Cuerpo(CerrarTurnoSchema)
  cerrar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.turnos.cerrar(s, parsearId(id), CerrarTurnoSchema.parse(cuerpo));
  }

  @Requiere('reportes.ver')
  @Get('turnos/:id/informe')
  informe(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.turnos.informe(s, parsearId(id));
  }

  @Requiere('ventas.crear')
  @Post('ventas')
  @Cuerpo(VentaSchema)
  vender(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.ventas.registrar(s, VentaSchema.parse(cuerpo));
  }

  @Requiere('ventas.crear')
  @Get('ventas/:id')
  venta(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.ventas.obtener(s, parsearId(id));
  }
}
