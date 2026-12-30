import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { ActivarAlertaSchema, AlertasService, CrearAlertaSchema, EditarAlertaSchema } from './alertas.service';
import { DefinicionSchema } from './definicion';
import { ListarNotificacionesSchema, NotificacionesService } from './notificaciones.service';
import {
  AjusteSchema, CrearReporteSchema, EditarReporteSchema, EliminarReporteSchema, ExportarSchema, OpcionesSchema, ReportesMedidaService,
} from './reportes-medida.service';
import { SoloLee } from '../permisos/sucursales';

const archivoCsv = (a: { contenido: string; nombre: string }) =>
  new StreamableFile(Buffer.from(a.contenido, 'utf8'), { type: 'text/csv; charset=utf-8', disposition: `attachment; filename="${a.nombre}"` });

/**
 * Reportes a medida (hito M4). Diseñar exige `reportes.disenar`; abrir uno compartido, solo los permisos de sus datos, que el
 * motor revisa en cada ejecución.
 */
@ApiTags('Reportes a medida')
@Controller('reportes/medida')
export class ReportesMedidaController {
  constructor(private readonly reportes: ReportesMedidaService) {}

  @SoloSesion()
  @Get()
  listar(@SesionActual() s: Sesion) {
    return this.reportes.listar(s);
  }

  /** Lo que la persona puede medir, agrupar y filtrar según sus permisos. */
  @SoloSesion()
  @Get('catalogo')
  catalogo(@SesionActual() s: Sesion) {
    return this.reportes.catalogo(s);
  }

  /** Productos, clientes, cuentas… para elegir en un filtro. */
  @Requiere('reportes.disenar')
  @Get('opciones')
  @Consulta(OpcionesSchema)
  opciones(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.reportes.opciones(s, OpcionesSchema.parse(consulta));
  }

  /** Ejecuta una definición sin guardarla. */
  @Requiere('reportes.disenar')
  @HttpCode(200)
  @SoloLee()
  @Post('ejecutar')
  @Cuerpo(DefinicionSchema)
  ejecutar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.reportes.ejecutar(s, DefinicionSchema.parse(cuerpo));
  }

  @Requiere('reportes.disenar')
  @HttpCode(200)
  @SoloLee()
  @Post('exportar')
  @Cuerpo(ExportarSchema)
  async exportar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    const d = ExportarSchema.parse(cuerpo);
    return archivoCsv(await this.reportes.exportar(s, d.nombre || 'reporte', d.definicion));
  }

  @Requiere('reportes.disenar')
  @Post()
  @Cuerpo(CrearReporteSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.reportes.crear(s, CrearReporteSchema.parse(cuerpo));
  }

  @SoloSesion()
  @Get(':id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.reportes.obtener(s, parsearId(id));
  }

  /** Ejecuta uno guardado; quien lo abre puede cambiar el período, el orden y la comparación. */
  @SoloSesion()
  @HttpCode(200)
  @SoloLee()
  @Post(':id/ejecutar')
  @Cuerpo(AjusteSchema)
  ejecutarGuardado(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.reportes.ejecutarGuardado(s, parsearId(id), AjusteSchema.parse(cuerpo));
  }

  @SoloSesion()
  @HttpCode(200)
  @SoloLee()
  @Post(':id/exportar')
  @Cuerpo(AjusteSchema)
  async exportarGuardado(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return archivoCsv(await this.reportes.exportarGuardado(s, parsearId(id), AjusteSchema.parse(cuerpo)));
  }

  @Requiere('reportes.disenar')
  @Put(':id')
  @Cuerpo(EditarReporteSchema)
  editar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.reportes.editar(s, parsearId(id), EditarReporteSchema.parse(cuerpo));
  }

  /** Si tiene alertas responde 409 con `codigo: 'tiene_alertas'`; con `confirmar=true` las elimina también. */
  @Requiere('reportes.disenar')
  @HttpCode(204)
  @Delete(':id')
  @Consulta(EliminarReporteSchema)
  eliminar(@SesionActual() s: Sesion, @Param('id') id: string, @Query() consulta: unknown) {
    return this.reportes.eliminar(s, parsearId(id), EliminarReporteSchema.parse(consulta).confirmar);
  }
}

/** Alertas propias: cada persona ve y maneja solo las suyas. */
@ApiTags('Alertas propias')
@Controller('alertas')
export class AlertasController {
  constructor(private readonly alertas: AlertasService) {}

  @Requiere('reportes.disenar')
  @Get()
  listar(@SesionActual() s: Sesion) {
    return this.alertas.listar(s);
  }

  @Requiere('reportes.disenar')
  @Post()
  @Cuerpo(CrearAlertaSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.alertas.crear(s, CrearAlertaSchema.parse(cuerpo));
  }

  @Requiere('reportes.disenar')
  @Put(':id')
  @Cuerpo(EditarAlertaSchema)
  editar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.alertas.editar(s, parsearId(id), EditarAlertaSchema.parse(cuerpo));
  }

  /** Pausa o reactiva. */
  @Requiere('reportes.disenar')
  @HttpCode(200)
  @Post(':id/activar')
  @Cuerpo(ActivarAlertaSchema)
  activar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.alertas.activar(s, parsearId(id), ActivarAlertaSchema.parse(cuerpo).activa);
  }

  /** Muestra el resultado de ahora sin avisar. */
  @Requiere('reportes.disenar')
  @HttpCode(200)
  @SoloLee()
  @Post(':id/probar')
  probar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.alertas.probar(s, parsearId(id));
  }

  @Requiere('reportes.disenar')
  @HttpCode(204)
  @Delete(':id')
  eliminar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.alertas.eliminar(s, parsearId(id));
  }
}

/** Avisos de la campana: siempre solo los propios. */
@ApiTags('Notificaciones')
@Controller('notificaciones')
export class NotificacionesController {
  constructor(private readonly notificaciones: NotificacionesService) {}

  @SoloSesion()
  @Get()
  @Consulta(ListarNotificacionesSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.notificaciones.listar(s, ListarNotificacionesSchema.parse(consulta));
  }

  @SoloSesion()
  @Get('sin-leer')
  sinLeer(@SesionActual() s: Sesion) {
    return this.notificaciones.sinLeer(s);
  }

  @SoloSesion()
  @HttpCode(200)
  @Post('leer-todas')
  leerTodas(@SesionActual() s: Sesion) {
    return this.notificaciones.leerTodas(s);
  }

  @SoloSesion()
  @HttpCode(200)
  @Post(':id/leer')
  leer(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.notificaciones.leer(s, parsearId(id));
  }
}
