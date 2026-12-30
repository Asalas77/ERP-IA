import { Consulta, Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { CreditoClienteSchema } from '../clientes/clientes';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import {
  AntiguedadSchema, CalcularInteresesSchema, CastigarSchema, CederSchema, CobranzaService, EmitirInteresesSchema, PagadaPorDeudorSchema, VentasCobranzaSchema,
} from './cobranza.service';
import { AnularUsoSchema } from '../comun/anticipos';
import { AnticiposClienteService, AplicarAnticipoClienteSchema, DevolverAnticipoClienteSchema, ListarAnticiposClienteSchema } from './anticipos.service';
import { CobroSchema, CobrosService, ListarCobrosSchema } from './cobros.service';
import { DeSucursal, SoloLee } from '../permisos/sucursales';

const AnularSchema = z.object({ motivo: z.string().trim().min(3).max(120).default('Anulado por el usuario') });

@ApiTags('Cobranza')
@Controller()
export class CobranzaController {
  constructor(
    private readonly cobranza: CobranzaService,
    private readonly cobros: CobrosService,
    private readonly anticipos: AnticiposClienteService,
  ) {}

  @Requiere('cobranza.ver')
  @Get('cobranza/antiguedad')
  @Consulta(AntiguedadSchema)
  antiguedad(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.cobranza.antiguedad(s, AntiguedadSchema.parse(consulta));
  }

  @Requiere('cobranza.ver')
  @Get('cobranza/clientes/:id')
  ficha(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.cobranza.ficha(s, parsearId(id));
  }

  @Requiere('credito.autorizar')
  @Put('cobranza/clientes/:id/credito')
  @Cuerpo(CreditoClienteSchema)
  credito(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.cobranza.credito(s, parsearId(id), CreditoClienteSchema.parse(cuerpo));
  }

  @Requiere('cobranza.ver')
  @Get('cobranza/ventas')
  @Consulta(VentasCobranzaSchema)
  ventas(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.cobranza.ventas(s, VentasCobranzaSchema.parse(consulta));
  }

  @Requiere('cobros.crear')
  @HttpCode(200)
  @SoloLee()
  @Post('cobranza/intereses/calcular')
  @Consulta(CalcularInteresesSchema)
  calcularIntereses(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.cobranza.calcularIntereses(s, CalcularInteresesSchema.parse(consulta));
  }

  @Requiere('cobros.crear')
  @Post('cobranza/intereses/emitir')
  @Cuerpo(EmitirInteresesSchema)
  emitirIntereses(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.cobranza.emitirIntereses(s, EmitirInteresesSchema.parse(cuerpo));
  }

  @Requiere('cobros.crear')
  @HttpCode(200)
  @DeSucursal('ventas')
  @Post('cobranza/ventas/:id/castigar')
  @Cuerpo(CastigarSchema)
  castigar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.cobranza.castigar(s, parsearId(id), CastigarSchema.parse(cuerpo));
  }

  @Requiere('cobros.crear')
  @HttpCode(200)
  @DeSucursal('ventas')
  @Post('cobranza/ventas/:id/ceder')
  @Cuerpo(CederSchema)
  ceder(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.cobranza.ceder(s, parsearId(id), CederSchema.parse(cuerpo));
  }

  @Requiere('cobros.crear')
  @HttpCode(200)
  @DeSucursal('cesiones')
  @Post('cobranza/cesiones/:id/pagada-por-deudor')
  @Cuerpo(PagadaPorDeudorSchema)
  pagadaPorDeudor(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.cobranza.pagadaPorDeudor(s, parsearId(id), PagadaPorDeudorSchema.parse(cuerpo ?? {}));
  }

  /* ------------------------------------------------------------ cobros */

  @Requiere('cobranza.ver')
  @Get('cobros')
  @Consulta(ListarCobrosSchema)
  listarCobros(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.cobros.listar(s, ListarCobrosSchema.parse(consulta));
  }

  /** Lo que cada cliente tiene a su favor y de qué cobros viene. */
  @Requiere('cobranza.ver')
  @Get('cobros/anticipos')
  @Consulta(ListarAnticiposClienteSchema)
  listarAnticipos(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.anticipos.listar(s, ListarAnticiposClienteSchema.parse(consulta));
  }

  @Requiere('cobros.crear')
  @Post('cobros/anticipos/aplicar')
  @Cuerpo(AplicarAnticipoClienteSchema)
  aplicarAnticipo(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.anticipos.aplicar(s, AplicarAnticipoClienteSchema.parse(cuerpo));
  }

  @Requiere('cobros.crear')
  @Post('cobros/anticipos/devolver')
  @Cuerpo(DevolverAnticipoClienteSchema)
  devolverAnticipo(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.anticipos.devolver(s, DevolverAnticipoClienteSchema.parse(cuerpo));
  }

  @Requiere('cobros.crear')
  @HttpCode(200)
  @DeSucursal('usos_anticipo_cliente')
  @Post('cobros/anticipos/usos/:id/anular')
  @Cuerpo(AnularUsoSchema)
  anularUsoAnticipo(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.anticipos.anular(s, parsearId(id), AnularUsoSchema.parse(cuerpo).motivo);
  }

  @Requiere('cobranza.ver')
  @DeSucursal('cobros')
  @Get('cobros/:id')
  obtenerCobro(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.cobros.obtener(s, parsearId(id));
  }

  @Requiere('cobros.crear')
  @Post('cobros')
  @Cuerpo(CobroSchema)
  crearCobro(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.cobros.crear(s, CobroSchema.parse(cuerpo));
  }

  @Requiere('cobros.crear')
  @HttpCode(200)
  @DeSucursal('cobros')
  @Post('cobros/:id/anular')
  @Cuerpo(AnularSchema)
  anularCobro(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.cobros.anular(s, parsearId(id), AnularSchema.parse(cuerpo ?? {}).motivo);
  }
}
