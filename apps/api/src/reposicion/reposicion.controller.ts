import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { DeSucursal } from '../permisos/sucursales';
import { AlternativosSchema, AlternativosService, DisponiblesSchema } from './alternativos.service';
import { CondicionesService, ReposicionSchema } from './condiciones.service';
import { ActualizarPronosticoSchema, ListarPronosticosSchema, PronosticoSchema, PronosticosService } from './pronosticos.service';

@ApiTags('Reposición')
@Controller()
export class ReposicionController {
  constructor(
    private readonly condiciones: CondicionesService,
    private readonly pronosticos: PronosticosService,
    private readonly alternativos: AlternativosService,
  ) {}

  @Requiere('compras.ver')
  @Get('productos/:id/reposicion')
  verReposicion(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.condiciones.obtener(s, parsearId(id));
  }

  @Requiere('compras.editar')
  @Put('productos/:id/reposicion')
  @Cuerpo(ReposicionSchema)
  guardarReposicion(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.condiciones.guardar(s, parsearId(id), ReposicionSchema.parse(cuerpo));
  }

  @SoloSesion()
  @Get('productos/:id/alternativos')
  verAlternativos(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.alternativos.obtener(s, parsearId(id));
  }

  @Requiere('productos.editar')
  @Put('productos/:id/alternativos')
  @Cuerpo(AlternativosSchema)
  guardarAlternativos(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.alternativos.guardar(s, parsearId(id), AlternativosSchema.parse(cuerpo));
  }

  /** La usan la caja, los pedidos y las cotizaciones cuando no alcanza el stock. */
  @SoloSesion()
  @Get('productos/:id/alternativos/disponibles')
  @Consulta(DisponiblesSchema)
  disponibles(@SesionActual() s: Sesion, @Param('id') id: string, @Query() consulta: unknown) {
    return this.alternativos.disponibles(s, parsearId(id), DisponiblesSchema.parse(consulta));
  }

  @Requiere('compras.ver')
  @Get('pronosticos')
  @Consulta(ListarPronosticosSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.pronosticos.listar(s, ListarPronosticosSchema.parse(consulta));
  }

  @Requiere('compras.editar')
  @Post('pronosticos')
  @Cuerpo(PronosticoSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.pronosticos.crear(s, PronosticoSchema.parse(cuerpo));
  }

  @Requiere('compras.editar')
  @DeSucursal('pronosticos')
  @Patch('pronosticos/:id')
  @Cuerpo(ActualizarPronosticoSchema)
  actualizar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.pronosticos.actualizar(s, parsearId(id), ActualizarPronosticoSchema.parse(cuerpo));
  }

  @Requiere('compras.editar')
  @DeSucursal('pronosticos')
  @HttpCode(204)
  @Delete('pronosticos/:id')
  async borrar(@SesionActual() s: Sesion, @Param('id') id: string) {
    await this.pronosticos.borrar(s, parsearId(id));
  }

  @Requiere('compras.editar')
  @DeSucursal('pronosticos')
  @Post('pronosticos/:id/copiar')
  copiar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.pronosticos.copiar(s, parsearId(id));
  }
}
