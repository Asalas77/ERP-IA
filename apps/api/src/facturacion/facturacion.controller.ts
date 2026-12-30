import { Consulta, Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, ForbiddenException, Get, HttpCode, Param, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { z } from 'zod';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { tienePermiso } from '../permisos/catalogo';
import { CafSchema, CertificadoSchema, DatosTributariosSchema, FacturacionService } from './facturacion.service';
import { DeSucursal } from '../permisos/sucursales';

const ListarSchema = z.object({
  estado: z.enum(['por_emitir', 'emitido', 'encolado', 'enviado', 'aceptado', 'aceptado_con_reparos', 'rechazado', 'anulado']).optional(),
  tipoDte: z.coerce.number().int().optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
  desde: z.coerce.number().int().min(0).default(0),
});

@ApiTags('Facturación electrónica')
@Controller()
export class FacturacionController {
  constructor(private readonly facturacion: FacturacionService) {}

  @Requiere('configuracion.editar')
  @Get('facturacion')
  estado(@SesionActual() s: Sesion) {
    return this.facturacion.estado(s);
  }

  @Requiere('configuracion.editar')
  @Put('facturacion/datos')
  @Cuerpo(DatosTributariosSchema)
  datos(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.facturacion.guardarDatos(s, DatosTributariosSchema.parse(cuerpo));
  }

  @Requiere('configuracion.editar')
  @HttpCode(200)
  @Post('facturacion/conectar')
  conectar(@SesionActual() s: Sesion) {
    return this.facturacion.conectar(s);
  }

  @Requiere('configuracion.editar')
  @Post('facturacion/certificado')
  @Cuerpo(CertificadoSchema)
  certificado(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.facturacion.subirCertificado(s, CertificadoSchema.parse(cuerpo));
  }

  @Requiere('configuracion.editar')
  @Post('facturacion/caf')
  @Cuerpo(CafSchema)
  caf(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.facturacion.subirCaf(s, CafSchema.parse(cuerpo));
  }

  @Requiere('documentos.leer')
  @Get('documentos')
  @Consulta(ListarSchema)
  listar(@SesionActual() s: Sesion, @Query() query: unknown) {
    return this.facturacion.listar(s, ListarSchema.parse(query));
  }

  @Requiere('documentos.leer')
  @Get('documentos/alertas')
  alertas(@SesionActual() s: Sesion) {
    return this.facturacion.alertas(s);
  }

  /** El cajero imprime la boleta que acaba de emitir; quien ve pedidos o despacha, sus guías y facturas; quien lee documentos, cualquiera. */
  @SoloSesion()
  @DeSucursal('documentos')
  @Get('documentos/:id/pdf')
  async pdf(@SesionActual() s: Sesion, @Param('id') id: string, @Query('formato') formato?: string) {
    if (!(['ventas.crear', 'pedidos.ver', 'despachos.emitir', 'documentos.leer'] as const).some((p) => tienePermiso(s, p))) {
      throw new ForbiddenException('No tienes permiso para ver documentos');
    }
    const { pdf, nombre } = await this.facturacion.pdf(s, parsearId(id), formato === 'carta' || formato === 'termica80' ? formato : undefined);
    return new StreamableFile(pdf, { type: 'application/pdf', disposition: `inline; filename="${nombre}"` });
  }

  @Requiere('documentos.leer')
  @HttpCode(200)
  @DeSucursal('documentos')
  @Post('documentos/:id/reintentar')
  reintentar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.facturacion.reintentar(s, parsearId(id));
  }
}
