import './comun/zod-es';
import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { AuditoriaController } from './auditoria/auditoria.controller';
import { AuditoriaService } from './auditoria/auditoria.service';
import { CategoriasController, CategoriasService } from './catalogo/categorias';
import { ImportacionService } from './catalogo/importacion.service';
import { ProductosController } from './catalogo/productos.controller';
import { ProductosService } from './catalogo/productos.service';
import { FotosController, FotosService } from './catalogo/fotos';
import { StockController } from './stock/stock.controller';
import { StockService } from './stock/stock.service';
import { CajaController } from './caja/caja.controller';
import { CotizacionesService } from './caja/cotizaciones.service';
import { DevolucionesService } from './caja/devoluciones.service';
import { EnvasesService } from './caja/envases.service';
import { ComprasController } from './compras/compras.controller';
import { ContabilidadController } from './contabilidad/contabilidad.controller';
import { ContabilidadService } from './contabilidad/contabilidad.service';
import { LibrosService } from './contabilidad/libros.service';
import { CierreService } from './contabilidad/cierre.service';
import { EstadosService } from './contabilidad/estados.service';
import { NotasController, TransicionController } from './contabilidad/notas.controller';
import { NotasService } from './contabilidad/notas.service';
import { TransicionService } from './contabilidad/transicion.service';
import { AjustesController } from './ajustes/ajustes.controller';
import { AjustesService } from './ajustes/ajustes.service';
import { ArrendamientosController } from './arrendamientos/arrendamientos.controller';
import { ArrendamientosService } from './arrendamientos/arrendamientos.service';
import { BeneficiosController } from './beneficios/beneficios.controller';
import { BeneficiosService } from './beneficios/beneficios.service';
import { MonedasController } from './monedas/monedas.controller';
import { MonedasService } from './monedas/monedas.service';
import { DiferenciasCambioController } from './monedas/diferencias.controller';
import { DiferenciasCambioService } from './monedas/diferencias.service';
import { ActivosController } from './activos/activos.controller';
import { ActivosService } from './activos/activos.service';
import { ComprasService } from './compras/compras.service';
import { OrdenesService } from './compras/ordenes.service';
import { AnticiposProveedorService } from './compras/anticipos.service';
import { PagosService } from './compras/pagos.service';
import { ProveedoresController, ProveedoresService } from './compras/proveedores';
import { RestauranteController, RestauranteService } from './restaurante/restaurante';
import { ClientesController, ClientesService } from './clientes/clientes';
import { ApiSiiCliente } from './facturacion/api-sii.cliente';
import { FacturacionController } from './facturacion/facturacion.controller';
import { FacturacionService } from './facturacion/facturacion.service';
import { TurnosService } from './caja/turnos.service';
import { SinConexionService } from './caja/sin-conexion.service';
import { VentasService } from './caja/ventas.service';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { RecuperacionService } from './auth/recuperacion.service';
import { CorreoService } from './correo/correo.service';
import { CuentaService } from './auth/cuenta.service';
import { LimitesAuth } from './auth/limites-auth';
import { SegundoFactorService } from './auth/segundo-factor.service';
import { TokensService } from './auth/tokens.service';
import { crearDb, DbService } from './comun/db.service';
import { SaludController } from './comun/salud.controller';
import { SesionGuard } from './comun/sesion.guard';
import { LimiteSucursalesInterceptor } from './permisos/sucursales';
import { EmpresasController } from './empresas/empresas.controller';
import { ParametrosController } from './parametros/parametros.controller';
import { EmpresasService } from './empresas/empresas.service';
import { RolesController } from './roles/roles.controller';
import { RolesService } from './roles/roles.service';
import { SucursalesController } from './sucursales/sucursales.controller';
import { SucursalesService } from './sucursales/sucursales.service';
import { TrabajosService } from './trabajos/trabajos.service';
import { TrabajosWorker } from './trabajos/trabajos.worker';
import { CuadraturaService } from './integracion/cuadratura.service';
import { ApiEscriturasController, ApiLecturasController } from './integracion/api.controller';
import { EscriturasService } from './integracion/escrituras.service';
import { IntegracionController, IntegracionesController } from './integracion/integracion.controller';
import { IntegracionService } from './integracion/integracion.service';
import { IntegracionesService } from './integracion/integraciones.service';
import { LecturasService } from './integracion/lecturas.service';
import { SuscripcionesService } from './integracion/suscripciones.service';
import { EntregasService, OutboxService } from './integracion/outbox.service';
import { WebhooksService } from './integracion/webhooks.service';
import { UsuariosController } from './usuarios/usuarios.controller';
import { UsuariosService } from './usuarios/usuarios.service';
import { CobranzaController } from './cobranza/cobranza.controller';
import { CobranzaService } from './cobranza/cobranza.service';
import { AnticiposClienteService } from './cobranza/anticipos.service';
import { CobrosService } from './cobranza/cobros.service';
import { ConciliacionService } from './tesoreria/conciliacion.service';
import { NominasService } from './tesoreria/nominas.service';
import { OperacionesTesoreriaService } from './tesoreria/operaciones.service';
import { NominasController, TesoreriaController } from './tesoreria/tesoreria.controller';
import { TesoreriaService } from './tesoreria/tesoreria.service';
import { ImpuestosController } from './impuestos/impuestos.controller';
import { ImpuestosService } from './impuestos/impuestos.service';
import { ParametrosTributariosService } from './impuestos/parametros.service';
import { RcvService } from './impuestos/rcv.service';
import { ImpuestosAnualesController } from './impuestos/anuales.controller';
import { ImpuestosAnualesService } from './impuestos/anuales.service';
import { RentaController } from './renta/renta.controller';
import { RentaService } from './renta/renta.service';
import { BandejaService } from './reportes/bandeja.service';
import { PanelService } from './reportes/panel.service';
import { ReportesController } from './reportes/reportes.controller';
import { ReportesService } from './reportes/reportes.service';
import { ImportacionesController } from './importaciones/importaciones.controller';
import { ImportacionesService } from './importaciones/importaciones.service';
import { PresupuestosController } from './presupuestos/presupuestos.controller';
import { PresupuestosService } from './presupuestos/presupuestos.service';
import { ComprasSugeridasService } from './produccion/compras-sugeridas.service';
import { ProduccionController, RecetasController } from './produccion/produccion.controller';
import { ProduccionService } from './produccion/produccion.service';
import { RecetasService } from './produccion/recetas.service';
import { ExportacionesController } from './exportacion/exportaciones.controller';
import { ExportacionesService } from './exportacion/exportaciones.service';
import { ConsolidacionController } from './consolidacion/consolidacion.controller';
import { ConsolidacionService } from './consolidacion/consolidacion.service';
import { HechosPosterioresController, InversionesController, RevisionesActivosController, XbrlController } from './ifrs/ifrs.controller';
import { HechosPosterioresService } from './ifrs/hechos-posteriores.service';
import { InversionesService } from './ifrs/inversiones.service';
import { RevisionesService } from './ifrs/revisiones.service';
import { XbrlService } from './ifrs/xbrl.service';
// Cada área nueva publica sus controladores y servicios en su propio index.ts.
import * as adjuntos from './adjuntos';
import * as aprobaciones from './aprobaciones';
import * as devolucionesProveedor from './devoluciones-proveedor';
import * as reposicion from './reposicion';
import * as relacionados from './relacionados';
import * as camposPropios from './campos-propios';
import * as contactos from './contactos';
import * as contratos from './contratos';
import * as asistente from './asistente';
import * as autorizaciones from './autorizaciones';
import * as buscador from './buscador';
import * as inventario from './inventario';
import * as servicio from './servicio';
import * as mesas from './mesas';
import * as correos from './correo';
import * as propinas from './propinas';
import * as sueldos from './sueldos';
import * as pedidos from './pedidos';
import * as precios from './precios';
import * as reportesMedida from './reportes-medida';
import * as recurrentes from './recurrentes';
import * as solicitudesCompra from './solicitudes-compra';
import * as ubicaciones from './ubicaciones';

