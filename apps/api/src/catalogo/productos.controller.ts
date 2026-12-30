import { Consulta, Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { ConVersion, VersionLeida } from '../comun/version';
import { ImportacionService, ImportarSchema } from './importacion.service';
import { ActualizarProductoSchema, ListarProductosSchema, ProductosService, ProductoSchema } from './productos.service';

@ApiTags('Productos')
@Controller('productos')
export class ProductosController {
  constructor(
    private readonly productos: ProductosService,
    private readonly importacion: ImportacionService,
  ) {}

  /** Toda persona de la empresa consulta productos y precios (el cajero los necesita); el costo solo se ve con permiso. */
  @SoloSesion()
  @Get()
  @Consulta(ListarProductosSchema)
  listar(@SesionActual() s: Sesion, @Query() query: unknown) {
    return this.productos.listar(s, ListarProductosSchema.parse(query));
  }

  @Requiere('productos.editar')
  @Post('importar')
  @Cuerpo(ImportarSchema)
  importar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.importacion.importar(s, ImportarSchema.parse(cuerpo));
  }

  @SoloSesion()
  @Get(':id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.productos.obtener(s, parsearId(id));
  }

  @Requiere('productos.editar')
  @Post()
  @Cuerpo(ProductoSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.productos.crear(s, ProductoSchema.parse(cuerpo));
  }

  @Requiere('productos.editar')
  @Patch(':id')
  @Cuerpo(ActualizarProductoSchema)
  @ConVersion()
  actualizar(@SesionActual() s: Sesion, @Param('id') id: string, @VersionLeida() version: string | undefined, @Body() cuerpo: unknown) {
    return this.productos.actualizar(s, parsearId(id), ActualizarProductoSchema.parse(cuerpo), version);
  }
}
