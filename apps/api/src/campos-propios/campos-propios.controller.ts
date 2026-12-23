import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { CamposPropiosService, CrearCampoSchema, EditarCampoSchema, GuardarValoresSchema, RegistroSchema } from './campos-propios.service';

@ApiTags('Campos propios')
@Controller('campos-propios')
export class CamposPropiosController {
  constructor(private readonly campos: CamposPropiosService) {}

  /** Todos los campos de la empresa, también los archivados. */
  @Requiere('configuracion.editar')
  @Get()
  listar(@SesionActual() s: Sesion) {
    return this.campos.listar(s);
  }

  @Requiere('configuracion.editar')
  @Post()
  @Cuerpo(CrearCampoSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.campos.crear(s, CrearCampoSchema.parse(cuerpo));
  }

  /** Los campos activos de un registro con su valor. El permiso depende del registro: lo revisa el servicio. */
  @SoloSesion()
  @Get('valores')
  @Consulta(RegistroSchema)
  valores(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.campos.valores(s, RegistroSchema.parse(consulta));
  }

  /** Cambia solo los campos que se envían; con null, el campo queda vacío. */
  @SoloSesion()
  @Put('valores')
  @Cuerpo(GuardarValoresSchema)
  guardar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.campos.guardar(s, GuardarValoresSchema.parse(cuerpo));
  }

  @Requiere('configuracion.editar')
  @Patch(':id')
  @Cuerpo(EditarCampoSchema)
  editar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.campos.editar(s, parsearId(id), EditarCampoSchema.parse(cuerpo));
  }

  /** Solo si nadie lo ha usado; si no, se archiva. */
  @Requiere('configuracion.editar')
  @Delete(':id')
  eliminar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.campos.eliminar(s, parsearId(id));
  }
}
