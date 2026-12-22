import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { ConsolidacionService, EliminacionSchema, EstadosConsolidadosSchema, GrupoSchema, IntercompaniaSchema, MiembrosSchema } from './consolidacion.service';

/**
 * Consolidación de grupos de empresas (hito C9.2): se gestiona y se consulta desde la empresa matriz (la activa de la
 * sesión). Consultar exige además membresía activa y `consolidacion.ver` en cada empresa del grupo.
 */
@ApiTags('Consolidación')
@Controller('consolidacion')
export class ConsolidacionController {
  constructor(private readonly consolidacion: ConsolidacionService) {}

  /** Las empresas de la persona con `consolidacion.ver`, salvo la activa: las que puede agregar a un grupo. */
  @Requiere('consolidacion.ver')
  @Get('empresas-disponibles')
  empresasDisponibles(@SesionActual() s: Sesion) {
    return this.consolidacion.empresasDisponibles(s);
  }

  @Requiere('consolidacion.ver')
  @Get('grupos')
  listar(@SesionActual() s: Sesion) {
    return this.consolidacion.listar(s);
  }

  @Requiere('consolidacion.gestionar')
  @Post('grupos')
  @Cuerpo(GrupoSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.consolidacion.crear(s, GrupoSchema.parse(cuerpo));
  }

  @Requiere('consolidacion.ver')
  @Get('grupos/:id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.consolidacion.obtener(s, parsearId(id));
  }

  @Requiere('consolidacion.gestionar')
  @Put('grupos/:id')
  @Cuerpo(GrupoSchema)
  actualizar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.consolidacion.actualizar(s, parsearId(id), GrupoSchema.parse(cuerpo));
  }

  /** Reemplaza la lista completa de empresas del grupo. */
  @Requiere('consolidacion.gestionar')
  @Put('grupos/:id/miembros')
  @Cuerpo(MiembrosSchema)
  guardarMiembros(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.consolidacion.guardarMiembros(s, parsearId(id), MiembrosSchema.parse(cuerpo));
  }

  @Requiere('consolidacion.gestionar')
  @HttpCode(204)
  @Delete('grupos/:id')
  async eliminar(@SesionActual() s: Sesion, @Param('id') id: string) {
    await this.consolidacion.eliminar(s, parsearId(id));
  }

  @Requiere('consolidacion.ver')
  @Get('grupos/:id/estados.csv')
  @Consulta(EstadosConsolidadosSchema)
  async estadosCsv(@SesionActual() s: Sesion, @Param('id') id: string, @Query() consulta: unknown) {
    const a = await this.consolidacion.estadosCsv(s, parsearId(id), EstadosConsolidadosSchema.parse(consulta));
    return new StreamableFile(Buffer.from(a.contenido, 'utf8'), { type: 'text/csv; charset=utf-8', disposition: `attachment; filename="${a.nombre}"` });
  }

  /** Situación financiera y resultados por función consolidados, con columnas por empresa, eliminaciones y total. */
  @Requiere('consolidacion.ver')
  @Get('grupos/:id/estados')
  @Consulta(EstadosConsolidadosSchema)
  estados(@SesionActual() s: Sesion, @Param('id') id: string, @Query() consulta: unknown) {
    return this.consolidacion.estados(s, parsearId(id), EstadosConsolidadosSchema.parse(consulta));
  }

  /** Saldos y transacciones entre las empresas consolidadas, con lo eliminado y sus diferencias. */
  @Requiere('consolidacion.ver')
  @Get('grupos/:id/intercompania')
  @Consulta(IntercompaniaSchema)
  intercompania(@SesionActual() s: Sesion, @Param('id') id: string, @Query() consulta: unknown) {
    return this.consolidacion.intercompania(s, parsearId(id), IntercompaniaSchema.parse(consulta));
  }

  @Requiere('consolidacion.gestionar')
  @Post('grupos/:id/eliminaciones')
  @Cuerpo(EliminacionSchema)
  agregarEliminacion(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.consolidacion.agregarEliminacion(s, parsearId(id), EliminacionSchema.parse(cuerpo));
  }

  @Requiere('consolidacion.gestionar')
  @HttpCode(204)
  @Delete('grupos/:id/eliminaciones/:eliminacionId')
  async quitarEliminacion(@SesionActual() s: Sesion, @Param('id') id: string, @Param('eliminacionId') eliminacionId: string) {
    await this.consolidacion.quitarEliminacion(s, parsearId(id), parsearId(eliminacionId));
  }
}
