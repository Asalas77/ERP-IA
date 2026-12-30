import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Requiere, type Sesion, SesionActual } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { ConVersion, VersionLeida } from '../comun/version';
import { DeSucursal } from '../permisos/sucursales';
import { ListarRecurrentesSchema, ProximasSchema, RecurrenteSchema, RecurrentesService } from './recurrentes.service';

@ApiTags('Recurrentes')
@Controller('recurrentes')
export class RecurrentesController {
  constructor(private readonly recurrentes: RecurrentesService) {}

  @Requiere('recurrentes.gestionar')
  @Get()
  @Consulta(ListarRecurrentesSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.recurrentes.listar(s, ListarRecurrentesSchema.parse(consulta));
  }

  /** Las fechas de los próximos días. */
  @Requiere('recurrentes.gestionar')
  @Get('proximas')
  @Consulta(ProximasSchema)
  proximas(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.recurrentes.proximas(s, ProximasSchema.parse(consulta).dias);
  }

  @Requiere('recurrentes.gestionar')
  @Get(':id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.recurrentes.obtener(s, parsearId(id));
  }

  @Requiere('recurrentes.gestionar')
  @Post()
  @Cuerpo(RecurrenteSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.recurrentes.crear(s, RecurrenteSchema.parse(cuerpo));
  }

  @Requiere('recurrentes.gestionar')
  @DeSucursal('recurrentes')
  @Put(':id')
  @ConVersion()
  @Cuerpo(RecurrenteSchema)
  actualizar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown, @VersionLeida() version?: string) {
    return this.recurrentes.actualizar(s, parsearId(id), RecurrenteSchema.parse(cuerpo), version);
  }

  @Requiere('recurrentes.gestionar')
  @DeSucursal('recurrentes')
  @HttpCode(200)
  @Post(':id/pausar')
  pausar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.recurrentes.pausar(s, parsearId(id));
  }

  @Requiere('recurrentes.gestionar')
  @DeSucursal('recurrentes')
  @HttpCode(200)
  @Post(':id/reanudar')
  reanudar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.recurrentes.reanudar(s, parsearId(id));
  }

  /** Genera la próxima fecha sin esperar. Una sola vez al día si todavía no le toca. */
  @Requiere('recurrentes.gestionar')
  @DeSucursal('recurrentes')
  @HttpCode(200)
  @Post(':id/generar-ahora')
  generarAhora(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.recurrentes.generarAhora(s, parsearId(id));
  }

  @Requiere('recurrentes.gestionar')
  @DeSucursal('recurrentes')
  @HttpCode(200)
  @Post(':id/terminar')
  terminar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.recurrentes.terminar(s, parsearId(id));
  }
}
