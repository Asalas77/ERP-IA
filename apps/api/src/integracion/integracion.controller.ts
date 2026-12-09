import { Consulta, Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Ip, Param, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Publico, Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { PaginaSchema } from './formas';
import { FechaSchema, IntegracionService, StockSchema } from './integracion.service';
import { ConexionSchema, IntegracionesService, ListaSchema, NuevaLlaveSchema } from './integraciones.service';
import { Integracion, LlaveActual, LlaveIntegracion } from './llave.guard';
import { esSistema, PERMISOS_INTEGRACION, Sistema } from './permisos';
import { WebhooksService } from './webhooks.service';

/**
 * API para otros sistemas (CRMV, RRHH, INVENTARIO), versionada. Se autentica con llave de integración
 * (Authorization: Bearer erpia_live_…), nunca con sesión; los webhooks entrantes, con la firma de la conexión.
 */
@ApiTags('Integraciones')
@Controller('integracion/v1')
export class IntegracionController {
  constructor(
    private readonly integracion: IntegracionService,
    private readonly webhooks: WebhooksService,
  ) {}

  @Integracion()
  @Get('ping')
  ping(@LlaveActual() l: LlaveIntegracion) {
    return this.integracion.ping(l);
  }

  @Integracion('empresa.leer')
  @Get('empresa')
  empresa(@LlaveActual() l: LlaveIntegracion) {
    return this.integracion.empresa(l);
  }

  @Integracion('sucursales.leer')
  @Get('sucursales')
  sucursales(@LlaveActual() l: LlaveIntegracion) {
    return this.integracion.sucursales(l);
  }

  @Integracion('clientes.leer')
  @Get('clientes')
  @Consulta(PaginaSchema)
  clientes(@LlaveActual() l: LlaveIntegracion, @Query() query: unknown) {
    return this.integracion.clientes(l, PaginaSchema.parse(query));
  }

  @Integracion('clientes.leer')
  @Get('clientes/por-rut/:rut')
  clientePorRut(@LlaveActual() l: LlaveIntegracion, @Param('rut') rut: string) {
    return this.integracion.clientePorRut(l, rut);
  }

  @Integracion('clientes.escribir')
  @Put('clientes/por-rut/:rut')
  guardarCliente(
    @LlaveActual() l: LlaveIntegracion,
    @Param('rut') rut: string,
    @Headers('idempotency-key') clave: string | undefined,
    @Body() cuerpo: unknown,
  ) {
    return this.integracion.guardarCliente(l, rut, clave, cuerpo);
  }

  @Integracion('productos.leer')
  @Get('productos')
  @Consulta(PaginaSchema)
  productos(@LlaveActual() l: LlaveIntegracion, @Query() query: unknown) {
    return this.integracion.productos(l, PaginaSchema.parse(query));
  }

  @Integracion('stock.leer')
  @Get('stock')
  @Consulta(StockSchema)
  stock(@LlaveActual() l: LlaveIntegracion, @Query() query: unknown) {
    return this.integracion.stock(l, StockSchema.parse(query));
  }

  @Integracion('empresa.leer')
  @Get('cuadratura')
  cuadratura(@LlaveActual() l: LlaveIntegracion, @Query('fecha') fecha: unknown) {
    return this.integracion.cuadratura(l, FechaSchema.parse(fecha));
  }

  /** Sin sesión ni llave: se autentica con la firma HMAC del secreto de la conexión (ver WebhooksService). */
  @Publico()
  @HttpCode(200)
  @Post('webhooks')
  webhook(@Req() req: Request, @Ip() ip: string) {
    return this.webhooks.recibir(req.headers, req.body, ip);
  }
}

const sistemaDe = (valor: string): Sistema => {
  if (!esSistema(valor)) throw new BadRequestException('Sistema desconocido: usa crmv, rrhh o inventario');
  return valor;
};

/** Configuración › Integraciones. */
@Requiere('integraciones.gestionar')
@ApiTags('Integraciones')
@Controller('integraciones')
export class IntegracionesController {
  constructor(private readonly integraciones: IntegracionesService) {}

  @Get()
  resumen(@SesionActual() s: Sesion) {
    return this.integraciones.resumen(s);
  }

  @Get('alertas')
  alertas(@SesionActual() s: Sesion) {
    return this.integraciones.alertas(s);
  }

  @Get('permisos')
  permisos() {
    return PERMISOS_INTEGRACION;
  }

  @Put('conexiones/:sistema')
  @Cuerpo(ConexionSchema)
  guardarConexion(@SesionActual() s: Sesion, @Param('sistema') sistema: string, @Body() cuerpo: unknown) {
    return this.integraciones.guardarConexion(s, sistemaDe(sistema), ConexionSchema.parse(cuerpo));
  }

  @Post('conexiones/:sistema/rotar-secreto')
  rotarSecreto(@SesionActual() s: Sesion, @Param('sistema') sistema: string) {
    return this.integraciones.rotarSecreto(s, sistemaDe(sistema));
  }

  @Post('conexiones/:sistema/ping')
  ping(@SesionActual() s: Sesion, @Param('sistema') sistema: string) {
    return this.integraciones.ping(s, sistemaDe(sistema));
  }

  @Post('conexiones/:sistema/reintentar')
  reintentar(@SesionActual() s: Sesion, @Param('sistema') sistema: string) {
    return this.integraciones.reintentar(s, sistemaDe(sistema));
  }

  @Get('conexiones/:sistema/eventos')
  @Consulta(ListaSchema)
  eventos(@SesionActual() s: Sesion, @Param('sistema') sistema: string, @Query() query: unknown) {
    return this.integraciones.eventos(s, sistemaDe(sistema), ListaSchema.parse(query));
  }

  @Get('conexiones/:sistema/recibidos')
  @Consulta(ListaSchema)
  recibidos(@SesionActual() s: Sesion, @Param('sistema') sistema: string, @Query() query: unknown) {
    return this.integraciones.recibidos(s, sistemaDe(sistema), ListaSchema.parse(query).limite);
  }

  @Post('llaves')
  @Cuerpo(NuevaLlaveSchema)
  crearLlave(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.integraciones.crearLlave(s, NuevaLlaveSchema.parse(cuerpo));
  }

  @Post('llaves/:id/revocar')
  revocarLlave(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.integraciones.revocarLlave(s, parsearId(id));
  }
}
