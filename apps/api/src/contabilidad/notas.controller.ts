import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { EmitirNotasSchema, NotasConsultaSchema, NotasService, NotaTextoSchema, ReabrirNotasSchema } from './notas.service';
import { TransicionSchema, TransicionService } from './transicion.service';

@ApiTags('Notas a los estados financieros')
@Controller('contabilidad/notas')
export class NotasController {
  constructor(private readonly notas: NotasService) {}

  @Requiere('contabilidad.ver')
  @Get()
  @Consulta(NotasConsultaSchema)
  obtener(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.notas.obtener(s, NotasConsultaSchema.parse(consulta));
  }

  @Requiere('contabilidad.ajustes')
  @HttpCode(200)
  @Post('emitir')
  @Cuerpo(EmitirNotasSchema)
  emitir(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.notas.emitir(s, EmitirNotasSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.ajustes')
  @HttpCode(200)
  @Post('reabrir')
  @Cuerpo(ReabrirNotasSchema)
  reabrir(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.notas.reabrir(s, ReabrirNotasSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.ajustes')
  @Put(':clave')
  @Cuerpo(NotaTextoSchema)
  editar(@SesionActual() s: Sesion, @Param('clave') clave: string, @Body() cuerpo: unknown) {
    return this.notas.editar(s, clave, NotaTextoSchema.parse(cuerpo));
  }
}

@ApiTags('Transición a IFRS')
@Controller('contabilidad/transicion')
export class TransicionController {
  constructor(private readonly transicion: TransicionService) {}

  @Requiere('contabilidad.ver')
  @Get()
  obtener(@SesionActual() s: Sesion) {
    return this.transicion.obtener(s);
  }

  @Requiere('contabilidad.ajustes')
  @Put()
  @Cuerpo(TransicionSchema)
  guardar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.transicion.guardar(s, TransicionSchema.parse(cuerpo));
  }

  @Requiere('contabilidad.ajustes')
  @HttpCode(200)
  @Post('aplicar')
  aplicar(@SesionActual() s: Sesion) {
    return this.transicion.aplicar(s);
  }
}
