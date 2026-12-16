import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { EvaluarOrdenSchema, OrdenesService } from '../compras/ordenes.service';
import {
  ActualizarPresupuestoSchema, ControlSchema, CrearPresupuestoSchema, DisponibleSchema, GuardarLineasSchema, ImportarPresupuestoSchema, ListarPresupuestosSchema,
  PresupuestosService,
} from './presupuestos.service';

/** Presupuestos con versiones, real contra presupuesto y disponible para las órdenes de compra (hito C8.1). */
@ApiTags('Presupuestos')
@Controller('presupuestos')
export class PresupuestosController {
  constructor(
    private readonly presupuestos: PresupuestosService,
    private readonly ordenes: OrdenesService,
  ) {}

  @Requiere('presupuestos.ver')
  @Get()
  @Consulta(ListarPresupuestosSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.presupuestos.listar(s, ListarPresupuestosSchema.parse(consulta));
  }

  @Requiere('presupuestos.editar')
  @Post()
  @Cuerpo(CrearPresupuestoSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.presupuestos.crear(s, CrearPresupuestoSchema.parse(cuerpo));
  }

  /* Las rutas fijas van antes de /:id. */

  @Requiere('presupuestos.ver')
  @Get('control')
  @Consulta(ControlSchema)
  control(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.presupuestos.control(s, ControlSchema.parse(consulta));
  }

  @Requiere('presupuestos.ver')
  @Get('disponible')
  @Consulta(DisponibleSchema)
  disponible(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.presupuestos.disponible(s, DisponibleSchema.parse(consulta));
  }

  /** Simula el control del presupuesto de una orden antes de crearla: lo usa quien crea órdenes de compra. */
  @Requiere('compras.editar')
  @HttpCode(200)
  @Post('evaluar-orden')
  @Cuerpo(EvaluarOrdenSchema)
  evaluarOrden(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.ordenes.evaluar(s, EvaluarOrdenSchema.parse(cuerpo));
  }

  @Requiere('presupuestos.ver')
  @Get(':id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.presupuestos.obtener(s, parsearId(id));
  }

  @Requiere('presupuestos.editar')
  @Patch(':id')
  @Cuerpo(ActualizarPresupuestoSchema)
  actualizar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.presupuestos.actualizar(s, parsearId(id), ActualizarPresupuestoSchema.parse(cuerpo));
  }

  @Requiere('presupuestos.editar')
  @Put(':id/lineas')
  @Cuerpo(GuardarLineasSchema)
  guardarLineas(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.presupuestos.guardarLineas(s, parsearId(id), GuardarLineasSchema.parse(cuerpo));
  }

  @Requiere('presupuestos.editar')
  @HttpCode(200)
  @Post(':id/importar')
  @Cuerpo(ImportarPresupuestoSchema)
  importar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.presupuestos.importar(s, parsearId(id), ImportarPresupuestoSchema.parse(cuerpo));
  }

  @Requiere('presupuestos.editar')
  @HttpCode(200)
  @Post(':id/aprobar')
  aprobar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.presupuestos.aprobar(s, parsearId(id));
  }

  @Requiere('presupuestos.editar')
  @HttpCode(204)
  @Delete(':id')
  async eliminar(@SesionActual() s: Sesion, @Param('id') id: string) {
    await this.presupuestos.eliminar(s, parsearId(id));
  }
}
