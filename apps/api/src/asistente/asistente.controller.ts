import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { AsistenteService, ConfigSchema, ListarSchema, RenombrarSchema } from './asistente.service';
import { PlanillaSchema, PlanillasService } from './planillas.service';
import { type Emitir, PreguntaSchema, RespuestasService } from './respuestas.service';
import { SoloLee } from '../permisos/sucursales';

/** Menos que el tiempo que un proxy espera sin recibir nada. */
const LATIDO_MS = 15_000;

/** Asistente con IA (hito M5): responde con los datos que la persona puede ver. Solo lee. */
@ApiTags('Asistente')
@Controller('asistente')
export class AsistenteController {
  constructor(
    private readonly asistente: AsistenteService,
    private readonly respuestas: RespuestasService,
    private readonly planillas: PlanillasService,
  ) {}

  @SoloSesion()
  @Get('estado')
  estado(@SesionActual() s: Sesion) {
    return this.asistente.estado(s);
  }

  @Requiere('configuracion.editar')
  @Get('config')
  config(@SesionActual() s: Sesion) {
    return this.asistente.config(s);
  }

  @Requiere('configuracion.editar')
  @Put('config')
  @Cuerpo(ConfigSchema)
  configurar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.asistente.configurar(s, ConfigSchema.parse(cuerpo));
  }

  /** Sugiere cómo leer una planilla de productos: encabezados, columnas, IVA y unidades. No guarda nada. */
  @Requiere('asistente.usar', 'productos.editar')
  @HttpCode(200)
  @Post('planilla')
  @Cuerpo(PlanillaSchema)
  planilla(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.planillas.interpretar(s, PlanillaSchema.parse(cuerpo));
  }

  @Requiere('asistente.usar')
  @Get('conversaciones')
  @Consulta(ListarSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.asistente.listar(s, ListarSchema.parse(consulta));
  }

  @Requiere('asistente.usar')
  @Get('conversaciones/:id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.asistente.obtener(s, parsearId(id));
  }

  @Requiere('asistente.usar')
  @Patch('conversaciones/:id')
  @Cuerpo(RenombrarSchema)
  renombrar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.asistente.renombrar(s, parsearId(id), RenombrarSchema.parse(cuerpo).titulo);
  }

  @Requiere('asistente.usar')
  @HttpCode(204)
  @Delete('conversaciones/:id')
  eliminar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.asistente.eliminar(s, parsearId(id));
  }

  /**
   * Pregunta y recibe la respuesta en vivo (`text/event-stream`): `texto`, `consulta`, `reporte`, `propuesta` y, al final,
   * `fin` o `error`. Un id nuevo crea la conversación. Cerrar la conexión detiene la respuesta.
   */
  @Requiere('asistente.usar')
  @HttpCode(200)
  @SoloLee()
  @Post('conversaciones/:id/mensajes')
  @Cuerpo(PreguntaSchema)
  async preguntar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown, @Res() res: Response) {
    const conversacion = parsearId(id);
    const { texto } = PreguntaSchema.parse(cuerpo);
    // Antes de abrir el flujo: un error aquí todavía responde como JSON, con su estado.
    await this.respuestas.iniciar(s, conversacion, texto);
    const corte = new AbortController();
    if (res.destroyed) corte.abort();
    res.on('close', () => corte.abort());
    res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    const escribir = (t: string) => {
      if (!res.destroyed) res.write(t);
    };
    const emitir: Emitir = (evento, datos) => escribir(`event: ${evento}\ndata: ${JSON.stringify(datos)}\n\n`);
    const latido = setInterval(() => escribir(': sigo aquí\n\n'), LATIDO_MS);
    try {
      await this.respuestas.responder(s, conversacion, emitir, corte.signal);
    } finally {
      clearInterval(latido);
      res.end();
    }
  }
}
