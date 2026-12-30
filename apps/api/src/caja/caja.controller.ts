import { Consulta, Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { CotizacionesService, CotizacionSchema, ListarCotizacionesSchema } from './cotizaciones.service';
import { DevolucionesService, DevolucionSchema } from './devoluciones.service';
import { DevolverEnvasesSchema, EnvasesService } from './envases.service';
import { AbrirTurnoSchema, CerrarTurnoSchema, MovimientoCajaSchema, TurnosService } from './turnos.service';
import { ListarSinConexionSchema, SinConexionService, VentaSinConexionSchema } from './sin-conexion.service';
import { VentaSchema, VentasService } from './ventas.service';
import { DeSucursal } from '../permisos/sucursales';

/** El número de la venta, o la referencia «SC-1A2B3C4D» de una hecha sin conexión. */
const NumeroVentaSchema = z.union([z.string().trim().toUpperCase().regex(/^SC-[0-9A-F]{8}$/), z.coerce.number().int().positive()]);

@ApiTags('Caja y ventas')
@Controller()
export class CajaController {
  constructor(
    private readonly turnos: TurnosService,
    private readonly ventas: VentasService,
    private readonly devoluciones: DevolucionesService,
    private readonly cotizaciones: CotizacionesService,
    private readonly sinConexion: SinConexionService,
    private readonly envases: EnvasesService,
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
  @DeSucursal('cotizaciones')
  @Get('cotizaciones/:id')
  cotizacion(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.cotizaciones.obtener(s, parsearId(id));
  }

  @Requiere('ventas.crear')
  @HttpCode(200)
  @DeSucursal('cotizaciones')
  @Post('cotizaciones/:id/anular')
  anularCotizacion(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.cotizaciones.anular(s, parsearId(id));
  }

  /** Con ventas.crear o devoluciones.crear (se revisa en el servicio). */
  @SoloSesion()
  @Get('ventas')
  ventaPorNumero(@SesionActual() s: Sesion, @Query('numero') numero: unknown) {
    return this.devoluciones.ventaPorNumero(s, NumeroVentaSchema.parse(numero));
  }

  /** Sin devoluciones.crear, necesita la autorización de alguien que lo tenga. */
  @SoloSesion()
  @DeSucursal('ventas')
  @Post('ventas/:id/devoluciones')
  @Cuerpo(DevolucionSchema)
  devolver(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.devoluciones.registrar(s, parsearId(id), DevolucionSchema.parse(cuerpo));
  }

  /** El cliente trae envases y recibe su garantía en efectivo. Sin devoluciones.crear, necesita autorización. */
  @SoloSesion()
  @Post('envases/devoluciones')
  @Cuerpo(DevolverEnvasesSchema)
  devolverEnvases(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.envases.devolver(s, DevolverEnvasesSchema.parse(cuerpo));
  }

  @Requiere('reportes.ver')
  @Get('envases/pendientes')
  envasesPendientes(@SesionActual() s: Sesion) {
    return this.envases.pendientes(s);
  }

  @Requiere('ventas.crear')
  @DeSucursal('cajas')
  @Get('cajas/:id/turno')
  actual(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.turnos.actual(s, parsearId(id));
  }

  @Requiere('caja.abrir')
  @DeSucursal('cajas')
  @Post('cajas/:id/turnos')
  @Cuerpo(AbrirTurnoSchema)
  abrir(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.turnos.abrir(s, parsearId(id), AbrirTurnoSchema.parse(cuerpo));
  }

  /** Ingresos de efectivo con caja.abrir; los retiros exigen además caja.retirar, propio o prestado con una autorización. */
  @Requiere('caja.abrir')
  @DeSucursal('turnos_caja')
  @Post('turnos/:id/movimientos')
  @Cuerpo(MovimientoCajaSchema)
  movimiento(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.turnos.movimiento(s, parsearId(id), MovimientoCajaSchema.parse(cuerpo));
  }

  @Requiere('caja.cerrar')
  @HttpCode(200)
  @DeSucursal('turnos_caja')
  @Post('turnos/:id/cerrar')
  @Cuerpo(CerrarTurnoSchema)
  cerrar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.turnos.cerrar(s, parsearId(id), CerrarTurnoSchema.parse(cuerpo));
  }

  @Requiere('reportes.ver')
  @DeSucursal('turnos_caja')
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

  /**
   * Sube una venta que la caja ya cobró e imprimió mientras no había conexión. Se registra con lo cobrado y su hora real;
   * lo que no calza (precio, permisos, turno cerrado) no la rechaza: queda por revisar. Repetirla no la duplica.
   */
  @Requiere('ventas.crear')
  @HttpCode(200)
  @Post('ventas/sin-conexion')
  @Cuerpo(VentaSinConexionSchema)
  subir(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.sinConexion.registrar(s, VentaSinConexionSchema.parse(cuerpo));
  }

  @Requiere('reportes.ver')
  @Get('ventas/sin-conexion')
  @Consulta(ListarSinConexionSchema)
  listarSinConexion(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.sinConexion.listar(s, ListarSinConexionSchema.parse(consulta));
  }

  @Requiere('ventas.anular')
  @HttpCode(200)
  @DeSucursal('ventas')
  @Post('ventas/:id/revisada')
  revisada(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.sinConexion.revisar(s, parsearId(id));
  }

  @Requiere('ventas.crear')
  @DeSucursal('ventas')
  @Get('ventas/:id')
  venta(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.ventas.obtener(s, parsearId(id));
  }
}
