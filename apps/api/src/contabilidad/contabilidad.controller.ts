import { Consulta, Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { BadRequestException, Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import {
  ActualizarCentroSchema, ActualizarCuentaSchema, ActualizarDimensionSchema, ActualizarValorSchema, AperturaSchema, AsientoManualSchema, CentroSchema,
  ContabilidadService, CuentaSchema, DeterminacionSchema, DimensionSchema, ListarAsientosSchema, ListarCuentasSchema, PeriodosSchema, ReabrirSchema,
  RecontabilizarSchema, RecurrenteSchema, ReversarSchema, ValorSchema,
} from './contabilidad.service';
import { CierreService, ReabrirEjercicioSchema } from './cierre.service';
import { EstadosSchema, EstadosService, MapeoSchema, PoliticaSchema, PoliticasConsultaSchema } from './estados.service';
import { BalanceSchema, DiarioSchema, LibrosService, MayorSchema } from './libros.service';

/** Año y mes de la ruta de un período. */
function periodo(anio: string, mes: string): [number, number] {
  const a = Number(anio), m = Number(mes);
  if (!Number.isInteger(a) || a < 2000 || a > 2100 || !Number.isInteger(m) || m < 1 || m > 12) throw new BadRequestException('El período no es válido');
  return [a, m];
}

@ApiTags('Contabilidad')
@Controller('contabilidad')
export class ContabilidadController {
  constructor(
    private readonly contabilidad: ContabilidadService,
    private readonly libros: LibrosService,
    private readonly cierre: CierreService,
    private readonly estadosFinancieros: EstadosService,
  ) {}

  /** Año de la ruta de un ejercicio. */
  private anio(anio: string): number {
    const a = Number(anio);
    if (!Number.isInteger(a) || a < 2000 || a > 2100) throw new BadRequestException('El año no es válido');
    return a;
  }

  @Requiere('contabilidad.ver')
  @Get('resumen')
  resumen(@SesionActual() s: Sesion) {
    return this.contabilidad.resumen(s);
  }

  /* ------------------------------------------------------------ plan de cuentas y configuración */

  @Requiere('contabilidad.ver')
  @Get('cuentas')
  @Consulta(ListarCuentasSchema)
  cuentas(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.contabilidad.listarCuentas(s, ListarCuentasSchema.parse(consulta));
  }

  @Requiere('contabilidad.configurar')
  @Post('cuentas')
  @Cuerpo(CuentaSchema)
  crearCuenta(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.contabilidad.crearCuenta(s, CuentaSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.configurar')
  @Patch('cuentas/:id')
  @Cuerpo(ActualizarCuentaSchema)
  actualizarCuenta(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.contabilidad.actualizarCuenta(s, parsearId(id), ActualizarCuentaSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.ver')
  @Get('determinacion')
  determinacion(@SesionActual() s: Sesion) {
    return this.contabilidad.listarDeterminacion(s);
  }

  @Requiere('contabilidad.configurar')
  @Put('determinacion')
  @Cuerpo(DeterminacionSchema)
  guardarDeterminacion(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.contabilidad.guardarDeterminacion(s, DeterminacionSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.ver')
  @Get('centros-costo')
  centros(@SesionActual() s: Sesion) {
    return this.contabilidad.listarCentros(s);
  }

  @Requiere('contabilidad.configurar')
  @Post('centros-costo')
  @Cuerpo(CentroSchema)
  crearCentro(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.contabilidad.crearCentro(s, CentroSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.configurar')
  @Patch('centros-costo/:id')
  @Cuerpo(ActualizarCentroSchema)
  actualizarCentro(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.contabilidad.actualizarCentro(s, parsearId(id), ActualizarCentroSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.ver')
  @Get('dimensiones')
  dimensiones(@SesionActual() s: Sesion) {
    return this.contabilidad.listarDimensiones(s);
  }

  @Requiere('contabilidad.configurar')
  @Post('dimensiones')
  @Cuerpo(DimensionSchema)
  crearDimension(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.contabilidad.crearDimension(s, DimensionSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.configurar')
  @Patch('dimensiones/:id')
  @Cuerpo(ActualizarDimensionSchema)
  actualizarDimension(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.contabilidad.actualizarDimension(s, parsearId(id), ActualizarDimensionSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.configurar')
  @Post('dimensiones/:id/valores')
  @Cuerpo(ValorSchema)
  crearValor(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.contabilidad.crearValor(s, parsearId(id), ValorSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.configurar')
  @Patch('dimension-valores/:id')
  @Cuerpo(ActualizarValorSchema)
  actualizarValor(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.contabilidad.actualizarValor(s, parsearId(id), ActualizarValorSchema.parse(cuerpo));
  }

  /* ------------------------------------------------------------ períodos */

  @Requiere('contabilidad.ver')
  @Get('periodos')
  @Consulta(PeriodosSchema)
  periodos(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.contabilidad.listarPeriodos(s, PeriodosSchema.parse(consulta));
  }

  @Requiere('contabilidad.cerrar')
  @HttpCode(200)
  @Post('periodos/:anio/:mes/cerrar')
  cerrarPeriodo(@SesionActual() s: Sesion, @Param('anio') anio: string, @Param('mes') mes: string) {
    return this.contabilidad.cerrarPeriodo(s, ...periodo(anio, mes));
  }

  @Requiere('contabilidad.reabrir')
  @HttpCode(200)
  @Post('periodos/:anio/:mes/reabrir')
  @Cuerpo(ReabrirSchema)
  reabrirPeriodo(@SesionActual() s: Sesion, @Param('anio') anio: string, @Param('mes') mes: string, @Body() cuerpo: unknown) {
    const [a, m] = periodo(anio, mes);
    return this.contabilidad.reabrirPeriodo(s, a, m, ReabrirSchema.parse(cuerpo ?? {}));
  }

  @Requiere('contabilidad.ver')
  @Get('cierre/:anio/:mes')
  estadoCierre(@SesionActual() s: Sesion, @Param('anio') anio: string, @Param('mes') mes: string) {
    return this.contabilidad.estadoCierre(s, ...periodo(anio, mes));
  }

  /* ------------------------------------------------------------ ejercicios (cierre anual) */

  @Requiere('contabilidad.ver')
  @Get('ejercicios')
  ejercicios(@SesionActual() s: Sesion) {
    return this.cierre.listar(s);
  }

  @Requiere('contabilidad.cerrar')
  @HttpCode(200)
  @Post('ejercicios/:anio/cerrar')
  cerrarEjercicio(@SesionActual() s: Sesion, @Param('anio') anio: string) {
    return this.cierre.cerrar(s, this.anio(anio));
  }

  @Requiere('contabilidad.reabrir')
  @HttpCode(200)
  @Post('ejercicios/:anio/reabrir')
  @Cuerpo(ReabrirEjercicioSchema)
  reabrirEjercicio(@SesionActual() s: Sesion, @Param('anio') anio: string, @Body() cuerpo: unknown) {
    return this.cierre.reabrir(s, this.anio(anio), ReabrirEjercicioSchema.parse(cuerpo ?? {}));
  }

  /* ------------------------------------------------------------ políticas, mapeo y estados financieros */

  @Requiere('contabilidad.ver')
  @Get('politicas')
  @Consulta(PoliticasConsultaSchema)
  politicas(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.estadosFinancieros.politicas(s, PoliticasConsultaSchema.parse(consulta));
  }

  @Requiere('contabilidad.politicas')
  @Put('politicas')
  @Cuerpo(PoliticaSchema)
  guardarPolitica(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.estadosFinancieros.guardarPolitica(s, PoliticaSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.ver')
  @Get('mapeo-eeff')
  mapeo(@SesionActual() s: Sesion) {
    return this.estadosFinancieros.mapeo(s);
  }

  @Requiere('contabilidad.politicas')
  @Put('mapeo-eeff/:cuentaId')
  @Cuerpo(MapeoSchema)
  guardarMapeo(@SesionActual() s: Sesion, @Param('cuentaId') cuentaId: string, @Body() cuerpo: unknown) {
    return this.estadosFinancieros.guardarMapeo(s, parsearId(cuentaId), MapeoSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.ver')
  @Get('estados')
  @Consulta(EstadosSchema)
  estados(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.estadosFinancieros.estados(s, EstadosSchema.parse(consulta));
  }

  @Requiere('contabilidad.ver')
  @Get('estados.csv')
  @Consulta(EstadosSchema)
  async estadosCsv(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    const a = await this.estadosFinancieros.estadosCsv(s, EstadosSchema.parse(consulta));
    return new StreamableFile(Buffer.from(a.contenido, 'utf8'), { type: 'text/csv; charset=utf-8', disposition: `attachment; filename="${a.nombre}"` });
  }

  /* ------------------------------------------------------------ asientos */

  @Requiere('contabilidad.ver')
  @Get('asientos')
  @Consulta(ListarAsientosSchema)
  asientos(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.contabilidad.listarAsientos(s, ListarAsientosSchema.parse(consulta));
  }

  @Requiere('contabilidad.ver')
  @Get('asientos/:id')
  asiento(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.contabilidad.obtenerAsiento(s, parsearId(id));
  }

  @Requiere('contabilidad.asientos')
  @Post('asientos')
  @Cuerpo(AsientoManualSchema)
  crearAsiento(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.contabilidad.crearAsiento(s, AsientoManualSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.asientos')
  @Post('asientos/:id/reversar')
  @Cuerpo(ReversarSchema)
  reversar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.contabilidad.reversar(s, parsearId(id), ReversarSchema.parse(cuerpo ?? {}));
  }

  @Requiere('contabilidad.ver')
  @Get('recurrentes')
  recurrentes(@SesionActual() s: Sesion) {
    return this.contabilidad.listarRecurrentes(s);
  }

  @Requiere('contabilidad.asientos')
  @Post('recurrentes')
  @Cuerpo(RecurrenteSchema)
  crearRecurrente(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.contabilidad.crearRecurrente(s, RecurrenteSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.asientos')
  @HttpCode(200)
  @Post('recurrentes/:id/desactivar')
  desactivarRecurrente(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.contabilidad.desactivarRecurrente(s, parsearId(id));
  }

  @Requiere('contabilidad.asientos')
  @Post('apertura')
  @Cuerpo(AperturaSchema)
  apertura(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.contabilidad.apertura(s, AperturaSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.asientos')
  @HttpCode(200)
  @Post('recontabilizar')
  @Cuerpo(RecontabilizarSchema)
  recontabilizar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.contabilidad.recontabilizar(s, RecontabilizarSchema.parse(cuerpo));
  }

  /* ------------------------------------------------------------ libros */

  @Requiere('contabilidad.ver')
  @Get('diario')
  @Consulta(DiarioSchema)
  diario(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.libros.diario(s, DiarioSchema.parse(consulta));
  }

  @Requiere('contabilidad.ver')
  @Get('mayor')
  @Consulta(MayorSchema)
  mayor(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.libros.mayor(s, MayorSchema.parse(consulta));
  }

  @Requiere('contabilidad.ver')
  @Get('balance')
  @Consulta(BalanceSchema)
  balance(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.libros.balance(s, BalanceSchema.parse(consulta));
  }
}
