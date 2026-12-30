import { Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, Get, Patch, Post } from '@nestjs/common';
import { TokensService } from '../auth/tokens.service';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { ActualizarEmpresaSchema, NuevaEmpresaSchema } from './empresas.esquemas';
import { EmpresasService } from './empresas.service';

@ApiTags('Empresas')
@Controller()
export class EmpresasController {
  constructor(
    private readonly empresas: EmpresasService,
    private readonly tokens: TokensService,
  ) {}

  /** La empresa de la sesión. */
  @SoloSesion()
  @Get('empresa')
  obtener(@SesionActual() s: Sesion) {
    return this.empresas.obtener(s.tenantId);
  }

  /** Las secciones poco comunes que esta empresa ya usa: el menú no las aparta aunque no sean propias de su rubro. */
  @SoloSesion()
  @Get('empresa/secciones-usadas')
  seccionesUsadas(@SesionActual() s: Sesion) {
    return this.empresas.seccionesUsadas(s);
  }

  @Requiere('configuracion.editar')
  @Patch('empresa')
  @Cuerpo(ActualizarEmpresaSchema)
  actualizar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.empresas.actualizar(s, ActualizarEmpresaSchema.parse(cuerpo));
  }

  /** Crea otra empresa con el usuario actual como dueño y devuelve una sesión ya en ella. */
  @SoloSesion()
  @Post('empresas')
  @Cuerpo(NuevaEmpresaSchema)
  async crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    const tenantId = await this.empresas.crearAdicional(s, NuevaEmpresaSchema.parse(cuerpo));
    return this.tokens.emitirParaUsuario(s.usuarioId, tenantId);
  }
}
