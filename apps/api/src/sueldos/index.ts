import { Body, Controller, Get, HttpCode, Param, Post, type Provider, Query, type Type } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Requiere, type Sesion, SesionActual } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { AnularSueldosSchema, ListaSueldosSchema, PagoSueldosSchema, SueldosSchema, SueldosService } from './sueldos.service';

@ApiTags('Sueldos')
@Controller('sueldos')
export class SueldosController {
  constructor(private readonly sueldos: SueldosService) {}

  /** Los sueldos de un año, con sus pagos y lo que falta pagar. */
  @Requiere('sueldos.gestionar')
  @Get()
  @Consulta(ListaSueldosSchema)
  lista(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.sueldos.lista(s, ListaSueldosSchema.parse(consulta).anio);
  }

  /** Anota los totales de las liquidaciones de un mes y los contabiliza. */
  @Requiere('sueldos.gestionar')
  @HttpCode(200)
  @Post()
  @Cuerpo(SueldosSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.sueldos.crear(s, SueldosSchema.parse(cuerpo));
  }

  @Requiere('sueldos.gestionar')
  @HttpCode(200)
  @Post(':id/anular')
  @Cuerpo(AnularSueldosSchema)
  anular(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.sueldos.anular(s, parsearId(id), AnularSueldosSchema.parse(cuerpo).motivo);
  }

  /** Anota el pago, completo o en partes, de los líquidos o de las imposiciones. */
  @Requiere('sueldos.gestionar')
  @HttpCode(200)
  @Post(':id/pagos')
  @Cuerpo(PagoSueldosSchema)
  pagar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.sueldos.pagar(s, parsearId(id), PagoSueldosSchema.parse(cuerpo));
  }

  @Requiere('sueldos.gestionar')
  @HttpCode(200)
  @Post('pagos/:id/anular')
  @Cuerpo(AnularSueldosSchema)
  anularPago(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.sueldos.anularPago(s, parsearId(id), AnularSueldosSchema.parse(cuerpo).motivo);
  }
}

/** Sueldos del mes y sus pagos. */
export const controladores: Type[] = [SueldosController];
export const proveedores: Provider[] = [SueldosService];
