import { Body, Controller, Get, HttpCode, Ip, NotFoundException, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Publico, Requiere, type Sesion, SesionActual } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import {
  AbrirMesaSchema, AgotadoSchema, AprobarSchema, ConfiguracionMesasSchema, CrearMesasSchema, EditarMesaSchema, MesasService, MotivoSchema, MoverSchema, PedidoMozoSchema, SucursalSchema,
} from './mesas.service';
import { DispositivoSchema, LlamarSchema, PedidoQrSchema, QrService } from './qr.service';
import { DeSucursal } from '../permisos/sucursales';

/** Mesas de restaurante: configuración con sus QR, atención del mozo y cuenta abierta. */
@ApiTags('Mesas')
@Controller('mesas')
export class MesasController {
  constructor(private readonly mesas: MesasService) {}

  @Requiere('mesas.atender')
  @Get()
  @Consulta(SucursalSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.mesas.listar(s, SucursalSchema.parse(consulta).sucursalId);
  }

  @Requiere('configuracion.editar')
  @Post()
  @Cuerpo(CrearMesasSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.mesas.crear(s, CrearMesasSchema.parse(cuerpo));
  }

  @Requiere('configuracion.editar')
  @Get('configuracion')
  configuracion(@SesionActual() s: Sesion) {
    return this.mesas.configuracion(s);
  }

  @Requiere('configuracion.editar')
  @Put('configuracion')
  @Cuerpo(ConfiguracionMesasSchema)
  configurar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.mesas.configurar(s, ConfiguracionMesasSchema.parse(cuerpo));
  }

  @Requiere('mesas.atender')
  @Get('carta')
  @Consulta(SucursalSchema)
  carta(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.mesas.carta(s, SucursalSchema.parse(consulta).sucursalId);
  }

  /** Saca un producto de la carta por hoy, o lo devuelve, sin desactivarlo. */
  @Requiere('mesas.atender')
  @HttpCode(200)
  @Post('agotados')
  @Cuerpo(AgotadoSchema)
  agotado(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.mesas.marcarAgotado(s, AgotadoSchema.parse(cuerpo));
  }

  @Requiere('mesas.atender')
  @DeSucursal('mesas_cuentas')
  @Get('cuentas/:id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.mesas.obtener(s, parsearId(id));
  }

  @Requiere('mesas.atender')
  @HttpCode(200)
  @DeSucursal('mesas_cuentas')
  @Post('cuentas/:id/pedidos')
  @Cuerpo(PedidoMozoSchema)
  pedir(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.mesas.pedir(s, parsearId(id), PedidoMozoSchema.parse(cuerpo));
  }

  /** Da por atendido el llamado de la mesa. */
  @Requiere('mesas.atender')
  @HttpCode(200)
  @DeSucursal('mesas_cuentas')
  @Post('cuentas/:id/atender')
  atender(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.mesas.atender(s, parsearId(id));
  }

  /** Queda como el mozo de la mesa. */
  @Requiere('mesas.atender')
  @HttpCode(200)
  @DeSucursal('mesas_cuentas')
  @Post('cuentas/:id/tomar')
  tomar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.mesas.tomar(s, parsearId(id));
  }

  @Requiere('mesas.atender')
  @HttpCode(200)
  @DeSucursal('mesas_cuentas')
  @Post('cuentas/:id/mover')
  @Cuerpo(MoverSchema)
  mover(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.mesas.mover(s, parsearId(id), MoverSchema.parse(cuerpo).mesaId);
  }

  @Requiere('mesas.atender')
  @HttpCode(200)
  @DeSucursal('mesas_cuentas')
  @Post('cuentas/:id/liberar')
  liberar(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.mesas.liberar(s, parsearId(id));
  }

  /** Aprueba el pedido de un comensal; con `lineas`, corregido. */
  @Requiere('mesas.atender')
  @HttpCode(200)
  @DeSucursal('mesas_pedidos')
  @Post('pedidos/:id/aprobar')
  @Cuerpo(AprobarSchema)
  aprobar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.mesas.aprobar(s, parsearId(id), AprobarSchema.parse(cuerpo ?? {}));
  }

  @Requiere('mesas.atender')
  @HttpCode(200)
  @DeSucursal('mesas_pedidos')
  @Post('pedidos/:id/rechazar')
  @Cuerpo(MotivoSchema)
  rechazar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.mesas.rechazar(s, parsearId(id), MotivoSchema.parse(cuerpo).motivo);
  }

  @Requiere('mesas.atender')
  @HttpCode(200)
  @DeSucursal('mesas_pedidos')
  @Post('pedidos/:id/anular')
  @Cuerpo(MotivoSchema)
  anular(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.mesas.anular(s, parsearId(id), MotivoSchema.parse(cuerpo).motivo);
  }

  @Requiere('configuracion.editar')
  @DeSucursal('mesas')
  @Patch(':id')
  @Cuerpo(EditarMesaSchema)
  editar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.mesas.editar(s, parsearId(id), EditarMesaSchema.parse(cuerpo));
  }

  @Requiere('mesas.atender')
  @DeSucursal('mesas')
  @Post(':id/abrir')
  @Cuerpo(AbrirMesaSchema)
  abrir(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.mesas.abrir(s, parsearId(id), AbrirMesaSchema.parse(cuerpo ?? {}));
  }
}

const codigoDe = (texto: string) => {
  const c = texto.toUpperCase();
  if (!/^[A-Z2-9]{12}$/.test(c)) throw new NotFoundException('Este código ya no sirve: pide ayuda al personal del local');
  return c;
};

/** Lo que usa el celular de un comensal, con el código del QR de su mesa. */
@ApiTags('Mesas')
@Controller('qr')
export class QrController {
  constructor(private readonly qr: QrService) {}

  @Publico()
  @Get(':codigo')
  carta(@Param('codigo') codigo: string, @Ip() ip: string) {
    const c = codigoDe(codigo);
    this.qr.limitar('leer', ip, c);
    return this.qr.carta(c);
  }

  @Publico()
  @Get(':codigo/pedidos')
  @Consulta(DispositivoSchema)
  misPedidos(@Param('codigo') codigo: string, @Query() consulta: unknown, @Ip() ip: string) {
    const c = codigoDe(codigo);
    this.qr.limitar('leer', ip, c);
    return this.qr.misPedidos(c, DispositivoSchema.parse(consulta).dispositivo);
  }

  @Publico()
  @HttpCode(200)
  @Post(':codigo/pedidos')
  @Cuerpo(PedidoQrSchema)
  pedir(@Param('codigo') codigo: string, @Body() cuerpo: unknown, @Ip() ip: string) {
    const c = codigoDe(codigo);
    const d = PedidoQrSchema.parse(cuerpo);
    this.qr.limitar('pedir', ip, c);
    return this.qr.pedir(c, d);
  }

  @Publico()
  @HttpCode(200)
  @Post(':codigo/llamar')
  @Cuerpo(LlamarSchema)
  llamar(@Param('codigo') codigo: string, @Body() cuerpo: unknown, @Ip() ip: string) {
    const c = codigoDe(codigo);
    this.qr.limitar('pedir', ip, c);
    return this.qr.llamar(c, LlamarSchema.parse(cuerpo).para);
  }
}
