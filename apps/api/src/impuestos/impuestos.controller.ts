import { Consulta, Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { z } from 'zod';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import {
  AnticipoF29Schema, AnularReembolsoSchema, ConfiguracionSchema, GenerarLibroSchema, ImpuestosService, LibroConsultaSchema, PagarSchema, Periodo, PresentarSchema, IlaF29Schema, ProporcionSchema, ReembolsoAnticipoSchema, RemanenteSchema, TipoLibroSchema,
  UtmSchema,
} from './impuestos.service';
import { CodigoImpuestoSchema, ImpuestoAdicionalSchema, ParametrosTributariosService, QuitarTasaSchema, TasaSchema } from './parametros.service';
import { ImportarHonorariosSchema, ImportarRcvSchema, PeriodoConsultaSchema, RcvService, TipoRcvSchema } from './rcv.service';

const Codigo = z.coerce.number().int().min(1).max(9999);

@ApiTags('Impuestos')
@Controller('impuestos')
export class ImpuestosController {
  constructor(
    private readonly impuestos: ImpuestosService,
    private readonly rcv: RcvService,
    private readonly parametros: ParametrosTributariosService,
  ) {}

  /* ------------------------------------------------------------ libros */

  @Requiere('impuestos.ver')
  @Get('libros/:tipo')
  @Consulta(LibroConsultaSchema)
  async libro(@SesionActual() s: Sesion, @Param('tipo') tipo: string, @Query() consulta: unknown) {
    const t = TipoLibroSchema.parse(tipo);
    const c = LibroConsultaSchema.parse(consulta);
    if (c.formato === 'csv') {
      const a = await this.impuestos.libroCsv(s, t, c.periodo);
      return new StreamableFile(Buffer.from(a.contenido, 'utf8'), { type: 'text/csv; charset=utf-8', disposition: `attachment; filename="${a.nombre}"` });
    }
    return this.impuestos.libro(s, t, c.periodo);
  }

  @Requiere('impuestos.gestionar')
  @Post('libros/:tipo/generar')
  @Cuerpo(GenerarLibroSchema)
  generarLibro(@SesionActual() s: Sesion, @Param('tipo') tipo: string, @Body() cuerpo: unknown) {
    return this.impuestos.generarLibro(s, TipoLibroSchema.parse(tipo), GenerarLibroSchema.parse(cuerpo));
  }

  /* ------------------------------------------------------------ F29 */

  @Requiere('impuestos.ver')
  @Get('f29')
  listarF29(@SesionActual() s: Sesion) {
    return this.impuestos.listarF29(s);
  }

  @Requiere('impuestos.ver')
  @Get('f29/:periodo')
  obtenerF29(@SesionActual() s: Sesion, @Param('periodo') periodo: string) {
    return this.impuestos.obtenerF29(s, Periodo.parse(periodo));
  }

  @Requiere('impuestos.ver')
  @Get('f29/:periodo/lineas/:codigo')
  lineaF29(@SesionActual() s: Sesion, @Param('periodo') periodo: string, @Param('codigo') codigo: string) {
    return this.impuestos.documentosLinea(s, Periodo.parse(periodo), Codigo.parse(codigo));
  }

  @Requiere('impuestos.gestionar')
  @HttpCode(200)
  @Post('f29/:periodo/calcular')
  calcularF29(@SesionActual() s: Sesion, @Param('periodo') periodo: string) {
    return this.impuestos.calcularF29(s, Periodo.parse(periodo));
  }

  @Requiere('impuestos.gestionar')
  @Put('f29/:periodo/remanente')
  @Cuerpo(RemanenteSchema)
  remanente(@SesionActual() s: Sesion, @Param('periodo') periodo: string, @Body() cuerpo: unknown) {
    return this.impuestos.remanente(s, Periodo.parse(periodo), RemanenteSchema.parse(cuerpo));
  }

  @Requiere('impuestos.gestionar')
  @Put('f29/:periodo/anticipo')
  @Cuerpo(AnticipoF29Schema)
  anticipo(@SesionActual() s: Sesion, @Param('periodo') periodo: string, @Body() cuerpo: unknown) {
    return this.impuestos.anticipo(s, Periodo.parse(periodo), AnticipoF29Schema.parse(cuerpo));
  }

  @Requiere('impuestos.gestionar')
  @HttpCode(200)
  @Post('f29/:periodo/presentar')
  @Cuerpo(PresentarSchema)
  presentar(@SesionActual() s: Sesion, @Param('periodo') periodo: string, @Body() cuerpo: unknown) {
    return this.impuestos.presentar(s, Periodo.parse(periodo), PresentarSchema.parse(cuerpo));
  }

  @Requiere('impuestos.gestionar')
  @HttpCode(200)
  @Post('f29/:periodo/pagar')
  @Cuerpo(PagarSchema)
  pagar(@SesionActual() s: Sesion, @Param('periodo') periodo: string, @Body() cuerpo: unknown) {
    return this.impuestos.pagar(s, Periodo.parse(periodo), PagarSchema.parse(cuerpo));
  }

  @Requiere('impuestos.gestionar')
  @Put('f29/:periodo/proporcion')
  @Cuerpo(ProporcionSchema)
  proporcion(@SesionActual() s: Sesion, @Param('periodo') periodo: string, @Body() cuerpo: unknown) {
    return this.impuestos.proporcion(s, Periodo.parse(periodo), ProporcionSchema.parse(cuerpo));
  }

  /** Porcentaje de crédito y remanente del impuesto a las bebidas (ILA) ingresados a mano. */
  @Requiere('impuestos.gestionar')
  @Put('f29/:periodo/ila')
  @Cuerpo(IlaF29Schema)
  ila(@SesionActual() s: Sesion, @Param('periodo') periodo: string, @Body() cuerpo: unknown) {
    return this.impuestos.ila(s, Periodo.parse(periodo), IlaF29Schema.parse(cuerpo));
  }

  @Requiere('impuestos.ver')
  @Get('f29/:periodo/uso-iva')
  usoIva(@SesionActual() s: Sesion, @Param('periodo') periodo: string) {
    return this.impuestos.usoIva(s, Periodo.parse(periodo));
  }

  /** Registra lo que el SII depositó de la devolución de IVA anticipado pedida en ese F29. */
  @Requiere('impuestos.gestionar')
  @Post('f29/:periodo/reembolsos')
  @Cuerpo(ReembolsoAnticipoSchema)
  reembolso(@SesionActual() s: Sesion, @Param('periodo') periodo: string, @Body() cuerpo: unknown) {
    return this.impuestos.reembolso(s, Periodo.parse(periodo), ReembolsoAnticipoSchema.parse(cuerpo));
  }

  @Requiere('impuestos.gestionar')
  @HttpCode(200)
  @Post('reembolsos-anticipo/:id/anular')
  @Cuerpo(AnularReembolsoSchema)
  anularReembolso(@SesionActual() s: Sesion, @Param('id', ParseUUIDPipe) id: string, @Body() cuerpo: unknown) {
    return this.impuestos.anularReembolso(s, id, AnularReembolsoSchema.parse(cuerpo));
  }

  @Requiere('impuestos.gestionar')
  @Post('f29/:periodo/rectificar')
  rectificar(@SesionActual() s: Sesion, @Param('periodo') periodo: string) {
    return this.impuestos.rectificar(s, Periodo.parse(periodo));
  }

  /* ------------------------------------------------------------ configuración */

  @Requiere('impuestos.ver')
  @Get('configuracion')
  configuracion(@SesionActual() s: Sesion) {
    return this.impuestos.configuracion(s);
  }

  @Requiere('impuestos.gestionar')
  @Put('configuracion')
  @Cuerpo(ConfiguracionSchema)
  guardarConfiguracion(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.impuestos.guardarConfiguracion(s, ConfiguracionSchema.parse(cuerpo));
  }

  /** Tasas e impuestos adicionales con su vigencia. Los usan la caja, las compras y el catálogo, así que basta la sesión. */
  @SoloSesion()
  @Get('parametros')
  parametrosTributarios(@SesionActual() s: Sesion) {
    return this.parametros.obtener(s);
  }

  @Requiere('impuestos.gestionar')
  @Put('tasas')
  @Cuerpo(TasaSchema)
  guardarTasa(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.parametros.guardarTasa(s, TasaSchema.parse(cuerpo));
  }

  @Requiere('impuestos.gestionar')
  @HttpCode(200)
  @Post('tasas/quitar')
  @Cuerpo(QuitarTasaSchema)
  quitarTasa(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.parametros.quitarTasa(s, QuitarTasaSchema.parse(cuerpo));
  }

  @Requiere('impuestos.gestionar')
  @Put('adicionales/:codigo')
  @Cuerpo(ImpuestoAdicionalSchema)
  guardarAdicional(@SesionActual() s: Sesion, @Param('codigo') codigo: string, @Body() cuerpo: unknown) {
    return this.parametros.guardarAdicional(s, CodigoImpuestoSchema.parse(codigo), ImpuestoAdicionalSchema.parse(cuerpo));
  }

  @Requiere('impuestos.ver')
  @Get('utm')
  utm(@SesionActual() s: Sesion) {
    return this.impuestos.utm(s);
  }

  @Requiere('impuestos.gestionar')
  @Put('utm')
  @Cuerpo(UtmSchema)
  guardarUtm(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.impuestos.guardarUtm(s, UtmSchema.parse(cuerpo));
  }

  /* ------------------------------------------------------------ RCV */

  @Requiere('impuestos.ver')
  @Get('rcv/:tipo')
  @Consulta(PeriodoConsultaSchema)
  ultimaCuadratura(@SesionActual() s: Sesion, @Param('tipo') tipo: string, @Query() consulta: unknown) {
    return this.rcv.ultima(s, TipoRcvSchema.parse(tipo), PeriodoConsultaSchema.parse(consulta).periodo);
  }

  @Requiere('impuestos.gestionar')
  @Post('rcv/:tipo')
  @Cuerpo(ImportarRcvSchema)
  importarRcv(@SesionActual() s: Sesion, @Param('tipo') tipo: string, @Body() cuerpo: unknown) {
    return this.rcv.importar(s, TipoRcvSchema.parse(tipo), ImportarRcvSchema.parse(cuerpo));
  }

  @Requiere('impuestos.gestionar')
  @HttpCode(200)
  @Post('rcv/:tipo/cuadrar')
  @Consulta(PeriodoConsultaSchema)
  cuadrar(@SesionActual() s: Sesion, @Param('tipo') tipo: string, @Query() consulta: unknown) {
    return this.rcv.cuadrar(s, TipoRcvSchema.parse(tipo), PeriodoConsultaSchema.parse(consulta).periodo);
  }

  /* ------------------------------------------------------------ honorarios */

  @Requiere('impuestos.gestionar')
  @Post('honorarios')
  @Cuerpo(ImportarHonorariosSchema)
  importarHonorarios(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.rcv.importarHonorarios(s, ImportarHonorariosSchema.parse(cuerpo));
  }

  @Requiere('impuestos.ver')
  @Get('honorarios')
  @Consulta(PeriodoConsultaSchema)
  honorarios(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.rcv.honorariosDelPeriodo(s, PeriodoConsultaSchema.parse(consulta).periodo);
  }
}
