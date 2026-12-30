import { Controller, Get, Query, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Consulta } from '../comun/documentacion';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { BandejaService } from './bandeja.service';
import { PanelService } from './panel.service';
import { IndicadoresSchema, MargenSchema, MesesSchema, ReportesService } from './reportes.service';

/** Indicadores financieros, margen por producto, panel del dueño y bandeja del contador (hito C5.3). */
@ApiTags('Reportes')
@Controller('reportes')
export class ReportesController {
  constructor(
    private readonly reportes: ReportesService,
    private readonly panelDueno: PanelService,
    private readonly bandejaContador: BandejaService,
  ) {}

  @Requiere('reportes.ver')
  @Get('indicadores')
  @Consulta(IndicadoresSchema)
  indicadores(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.reportes.indicadores(s, IndicadoresSchema.parse(consulta));
  }

  /** Ventas, costos, gastos y resultado de cada mes de un año, con el estado de su cierre y de su F29. */
  @Requiere('reportes.ver')
  @Get('meses')
  @Consulta(MesesSchema)
  meses(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.reportes.meses(s, MesesSchema.parse(consulta));
  }

  @Requiere('reportes.ver')
  @Get('margen-productos')
  @Consulta(MargenSchema)
  margenProductos(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.reportes.margenProductos(s, MargenSchema.parse(consulta));
  }

  @Requiere('reportes.ver')
  @Get('margen-productos.csv')
  @Consulta(MargenSchema)
  async margenCsv(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    const a = await this.reportes.margenCsv(s, MargenSchema.parse(consulta));
    return new StreamableFile(Buffer.from(a.contenido, 'utf8'), { type: 'text/csv; charset=utf-8', disposition: `attachment; filename="${a.nombre}"` });
  }

  /** Panel del dueño: cada bloque se calcula por separado y, si falla, trae `{ error }` sin romper los demás. */
  @Requiere('reportes.ver')
  @Get('panel')
  panel(@SesionActual() s: Sesion) {
    return this.panelDueno.panel(s);
  }

  /** Bandeja del contador: solo exige sesión y trae las empresas del usuario donde su rol tiene `contabilidad.ver`. */
  @SoloSesion()
  @Get('bandeja-contador')
  bandeja(@SesionActual() s: Sesion) {
    return this.bandejaContador.bandeja(s);
  }
}
