import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { useAuth } from '../auth';
import { PERMISOS_AUTORIZABLES } from './Autorizacion';
import { useUsaAprobaciones } from '../paginas/aprobaciones/consultas';
import { consultaBandeja } from '../paginas/reportes/consultas';
import {
  IconoAsistente,
  IconoAyuda,
  IconoBalanza,
  IconoCaja,
  IconoCalendario,
  IconoCamion,
  IconoCampana,
  IconoCarro,
  IconoCheck,
  IconoCorreo,
  IconoEmpresa,
  IconoEscudo,
  IconoEtiqueta,
  IconoGrafico,
  IconoHistorial,
  IconoInicio,
  IconoLibro,
  IconoPlato,
  IconoSubir,
  IconoSucursal,
  IconoTuerca,
  IconoUsuarios,
} from './Iconos';

export interface ItemMenu {
  a: string;
  texto: string;
  icono: ReactNode;
  /** Si se indica, el ítem solo aparece para quien tiene ese permiso (con varios, basta uno). */
  permiso?: string | string[];
  /** false: también queda marcado en las subpáginas (por ejemplo, el detalle de un producto). */
  exacto?: boolean;
  /** Si se indica, el ítem solo aparece en empresas de esos rubros. */
  rubros?: string[];
  /** Rubros que casi nunca lo usan: ahí queda aparte (se busca o se pide), salvo que la empresa ya tenga algo en esa página. */
  pocoComun?: string[];
  /** Lo calcula useMenu: la barra lateral no lo muestra de entrada. */
  aparte?: boolean;
  /** Muestra datos de toda la empresa: no aparece a quien está limitado a algunas sucursales. */
  empresa?: boolean;
  /** La bandeja del contador no depende del rol en la empresa activa, sino de las demás empresas del usuario. */
  bandeja?: boolean;
  /** Depende de que la instalación envíe correos: si no, solo lo ve quien puede activarlos. */
  correo?: boolean;
  /** Solo para quien tiene algo que ver con las aprobaciones. Lleva la cuenta de lo que espera su decisión. */
  aprobaciones?: boolean;
  /** Otras palabras con que se busca (sin tildes). */
  palabras?: string;
}

/** Cada área tiene su color y su dibujo (estilos-color.css): ayudan a ubicarse, pero el nombre siempre está escrito. */
export type Area =
  | 'inicio' | 'reportes' | 'ventas' | 'empresas' | 'precios' | 'compras' | 'produccion' | 'tesoreria' | 'cobranza' | 'impuestos' | 'contabilidad' | 'inventario' | 'configuracion';

export interface GrupoMenu {
  grupo?: string;
  area: Area;
  items: ItemMenu[];
}

