import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { AnioSchema } from '../renta/renta.service';
import { GuardarIpcSchema, ImpuestosAnualesService, IpcConsultaSchema } from './anuales.service';
import { PresentarSchema } from './impuestos.service';

/** Impuestos anuales (hito C9.1): IPC, propuesta de F22 y DJ 1879. Todo por validar con el contador. */
@ApiTags('Impuestos')
@Controller('impuestos')
export class ImpuestosAnualesController {
  constructor(private readonly anuales: ImpuestosAnualesService) {}

  /* ------------------------------------------------------------ IPC */

  @Requiere('impuestos.ver')
  @Get('ipc')
  @Consulta(IpcConsultaSchema)
  ipc(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.anuales.ipc(s, IpcConsultaSchema.parse(consulta).anio);
  }

  @Requiere('impuestos.gestionar')
  @Put('ipc')
  @Cuerpo(GuardarIpcSchema)
  guardarIpc(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.anuales.guardarIpc(s, GuardarIpcSchema.parse(cuerpo));
  }

  /* ------------------------------------------------------------ F22 */

  @Requiere('impuestos.ver')
  @Get('f22/:anio')
  f22(@SesionActual() s: Sesion, @Param('anio') anio: string) {
    return this.anuales.f22(s, AnioSchema.parse(anio));
  }

  @Requiere('impuestos.gestionar')
  @HttpCode(200)
  @Post('f22/:anio/generar')
  generarF22(@SesionActual() s: Sesion, @Param('anio') anio: string) {
    return this.anuales.generarF22(s, AnioSchema.parse(anio));
  }

  @Requiere('impuestos.gestionar')
  @HttpCode(200)
  @Post('f22/:anio/presentar')
  @Cuerpo(PresentarSchema)
  presentarF22(@SesionActual() s: Sesion, @Param('anio') anio: string, @Body() cuerpo: unknown) {
    return this.anuales.presentarF22(s, AnioSchema.parse(anio), PresentarSchema.parse(cuerpo));
  }

  /* ------------------------------------------------------------ DJ 1879 */

  @Requiere('impuestos.ver')
  @Get('dj1879/:anio')
  dj1879(@SesionActual() s: Sesion, @Param('anio') anio: string) {
    return this.anuales.dj1879(s, AnioSchema.parse(anio));
  }

  @Requiere('impuestos.ver')
  @Get('dj1879/:anio/archivo')
  async dj1879Archivo(@SesionActual() s: Sesion, @Param('anio') anio: string) {
    const a = await this.anuales.dj1879Csv(s, AnioSchema.parse(anio));
    return new StreamableFile(Buffer.from(a.contenido, 'utf8'), { type: 'text/csv; charset=utf-8', disposition: `attachment; filename="${a.nombre}"` });
  }

  @Requiere('impuestos.gestionar')
  @HttpCode(200)
  @Post('dj1879/:anio/presentar')
  @Cuerpo(PresentarSchema)
  presentarDj1879(@SesionActual() s: Sesion, @Param('anio') anio: string, @Body() cuerpo: unknown) {
    return this.anuales.presentarDj1879(s, AnioSchema.parse(anio), PresentarSchema.parse(cuerpo));
  }
}
