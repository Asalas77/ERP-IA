import { Consulta, Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { ConciliacionService, ConciliarSchema, ConfirmarSchema, IgnorarSchema } from './conciliacion.service';
import { ListarNominasSchema, NominaSchema, NominasService } from './nominas.service';
import {
  CerrarRendicionSchema, CreditoSchema, DepositarSchema, GastoSchema, InversionSchema, ListarChequesSchema, OperacionesTesoreriaService, PagarCuotaSchema,
  ProtestarSchema, RendicionSchema, RendirSchema, RescatarSchema,
} from './operaciones.service';
import {
  ActualizarCuentaSchema, CartolaSchema, ConciliacionInformeSchema, CuentaTesoreriaSchema, FlujoSchema, ListarMovimientosSchema, ListarTraspasosSchema,
  MovimientoManualSchema, TesoreriaService, TraspasoSchema,
} from './tesoreria.service';

const NumeroCuota = z.coerce.number().int().min(1).max(480);

@ApiTags('Tesorería')
@Controller('tesoreria')
export class TesoreriaController {
  constructor(
    private readonly tesoreria: TesoreriaService,
    private readonly conciliacion: ConciliacionService,
    private readonly operaciones: OperacionesTesoreriaService,
  ) {}

  /* ------------------------------------------------------------ cuentas y movimientos */

  @Requiere('tesoreria.ver')
  @Get('cuentas')
  cuentas(@SesionActual() s: Sesion) {
    return this.tesoreria.cuentas(s);
  }

  @Requiere('tesoreria.gestionar')
  @Post('cuentas')
  @Cuerpo(CuentaTesoreriaSchema)
  crearCuenta(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.tesoreria.crearCuenta(s, CuentaTesoreriaSchema.parse(cuerpo));
  }

  @Requiere('tesoreria.gestionar')
  @Put('cuentas/:id')
  @Cuerpo(ActualizarCuentaSchema)
  actualizarCuenta(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.tesoreria.actualizarCuenta(s, parsearId(id), ActualizarCuentaSchema.parse(cuerpo));
  }

  @Requiere('tesoreria.ver')
  @Get('cuentas/:id/movimientos')
  @Consulta(ListarMovimientosSchema)
  movimientos(@SesionActual() s: Sesion, @Param('id') id: string, @Query() consulta: unknown) {
    return this.tesoreria.movimientos(s, parsearId(id), ListarMovimientosSchema.parse(consulta));
  }

  @Requiere('tesoreria.conciliar')
  @Post('cuentas/:id/cartolas')
  @Cuerpo(CartolaSchema)
  importarCartola(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.tesoreria.importarCartola(s, parsearId(id), CartolaSchema.parse(cuerpo));
  }

  @Requiere('tesoreria.conciliar')
  @Post('cuentas/:id/movimientos')
  @Cuerpo(MovimientoManualSchema)
  movimientoManual(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.tesoreria.movimientoManual(s, parsearId(id), MovimientoManualSchema.parse(cuerpo));
  }

  /** Hito C7.1: traspasos entre cuentas (por ejemplo, compra o venta de dólares). */
  @Requiere('tesoreria.ver')
  @Get('traspasos')
  @Consulta(ListarTraspasosSchema)
  traspasos(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.tesoreria.traspasos(s, ListarTraspasosSchema.parse(consulta));
  }

  @Requiere('tesoreria.gestionar')
  @Post('traspasos')
  @Cuerpo(TraspasoSchema)
  crearTraspaso(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.tesoreria.crearTraspaso(s, TraspasoSchema.parse(cuerpo));
  }

  @Requiere('tesoreria.conciliar')
  @HttpCode(200)
  @Post('cuentas/:id/calzar')
  calzar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.conciliacion.calzar(s, parsearId(id));
  }

  @Requiere('tesoreria.ver')
  @Get('cuentas/:id/conciliacion')
  @Consulta(ConciliacionInformeSchema)
  informe(@SesionActual() s: Sesion, @Param('id') id: string, @Query() consulta: unknown) {
    return this.tesoreria.informeConciliacion(s, parsearId(id), ConciliacionInformeSchema.parse(consulta));
  }

  @Requiere('tesoreria.ver')
  @Get('flujo')
  @Consulta(FlujoSchema)
  flujo(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.tesoreria.flujo(s, FlujoSchema.parse(consulta));
  }

  /* ------------------------------------------------------------ conciliación */

  @Requiere('tesoreria.conciliar')
  @Get('movimientos/:id/candidatos')
  candidatos(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.conciliacion.candidatos(s, parsearId(id));
  }

  @Requiere('tesoreria.conciliar')
  @HttpCode(200)
  @Post('conciliaciones/confirmar')
  @Cuerpo(ConfirmarSchema)
  confirmar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.conciliacion.confirmar(s, ConfirmarSchema.parse(cuerpo).ids);
  }

  @Requiere('tesoreria.conciliar')
  @HttpCode(200)
  @Post('movimientos/:id/conciliar')
  @Cuerpo(ConciliarSchema)
  conciliar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.conciliacion.conciliar(s, parsearId(id), ConciliarSchema.parse(cuerpo));
  }

  @Requiere('tesoreria.conciliar')
  @HttpCode(200)
  @Post('conciliaciones/:id/descartar')
  descartar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.conciliacion.descartar(s, parsearId(id));
  }

  @Requiere('tesoreria.conciliar')
  @HttpCode(200)
  @Post('conciliaciones/:id/deshacer')
  deshacer(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.conciliacion.deshacer(s, parsearId(id));
  }

  @Requiere('tesoreria.conciliar')
  @HttpCode(200)
  @Post('movimientos/:id/ignorar')
  @Cuerpo(IgnorarSchema)
  ignorar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.conciliacion.ignorar(s, parsearId(id), IgnorarSchema.parse(cuerpo).motivo);
  }

  /* ------------------------------------------------------------ cheques */

  @Requiere('tesoreria.ver')
  @Get('cheques')
  @Consulta(ListarChequesSchema)
  cheques(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.operaciones.cheques(s, ListarChequesSchema.parse(consulta));
  }

  @Requiere('tesoreria.gestionar')
  @HttpCode(200)
  @Post('cheques/:id/depositar')
  @Cuerpo(DepositarSchema)
  depositar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.operaciones.depositar(s, parsearId(id), DepositarSchema.parse(cuerpo ?? {}));
  }

  @Requiere('tesoreria.gestionar')
  @HttpCode(200)
  @Post('cheques/:id/protestar')
  @Cuerpo(ProtestarSchema)
  protestar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.operaciones.protestar(s, parsearId(id), ProtestarSchema.parse(cuerpo));
  }

  /* ------------------------------------------------------------ rendiciones */

  @Requiere('tesoreria.ver')
  @Get('rendiciones')
  rendiciones(@SesionActual() s: Sesion) {
    return this.operaciones.rendiciones(s);
  }

  @Requiere('tesoreria.ver')
  @Get('rendiciones/:id')
  rendicion(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.operaciones.rendicion(s, parsearId(id));
  }

  @Requiere('tesoreria.gestionar')
  @Post('rendiciones')
  @Cuerpo(RendicionSchema)
  crearRendicion(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.operaciones.crearRendicion(s, RendicionSchema.parse(cuerpo));
  }

  @Requiere('tesoreria.gestionar')
  @Post('rendiciones/:id/gastos')
  @Cuerpo(GastoSchema)
  agregarGasto(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.operaciones.agregarGasto(s, parsearId(id), GastoSchema.parse(cuerpo));
  }

  @Requiere('tesoreria.gestionar')
  @Delete('rendiciones/:id/gastos/:gastoId')
  quitarGasto(@SesionActual() s: Sesion, @Param('id') id: string, @Param('gastoId') gastoId: string) {
    return this.operaciones.quitarGasto(s, parsearId(id), parsearId(gastoId));
  }

  @Requiere('tesoreria.gestionar')
  @HttpCode(200)
  @Post('rendiciones/:id/rendir')
  @Cuerpo(RendirSchema)
  rendir(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.operaciones.rendir(s, parsearId(id), RendirSchema.parse(cuerpo ?? {}));
  }

  @Requiere('tesoreria.gestionar')
  @HttpCode(200)
  @Post('rendiciones/:id/cerrar')
  @Cuerpo(CerrarRendicionSchema)
  cerrar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.operaciones.cerrar(s, parsearId(id), CerrarRendicionSchema.parse(cuerpo ?? {}));
  }

  /** Reposición de caja chica: lo mismo que cerrar su rendición. */
  @Requiere('tesoreria.gestionar')
  @HttpCode(200)
  @Post('rendiciones/:id/reponer')
  @Cuerpo(CerrarRendicionSchema)
  reponer(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.operaciones.cerrar(s, parsearId(id), CerrarRendicionSchema.parse(cuerpo ?? {}));
  }

  /* ------------------------------------------------------------ créditos e inversiones */

  @Requiere('tesoreria.ver')
  @Get('creditos')
  creditos(@SesionActual() s: Sesion) {
    return this.operaciones.creditos(s);
  }

  @Requiere('tesoreria.ver')
  @Get('creditos/:id')
  credito(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.operaciones.credito(s, parsearId(id));
  }

  @Requiere('tesoreria.gestionar')
  @Post('creditos')
  @Cuerpo(CreditoSchema)
  crearCredito(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.operaciones.crearCredito(s, CreditoSchema.parse(cuerpo));
  }

  @Requiere('tesoreria.gestionar')
  @HttpCode(200)
  @Post('creditos/:id/cuotas/:n/pagar')
  @Cuerpo(PagarCuotaSchema)
  pagarCuota(@SesionActual() s: Sesion, @Param('id') id: string, @Param('n') n: string, @Body() cuerpo: unknown) {
    return this.operaciones.pagarCuota(s, parsearId(id), NumeroCuota.parse(n), PagarCuotaSchema.parse(cuerpo ?? {}));
  }

  @Requiere('tesoreria.ver')
  @Get('inversiones')
  inversiones(@SesionActual() s: Sesion) {
    return this.operaciones.inversiones(s);
  }

  @Requiere('tesoreria.gestionar')
  @Post('inversiones')
  @Cuerpo(InversionSchema)
  crearInversion(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.operaciones.crearInversion(s, InversionSchema.parse(cuerpo));
  }

  @Requiere('tesoreria.gestionar')
  @HttpCode(200)
  @Post('inversiones/:id/rescatar')
  @Cuerpo(RescatarSchema)
  rescatar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.operaciones.rescatar(s, parsearId(id), RescatarSchema.parse(cuerpo));
  }
}

