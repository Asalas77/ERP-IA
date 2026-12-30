import { Body, Controller, Get, HttpCode, Param, Post, type Provider, Put, Query, type Type } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Requiere, type Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { AnularEntregaSchema, ConfiguracionPropinasSchema, EntregarSchema, PropinasService, ReporteSchema } from './propinas.service';
import { DeSucursal } from '../permisos/sucursales';

@ApiTags('Propinas')
@Controller('propinas')
export class PropinasController {
  constructor(private readonly propinas: PropinasService) {}

  @Requiere('propinas.entregar')
  @Get()
  @Consulta(ReporteSchema)
  reporte(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.propinas.reporte(s, ReporteSchema.parse(consulta).sucursalId);
  }

  /** Las propinas de quien pregunta. */
  @SoloSesion()
  @Get('mias')
  mias(@SesionActual() s: Sesion) {
    return this.propinas.mias(s);
  }

  @Requiere('configuracion.editar')
  @Put('configuracion')
  @Cuerpo(ConfiguracionPropinasSchema)
  configurar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.propinas.configurar(s, ConfiguracionPropinasSchema.parse(cuerpo).reparto);
  }

  @Requiere('propinas.entregar')
  @HttpCode(200)
  @Post('entregas')
  @Cuerpo(EntregarSchema)
  entregar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.propinas.entregar(s, EntregarSchema.parse(cuerpo));
  }

  @Requiere('propinas.entregar')
  @HttpCode(200)
  @DeSucursal('propinas_entregas')
  @Post('entregas/:id/anular')
  @Cuerpo(AnularEntregaSchema)
  anular(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.propinas.anular(s, parsearId(id), AnularEntregaSchema.parse(cuerpo).motivo);
  }
}

/** Reparto de propinas entre el personal. */
export const controladores: Type[] = [PropinasController];
export const proveedores: Provider[] = [PropinasService];
