import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { DbService } from '../comun/db.service';
import { Requiere, type Sesion, SesionActual } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { AvisosClienteSchema, AvisosService, ConfiguracionAvisosSchema, EnviarAvisosSchema, ListarAvisosSchema } from './avisos.service';
import { estadoCuenta, RangoSchema } from './estado-cuenta';

@ApiTags('Cobranza')
@Controller('cobranza')
export class AvisosController {
  constructor(
    private readonly avisos: AvisosService,
    private readonly db: DbService,
  ) {}

  @Requiere('cobranza.ver')
  @Get('avisos/configuracion')
  configuracion(@SesionActual() s: Sesion) {
    return this.avisos.configuracion(s);
  }

  /** Reemplaza todos los niveles: los que no vienen se quitan. */
  @Requiere('configuracion.editar')
  @Put('avisos/configuracion')
  @Cuerpo(ConfiguracionAvisosSchema)
  configurar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.avisos.configurar(s, ConfiguracionAvisosSchema.parse(cuerpo));
  }

  /** A quién corresponde avisarle hoy, y por qué no se puede si algo lo impide. */
  @Requiere('cobranza.ver')
  @Get('avisos/propuesta')
  propuesta(@SesionActual() s: Sesion) {
    return this.avisos.propuesta(s);
  }

  @Requiere('cobros.crear')
  @HttpCode(200)
  @Post('avisos/enviar')
  @Cuerpo(EnviarAvisosSchema)
  enviar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.avisos.enviar(s, EnviarAvisosSchema.parse(cuerpo));
  }

  @Requiere('cobranza.ver')
  @Get('avisos')
  @Consulta(ListarAvisosSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.avisos.listar(s, ListarAvisosSchema.parse(consulta));
  }

  @Requiere('clientes.editar')
  @Patch('clientes/:id/avisos')
  @Cuerpo(AvisosClienteSchema)
  cliente(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.avisos.cliente(s, parsearId(id), AvisosClienteSchema.parse(cuerpo));
  }

  /** Lo que se le cobró y lo que pagó en un período. Sin fechas, los últimos 90 días. */
  @Requiere('cobranza.ver')
  @Get('clientes/:id/estado-cuenta')
  @Consulta(RangoSchema)
  estadoCuenta(@SesionActual() s: Sesion, @Param('id') id: string, @Query() consulta: unknown) {
    const rango = RangoSchema.parse(consulta);
    return this.db.tx(s.tenantId, (q) => estadoCuenta(q, parsearId(id), rango));
  }
}
