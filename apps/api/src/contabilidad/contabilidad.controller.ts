import { BadRequestException, Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import {
  ActualizarCentroSchema, ActualizarCuentaSchema, ActualizarDimensionSchema, ActualizarValorSchema, AperturaSchema, AsientoManualSchema, CentroSchema,
  ContabilidadService, CuentaSchema, DeterminacionSchema, DimensionSchema, ListarAsientosSchema, ListarCuentasSchema, PeriodosSchema, ReabrirSchema,
  RecontabilizarSchema, RecurrenteSchema, ReversarSchema, ValorSchema,
} from './contabilidad.service';
import { BalanceSchema, DiarioSchema, LibrosService, MayorSchema } from './libros.service';

/** Año y mes de la ruta de un período. */
function periodo(anio: string, mes: string): [number, number] {
  const a = Number(anio), m = Number(mes);
  if (!Number.isInteger(a) || a < 2000 || a > 2100 || !Number.isInteger(m) || m < 1 || m > 12) throw new BadRequestException('El período no es válido');
  return [a, m];
}

@Controller('contabilidad')
export class ContabilidadController {
  constructor(
    private readonly contabilidad: ContabilidadService,
    private readonly libros: LibrosService,
  ) {}

  @Requiere('contabilidad.ver')
  @Get('resumen')
  resumen(@SesionActual() s: Sesion) {
    return this.contabilidad.resumen(s);
  }

  /* ------------------------------------------------------------ plan de cuentas y configuración */

  @Requiere('contabilidad.ver')
  @Get('cuentas')
  cuentas(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.contabilidad.listarCuentas(s, ListarCuentasSchema.parse(consulta));
  }

  @Requiere('contabilidad.configurar')
  @Post('cuentas')
  crearCuenta(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.contabilidad.crearCuenta(s, CuentaSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.configurar')
  @Patch('cuentas/:id')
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
  crearCentro(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.contabilidad.crearCentro(s, CentroSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.configurar')
  @Patch('centros-costo/:id')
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
  crearDimension(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.contabilidad.crearDimension(s, DimensionSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.configurar')
  @Patch('dimensiones/:id')
  actualizarDimension(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.contabilidad.actualizarDimension(s, parsearId(id), ActualizarDimensionSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.configurar')
  @Post('dimensiones/:id/valores')
  crearValor(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.contabilidad.crearValor(s, parsearId(id), ValorSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.configurar')
  @Patch('dimension-valores/:id')
  actualizarValor(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.contabilidad.actualizarValor(s, parsearId(id), ActualizarValorSchema.parse(cuerpo));
  }

  /* ------------------------------------------------------------ períodos */

  @Requiere('contabilidad.ver')
  @Get('periodos')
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
  reabrirPeriodo(@SesionActual() s: Sesion, @Param('anio') anio: string, @Param('mes') mes: string, @Body() cuerpo: unknown) {
    const [a, m] = periodo(anio, mes);
    return this.contabilidad.reabrirPeriodo(s, a, m, ReabrirSchema.parse(cuerpo ?? {}));
  }

  /* ------------------------------------------------------------ asientos */

  @Requiere('contabilidad.ver')
  @Get('asientos')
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
  crearAsiento(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.contabilidad.crearAsiento(s, AsientoManualSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.asientos')
  @Post('asientos/:id/reversar')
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
  apertura(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.contabilidad.apertura(s, AperturaSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.asientos')
  @HttpCode(200)
  @Post('recontabilizar')
  recontabilizar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.contabilidad.recontabilizar(s, RecontabilizarSchema.parse(cuerpo));
  }

  /* ------------------------------------------------------------ libros */

  @Requiere('contabilidad.ver')
  @Get('diario')
  diario(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.libros.diario(s, DiarioSchema.parse(consulta));
  }

  @Requiere('contabilidad.ver')
  @Get('mayor')
  mayor(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.libros.mayor(s, MayorSchema.parse(consulta));
  }

  @Requiere('contabilidad.ver')
  @Get('balance')
  balance(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.libros.balance(s, BalanceSchema.parse(consulta));
  }
}
