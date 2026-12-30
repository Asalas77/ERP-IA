import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { ConVersion, VersionLeida } from '../comun/version';
import { ComprasSugeridasSchema, ComprasSugeridasService, CrearOrdenesSugeridasSchema } from './compras-sugeridas.service';
import {
  AnularOrdenSchema, ListarOrdenesProduccionSchema, PlanificarOrdenSchema, ProduccionService, TerminarOrdenSchema, VariacionesSchema,
} from './produccion.service';
import { GuardarModificadorInsumosSchema, GuardarRecetaSchema, ListarRecetasSchema, RecetasService } from './recetas.service';
import { DeSucursal, SoloLee } from '../permisos/sucursales';

/** Recetas con versiones, costo estándar contra el de hoy y modificadores con insumos (hito C8.2). */
@ApiTags('Recetas')
@Controller('recetas')
export class RecetasController {
  constructor(private readonly recetas: RecetasService) {}

  @Requiere('recetas.ver')
  @Get()
  @Consulta(ListarRecetasSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.recetas.listar(s, ListarRecetasSchema.parse(consulta));
  }

  /* Las rutas fijas van antes de /:productoId. */

  @Requiere('recetas.editar')
  @HttpCode(200)
  @Post('recalcular')
  recalcular(@SesionActual() s: Sesion) {
    return this.recetas.recalcular(s);
  }

  @Requiere('recetas.ver')
  @Get('modificadores')
  modificadores(@SesionActual() s: Sesion) {
    return this.recetas.modificadores(s);
  }

  @Requiere('recetas.editar')
  @Put('modificadores/:modificadorId')
  @Cuerpo(GuardarModificadorInsumosSchema)
  guardarModificador(@SesionActual() s: Sesion, @Param('modificadorId') id: string, @Body() cuerpo: unknown) {
    return this.recetas.guardarModificador(s, parsearId(id), GuardarModificadorInsumosSchema.parse(cuerpo));
  }

  @Requiere('recetas.ver')
  @Get(':productoId')
  obtener(@SesionActual() s: Sesion, @Param('productoId') id: string) {
    return this.recetas.obtener(s, parsearId(id));
  }

  @Requiere('recetas.editar')
  @Put(':productoId')
  @Cuerpo(GuardarRecetaSchema)
  @ConVersion()
  guardar(@SesionActual() s: Sesion, @Param('productoId') id: string, @VersionLeida() version: string | undefined, @Body() cuerpo: unknown) {
    return this.recetas.guardar(s, parsearId(id), GuardarRecetaSchema.parse(cuerpo), version);
  }

  @Requiere('recetas.editar')
  @HttpCode(204)
  @Delete(':productoId')
  async desactivar(@SesionActual() s: Sesion, @Param('productoId') id: string) {
    await this.recetas.desactivar(s, parsearId(id));
  }

  @Requiere('recetas.ver')
  @Get(':productoId/donde-se-usa')
  dondeSeUsa(@SesionActual() s: Sesion, @Param('productoId') id: string) {
    return this.recetas.dondeSeUsa(s, parsearId(id));
  }
}

/** Órdenes de producción, estándar contra real y compras sugeridas desde el consumo (hito C8.2). */
@ApiTags('Producción')
@Controller('produccion')
export class ProduccionController {
  constructor(
    private readonly produccion: ProduccionService,
    private readonly sugeridas: ComprasSugeridasService,
  ) {}

  @Requiere('produccion.ver')
  @Get('ordenes')
  @Consulta(ListarOrdenesProduccionSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.produccion.listar(s, ListarOrdenesProduccionSchema.parse(consulta));
  }

  @Requiere('produccion.operar')
  @Post('ordenes')
  @Cuerpo(PlanificarOrdenSchema)
  planificar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.produccion.planificar(s, PlanificarOrdenSchema.parse(cuerpo));
  }

  /** Vista previa de una orden: consumos teóricos y costo estándar, sin crearla. */
  @Requiere('produccion.operar')
  @HttpCode(200)
  @SoloLee()
  @Post('ordenes/simular')
  @Cuerpo(PlanificarOrdenSchema)
  simular(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.produccion.simular(s, PlanificarOrdenSchema.parse(cuerpo));
  }

  @Requiere('produccion.ver')
  @DeSucursal('ordenes_produccion')
  @Get('ordenes/:id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.produccion.obtener(s, parsearId(id));
  }

  @Requiere('produccion.operar')
  @HttpCode(200)
  @DeSucursal('ordenes_produccion')
  @Post('ordenes/:id/iniciar')
  iniciar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.produccion.iniciar(s, parsearId(id));
  }

  @Requiere('produccion.operar')
  @HttpCode(200)
  @DeSucursal('ordenes_produccion')
  @Post('ordenes/:id/terminar')
  @Cuerpo(TerminarOrdenSchema)
  terminar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.produccion.terminar(s, parsearId(id), TerminarOrdenSchema.parse(cuerpo));
  }

  @Requiere('produccion.operar')
  @HttpCode(200)
  @DeSucursal('ordenes_produccion')
  @Post('ordenes/:id/anular')
  @Cuerpo(AnularOrdenSchema)
  anular(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.produccion.anular(s, parsearId(id), AnularOrdenSchema.parse(cuerpo ?? {}));
  }

  @Requiere('produccion.ver')
  @Get('variaciones')
  @Consulta(VariacionesSchema)
  variaciones(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.produccion.variaciones(s, VariacionesSchema.parse(consulta));
  }

  @Requiere('compras.ver')
  @Get('compras-sugeridas')
  @Consulta(ComprasSugeridasSchema)
  comprasSugeridas(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.sugeridas.sugerir(s, ComprasSugeridasSchema.parse(consulta));
  }

  @Requiere('compras.editar')
  @Post('compras-sugeridas/ordenes')
  @Cuerpo(CrearOrdenesSugeridasSchema)
  crearOrdenes(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.sugeridas.crearOrdenes(s, CrearOrdenesSugeridasSchema.parse(cuerpo));
  }
}
