import { Body, Controller, Get, HttpCode, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import {
  ActualizarTiposCambioSchema, GuardarTiposCambioSchema, ImportarTiposCambioSchema, IndicadoresSchema, ListarTiposCambioSchema, MonedasService, VigenteSchema,
} from './monedas.service';

/** Monedas y tipos de cambio (hito C7.1). Leer pide sesión; escribir, configurar la contabilidad. */
@ApiTags('Monedas')
@Controller()
export class MonedasController {
  constructor(private readonly monedas: MonedasService) {}

  @SoloSesion()
  @Get('monedas')
  catalogo(@SesionActual() s: Sesion) {
    return this.monedas.catalogo(s);
  }

  /** Conexión con el portal de indicadores: cuál, a qué hora y si descarga sola cada día. */
  @Requiere('contabilidad.configurar')
  @Put('monedas/indicadores')
  @Cuerpo(IndicadoresSchema)
  configurarIndicadores(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.monedas.configurarIndicadores(s, IndicadoresSchema.parse(cuerpo));
  }

  @SoloSesion()
  @Get('tipos-cambio')
  @Consulta(ListarTiposCambioSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.monedas.listar(s, ListarTiposCambioSchema.parse(consulta));
  }

  @SoloSesion()
  @Get('tipos-cambio/vigente')
  @Consulta(VigenteSchema)
  vigente(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.monedas.vigente(s, VigenteSchema.parse(consulta));
  }

  @Requiere('contabilidad.configurar')
  @Put('tipos-cambio')
  @Cuerpo(GuardarTiposCambioSchema)
  guardar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.monedas.guardar(s, GuardarTiposCambioSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.configurar')
  @HttpCode(200)
  @Post('tipos-cambio/importar')
  @Cuerpo(ImportarTiposCambioSchema)
  importar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.monedas.importar(s, ImportarTiposCambioSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.configurar')
  @HttpCode(200)
  @Post('tipos-cambio/actualizar')
  @Cuerpo(ActualizarTiposCambioSchema)
  actualizar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.monedas.actualizar(s, ActualizarTiposCambioSchema.parse(cuerpo ?? {}));
  }
}
