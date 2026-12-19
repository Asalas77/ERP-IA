import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Cuerpo } from '../comun/documentacion';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import {
  AjusteRentaSchema, AnioSchema, ParametrosRentaSchema, ReabrirRentaSchema, RentaService, SaldosRegistrosSchema, SociosSchema, TratamientoSchema,
} from './renta.service';

/** Renta anual: determinación de la RLI, corrección monetaria, registros del régimen, socios y tratamientos (hito C9.1). */
@ApiTags('Renta anual')
@Controller('renta')
export class RentaController {
  constructor(private readonly renta: RentaService) {}

  /* Las rutas fijas van antes de /:anio. */

  @Requiere('impuestos.ver')
  @Get('socios')
  socios(@SesionActual() s: Sesion) {
    return this.renta.listarSocios(s);
  }

  @Requiere('impuestos.gestionar')
  @Put('socios')
  @Cuerpo(SociosSchema)
  guardarSocios(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.renta.guardarSocios(s, SociosSchema.parse(cuerpo));
  }

  @Requiere('impuestos.ver')
  @Get('tratamientos')
  tratamientos(@SesionActual() s: Sesion) {
    return this.renta.listarTratamientos(s);
  }

  @Requiere('impuestos.gestionar')
  @Put('tratamientos/:cuentaId')
  @Cuerpo(TratamientoSchema)
  guardarTratamiento(@SesionActual() s: Sesion, @Param('cuentaId') cuentaId: string, @Body() cuerpo: unknown) {
    return this.renta.guardarTratamiento(s, parsearId(cuentaId), TratamientoSchema.parse(cuerpo));
  }

  @Requiere('impuestos.ver')
  @Get(':anio')
  obtener(@SesionActual() s: Sesion, @Param('anio') anio: string) {
    return this.renta.obtener(s, AnioSchema.parse(anio));
  }

  @Requiere('impuestos.gestionar')
  @HttpCode(200)
  @Post(':anio/calcular')
  calcular(@SesionActual() s: Sesion, @Param('anio') anio: string) {
    return this.renta.calcular(s, AnioSchema.parse(anio));
  }

  @Requiere('impuestos.gestionar')
  @Put(':anio/parametros')
  @Cuerpo(ParametrosRentaSchema)
  parametros(@SesionActual() s: Sesion, @Param('anio') anio: string, @Body() cuerpo: unknown) {
    return this.renta.parametros(s, AnioSchema.parse(anio), ParametrosRentaSchema.parse(cuerpo));
  }

  @Requiere('impuestos.gestionar')
  @Put(':anio/saldos-registros')
  @Cuerpo(SaldosRegistrosSchema)
  saldosRegistros(@SesionActual() s: Sesion, @Param('anio') anio: string, @Body() cuerpo: unknown) {
    return this.renta.saldosRegistros(s, AnioSchema.parse(anio), SaldosRegistrosSchema.parse(cuerpo));
  }

  @Requiere('impuestos.gestionar')
  @HttpCode(200)
  @Post(':anio/ajustes')
  @Cuerpo(AjusteRentaSchema)
  agregarAjuste(@SesionActual() s: Sesion, @Param('anio') anio: string, @Body() cuerpo: unknown) {
    return this.renta.agregarAjuste(s, AnioSchema.parse(anio), AjusteRentaSchema.parse(cuerpo));
  }

  @Requiere('impuestos.gestionar')
  @Delete(':anio/ajustes/:id')
  quitarAjuste(@SesionActual() s: Sesion, @Param('anio') anio: string, @Param('id') id: string) {
    return this.renta.quitarAjuste(s, AnioSchema.parse(anio), z.string().uuid().parse(id));
  }

  @Requiere('impuestos.gestionar')
  @HttpCode(200)
  @Post(':anio/aprobar')
  aprobar(@SesionActual() s: Sesion, @Param('anio') anio: string) {
    return this.renta.aprobar(s, AnioSchema.parse(anio));
  }

  @Requiere('contabilidad.cerrar')
  @HttpCode(200)
  @Post(':anio/contabilizar')
  contabilizar(@SesionActual() s: Sesion, @Param('anio') anio: string) {
    return this.renta.contabilizar(s, AnioSchema.parse(anio));
  }

  @Requiere('contabilidad.cerrar')
  @HttpCode(200)
  @Post(':anio/reabrir')
  @Cuerpo(ReabrirRentaSchema)
  reabrir(@SesionActual() s: Sesion, @Param('anio') anio: string, @Body() cuerpo: unknown) {
    return this.renta.reabrir(s, AnioSchema.parse(anio), ReabrirRentaSchema.parse(cuerpo));
  }
}
