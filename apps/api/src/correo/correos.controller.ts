import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { RangoSchema } from '../cobranza/estado-cuenta';
import { Requiere, type Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { BorradorSchema, ConfiguracionCorreosSchema, CorreosService, ListarCorreosSchema, NuevoCorreoSchema } from './correos.service';
import { type Archivo, DocumentosPdfService } from './documentos-pdf.service';
import { DeSucursal } from '../permisos/sucursales';

const enviarPdf = (a: Archivo) => new StreamableFile(a.pdf, { type: 'application/pdf', disposition: `inline; filename="${a.nombre}"`, length: a.pdf.length });

/** Cada tipo de correo exige el permiso de su documento: documentos.leer, ventas.crear, compras.ver o cobranza.ver. */
@ApiTags('Correos')
@Controller('correos')
export class CorreosController {
  constructor(private readonly correos: CorreosService) {}

  /** Destinatarios, asunto y mensaje propuestos para enviar un documento. En un estado de cuenta, `id` es el cliente. */
  @SoloSesion()
  @Get('borrador')
  @Consulta(BorradorSchema)
  borrador(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.correos.borrador(s, BorradorSchema.parse(consulta));
  }

  @Requiere('configuracion.editar')
  @Get('configuracion')
  configuracion(@SesionActual() s: Sesion) {
    return this.correos.configuracion(s);
  }

  @Requiere('configuracion.editar')
  @Put('configuracion')
  @Cuerpo(ConfiguracionCorreosSchema)
  configurar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.correos.configurar(s, ConfiguracionCorreosSchema.parse(cuerpo));
  }

  /** Los de un tipo, un documento o un cliente, con el permiso de cada tipo. Sin filtro exige `auditoria.ver`. */
  @SoloSesion()
  @Get()
  @Consulta(ListarCorreosSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.correos.listar(s, ListarCorreosSchema.parse(consulta));
  }

  /** Deja un correo en la cola. Repetirlo con el mismo `id` no lo envía dos veces. */
  @SoloSesion()
  @Post()
  @Cuerpo(NuevoCorreoSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.correos.crear(s, NuevoCorreoSchema.parse(cuerpo));
  }

  /** Vuelve a intentar uno que no salió. */
  @SoloSesion()
  @HttpCode(200)
  @DeSucursal('correos_enviados')
  @Post(':id/reintentar')
  reintentar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.correos.reintentar(s, parsearId(id));
  }
}

/** Los PDF que genera la app, con el permiso de su documento. */
@ApiTags('Documentos en PDF')
@Controller()
export class DocumentosPdfController {
  constructor(private readonly pdf: DocumentosPdfService) {}

  @Requiere('ventas.crear')
  @DeSucursal('cotizaciones')
  @Get('cotizaciones/:id/pdf')
  async cotizacion(@SesionActual() s: Sesion, @Param('id') id: string) {
    return enviarPdf(await this.pdf.archivo(s, 'cotizacion', parsearId(id)));
  }

  @Requiere('compras.ver')
  @DeSucursal('ordenes_compra')
  @Get('ordenes-compra/:id/pdf')
  async orden(@SesionActual() s: Sesion, @Param('id') id: string) {
    return enviarPdf(await this.pdf.archivo(s, 'orden_compra', parsearId(id)));
  }

  @Requiere('cobranza.ver')
  @Get('cobranza/clientes/:id/estado-cuenta.pdf')
  @Consulta(RangoSchema)
  async estadoCuenta(@SesionActual() s: Sesion, @Param('id') id: string, @Query() consulta: unknown) {
    return enviarPdf(await this.pdf.archivo(s, 'estado_cuenta', parsearId(id), RangoSchema.parse(consulta)));
  }
}
