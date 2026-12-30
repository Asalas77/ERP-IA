import { Consulta, Cuerpo } from '../comun/documentacion';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Ip, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Publico, Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import {
  ClienteSchema, CuadraturaSchema, EmpresaSchema, paginaDe, PingSchema, ProductoSchema, StockRespuestaSchema, SucursalesSchema,
} from './esquemas';
import { ConEtag } from './etag';
import { PaginaSchema } from './formas';
import { FechaSchema, IntegracionService, StockSchema } from './integracion.service';
import { ConexionSchema, EditarLlaveSchema, IntegracionesService, ListaSchema, NuevaLlaveSchema } from './integraciones.service';
import { Integracion, LlaveActual, LlaveIntegracion } from './llave.guard';
import { esSistema, PERMISOS_INTEGRACION, Sistema } from './permisos';
import { WebhooksService } from './webhooks.service';
import { EncabezadosWebhook, RespuestaIntegracion } from './documentacion-integracion';
import { ListarEntregasSchema, NuevaSuscripcionSchema, EditarSuscripcionSchema, SuscripcionesService } from './suscripciones.service';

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
  @ConEtag()
  clientePorRut(@LlaveActual() l: LlaveIntegracion, @Param('rut') rut: string) {
    return this.integracion.clientePorRut(l, rut);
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
  constructor(
    private readonly integraciones: IntegracionesService,
    private readonly suscripciones: SuscripcionesService,
  ) {}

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

  /** Cambia quién responde por la llave, su nombre, sus permisos o desde dónde se usa. La llave sigue siendo la misma. */
  @Patch('llaves/:id')
  @Cuerpo(EditarLlaveSchema)
  editarLlave(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.integraciones.editarLlave(s, parsearId(id), EditarLlaveSchema.parse(cuerpo));
  }

  /** Las personas activas que pueden responder por una llave, con los permisos que les darían. */
  @Get('responsables')
  responsables(@SesionActual() s: Sesion) {
    return this.integraciones.responsables(s);
  }

  /* ------------------------------------------------------------------ webhooks a cualquier dirección */

  @Get('eventos')
  catalogoEventos() {
    return this.suscripciones.catalogo();
  }

  @Get('suscripciones')
  listarSuscripciones(@SesionActual() s: Sesion) {
    return this.suscripciones.listar(s);
  }

  /** Devuelve el secreto con que se firma, esta única vez. */
  @Post('suscripciones')
  @Cuerpo(NuevaSuscripcionSchema)
  crearSuscripcion(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.suscripciones.crear(s, NuevaSuscripcionSchema.parse(cuerpo));
  }

  /** `activa: false` la pausa y `activa: true` la reactiva. */
  @Patch('suscripciones/:id')
  @Cuerpo(EditarSuscripcionSchema)
  editarSuscripcion(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.suscripciones.editar(s, parsearId(id), EditarSuscripcionSchema.parse(cuerpo));
  }

  @HttpCode(204)
  @Delete('suscripciones/:id')
  async eliminarSuscripcion(@SesionActual() s: Sesion, @Param('id') id: string) {
    await this.suscripciones.eliminar(s, parsearId(id));
  }

  /** Secreto nuevo, que se muestra una sola vez. Durante 24 horas cada aviso va firmado con los dos. */
  @Post('suscripciones/:id/rotar-secreto')
  rotarSecretoSuscripcion(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.suscripciones.rotarSecreto(s, parsearId(id));
  }

  /** Envía un evento `ping`. */
  @Post('suscripciones/:id/probar')
  probarSuscripcion(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.suscripciones.probar(s, parsearId(id));
  }

  @Get('suscripciones/:id/entregas')
  @Consulta(ListarEntregasSchema)
  entregas(@SesionActual() s: Sesion, @Param('id') id: string, @Query() query: unknown) {
    return this.suscripciones.entregas(s, parsearId(id), ListarEntregasSchema.parse(query));
  }

  @HttpCode(200)
  @Post('suscripciones/:id/entregas/:eventoId/reenviar')
  reenviarEntrega(@SesionActual() s: Sesion, @Param('id') id: string, @Param('eventoId') eventoId: string) {
    return this.suscripciones.reenviar(s, parsearId(id), parsearId(eventoId));
  }

  /** Reenvía lo que no se entregó en los últimos días (Configuración › Parámetros). */
  @HttpCode(200)
  @Post('suscripciones/:id/reenviar-pendientes')
  reenviarPendientes(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.suscripciones.reenviarPendientes(s, parsearId(id));
  }
}
