import { Consulta, Cuerpo } from '../comun/documentacion';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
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
import {
  ClienteSchema, CuadraturaSchema, EmpresaSchema, EncabezadoIdempotencia, EncabezadosWebhook, PingSchema, ProductoSchema,
  RespuestaIntegracion, StockRespuestaSchema, SucursalesSchema, paginaDe,
} from './documentacion-integracion';
import { GuardarClienteSchema } from './integracion.service';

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
  @ApiOperation({ summary: 'Probar la llave: devuelve la empresa y los permisos' })
  @RespuestaIntegracion(PingSchema)
  ping(@LlaveActual() l: LlaveIntegracion) {
    return this.integracion.ping(l);
  }

  @Integracion('empresa.leer')
  @Get('empresa')
  @ApiOperation({ summary: 'Datos de la empresa de la llave' })
  @RespuestaIntegracion(EmpresaSchema)
  empresa(@LlaveActual() l: LlaveIntegracion) {
    return this.integracion.empresa(l);
  }

  @Integracion('sucursales.leer')
  @Get('sucursales')
  @ApiOperation({ summary: 'Sucursales de la empresa' })
  @RespuestaIntegracion(SucursalesSchema)
  sucursales(@LlaveActual() l: LlaveIntegracion) {
    return this.integracion.sucursales(l);
  }

  @Integracion('clientes.leer')
  @Get('clientes')
  @ApiOperation({ summary: 'Clientes, por fecha de actualización y con cursor (sincronización incremental)' })
  @RespuestaIntegracion(paginaDe(ClienteSchema))
  @Consulta(PaginaSchema)
  clientes(@LlaveActual() l: LlaveIntegracion, @Query() query: unknown) {
    return this.integracion.clientes(l, PaginaSchema.parse(query));
  }

  @Integracion('clientes.leer')
  @Get('clientes/por-rut/:rut')
  @ApiOperation({ summary: 'Un cliente por su RUT' })
  @RespuestaIntegracion(ClienteSchema, { 404: 'No hay un cliente con ese RUT' })
  clientePorRut(@LlaveActual() l: LlaveIntegracion, @Param('rut') rut: string) {
    return this.integracion.clientePorRut(l, rut);
  }

  @Integracion('clientes.escribir')
  @Put('clientes/por-rut/:rut')
  @ApiOperation({ summary: 'Crear o actualizar un cliente por RUT; los campos que no vienen no se tocan' })
  @EncabezadoIdempotencia()
  @Cuerpo(GuardarClienteSchema)
  @RespuestaIntegracion(ClienteSchema, { 409: 'La Idempotency-Key ya se usó en otra petición' })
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
  @ApiOperation({ summary: 'Productos con precio y códigos de barra, por fecha de actualización y con cursor' })
  @RespuestaIntegracion(paginaDe(ProductoSchema))
  @Consulta(PaginaSchema)
  productos(@LlaveActual() l: LlaveIntegracion, @Query() query: unknown) {
    return this.integracion.productos(l, PaginaSchema.parse(query));
  }

  @Integracion('stock.leer')
  @Get('stock')
  @ApiOperation({ summary: 'Stock y costo promedio por producto y sucursal (hasta 5.000 filas)' })
  @RespuestaIntegracion(StockRespuestaSchema)
  @Consulta(StockSchema)
  stock(@LlaveActual() l: LlaveIntegracion, @Query() query: unknown) {
    return this.integracion.stock(l, StockSchema.parse(query));
  }

  @Integracion('empresa.leer')
  @Get('cuadratura')
  @ApiOperation({ summary: 'Totales de un día para la cuadratura nocturna' })
  @ApiQuery({ name: 'fecha', required: true, description: 'AAAA-MM-DD, en hora de Chile' })
  @RespuestaIntegracion(CuadraturaSchema)
  cuadratura(@LlaveActual() l: LlaveIntegracion, @Query('fecha') fecha: unknown) {
    return this.integracion.cuadratura(l, FechaSchema.parse(fecha));
  }

  /** Sin sesión ni llave: se autentica con la firma HMAC del secreto de la conexión (ver WebhooksService). */
  @Publico()
  @HttpCode(200)
  @Post('webhooks')
  @ApiOperation({ summary: 'Recibir un evento de otro sistema (firmado con el secreto de la conexión, sin llave)' })
  @EncabezadosWebhook()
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
