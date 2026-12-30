import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { DeSucursal } from '../permisos/sucursales';
import {
  AnularPreparacionSchema, BultoSchema, DespacharPreparacionSchema, ListarPreparacionesSchema, PorPrepararSchema, PreparacionesService, PreparacionSchema, PrepararLineaSchema,
} from './preparaciones.service';

const Numero = z.coerce.number().int().min(1).max(100_000);

@ApiTags('Venta a empresas')
@Controller('preparaciones')
export class PreparacionesController {
  constructor(private readonly preparaciones: PreparacionesService) {}

  @Requiere('pedidos.preparar')
  @Get()
  @Consulta(ListarPreparacionesSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.preparaciones.listar(s, ListarPreparacionesSchema.parse(consulta));
  }

  @Requiere('pedidos.preparar')
  @Get('por-preparar')
  @Consulta(PorPrepararSchema)
  porPreparar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.preparaciones.porPreparar(s, PorPrepararSchema.parse(consulta).sucursalId);
  }

  @Requiere('pedidos.preparar')
  @Post()
  @Cuerpo(PreparacionSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.preparaciones.crear(s, PreparacionSchema.parse(cuerpo));
  }

  @Requiere('pedidos.preparar')
  @DeSucursal('preparaciones')
  @Get(':id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.preparaciones.obtener(s, parsearId(id));
  }

  @Requiere('pedidos.preparar')
  @DeSucursal('preparaciones')
  @Put(':id/lineas/:linea')
  @Cuerpo(PrepararLineaSchema)
  linea(@SesionActual() s: Sesion, @Param('id') id: string, @Param('linea') linea: string, @Body() cuerpo: unknown) {
    return this.preparaciones.linea(s, parsearId(id), Numero.parse(linea), PrepararLineaSchema.parse(cuerpo));
  }

  @Requiere('pedidos.preparar')
  @DeSucursal('preparaciones')
  @Put(':id/bultos/:numero')
  @Cuerpo(BultoSchema)
  bulto(@SesionActual() s: Sesion, @Param('id') id: string, @Param('numero') numero: string, @Body() cuerpo: unknown) {
    return this.preparaciones.bulto(s, parsearId(id), Numero.parse(numero), BultoSchema.parse(cuerpo));
  }

  @Requiere('pedidos.preparar')
  @HttpCode(200)
  @DeSucursal('preparaciones')
  @Post(':id/tomar')
  tomar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.preparaciones.tomar(s, parsearId(id));
  }

  @Requiere('pedidos.preparar')
  @HttpCode(200)
  @DeSucursal('preparaciones')
  @Post(':id/lista')
  lista(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.preparaciones.lista(s, parsearId(id));
  }

  @Requiere('pedidos.preparar', 'despachos.emitir')
  @HttpCode(200)
  @DeSucursal('preparaciones')
  @Post(':id/despachar')
  @Cuerpo(DespacharPreparacionSchema)
  despachar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.preparaciones.despachar(s, parsearId(id), DespacharPreparacionSchema.parse(cuerpo ?? {}));
  }

  @Requiere('pedidos.preparar')
  @HttpCode(200)
  @DeSucursal('preparaciones')
  @Post(':id/anular')
  @Cuerpo(AnularPreparacionSchema)
  anular(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.preparaciones.anular(s, parsearId(id), AnularPreparacionSchema.parse(cuerpo).motivo);
  }
}
