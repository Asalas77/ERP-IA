import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import {
  AnularServicioSchema, CobrarServicioSchema, EditarOrdenServicioSchema, EntregarServicioSchema, EstadoServicioSchema, LineasServicioSchema, ListarServicioSchema, OrdenServicioSchema,
  ServicioTecnicoService,
} from './ordenes.service';

@ApiTags('Servicio técnico')
@Requiere('servicio.gestionar')
@Controller('servicio')
export class ServicioController {
  constructor(private readonly servicio: ServicioTecnicoService) {}

  @Get('ordenes')
  @Consulta(ListarServicioSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.servicio.listar(s, ListarServicioSchema.parse(consulta));
  }

  @Post('ordenes')
  @Cuerpo(OrdenServicioSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.servicio.crear(s, OrdenServicioSchema.parse(cuerpo));
  }

  /** Personas a las que se les puede asignar una orden. */
  @Get('tecnicos')
  tecnicos(@SesionActual() s: Sesion) {
    return this.servicio.tecnicos(s);
  }

  @Get('ordenes/:id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.servicio.obtener(s, parsearId(id));
  }

  @Patch('ordenes/:id')
  @Cuerpo(EditarOrdenServicioSchema)
  editar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.servicio.editar(s, parsearId(id), EditarOrdenServicioSchema.parse(cuerpo));
  }

  /** Reemplaza los repuestos y la mano de obra. */
  @Put('ordenes/:id/lineas')
  @Cuerpo(LineasServicioSchema)
  guardarLineas(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.servicio.guardarLineas(s, parsearId(id), LineasServicioSchema.parse(cuerpo));
  }

  @Post('ordenes/:id/estado')
  @HttpCode(200)
  @Cuerpo(EstadoServicioSchema)
  cambiarEstado(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.servicio.cambiarEstado(s, parsearId(id), EstadoServicioSchema.parse(cuerpo));
  }

  /** Deja lo que paga el cliente como una cotización que se vende en la caja. */
  @Post('ordenes/:id/cobro')
  @HttpCode(200)
  @Cuerpo(CobrarServicioSchema)
  enviarACaja(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.servicio.enviarACaja(s, parsearId(id), CobrarServicioSchema.parse(cuerpo));
  }

  @Post('ordenes/:id/cobro/retirar')
  @HttpCode(200)
  retirarDeCaja(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.servicio.retirarDeCaja(s, parsearId(id));
  }

  /** Exige que lo del cliente esté cobrado, y saca del stock los repuestos en garantía. */
  @Post('ordenes/:id/entregar')
  @HttpCode(200)
  @Cuerpo(EntregarServicioSchema)
  entregar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.servicio.entregar(s, parsearId(id), EntregarServicioSchema.parse(cuerpo));
  }

  @Post('ordenes/:id/anular')
  @HttpCode(200)
  @Cuerpo(AnularServicioSchema)
  anular(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.servicio.anular(s, parsearId(id), AnularServicioSchema.parse(cuerpo));
  }
}
