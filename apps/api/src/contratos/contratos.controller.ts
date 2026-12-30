import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { ConVersion, VersionLeida } from '../comun/version';
import { DeSucursal } from '../permisos/sucursales';
import { CierreContratoSchema, ContratoSchema, ContratosService, ListarContratosSchema, VigentesContratoSchema } from './contratos.service';

/** Ver depende del tipo (pedidos.ver o compras.ver): lo revisa el servicio. */
@ApiTags('Contratos')
@Controller('contratos')
export class ContratosController {
  constructor(private readonly contratos: ContratosService) {}

  @SoloSesion()
  @Get()
  @Consulta(ListarContratosSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.contratos.listar(s, ListarContratosSchema.parse(consulta));
  }

  /** Precio y disponible por producto de los contratos que rigen hoy para un cliente o proveedor. */
  @SoloSesion()
  @Get('vigentes')
  @Consulta(VigentesContratoSchema)
  vigentes(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.contratos.vigentes(s, VigentesContratoSchema.parse(consulta));
  }

  @SoloSesion()
  @DeSucursal('contratos')
  @Get(':id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.contratos.obtener(s, parsearId(id));
  }

  @Requiere('contratos.gestionar')
  @Post()
  @Cuerpo(ContratoSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.contratos.crear(s, ContratoSchema.parse(cuerpo));
  }

  @Requiere('contratos.gestionar')
  @DeSucursal('contratos')
  @Put(':id')
  @Cuerpo(ContratoSchema)
  @ConVersion()
  actualizar(@SesionActual() s: Sesion, @Param('id') id: string, @VersionLeida() version: string | undefined, @Body() cuerpo: unknown) {
    return this.contratos.actualizar(s, parsearId(id), ContratoSchema.parse(cuerpo), version);
  }

  @Requiere('contratos.gestionar')
  @HttpCode(200)
  @DeSucursal('contratos')
  @Post(':id/activar')
  activar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.contratos.activar(s, parsearId(id));
  }

  @Requiere('contratos.gestionar')
  @HttpCode(200)
  @DeSucursal('contratos')
  @Post(':id/terminar')
  @Cuerpo(CierreContratoSchema)
  terminar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.contratos.terminar(s, parsearId(id), CierreContratoSchema.parse(cuerpo ?? {}).motivo);
  }

  @Requiere('contratos.gestionar')
  @HttpCode(200)
  @DeSucursal('contratos')
  @Post(':id/anular')
  @Cuerpo(CierreContratoSchema)
  anular(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.contratos.anular(s, parsearId(id), CierreContratoSchema.parse(cuerpo ?? {}).motivo);
  }
}
