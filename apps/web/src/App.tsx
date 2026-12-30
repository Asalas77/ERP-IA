import { type ComponentType, lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { useAuth } from './auth';
import { DialogoAutorizacion, PERMISOS_AUTORIZABLES } from './componentes/Autorizacion';
import { ProveedorConfirmar } from './componentes/Confirmar';
import { ProveedorEdicion } from './componentes/EdicionSimultanea';
import Layout from './componentes/Layout';
import Login from './paginas/Login';
import { LimiteErrores } from './componentes/LimiteErrores';
import { NoEncontrada, SinPermiso } from './paginas/Borde';
import { useSegundoFactorPendiente } from './segundoFactor';
import { SubirVentas } from './sin-conexion/Franja';

// Cada página se descarga la primera vez que se abre: el punto de venta no carga la contabilidad, ni al revés.
const Inicio = lazy(() => import('./paginas/Inicio'));
const NuevaEmpresa = lazy(() => import('./paginas/NuevaEmpresa'));
const Ayuda = lazy(() => import('./paginas/ayuda/Ayuda'));
const Presentacion = lazy(() => import('./paginas/presentacion/Presentacion'));
const Registro = lazy(() => import('./paginas/Registro'));
const Recuperar = lazy(() => import('./paginas/Recuperar'));
const Restablecer = lazy(() => import('./paginas/Restablecer'));
const Propinas = lazy(() => import('./paginas/ventas/Propinas'));
const Mesas = lazy(() => import('./paginas/mesas/Mesas'));
const Comensal = lazy(() => import('./paginas/mesas/Comensal'));
const ConfigMesas = lazy(() => import('./paginas/config/Mesas'));
const Cocina = lazy(() => import('./paginas/pos/Cocina'));
const Pos = lazy(() => import('./paginas/pos/Pos'));
const Categorias = lazy(() => import('./paginas/productos/Categorias'));
const Importar = lazy(() => import('./paginas/productos/Importar'));
const Modificadores = lazy(() => import('./paginas/productos/Modificadores'));
const Producto = lazy(() => import('./paginas/productos/Producto'));
const Productos = lazy(() => import('./paginas/productos/Productos'));
const ConfigAuditoria = lazy(() => import('./paginas/config/Auditoria'));
const ConfigEmpresa = lazy(() => import('./paginas/config/Empresa'));
const ConfigFacturacion = lazy(() => import('./paginas/config/Facturacion'));
const ConfigIntegraciones = lazy(() => import('./paginas/config/Integraciones'));
const ConfigMonedas = lazy(() => import('./paginas/config/Monedas'));
const Clientes = lazy(() => import('./paginas/ventas/Clientes'));
const Cotizacion = lazy(() => import('./paginas/ventas/Cotizacion'));
const Cotizaciones = lazy(() => import('./paginas/ventas/Cotizaciones'));
const Documentos = lazy(() => import('./paginas/ventas/Documentos'));
const VentasSinConexion = lazy(() => import('./paginas/ventas/SinConexion'));
const Compra = lazy(() => import('./paginas/compras/Compra'));
const Compras = lazy(() => import('./paginas/compras/Compras'));
const CuentasPorPagar = lazy(() => import('./paginas/compras/CuentasPorPagar'));
const Devolucion = lazy(() => import('./paginas/compras/Devolucion'));
const Devoluciones = lazy(() => import('./paginas/compras/Devoluciones'));
const NuevaDevolucion = lazy(() => import('./paginas/compras/NuevaDevolucion'));
const NuevaCompra = lazy(() => import('./paginas/compras/NuevaCompra'));
const Orden = lazy(() => import('./paginas/compras/Orden'));
const Ordenes = lazy(() => import('./paginas/compras/Ordenes'));
const Contratos = lazy(() => import('./paginas/contratos/Contratos'));
const Contrato = lazy(() => import('./paginas/contratos/Contrato'));
const Recurrentes = lazy(() => import('./paginas/recurrentes/Recurrentes'));
const Recurrente = lazy(() => import('./paginas/recurrentes/Recurrente'));
const Solicitudes = lazy(() => import('./paginas/compras/Solicitudes'));
const Solicitud = lazy(() => import('./paginas/compras/Solicitud'));
const CotizacionesProveedores = lazy(() => import('./paginas/compras/CotizacionesProveedores'));
const CotizacionProveedores = lazy(() => import('./paginas/compras/CotizacionProveedores'));
const Proveedores = lazy(() => import('./paginas/compras/Proveedores'));
const ComprasSugeridas = lazy(() => import('./paginas/produccion/ComprasSugeridas'));
const OrdenProduccion = lazy(() => import('./paginas/produccion/OrdenProduccion'));
const OrdenesProduccion = lazy(() => import('./paginas/produccion/OrdenesProduccion'));
const Receta = lazy(() => import('./paginas/produccion/Receta'));
const Recetas = lazy(() => import('./paginas/produccion/Recetas'));
const Variaciones = lazy(() => import('./paginas/produccion/Variaciones'));
const Importacion = lazy(() => import('./paginas/importaciones/Importacion'));
const Importaciones = lazy(() => import('./paginas/importaciones/Importaciones'));
const Exportacion = lazy(() => import('./paginas/exportaciones/Exportacion'));
const Exportaciones = lazy(() => import('./paginas/exportaciones/Exportaciones'));
const NuevaExportacion = lazy(() => import('./paginas/exportaciones/NuevaExportacion'));
const Apertura = lazy(() => import('./paginas/contabilidad/Apertura'));
const Asiento = lazy(() => import('./paginas/contabilidad/Asiento'));
const Asientos = lazy(() => import('./paginas/contabilidad/Asientos'));
const Balance = lazy(() => import('./paginas/contabilidad/Balance'));
const CentrosCosto = lazy(() => import('./paginas/contabilidad/CentrosCosto'));
const Cuentas = lazy(() => import('./paginas/contabilidad/Cuentas'));
const Determinacion = lazy(() => import('./paginas/contabilidad/Determinacion'));
const Diario = lazy(() => import('./paginas/contabilidad/Diario'));
const Mayor = lazy(() => import('./paginas/contabilidad/Mayor'));
const NuevoAsiento = lazy(() => import('./paginas/contabilidad/NuevoAsiento'));
const Cierre = lazy(() => import('./paginas/contabilidad/Cierre'));
const Estados = lazy(() => import('./paginas/contabilidad/Estados'));
const Mapeo = lazy(() => import('./paginas/contabilidad/Mapeo'));
const Politicas = lazy(() => import('./paginas/contabilidad/Politicas'));
const Ajustes = lazy(() => import('./paginas/contabilidad/Ajustes'));
const DiferenciasCambio = lazy(() => import('./paginas/contabilidad/DiferenciasCambio'));
const IngresosDiferidos = lazy(() => import('./paginas/contabilidad/IngresosDiferidos'));
const Notas = lazy(() => import('./paginas/contabilidad/Notas'));
const Transicion = lazy(() => import('./paginas/contabilidad/Transicion'));
const Arrendamiento = lazy(() => import('./paginas/ifrs/Arrendamiento'));
const Arrendamientos = lazy(() => import('./paginas/ifrs/Arrendamientos'));
const HechosPosteriores = lazy(() => import('./paginas/ifrs/HechosPosteriores'));
const Indemnizaciones = lazy(() => import('./paginas/ifrs/Indemnizaciones'));
const Inversion = lazy(() => import('./paginas/ifrs/Inversion'));
const Inversiones = lazy(() => import('./paginas/ifrs/Inversiones'));
const GrupoConsolidacion = lazy(() => import('./paginas/consolidacion/Grupo'));
const GruposConsolidacion = lazy(() => import('./paginas/consolidacion/Grupos'));
const Activo = lazy(() => import('./paginas/activos/Activo'));
const Activos = lazy(() => import('./paginas/activos/Activos'));
const ClasesActivo = lazy(() => import('./paginas/activos/Clases'));
const Depreciacion = lazy(() => import('./paginas/activos/Depreciacion'));
const Presupuesto = lazy(() => import('./paginas/presupuestos/Presupuesto'));
const Presupuestos = lazy(() => import('./paginas/presupuestos/Presupuestos'));
const RealContraPresupuesto = lazy(() => import('./paginas/presupuestos/Control'));
const ResumenContable = lazy(() => import('./paginas/contabilidad/Resumen'));
const Banco = lazy(() => import('./paginas/tesoreria/Banco'));
const Cheques = lazy(() => import('./paginas/tesoreria/Cheques'));
const Conciliacion = lazy(() => import('./paginas/tesoreria/Conciliacion'));
const Financiamiento = lazy(() => import('./paginas/tesoreria/Financiamiento'));
const Flujo = lazy(() => import('./paginas/tesoreria/Flujo'));
const Nomina = lazy(() => import('./paginas/tesoreria/Nomina'));
const Nominas = lazy(() => import('./paginas/tesoreria/Nominas'));
const Rendicion = lazy(() => import('./paginas/tesoreria/Rendicion'));
const Rendiciones = lazy(() => import('./paginas/tesoreria/Rendiciones'));
const Tesoreria = lazy(() => import('./paginas/tesoreria/Tesoreria'));
const Cobros = lazy(() => import('./paginas/cobranza/Cobros'));
const CuentasPorCobrar = lazy(() => import('./paginas/cobranza/CuentasPorCobrar'));
const FichaCliente = lazy(() => import('./paginas/cobranza/FichaCliente'));
const EstadoCuenta = lazy(() => import('./paginas/cobranza/EstadoCuenta'));
const AvisosCobranza = lazy(() => import('./paginas/cobranza/Avisos'));
const ConfigTributaria = lazy(() => import('./paginas/impuestos/Configuracion'));
const Dj1879 = lazy(() => import('./paginas/impuestos/Dj1879'));
const F22 = lazy(() => import('./paginas/impuestos/F22'));
const F29 = lazy(() => import('./paginas/impuestos/F29'));
const F29Lista = lazy(() => import('./paginas/impuestos/F29Lista'));
const Honorarios = lazy(() => import('./paginas/impuestos/Honorarios'));
const LibrosImpuestos = lazy(() => import('./paginas/impuestos/Libros'));
const Rcv = lazy(() => import('./paginas/impuestos/Rcv'));
const Renta = lazy(() => import('./paginas/impuestos/Renta'));
const Bandeja = lazy(() => import('./paginas/reportes/Bandeja'));
const Meses = lazy(() => import('./paginas/reportes/Meses'));
const Sueldos = lazy(() => import('./paginas/tesoreria/Sueldos'));
const Indicadores = lazy(() => import('./paginas/reportes/Indicadores'));
const Margen = lazy(() => import('./paginas/reportes/Margen'));
const ConfigRoles = lazy(() => import('./paginas/config/Roles'));
const ConfigParametros = lazy(() => import('./paginas/config/Parametros'));
const ConfigCorreos = lazy(() => import('./paginas/config/Correos'));
const ConfigCampos = lazy(() => import('./paginas/config/CamposPropios'));
const ConfigSucursales = lazy(() => import('./paginas/config/Sucursales'));
const ConfigUsuarios = lazy(() => import('./paginas/config/Usuarios'));
const CambioObligatorio = lazy(() => import('./paginas/cuenta/CambioObligatorio'));
const Invitaciones = lazy(() => import('./paginas/cuenta/Invitaciones'));
const Autorizaciones = lazy(() => import('./paginas/cuenta/Autorizaciones'));
const MiCuenta = lazy(() => import('./paginas/cuenta/MiCuenta'));
const SegundoFactorObligatorio = lazy(() => import('./paginas/cuenta/SegundoFactorObligatorio'));
const Aprobaciones = lazy(() => import('./paginas/aprobaciones/Aprobaciones'));
const Aprobacion = lazy(() => import('./paginas/aprobaciones/Aprobacion'));
const ConfigAprobaciones = lazy(() => import('./paginas/config/Aprobaciones'));
const Listas = lazy(() => import('./paginas/precios/Listas'));
const ListaPrecios = lazy(() => import('./paginas/precios/Lista'));
const Promociones = lazy(() => import('./paginas/precios/Promociones'));
const Promocion = lazy(() => import('./paginas/precios/Promocion'));
const Traslados = lazy(() => import('./paginas/inventario/Traslados'));
const Traslado = lazy(() => import('./paginas/inventario/Traslado'));
const OrdenesServicio = lazy(() => import('./paginas/servicio/Ordenes'));
const OrdenServicio = lazy(() => import('./paginas/servicio/Orden'));
const Series = lazy(() => import('./paginas/inventario/Series'));
const DetalleSerie = lazy(async () => ({ default: (await import('./paginas/inventario/Series')).DetalleSerie }));
const Ubicaciones = lazy(() => import('./paginas/inventario/Ubicaciones'));
const Ubicacion = lazy(() => import('./paginas/inventario/Ubicacion'));
const Pronosticos = lazy(() => import('./paginas/inventario/Pronosticos'));
const Preparaciones = lazy(() => import('./paginas/pedidos/Preparaciones'));
const Preparacion = lazy(() => import('./paginas/pedidos/Preparacion'));
const Vencimientos = lazy(() => import('./paginas/inventario/Vencimientos'));
const Lote = lazy(() => import('./paginas/inventario/Lote'));
const Pedidos = lazy(() => import('./paginas/pedidos/Pedidos'));
const Pedido = lazy(() => import('./paginas/pedidos/Pedido'));
const Despachos = lazy(() => import('./paginas/pedidos/Despachos'));
const Despacho = lazy(() => import('./paginas/pedidos/Despacho'));
const PorFacturar = lazy(() => import('./paginas/pedidos/PorFacturar'));
const ReportesMedida = lazy(() => import('./paginas/medida/Reportes'));
const ReporteMedida = lazy(() => import('./paginas/medida/Reporte'));
const AlertasPropias = lazy(() => import('./paginas/medida/Alertas'));
const Asistente = lazy(() => import('./paginas/asistente/Asistente'));
const ConfigAsistente = lazy(() => import('./paginas/config/Asistente'));

const CARGANDO = <div className="pantalla-carga" role="status">Cargando…</div>;

/** Las páginas dentro del menú tienen su propia espera y su propio límite de errores en Layout. */
/** Ruta, página y permisos: sin permisos basta la sesión; con varios, basta uno. */
type Pagina = [ruta: string, pagina: ComponentType, ...permisos: string[]];

/** Ocupan toda la pantalla, sin el menú lateral. */
const PANTALLA_COMPLETA: Pagina[] = [
  ['pos', Pos, 'ventas.crear'],
  ['cocina', Cocina, 'ventas.crear'],
  ['mesas', Mesas, 'mesas.atender'],
  ['mesas/:cuentaId', Mesas, 'mesas.atender'],
];

const PAGINAS: Pagina[] = [
  ['nueva-empresa', NuevaEmpresa],
  ['mi-cuenta', MiCuenta],
  ['ayuda', Ayuda],
  ['ayuda/:seccion', Ayuda],
  ['autorizaciones', Autorizaciones, ...PERMISOS_AUTORIZABLES],
  ['invitaciones', Invitaciones],
  // Quién ve cada solicitud lo decide la API: quien la pidió, quien la aprueba o quien configura la empresa.
  ['aprobaciones', Aprobaciones],
  ['aprobaciones/:id', Aprobacion],
  ['reportes/meses', Meses, 'reportes.ver'],
  ['sueldos', Sueldos, 'sueldos.gestionar'],
  ['reportes/indicadores', Indicadores, 'reportes.ver'],
  ['reportes/margen', Margen, 'reportes.ver'],
  // La bandeja solo exige sesión: la API filtra las empresas donde el rol tiene contabilidad.ver.
  ['reportes/bandeja', Bandeja],
  ['reportes/medida', ReportesMedida, 'reportes.disenar'],
  ['reportes/medida/nuevo', ReporteMedida, 'reportes.disenar'],
  // Un reporte compartido lo abre cualquiera con permiso sobre sus datos: lo revisa la API.
  ['reportes/medida/:id', ReporteMedida],
  ['alertas', AlertasPropias, 'reportes.disenar'],
  ['asistente', Asistente, 'asistente.usar'],
  ['asistente/:id', Asistente, 'asistente.usar'],
  ['productos', Productos],
  ['productos/categorias', Categorias],
  ['productos/modificadores', Modificadores],
  ['productos/nuevo', Producto, 'productos.editar'],
  ['productos/importar', Importar, 'productos.editar'],
  ['productos/:id', Producto],
  ['precios/listas', Listas, 'precios.editar'],
  ['precios/listas/:id', ListaPrecios, 'precios.editar'],
  ['precios/promociones', Promociones, 'precios.editar'],
  ['precios/promociones/:id', Promocion, 'precios.editar'],
  ['inventario/traslados', Traslados, 'stock.trasladar'],
  ['inventario/traslados/:id', Traslado, 'stock.trasladar'],
  ['inventario/vencimientos', Vencimientos, 'stock.ajustar'],
  ['inventario/ubicaciones', Ubicaciones, 'stock.ajustar', 'stock.trasladar', 'ventas.crear'],
  ['inventario/ubicaciones/:id', Ubicacion, 'stock.ajustar', 'stock.trasladar', 'ventas.crear'],
  ['inventario/pronosticos', Pronosticos, 'compras.editar'],
  ['pedidos/preparacion', Preparaciones, 'pedidos.preparar'],
  ['pedidos/preparacion/:id', Preparacion, 'pedidos.preparar'],
  ['servicio', OrdenesServicio, 'servicio.gestionar'],
  ['servicio/nueva', OrdenServicio, 'servicio.gestionar'],
  ['servicio/:id', OrdenServicio, 'servicio.gestionar'],
  ['inventario/series', Series, 'ventas.crear', 'stock.ajustar'],
  ['inventario/series/:id', DetalleSerie, 'ventas.crear', 'stock.ajustar'],
  ['inventario/lotes/:id', Lote, 'stock.ajustar'],
  ['clientes', Clientes],
  ['propinas', Propinas, 'propinas.entregar'],
  ['pedidos', Pedidos, 'pedidos.ver'],
  ['pedidos/nuevo', Pedido, 'pedidos.crear'],
  ['pedidos/:id', Pedido, 'pedidos.ver'],
  ['despachos', Despachos, 'pedidos.ver'],
  ['despachos/por-facturar', PorFacturar, 'pedidos.facturar'],
  ['despachos/:id', Despacho, 'pedidos.ver'],
  ['cotizaciones', Cotizaciones, 'ventas.crear'],
  ['cotizaciones/:id', Cotizacion, 'ventas.crear'],
  ['documentos', Documentos, 'documentos.leer'],
  ['ventas-sin-conexion', VentasSinConexion, 'reportes.ver'],
  ['exportaciones', Exportaciones, 'documentos.leer'],
  ['exportaciones/nueva', NuevaExportacion, 'ventas.crear'],
  ['exportaciones/:id', Exportacion, 'documentos.leer'],
  ['compras', Compras, 'compras.ver'],
  ['compras/nueva', NuevaCompra, 'compras.editar'],
  // «sugeridas» es una ruta fija: React Router la prefiere a «compras/:id».
  ['compras/sugeridas', ComprasSugeridas, 'compras.ver'],
  ['compras/:id', Compra, 'compras.ver'],
  ['devoluciones-proveedor', Devoluciones, 'compras.ver'],
  ['devoluciones-proveedor/nueva', NuevaDevolucion, 'compras.editar'],
  ['devoluciones-proveedor/:id', Devolucion, 'compras.ver'],
  ['proveedores', Proveedores, 'compras.ver'],
  // «venta» y «compra» son la misma lista; la ficha se abre por su id.
  // Las direcciones con que llegan los avisos.
  ['contratos', Contratos, 'pedidos.ver', 'compras.ver'],
  ['compras/solicitudes/:id', Solicitud, 'compras.solicitar', 'compras.ver'],
  ['contratos/nuevo', Contrato, 'contratos.gestionar'],
  ['contratos/:id', Contrato, 'pedidos.ver', 'compras.ver'],
  ['contratos/lista/venta', Contratos, 'pedidos.ver'],
  ['contratos/lista/compra', Contratos, 'compras.ver'],
  ['recurrentes', Recurrentes, 'recurrentes.gestionar'],
  ['recurrentes/nueva', Recurrente, 'recurrentes.gestionar'],
  ['recurrentes/:id', Recurrente, 'recurrentes.gestionar'],
  ['solicitudes-compra', Solicitudes, 'compras.solicitar', 'compras.ver'],
  ['solicitudes-compra/:id', Solicitud, 'compras.solicitar', 'compras.ver'],
  ['cotizaciones-compra', CotizacionesProveedores, 'compras.ver'],
  ['cotizaciones-compra/nueva', CotizacionProveedores, 'compras.editar'],
  ['cotizaciones-compra/:id', CotizacionProveedores, 'compras.ver'],
  ['ordenes-compra', Ordenes, 'compras.ver'],
  ['ordenes-compra/:id', Orden, 'compras.ver'],
  ['cuentas-por-pagar', CuentasPorPagar, 'compras.ver'],
  ['importaciones', Importaciones, 'compras.ver'],
  ['importaciones/:id', Importacion, 'compras.ver'],
  ['recetas', Recetas, 'recetas.ver'],
  ['recetas/nueva', Receta, 'recetas.editar'],
  ['recetas/:productoId', Receta, 'recetas.ver'],
  ['produccion', OrdenesProduccion, 'produccion.ver'],
  ['produccion/variaciones', Variaciones, 'produccion.ver'],
  ['produccion/:id', OrdenProduccion, 'produccion.ver'],
  ['contabilidad', ResumenContable, 'contabilidad.ver'],
  ['contabilidad/asientos', Asientos, 'contabilidad.ver'],
  ['contabilidad/asientos/nuevo', NuevoAsiento, 'contabilidad.asientos'],
  ['contabilidad/asientos/:id', Asiento, 'contabilidad.ver'],
  ['contabilidad/diario', Diario, 'contabilidad.ver'],
  ['contabilidad/mayor', Mayor, 'contabilidad.ver'],
  ['contabilidad/balance', Balance, 'contabilidad.ver'],
  ['contabilidad/cuentas', Cuentas, 'contabilidad.ver'],
  ['contabilidad/determinacion', Determinacion, 'contabilidad.configurar'],
  ['contabilidad/centros-costo', CentrosCosto, 'contabilidad.configurar'],
  ['contabilidad/cierre', Cierre, 'contabilidad.ver'],
  ['contabilidad/estados', Estados, 'contabilidad.ver'],
  ['contabilidad/politicas', Politicas, 'contabilidad.ver'],
  ['contabilidad/mapeo', Mapeo, 'contabilidad.ver'],
  ['contabilidad/ajustes', Ajustes, 'contabilidad.ver'],
  ['contabilidad/diferencias-cambio', DiferenciasCambio, 'contabilidad.ver'],
  ['contabilidad/ingresos-diferidos', IngresosDiferidos, 'contabilidad.ver'],
  ['contabilidad/notas', Notas, 'contabilidad.ver'],
  ['contabilidad/transicion', Transicion, 'contabilidad.ver'],
  ['contabilidad/arrendamientos', Arrendamientos, 'contabilidad.ver'],
  ['contabilidad/arrendamientos/:id', Arrendamiento, 'contabilidad.ver'],
  ['contabilidad/indemnizaciones', Indemnizaciones, 'contabilidad.ver'],
  ['contabilidad/inversiones', Inversiones, 'contabilidad.ver'],
  ['contabilidad/inversiones/:id', Inversion, 'contabilidad.ver'],
  ['contabilidad/hechos-posteriores', HechosPosteriores, 'contabilidad.ver'],
  ['consolidacion', GruposConsolidacion, 'consolidacion.ver'],
  ['consolidacion/:id', GrupoConsolidacion, 'consolidacion.ver'],
  ['presupuestos', Presupuestos, 'presupuestos.ver'],
  // «control» va antes que «:id» solo por claridad: React Router ya prefiere la ruta fija.
  ['presupuestos/control', RealContraPresupuesto, 'presupuestos.ver'],
  ['presupuestos/:id', Presupuesto, 'presupuestos.ver'],
  ['activos', Activos, 'contabilidad.ver'],
  ['activos/depreciacion', Depreciacion, 'contabilidad.ver'],
  ['activos/clases', ClasesActivo, 'contabilidad.ver'],
  ['activos/:id', Activo, 'contabilidad.ver'],
  ['contabilidad/apertura', Apertura, 'contabilidad.asientos'],
  ['tesoreria', Tesoreria, 'tesoreria.ver'],
  ['tesoreria/cuentas/:id', Banco, 'tesoreria.ver'],
  ['tesoreria/cuentas/:id/conciliacion', Conciliacion, 'tesoreria.ver'],
  ['tesoreria/cheques', Cheques, 'tesoreria.ver'],
  ['tesoreria/rendiciones', Rendiciones, 'tesoreria.ver'],
  ['tesoreria/rendiciones/:id', Rendicion, 'tesoreria.ver'],
  ['tesoreria/financiamiento', Financiamiento, 'tesoreria.ver'],
  ['tesoreria/flujo', Flujo, 'tesoreria.ver'],
  ['tesoreria/nominas', Nominas, 'pagos.crear', 'nominas.aprobar'],
  ['tesoreria/nominas/:id', Nomina, 'pagos.crear', 'nominas.aprobar'],
  ['cobranza', CuentasPorCobrar, 'cobranza.ver'],
  ['cobranza/clientes/:id', FichaCliente, 'cobranza.ver'],
  ['cobranza/clientes/:id/estado-cuenta', EstadoCuenta, 'cobranza.ver'],
  ['cobranza/avisos', AvisosCobranza, 'cobranza.ver'],
  ['cobranza/cobros', Cobros, 'cobranza.ver'],
  ['impuestos', F29Lista, 'impuestos.ver'],
  ['impuestos/f29/:periodo', F29, 'impuestos.ver'],
  ['impuestos/libros', LibrosImpuestos, 'impuestos.ver'],
  ['impuestos/rcv', Rcv, 'impuestos.ver'],
  ['impuestos/honorarios', Honorarios, 'impuestos.ver'],
  ['impuestos/renta', Renta, 'impuestos.ver'],
  ['impuestos/f22', F22, 'impuestos.ver'],
  ['impuestos/dj1879', Dj1879, 'impuestos.ver'],
  ['impuestos/configuracion', ConfigTributaria, 'impuestos.ver'],
  ['configuracion/facturacion', ConfigFacturacion, 'configuracion.editar'],
  ['configuracion/asistente', ConfigAsistente, 'configuracion.editar'],
  ['configuracion/empresa', ConfigEmpresa],
  ['configuracion/sucursales', ConfigSucursales],
  ['configuracion/mesas', ConfigMesas, 'configuracion.editar'],
  // Los tipos de cambio se leen con sesión; editarlos exige configurar la contabilidad.
  ['configuracion/monedas', ConfigMonedas],
  ['configuracion/usuarios', ConfigUsuarios, 'usuarios.gestionar'],
  ['configuracion/roles', ConfigRoles, 'usuarios.gestionar'],
  ['configuracion/aprobaciones', ConfigAprobaciones, 'configuracion.editar'],
  ['configuracion/correos', ConfigCorreos, 'configuracion.editar'],
  ['configuracion/parametros', ConfigParametros, 'configuracion.editar'],
  ['configuracion/campos', ConfigCampos, 'configuracion.editar'],
  ['configuracion/auditoria', ConfigAuditoria, 'auditoria.ver'],
  ['configuracion/integraciones', ConfigIntegraciones, 'integraciones.gestionar'],
];

/** Direcciones antiguas que siguen sirviendo. */
const REDIRECCIONES: [string, string][] = [
  ['contabilidad/periodos', '/contabilidad/cierre'],
  ['config/monedas', '/configuracion/monedas'],
];

/** La página pública de presentación. Una instalación para una sola empresa puede quitarla y partir en el ingreso. */
const CON_PRESENTACION = import.meta.env.VITE_PRESENTACION !== 'no';

export default function App() {
  return (
    <LimiteErrores>
      <ProveedorConfirmar>
        <ProveedorEdicion>
          <Suspense fallback={CARGANDO}>
            <Rutas />
          </Suspense>
        </ProveedorEdicion>
        <DialogoAutorizacion />
        <SubirVentas />
      </ProveedorConfirmar>
    </LimiteErrores>
  );
}

function Rutas() {
  const { yo, cargando, puede } = useAuth();
  const { pathname } = useLocation();
  const segundoFactor = useSegundoFactorPendiente();
  // El QR de una mesa abre la carta a cualquiera, tenga o no una sesión en este celular.
  const mesa = /^\/m\/([A-Za-z0-9]+)\/?$/.exec(pathname);
  if (mesa) return <Comensal codigo={mesa[1].toUpperCase()} />;
  if (cargando) return CARGANDO;

  if (!yo) {
    return (
      <Routes>
        {CON_PRESENTACION && <Route index element={<Presentacion />} />}
        <Route path="/login" element={<Login />} />
        <Route path="/registro" element={<Registro />} />
        <Route path="/recuperar" element={<Recuperar />} />
        <Route path="/restablecer" element={<Restablecer />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  // El enlace del correo sirve aunque en este navegador haya una sesión abierta (puede ser de otra persona).
  if (pathname === '/restablecer') return <Restablecer />;
  // Con una contraseña temporal, la única pantalla es la de cambiarla (la API tampoco atiende nada más).
  if (yo.usuario.debeCambiarClave) return <CambioObligatorio />;
  // Lo mismo si su rol exige el segundo factor y ya pasó el plazo para activarlo.
  if (segundoFactor.pendiente) return <SegundoFactorObligatorio alActivar={segundoFactor.retener} alTerminar={segundoFactor.resolver} />;

  const permitida = ([, , ...permisos]: Pagina) => !permisos.length || permisos.some(puede);
  const ruta = ([path, Pagina]: Pagina) => <Route key={path} path={path} element={<Pagina />} />;
  const completas = PANTALLA_COMPLETA.filter(permitida);
  const paginas = PAGINAS.filter(permitida);
  const sinPermiso = [...PANTALLA_COMPLETA, ...PAGINAS].filter((p) => !permitida(p));

  return (
    <Routes>
      {completas.map(ruta)}
      <Route element={<Layout />}>
        <Route index element={<Inicio />} />
        {paginas.map(ruta)}
        {sinPermiso.map(([path, , ...permisos]) => <Route key={path} path={path} element={<SinPermiso permisos={permisos} />} />)}
        {REDIRECCIONES.map(([path, destino]) => <Route key={path} path={path} element={<Navigate to={destino} replace />} />)}
        {/* Quien ya entró y vuelve a /login no se perdió. */}
        <Route path="login" element={<Navigate to="/" replace />} />
        <Route path="registro" element={<Navigate to="/" replace />} />
        <Route path="recuperar" element={<Navigate to="/mi-cuenta" replace />} />
        <Route path="*" element={<NoEncontrada />} />
      </Route>
    </Routes>
  );
}
