import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Cuerpo } from '../comun/documentacion';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { ArrendamientoSchema, ArrendamientosService, EditarArrendamientoSchema, TerminarArrendamientoSchema } from './arrendamientos.service';

/**
 * Arrendamientos con derecho de uso (hito C9.3, NIIF 16). Los asientos los registra el ajuste IFRS mensual
 * 'arrendamientos' (Contabilidad › Ajustes IFRS), solo en el libro IFRS.
 */
@ApiTags('Arrendamientos')
@Controller('arrendamientos')
export class ArrendamientosController {
  constructor(private readonly arrendamientos: ArrendamientosService) {}

  @Requiere('contabilidad.ver')
  @Get()
  listar(@SesionActual() s: Sesion) {
    return this.arrendamientos.listar(s);
  }

  /** Tabla de amortización del contrato del cuerpo, sin guardarlo. */
  @Requiere('contabilidad.ajustes')
  @Post('simular')
  @HttpCode(200)
  @Cuerpo(ArrendamientoSchema)
  simular(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.arrendamientos.simular(s, ArrendamientoSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.ajustes')
  @Post()
  @Cuerpo(ArrendamientoSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.arrendamientos.crear(s, ArrendamientoSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.ver')
  @Get(':id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.arrendamientos.obtener(s, parsearId(id));
  }

  @Requiere('contabilidad.ajustes')
  @Put(':id')
  @Cuerpo(EditarArrendamientoSchema)
  editar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.arrendamientos.editar(s, parsearId(id), EditarArrendamientoSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.ajustes')
  @Post(':id/terminar')
  @HttpCode(200)
  @Cuerpo(TerminarArrendamientoSchema)
  terminar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.arrendamientos.terminar(s, parsearId(id), TerminarArrendamientoSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.ajustes')
  @HttpCode(204)
  @Delete(':id')
  async eliminar(@SesionActual() s: Sesion, @Param('id') id: string) {
    await this.arrendamientos.eliminar(s, parsearId(id));
  }
}