const areas = [reposicion, contactos, contratos, aprobaciones, mesas, propinas, sueldos, precios, inventario, servicio, pedidos, devolucionesProveedor, reportesMedida, asistente, buscador, autorizaciones, adjuntos, relacionados, camposPropios, correos, recurrentes, solicitudesCompra, ubicaciones];

@Module({
  imports: [JwtModule.register({})],
  controllers: [
    SaludController,
    AuthController,
    EmpresasController,
    ParametrosController,
    UsuariosController,
    RolesController,
    SucursalesController,
    AuditoriaController,
    CategoriasController,
    ProductosController,
    FotosController,
    StockController,
    CajaController,
    ClientesController,
    RestauranteController,
    ProveedoresController,
    ComprasController,
    ContabilidadController,
    FacturacionController,
    IntegracionController,
    ApiLecturasController,
    ApiEscriturasController,
    IntegracionesController,
    TesoreriaController,
    NominasController,
    CobranzaController,
    ImpuestosController,
    ImpuestosAnualesController,
    RentaController,
    ActivosController,
    AjustesController,
    ArrendamientosController,
    BeneficiosController,
    MonedasController,
    DiferenciasCambioController,
    NotasController,
    TransicionController,
    ReportesController,
    ImportacionesController,
    PresupuestosController,
    RecetasController,
    ProduccionController,
    ExportacionesController,
    ConsolidacionController,
    RevisionesActivosController,
    InversionesController,
    HechosPosterioresController,
    XbrlController,
    ...areas.flatMap((a) => a.controladores),
  ],
  providers: [
    { provide: DbService, useFactory: crearDb },
    AuditoriaService,
    TokensService,
    LimitesAuth,
    SegundoFactorService,
    AuthService,
    CorreoService,
    RecuperacionService,
    CuentaService,
    EmpresasService,
    UsuariosService,
    RolesService,
    SucursalesService,
    TrabajosService,
    TrabajosWorker,
    CategoriasService,
    ProductosService,
    FotosService,
    ImportacionService,
    StockService,
    TurnosService,
    SinConexionService,
    VentasService,
    CobrosService,
    AnticiposClienteService,
    CobranzaService,
    ConciliacionService,
    TesoreriaService,
    OperacionesTesoreriaService,
    NominasService,
    DevolucionesService,
    EnvasesService,
    CotizacionesService,
    RestauranteService,
    ProveedoresService,
    ComprasService,
    OrdenesService,
    PagosService,
    AnticiposProveedorService,
    ContabilidadService,
    LibrosService,
    CierreService,
    EstadosService,
    ActivosService,
    AjustesService,
    ArrendamientosService,
    BeneficiosService,
    MonedasService,
    DiferenciasCambioService,
    NotasService,
    TransicionService,
    ClientesService,
    ApiSiiCliente,
    FacturacionService,
    OutboxService,
    EntregasService,
    WebhooksService,
    CuadraturaService,
    IntegracionService,
    LecturasService,
    EscriturasService,
    IntegracionesService,
    SuscripcionesService,
    ImpuestosService,
    ParametrosTributariosService,
    RcvService,
    RentaService,
    ImpuestosAnualesService,
    ReportesService,
    PanelService,
    BandejaService,
    ImportacionesService,
    PresupuestosService,
    RecetasService,
    ProduccionService,
    ComprasSugeridasService,
    ExportacionesService,
    ConsolidacionService,
    RevisionesService,
    InversionesService,
    HechosPosterioresService,
    XbrlService,
    ...areas.flatMap((a) => a.proveedores),
    { provide: APP_GUARD, useClass: SesionGuard },
    { provide: APP_INTERCEPTOR, useClass: LimiteSucursalesInterceptor },
  ],
})
export class AppModule {}
