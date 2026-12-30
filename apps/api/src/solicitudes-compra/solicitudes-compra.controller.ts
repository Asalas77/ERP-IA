import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Requiere, type Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { ConVersion, VersionLeida } from '../comun/version';
import { DocumentosPdfService } from '../correo/documentos-pdf.service';
import { DeSucursal } from '../permisos/sucursales';
import {
  AdjudicarSchema, CotizacionCompraSchema, CotizacionesCompraService, ListarCotizacionesCompraSchema, RespuestaSchema,
} from './cotizaciones.service';
import { ListarSolicitudesSchema, OrdenDeSolicitudSchema, RechazarSolicitudSchema, SolicitudSchema, SolicitudesService } from './solicitudes.service';

const PdfSchema = z.object({ proveedorId: z.string().uuid() });

@ApiTags('Solicitudes de compra')
@Controller('solicitudes-compra')
export class SolicitudesCompraController {
  constructor(private readonly solicitudes: SolicitudesService) {}

  /** Quien solo pide ve las suyas; quien ve compras, todas. */
  @SoloSesion()
  @Get()
  @Consulta(ListarSolicitudesSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.solicitudes.listar(s, ListarSolicitudesSchema.parse(consulta));
  }

  @SoloSesion()
  @Get(':id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.solicitudes.obtener(s, parsearId(id));
  }

  @Requiere('compras.solicitar')
  @Post()
  @Cuerpo(SolicitudSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.solicitudes.crear(s, SolicitudSchema.parse(cuerpo));
  }

  @Requiere('compras.editar')
  @DeSucursal('solicitudes_compra')
  @HttpCode(200)
  @Post(':id/rechazar')
  @Cuerpo(RechazarSolicitudSchema)
  rechazar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.solicitudes.rechazar(s, parsearId(id), RechazarSolicitudSchema.parse(cuerpo).motivo);
  }

  /** La anula quien la pidió o quien compra. */
  @SoloSesion()
  @DeSucursal('solicitudes_compra')
  @HttpCode(200)
  @Post(':id/anular')
  anular(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.solicitudes.anular(s, parsearId(id));
  }

  /** La atiende con una orden de compra, sin cotizar. */
  @Requiere('compras.editar')
  @DeSucursal('solicitudes_compra')
  @Post(':id/orden')
  @Cuerpo(OrdenDeSolicitudSchema)
  ordenar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.solicitudes.ordenar(s, parsearId(id), OrdenDeSolicitudSchema.parse(cuerpo));
  }
}

@ApiTags('Cotizaciones a proveedores')
@Controller('cotizaciones-compra')
export class CotizacionesCompraController {
  constructor(
    private readonly cotizaciones: CotizacionesCompraService,
    private readonly pdf: DocumentosPdfService,
  ) {}

  @Requiere('compras.ver')
  @Get()
  @Consulta(ListarCotizacionesCompraSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.cotizaciones.listar(s, ListarCotizacionesCompraSchema.parse(consulta));
  }

  @Requiere('compras.ver')
  @Get(':id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.cotizaciones.obtener(s, parsearId(id));
  }

  @Requiere('compras.editar')
  @Post()
  @Cuerpo(CotizacionCompraSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.cotizaciones.crear(s, CotizacionCompraSchema.parse(cuerpo));
  }

  @Requiere('compras.editar')
  @DeSucursal('cotizaciones_compra')
  @Put(':id')
  @ConVersion()
  @Cuerpo(CotizacionCompraSchema)
  actualizar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown, @VersionLeida() version?: string) {
    return this.cotizaciones.actualizar(s, parsearId(id), CotizacionCompraSchema.parse(cuerpo), version);
  }

  @Requiere('compras.editar')
  @DeSucursal('cotizaciones_compra')
  @HttpCode(200)
  @Post(':id/enviar')
  enviar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.cotizaciones.enviar(s, parsearId(id));
  }

  @Requiere('compras.editar')
  @DeSucursal('cotizaciones_compra')
  @Put(':id/respuestas/:proveedorId')
  @Cuerpo(RespuestaSchema)
  responder(@SesionActual() s: Sesion, @Param('id') id: string, @Param('proveedorId') proveedorId: string, @Body() cuerpo: unknown) {
    return this.cotizaciones.responder(s, parsearId(id), parsearId(proveedorId), RespuestaSchema.parse(cuerpo));
  }

  @Requiere('compras.editar')
  @DeSucursal('cotizaciones_compra')
  @HttpCode(200)
  @Post(':id/adjudicar')
  @Cuerpo(AdjudicarSchema)
  adjudicar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.cotizaciones.adjudicar(s, parsearId(id), AdjudicarSchema.parse(cuerpo));
  }

  @Requiere('compras.editar')
  @DeSucursal('cotizaciones_compra')
  @HttpCode(200)
  @Post(':id/anular')
  anular(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.cotizaciones.anular(s, parsearId(id));
  }

  /** La hoja de un proveedor, para imprimirla: no nombra a los demás invitados. */
  @Requiere('compras.ver')
  @DeSucursal('cotizaciones_compra')
  @Get(':id/pdf')
  @Consulta(PdfSchema)
  async hoja(@SesionActual() s: Sesion, @Param('id') id: string, @Query() consulta: unknown) {
    const a = await this.pdf.archivo(s, 'solicitud_cotizacion', parsearId(id), undefined, PdfSchema.parse(consulta).proveedorId);
    return new StreamableFile(a.pdf, { type: 'application/pdf', disposition: `inline; filename="${a.nombre}"`, length: a.pdf.length });
  }
}
