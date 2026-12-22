import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { BeneficiosService, EditarTrabajadorSchema, IndemnizacionesConsultaSchema, SupuestosSchema, TrabajadorSchema } from './beneficios.service';

/**
 * Indemnización por años de servicio (hito C9.3, NIC 19). La provisión la registra el ajuste IFRS mensual
 * 'indemnizacion' (Contabilidad › Ajustes IFRS), solo en el libro IFRS.
 */
@ApiTags('Beneficios a los empleados')
@Controller('beneficios/indemnizaciones')
export class BeneficiosController {
  constructor(private readonly beneficios: BeneficiosService) {}

  /** Supuestos vigentes, trabajadores con su cálculo al `hasta` (por defecto hoy), total y advertencias. */
  @Requiere('contabilidad.ver')
  @Get()
  @Consulta(IndemnizacionesConsultaSchema)
  obtener(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.beneficios.obtener(s, IndemnizacionesConsultaSchema.parse(consulta).hasta);
  }

  /** Agrega supuestos al historial. */
  @Requiere('contabilidad.ajustes')
  @Put('supuestos')
  @Cuerpo(SupuestosSchema)
  guardarSupuestos(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.beneficios.guardarSupuestos(s, SupuestosSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.ajustes')
  @Post('trabajadores')
  @Cuerpo(TrabajadorSchema)
  crearTrabajador(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.beneficios.crearTrabajador(s, TrabajadorSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.ajustes')
  @Put('trabajadores/:id')
  @Cuerpo(EditarTrabajadorSchema)
  editarTrabajador(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.beneficios.editarTrabajador(s, parsearId(id), EditarTrabajadorSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.ajustes')
  @HttpCode(204)
  @Delete('trabajadores/:id')
  async eliminarTrabajador(@SesionActual() s: Sesion, @Param('id') id: string) {
    await this.beneficios.eliminarTrabajador(s, parsearId(id));
  }
}
