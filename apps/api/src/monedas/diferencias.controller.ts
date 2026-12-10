import { Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { DiferenciasCambioService } from './diferencias.service';

/** Ajuste mensual de las diferencias de cambio no realizadas (hito C7.1). */
@ApiTags('Monedas')
@Controller('contabilidad')
export class DiferenciasCambioController {
  constructor(private readonly diferencias: DiferenciasCambioService) {}

  @Requiere('contabilidad.ver')
  @Get('diferencias-cambio/:periodo')
  obtener(@SesionActual() s: Sesion, @Param('periodo') periodo: string) {
    return this.diferencias.obtener(s, periodo);
  }

  @Requiere('contabilidad.ajustes')
  @HttpCode(200)
  @Post('diferencias-cambio/:periodo/registrar')
  registrar(@SesionActual() s: Sesion, @Param('periodo') periodo: string) {
    return this.diferencias.registrar(s, periodo);
  }
}