@ApiTags('Tesorería')
@Controller('nominas')
export class NominasController {
  constructor(private readonly nominas: NominasService) {}

  @Requiere('pagos.crear')
  @Get()
  @Consulta(ListarNominasSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.nominas.listar(s, ListarNominasSchema.parse(consulta));
  }

  @Requiere('pagos.crear')
  @Get(':id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.nominas.obtener(s, parsearId(id));
  }

  @Requiere('pagos.crear')
  @Post()
  @Cuerpo(NominaSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.nominas.crear(s, NominaSchema.parse(cuerpo));
  }

  @Requiere('pagos.crear')
  @HttpCode(200)
  @Post(':id/anular')
  anular(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.nominas.anular(s, parsearId(id));
  }

  @Requiere('nominas.aprobar')
  @HttpCode(200)
  @Post(':id/aprobar')
  async aprobar(@SesionActual() s: Sesion, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const r = await this.nominas.aprobar(s, parsearId(id));
    if ('porAprobar' in r) res.status(202);
    return r;
  }

  @Requiere('pagos.crear')
  @Get(':id/archivo')
  async archivo(@SesionActual() s: Sesion, @Param('id') id: string, @Query('formato') formato?: string) {
    const a = await this.nominas.archivo(s, parsearId(id), formato || 'generico');
    return new StreamableFile(Buffer.from(a.contenido, 'utf8'), { type: a.tipoContenido, disposition: `attachment; filename="${a.nombre}"` });
  }
}
