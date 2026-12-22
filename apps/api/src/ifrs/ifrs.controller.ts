import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { ActualizarHechoSchema, AnioSchema, HechoSchema, HechosPosterioresService, RevisionHechosSchema } from './hechos-posteriores.service';
import { ActualizarInversionSchema, InversionesService, InversionSchema, ValorizacionSchema } from './inversiones.service';
import { DeterioroSchema, RevaluacionSchema, RevisionesService, VidaUtilSchema } from './revisiones.service';
import { XbrlSchema, XbrlService } from './xbrl.service';

/** Hito C9.3: deterioro, reversión, revaluación y vida útil de los activos fijos (rutas bajo /activos). */
@ApiTags('IFRS: revisiones de activos fijos')
@Controller('activos')
export class RevisionesActivosController {
  constructor(private readonly revisiones: RevisionesService) {}

  @Requiere('contabilidad.ver')
  @Get(':id/revisiones')
  listar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.revisiones.listar(s, parsearId(id));
  }

  @Requiere('activos.gestionar')
  @HttpCode(200)
  @Post(':id/deterioro')
  @Cuerpo(DeterioroSchema)
  deterioro(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.revisiones.deterioro(s, parsearId(id), DeterioroSchema.parse(cuerpo));
  }

  @Requiere('activos.gestionar')
  @HttpCode(200)
  @Post(':id/revaluacion')
  @Cuerpo(RevaluacionSchema)
  revaluacion(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.revisiones.revaluacion(s, parsearId(id), RevaluacionSchema.parse(cuerpo));
  }

  @Requiere('activos.gestionar')
  @HttpCode(200)
  @Post(':id/vida-util')
  @Cuerpo(VidaUtilSchema)
  vidaUtil(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.revisiones.vidaUtil(s, parsearId(id), VidaUtilSchema.parse(cuerpo));
  }

  @Requiere('activos.gestionar')
  @HttpCode(200)
  @Post('revisiones/:revisionId/anular')
  anular(@SesionActual() s: Sesion, @Param('revisionId') revisionId: string) {
    return this.revisiones.anular(s, parsearId(revisionId));
  }
}

@ApiTags('IFRS: inversiones a valor razonable')
@Controller('inversiones')
export class InversionesController {
  constructor(private readonly inversiones: InversionesService) {}

  @Requiere('contabilidad.ver')
  @Get()
  listar(@SesionActual() s: Sesion) {
    return this.inversiones.listar(s);
  }

  @Requiere('contabilidad.ajustes')
  @Post()
  @Cuerpo(InversionSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.inversiones.crear(s, InversionSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.ajustes')
  @HttpCode(200)
  @Post('valorizaciones/:id/anular')
  anularValorizacion(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.inversiones.anularValorizacion(s, parsearId(id));
  }

  @Requiere('contabilidad.ver')
  @Get(':id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.inversiones.obtener(s, parsearId(id));
  }

  @Requiere('contabilidad.ajustes')
  @Put(':id')
  @Cuerpo(ActualizarInversionSchema)
  actualizar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.inversiones.actualizar(s, parsearId(id), ActualizarInversionSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.ajustes')
  @Post(':id/valorizaciones')
  @Cuerpo(ValorizacionSchema)
  valorizar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.inversiones.valorizar(s, parsearId(id), ValorizacionSchema.parse(cuerpo));
  }
}

@ApiTags('IFRS: hechos posteriores')
@Controller('hechos-posteriores')
export class HechosPosterioresController {
  constructor(private readonly hechos: HechosPosterioresService) {}

  @Requiere('contabilidad.cerrar')
  @Put('hechos/:id')
  @Cuerpo(ActualizarHechoSchema)
  actualizarHecho(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.hechos.actualizarHecho(s, parsearId(id), ActualizarHechoSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.cerrar')
  @Delete('hechos/:id')
  eliminarHecho(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.hechos.eliminarHecho(s, parsearId(id));
  }

  @Requiere('contabilidad.ver')
  @Get(':anio')
  obtener(@SesionActual() s: Sesion, @Param('anio') anio: string) {
    return this.hechos.obtener(s, AnioSchema.parse(anio));
  }

  @Requiere('contabilidad.cerrar')
  @Put(':anio/revision')
  @Cuerpo(RevisionHechosSchema)
  guardarRevision(@SesionActual() s: Sesion, @Param('anio') anio: string, @Body() cuerpo: unknown) {
    return this.hechos.guardarRevision(s, AnioSchema.parse(anio), RevisionHechosSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.cerrar')
  @Post(':anio/hechos')
  @Cuerpo(HechoSchema)
  crearHecho(@SesionActual() s: Sesion, @Param('anio') anio: string, @Body() cuerpo: unknown) {
    return this.hechos.crearHecho(s, AnioSchema.parse(anio), HechoSchema.parse(cuerpo));
  }
}

@ApiTags('IFRS: exportación XBRL')
@Controller('ifrs/xbrl')
export class XbrlController {
  constructor(private readonly xbrl: XbrlService) {}

  @Requiere('contabilidad.ver')
  @Get('conceptos')
  conceptos() {
    return this.xbrl.conceptos();
  }

  @Requiere('contabilidad.ver')
  @Get()
  @Consulta(XbrlSchema)
  async documento(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    const a = await this.xbrl.documento(s, XbrlSchema.parse(consulta));
    return new StreamableFile(Buffer.from(a.contenido, 'utf8'), { type: 'application/xml; charset=utf-8', disposition: `attachment; filename="${a.nombre}"` });
  }
}