export const MENU: GrupoMenu[] = [
  {
    area: 'inicio',
    items: [
      { a: '/', texto: 'Inicio', icono: <IconoInicio />, palabras: 'panel resumen tablero principal' },
      { a: '/asistente', texto: 'Asistente', icono: <IconoAsistente />, permiso: 'asistente.usar', exacto: false, palabras: 'ia inteligencia artificial preguntar chat' },
      { a: '/aprobaciones', texto: 'Aprobaciones', icono: <IconoCheck />, aprobaciones: true, exacto: false, palabras: 'aprobar rechazar solicitud pendiente visto bueno etapas mis solicitudes' },
      { a: '/ayuda', texto: 'Ayuda', icono: <IconoAyuda />, exacto: false, palabras: 'manual instrucciones como se usa guia tutorial soporte' },
    ],
  },
  {
    grupo: 'Reportes',
    area: 'reportes',
    items: [
      { a: '/reportes/meses', texto: 'Mes a mes', icono: <IconoCalendario />, permiso: 'reportes.ver', empresa: true, palabras: 'periodos mensual comparar meses resultado ventas ano' },
      { a: '/reportes/indicadores', texto: 'Indicadores', icono: <IconoBalanza />, permiso: 'reportes.ver', empresa: true, palabras: 'kpi razones liquidez rentabilidad' },
      { a: '/reportes/margen', texto: 'Margen por producto', icono: <IconoEtiqueta />, permiso: 'reportes.ver', palabras: 'ganancia utilidad costo rentabilidad' },
      { a: '/reportes/medida', texto: 'Reportes a medida', icono: <IconoGrafico />, permiso: 'reportes.disenar', exacto: false, palabras: 'informe consulta excel exportar' },
      { a: '/alertas', texto: 'Mis alertas', icono: <IconoCampana />, permiso: 'reportes.disenar', palabras: 'avisame notificacion aviso' },
      { a: '/reportes/bandeja', texto: 'Bandeja del contador', icono: <IconoHistorial />, bandeja: true, palabras: 'clientes contador empresas' },
    ],
  },
  {
    grupo: 'Ventas',
    area: 'ventas',
    items: [
      { a: '/pos', texto: 'Punto de venta', icono: <IconoCarro />, permiso: 'ventas.crear', palabras: 'pos caja vender cobrar boleta turno' },
      { a: '/mesas', texto: 'Mesas', icono: <IconoPlato />, permiso: 'mesas.atender', exacto: false, rubros: ['restaurante'], palabras: 'mozo garzon comensal pedido qr cuenta aprobar' },
      { a: '/cocina', texto: 'Pantalla de cocina', icono: <IconoPlato />, permiso: 'ventas.crear', rubros: ['restaurante'], palabras: 'comandas platos' },
      { a: '/propinas', texto: 'Propinas', icono: <IconoUsuarios />, permiso: 'propinas.entregar', rubros: ['restaurante'], palabras: 'mozo garzon reparto entregar repartir personal' },
      { a: '/cotizaciones', texto: 'Cotizaciones', icono: <IconoEtiqueta />, permiso: 'ventas.crear', exacto: false, rubros: ['ferreteria', 'minimarket', 'botilleria'], palabras: 'presupuesto para cliente' },
      { a: '/servicio', texto: 'Servicio técnico', icono: <IconoTuerca />, permiso: 'servicio.gestionar', exacto: false, rubros: ['ferreteria', 'minimarket'], palabras: 'reparacion taller garantia equipo postventa' },
      { a: '/documentos', texto: 'Documentos', icono: <IconoHistorial />, permiso: 'documentos.leer', palabras: 'boletas facturas notas de credito sii pdf folio' },
      { a: '/ventas-sin-conexion', texto: 'Ventas sin conexión', icono: <IconoHistorial />, permiso: 'reportes.ver', palabras: 'offline internet corte caja revisar diferencia' },
      { a: '/exportaciones', pocoComun: ['restaurante', 'minimarket', 'botilleria'], texto: 'Exportaciones', icono: <IconoSubir />, permiso: 'documentos.leer', exacto: false, palabras: 'factura exportacion aduana dus' },
      { a: '/contratos/lista/venta', pocoComun: ['restaurante', 'minimarket', 'botilleria'], texto: 'Contratos de venta', icono: <IconoLibro />, permiso: 'pedidos.ver', palabras: 'contrato marco precio pactado convenio' },
      { a: '/recurrentes', texto: 'Recurrentes', icono: <IconoCalendario />, permiso: 'recurrentes.gestionar', exacto: false, palabras: 'repetir mensual suscripcion arriendo automatico' },
      { a: '/clientes', texto: 'Clientes', icono: <IconoUsuarios />, palabras: 'rut comprador' },
    ],
  },
  {
    grupo: 'Venta a empresas',
    area: 'empresas',
    items: [
      { a: '/pedidos', pocoComun: ['restaurante'], texto: 'Pedidos', icono: <IconoLibro />, permiso: 'pedidos.ver', exacto: false, palabras: 'orden de venta nota de venta reserva' },
      { a: '/pedidos/preparacion', pocoComun: ['restaurante', 'minimarket'], texto: 'Preparación', icono: <IconoCaja />, permiso: 'pedidos.preparar', exacto: false, palabras: 'preparar pedidos picking bultos bodega' },
      { a: '/despachos', pocoComun: ['restaurante'], texto: 'Guías de despacho', icono: <IconoCamion />, permiso: 'pedidos.ver', exacto: false, palabras: 'despacho entrega transporte chofer patente' },
      { a: '/despachos/por-facturar', pocoComun: ['restaurante'], texto: 'Guías por facturar', icono: <IconoHistorial />, permiso: 'pedidos.facturar', palabras: 'facturar guias fin de mes' },
    ],
  },
  {
    grupo: 'Precios',
    area: 'precios',
    items: [
      { a: '/precios/promociones', texto: 'Promociones', icono: <IconoEtiqueta />, permiso: 'precios.editar', exacto: false, palabras: 'oferta 3x2 2x1 descuento liquidacion' },
      { a: '/precios/listas', pocoComun: ['restaurante'], texto: 'Listas de precios', icono: <IconoLibro />, permiso: 'precios.editar', exacto: false, palabras: 'mayorista precio especial tarifa' },
    ],
  },
  {
    grupo: 'Compras',
    area: 'compras',
    items: [
      { a: '/compras', texto: 'Documentos de proveedores', icono: <IconoHistorial />, permiso: 'compras.ver', exacto: false, palabras: 'facturas recibidas aceptar reclamar gasto' },
      { a: '/solicitudes-compra', texto: 'Solicitudes de compra', icono: <IconoCheck />, permiso: ['compras.solicitar', 'compras.ver'], exacto: false, palabras: 'pedir lo que falta requisicion' },
      { a: '/cotizaciones-compra', texto: 'Cotizaciones a proveedores', icono: <IconoBalanza />, permiso: 'compras.ver', exacto: false, palabras: 'comparar precios adjudicar' },
      { a: '/contratos/lista/compra', pocoComun: ['restaurante', 'minimarket', 'botilleria'], texto: 'Contratos de compra', icono: <IconoLibro />, permiso: 'compras.ver', palabras: 'contrato marco precio pactado convenio' },
      { a: '/ordenes-compra', texto: 'Órdenes de compra', icono: <IconoCarro />, permiso: 'compras.ver', exacto: false, palabras: 'oc pedir recepcion' },
      { a: '/devoluciones-proveedor', texto: 'Devoluciones a proveedores', icono: <IconoCamion />, permiso: 'compras.ver', exacto: false, palabras: 'devolver mercaderia nota de credito guia malo danado vencido' },
      { a: '/importaciones', pocoComun: ['restaurante', 'minimarket'], texto: 'Importaciones', icono: <IconoCaja />, permiso: 'compras.ver', exacto: false, palabras: 'din internacion aduana' },
      { a: '/cuentas-por-pagar', texto: 'Cuentas por pagar', icono: <IconoCaja />, permiso: 'compras.ver', palabras: 'deuda proveedores vencimientos anticipo adelanto saldo a favor' },
      { a: '/proveedores', texto: 'Proveedores', icono: <IconoEmpresa />, permiso: 'compras.ver', palabras: 'rut vendedor' },
    ],
  },
  {
    grupo: 'Producción',
    area: 'produccion',
    items: [
      { a: '/recetas', pocoComun: ['ferreteria', 'botilleria'], texto: 'Recetas', icono: <IconoPlato />, permiso: 'recetas.ver', exacto: false, palabras: 'costo insumos ingredientes' },
      { a: '/produccion', pocoComun: ['ferreteria', 'botilleria'], texto: 'Órdenes de producción', icono: <IconoCaja />, permiso: 'produccion.ver', exacto: false, palabras: 'elaborar fabricar' },
      { a: '/produccion/variaciones', pocoComun: ['ferreteria', 'botilleria'], texto: 'Estándar contra real', icono: <IconoBalanza />, permiso: 'produccion.ver', palabras: 'variacion merma desviacion' },
      { a: '/compras/sugeridas', texto: 'Compras sugeridas', icono: <IconoCarro />, permiso: 'compras.ver', palabras: 'reposicion que comprar quiebre stock' },
    ],
  },
  {
    grupo: 'Tesorería',
    area: 'tesoreria',
    items: [
      { a: '/tesoreria', texto: 'Bancos y cuentas', icono: <IconoCaja />, permiso: 'tesoreria.ver', exacto: false, palabras: 'cartola conciliacion saldo' },
      { a: '/tesoreria/flujo', texto: 'Flujo de caja', icono: <IconoCalendario />, permiso: 'tesoreria.ver', palabras: 'proyeccion liquidez' },
      { a: '/tesoreria/cheques', texto: 'Cheques', icono: <IconoEtiqueta />, permiso: 'tesoreria.ver', palabras: 'documentos en cartera' },
      { a: '/tesoreria/rendiciones', texto: 'Caja chica y rendiciones', icono: <IconoHistorial />, permiso: 'tesoreria.ver', exacto: false, palabras: 'gastos fondo por rendir' },
      { a: '/tesoreria/financiamiento', texto: 'Créditos e inversiones', icono: <IconoBalanza />, permiso: 'tesoreria.ver', palabras: 'prestamo deposito a plazo cuotas' },
      { a: '/sueldos', texto: 'Sueldos', icono: <IconoUsuarios />, permiso: 'sueldos.gestionar', palabras: 'remuneraciones liquidaciones personal trabajadores imposiciones previred' },
      { a: '/tesoreria/nominas', texto: 'Nóminas de pago', icono: <IconoLibro />, permiso: ['pagos.crear', 'nominas.aprobar'], exacto: false, palabras: 'pagar proveedores transferencia' },
    ],
  },
  {
    grupo: 'Cobranza',
    area: 'cobranza',
    items: [
      { a: '/cobranza', texto: 'Cuentas por cobrar', icono: <IconoCaja />, permiso: 'cobranza.ver', exacto: false, palabras: 'fiado deuda morosos credito anticipo adelanto saldo a favor' },
      { a: '/cobranza/cobros', texto: 'Cobros', icono: <IconoHistorial />, permiso: 'cobranza.ver', palabras: 'pagos recibidos abono anticipo' },
      { a: '/cobranza/avisos', texto: 'Avisos de cobranza', icono: <IconoCorreo />, permiso: 'cobranza.ver', correo: true, palabras: 'recordatorio correo email morosos vencidas cobrar niveles' },
    ],
  },
  {
    grupo: 'Impuestos',
    area: 'impuestos',
    items: [
      { a: '/impuestos', texto: 'IVA y PPM (F29)', icono: <IconoCalendario />, permiso: 'impuestos.ver', exacto: false, palabras: 'formulario 29 declaracion mensual impuesto' },
      { a: '/impuestos/libros', texto: 'Libros de compras y ventas', icono: <IconoLibro />, permiso: 'impuestos.ver', palabras: 'iva' },
      { a: '/impuestos/rcv', texto: 'Cuadratura con el RCV', icono: <IconoBalanza />, permiso: 'impuestos.ver', palabras: 'registro de compras y ventas sii' },
      { a: '/impuestos/honorarios', texto: 'Boletas de honorarios', icono: <IconoUsuarios />, permiso: 'impuestos.ver', palabras: 'retencion bhe' },
      { a: '/impuestos/renta', texto: 'Renta anual', icono: <IconoBalanza />, permiso: 'impuestos.ver', palabras: 'rli primera categoria impuesto' },
      { a: '/impuestos/f22', texto: 'Formulario 22', icono: <IconoCalendario />, permiso: 'impuestos.ver', palabras: 'operacion renta declaracion anual' },
      { a: '/impuestos/dj1879', texto: 'DJ 1879 (honorarios)', icono: <IconoLibro />, permiso: 'impuestos.ver', palabras: 'declaracion jurada retenciones' },
      { a: '/impuestos/configuracion', texto: 'Configuración tributaria', icono: <IconoTuerca />, permiso: 'impuestos.ver', palabras: 'regimen pro pyme ppm utm' },
    ],
  },
  {
    grupo: 'Contabilidad',
    area: 'contabilidad',
    items: [
      { a: '/contabilidad', texto: 'Resumen', icono: <IconoInicio />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/asientos', texto: 'Asientos', icono: <IconoHistorial />, permiso: 'contabilidad.ver', exacto: false, palabras: 'comprobante voucher manual recurrente reversa' },
      { a: '/contabilidad/diario', texto: 'Libro diario', icono: <IconoLibro />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/mayor', texto: 'Libro mayor', icono: <IconoLibro />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/balance', texto: 'Balance de 8 columnas', icono: <IconoBalanza />, permiso: 'contabilidad.ver', palabras: 'tributario comprobacion saldos' },
      { a: '/contabilidad/estados', texto: 'Estados financieros', icono: <IconoLibro />, permiso: 'contabilidad.ver', palabras: 'balance general estado de resultados ifrs flujo de efectivo' },
      { a: '/contabilidad/cuentas', texto: 'Plan de cuentas', icono: <IconoEtiqueta />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/determinacion', texto: 'Determinación de cuentas', icono: <IconoTuerca />, permiso: 'contabilidad.configurar' },
      { a: '/contabilidad/centros-costo', texto: 'Centros de costo', icono: <IconoSucursal />, permiso: 'contabilidad.configurar' },
      { a: '/contabilidad/cierre', texto: 'Cierre de mes', icono: <IconoCalendario />, permiso: 'contabilidad.ver', palabras: 'periodo cerrar mes reabrir' },
      { a: '/contabilidad/politicas', texto: 'Políticas contables', icono: <IconoEscudo />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/mapeo', texto: 'Mapeo a estados', icono: <IconoTuerca />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/ajustes', texto: 'Ajustes IFRS', icono: <IconoBalanza />, permiso: 'contabilidad.ver', palabras: 'deterioro provision valor neto realizable' },
      { a: '/contabilidad/diferencias-cambio', texto: 'Diferencias de cambio', icono: <IconoBalanza />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/ingresos-diferidos', texto: 'Ingresos diferidos', icono: <IconoCalendario />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/arrendamientos', texto: 'Arrendamientos', icono: <IconoEmpresa />, permiso: 'contabilidad.ver', exacto: false, palabras: 'ifrs 16 leasing' },
      { a: '/contabilidad/indemnizaciones', texto: 'Indemnizaciones', icono: <IconoUsuarios />, permiso: 'contabilidad.ver', palabras: 'beneficios empleados anos de servicio' },
      { a: '/contabilidad/inversiones', texto: 'Inversiones a valor razonable', icono: <IconoBalanza />, permiso: 'contabilidad.ver', exacto: false },
      { a: '/contabilidad/notas', texto: 'Notas a los estados', icono: <IconoLibro />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/hechos-posteriores', texto: 'Hechos posteriores', icono: <IconoCalendario />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/transicion', texto: 'Transición a IFRS', icono: <IconoEscudo />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/apertura', texto: 'Saldos de apertura', icono: <IconoSubir />, permiso: 'contabilidad.asientos', palabras: 'saldos iniciales migracion' },
    ],
  },
  {
    grupo: 'Consolidación',
    area: 'contabilidad',
    items: [
      { a: '/consolidacion', texto: 'Grupos de empresas', icono: <IconoEmpresa />, permiso: 'consolidacion.ver', exacto: false, palabras: 'matriz filial' },
    ],
  },
  {
    grupo: 'Presupuestos',
    area: 'reportes',
    items: [
      { a: '/presupuestos', texto: 'Presupuestos', icono: <IconoCalendario />, permiso: 'presupuestos.ver', exacto: false, palabras: 'meta plan anual' },
      { a: '/presupuestos/control', texto: 'Real contra presupuesto', icono: <IconoBalanza />, permiso: 'presupuestos.ver' },
    ],
  },
  {
    grupo: 'Activo fijo',
    area: 'contabilidad',
    items: [
      { a: '/activos', texto: 'Activos', icono: <IconoCaja />, permiso: 'contabilidad.ver', exacto: false, palabras: 'maquinaria vehiculos muebles' },
      { a: '/activos/depreciacion', texto: 'Depreciación', icono: <IconoCalendario />, permiso: 'contabilidad.ver' },
      { a: '/activos/clases', texto: 'Clases de activo', icono: <IconoEtiqueta />, permiso: 'contabilidad.ver' },
    ],
  },
  {
    grupo: 'Inventario',
    area: 'inventario',
    items: [
      { a: '/productos', texto: 'Productos', icono: <IconoCaja />, exacto: false, palabras: 'stock catalogo precio articulo sku' },
      { a: '/productos/categorias', texto: 'Categorías', icono: <IconoEtiqueta /> },
      { a: '/productos/modificadores', texto: 'Modificadores', icono: <IconoPlato />, rubros: ['restaurante'] },
      { a: '/productos/importar', texto: 'Importar productos', icono: <IconoSubir />, permiso: 'productos.editar', palabras: 'excel csv planilla carga masiva' },
      { a: '/inventario/traslados', texto: 'Traslados', icono: <IconoCamion />, permiso: 'stock.trasladar', exacto: false, palabras: 'mover bodega sucursal' },
      { a: '/inventario/vencimientos', texto: 'Lotes y vencimientos', icono: <IconoCalendario />, permiso: 'stock.ajustar', palabras: 'caducidad fecha merma trazabilidad' },
      { a: '/inventario/ubicaciones', pocoComun: ['restaurante', 'minimarket'], texto: 'Ubicaciones', icono: <IconoSucursal />, permiso: ['stock.ajustar', 'stock.trasladar', 'ventas.crear'], exacto: false, palabras: 'bodega pasillo estante rack contar reponer mover etiquetas' },
      { a: '/inventario/pronosticos', texto: 'Pronósticos', icono: <IconoCalendario />, permiso: 'compras.editar', palabras: 'venta esperada fiestas temporada reposicion' },
      { a: '/inventario/series', texto: 'Series y garantías', icono: <IconoEtiqueta />, permiso: ['ventas.crear', 'stock.ajustar'], exacto: false, rubros: ['ferreteria', 'minimarket', 'botilleria'], palabras: 'numero de serie imei postventa' },
    ],
  },
  {
    grupo: 'Configuración',
    area: 'configuracion',
    items: [
      { a: '/configuracion/empresa', texto: 'Empresa', icono: <IconoEmpresa />, palabras: 'rut giro razon social logo marca pie reglas autorizacion tope descuento monto aprobacion compras' },
      { a: '/configuracion/sucursales', texto: 'Sucursales y cajas', icono: <IconoSucursal />, palabras: 'local bodega' },
      { a: '/configuracion/mesas', texto: 'Mesas y QR', icono: <IconoPlato />, permiso: 'configuracion.editar', rubros: ['restaurante'], palabras: 'codigo qr carta celular mozo comensal imprimir' },
      { a: '/configuracion/monedas', texto: 'Monedas y tipos de cambio', icono: <IconoEtiqueta />, palabras: 'dolar uf euro utm indicadores mindicador banco central' },
      { a: '/configuracion/facturacion', texto: 'Facturación electrónica', icono: <IconoEscudo />, permiso: 'configuracion.editar', palabras: 'certificado digital caf folios sii' },
      { a: '/configuracion/correos', texto: 'Correos', icono: <IconoCorreo />, permiso: 'configuracion.editar', palabras: 'email smtp plantilla texto enviar factura automatico' },
      { a: '/configuracion/asistente', texto: 'Asistente con IA', icono: <IconoAsistente />, permiso: 'configuracion.editar' },
      { a: '/configuracion/usuarios', texto: 'Usuarios', icono: <IconoUsuarios />, permiso: 'usuarios.gestionar', palabras: 'cajeros invitar equipo clave sucursales limitar acceso segundo factor' },
      { a: '/autorizaciones', texto: 'Autorizaciones', icono: <IconoEscudo />, permiso: PERMISOS_AUTORIZABLES, palabras: 'pin encargado aprobar solicitud descuento retiro' },
      { a: '/configuracion/roles', texto: 'Roles y permisos', icono: <IconoEscudo />, permiso: 'usuarios.gestionar', palabras: 'exigir segundo factor seguridad' },
      { a: '/configuracion/aprobaciones', texto: 'Reglas de aprobación', icono: <IconoCheck />, permiso: 'configuracion.editar', palabras: 'aprobaciones flujo etapas aprobar orden de compra pedido pago nomina merma ajuste monto' },
      { a: '/configuracion/parametros', texto: 'Parámetros', icono: <IconoTuerca />, permiso: 'configuracion.editar', palabras: 'plazos topes tolerancias dias alertas avisos pin bloqueo comision' },
      { a: '/configuracion/campos', texto: 'Campos propios', icono: <IconoEtiqueta />, permiso: 'configuracion.editar', palabras: 'personalizar datos adicionales fichas cliente producto pedido' },
      { a: '/configuracion/integraciones', texto: 'Integraciones', icono: <IconoTuerca />, permiso: 'integraciones.gestionar', palabras: 'api webhooks llaves conexion avisos eventos tienda en linea crmv rrhh' },
      { a: '/configuracion/auditoria', texto: 'Auditoría', icono: <IconoHistorial />, permiso: 'auditoria.ver', palabras: 'historial quien cambio' },
    ],
  },
];

/** El área de una ruta: la de la página del menú que más se le parece («/compras/:id» es de Compras). */
export function areaDe(ruta: string): Area {
  const candidatas = MENU.flatMap((g) => g.items.map((it) => ({ a: it.a, area: g.area }))).filter(({ a }) => a !== '/' && (ruta === a || ruta.startsWith(`${a}/`)));
  return candidatas.sort((x, y) => y.a.length - x.a.length)[0]?.area ?? 'inicio';
}

const palabrasDe = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Páginas del menú que calzan con lo escrito, sin importar tildes ni orden; primero las que empiezan así. */
export function buscarPaginas(menu: GrupoMenu[], texto: string): { it: ItemMenu; grupo: string; area: Area }[] {
  const escritas = palabrasDe(texto);
  if (!escritas.length) return [];
  const calza = (donde: string[]) => escritas.every((w) => donde.some((p) => p.startsWith(w)));
  // Los sinónimos esperan tres letras: con dos, casi cualquier cosa calza.
  const porSinonimo = texto.trim().length >= 3;
  return menu
    .flatMap((g) => g.items.map((it) => ({ it, grupo: g.grupo ?? '', area: g.area })))
    .map((x) => {
      const titulo = palabrasDe(x.it.texto);
      const orden = calza(titulo) ? (titulo[0].startsWith(escritas[0]) ? 0 : 1) : porSinonimo && calza([...titulo, ...palabrasDe(x.grupo), ...palabrasDe(x.it.palabras ?? '')]) ? 2 : 3;
      return { ...x, orden };
    })
    .filter((x) => x.orden < 3)
    .sort((a, b) => a.orden - b.orden)
    .map(({ it, grupo, area }) => ({ it, grupo, area }));
}

/** El menú de esta persona en la empresa activa: lo comparten la barra lateral y la búsqueda. */
export function useMenu() {
  const { yo, puede } = useAuth();
  // Con contabilidad.ver en la empresa activa basta; si no, y hay otras empresas, se pregunta a la bandeja (una vez).
  const verContabilidad = puede('contabilidad.ver');
  const bandeja = useQuery({ ...consultaBandeja, enabled: !!yo && !verContabilidad && yo.empresas.length > 1, retry: false });
  const verBandeja = verContabilidad || (bandeja.data?.empresas.length ?? 0) > 0;
  const usaAprobaciones = useUsaAprobaciones();
  const usadas = useQuery({ queryKey: ['empresa', 'secciones-usadas', yo?.empresa.id], queryFn: async () => (await api.get<string[]>('/empresa/secciones-usadas')).data, enabled: !!yo, staleTime: 5 * 60_000, retry: false });
  // Mientras no se sepa qué usa la empresa, nada se aparta.
  const aparte = (it: ItemMenu) => !!yo && !!usadas.data && !!it.pocoComun?.includes(yo.empresa.rubro) && !usadas.data.includes(it.a);
  const visible = (it: ItemMenu) =>
    !!yo && (!it.empresa || !yo.sucursales) && (!it.aprobaciones || usaAprobaciones) && (!it.permiso || [it.permiso].flat().some(puede)) && (!it.bandeja || verBandeja) && (!it.correo || yo.correoDisponible || puede('configuracion.editar')) && (!it.rubros || it.rubros.includes(yo.empresa.rubro));
  return MENU.map((g) => ({ ...g, items: g.items.filter(visible).map((it) => (aparte(it) ? { ...it, aparte: true } : it)) })).filter((g) => g.items.length > 0);
}
