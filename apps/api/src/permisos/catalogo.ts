/**
 * Catálogo de permisos atómicos. Es el único lugar donde se definen: el código revisa permisos, nunca nombres de roles.
 *
 * `alcance`: una persona limitada a algunas sucursales no tiene los de `empresa` aunque su rol los incluya. Son los que muestran o
 * cambian lo de toda la empresa: así nadie ve un informe de la empresa con datos parciales.
 */
export const CATALOGO_PERMISOS = [
  { clave: 'ventas.crear', alcance: 'sucursal', grupo: 'Ventas', descripcion: 'Vender y cotizar' },
  { clave: 'ventas.anular', alcance: 'sucursal', grupo: 'Ventas', descripcion: 'Anular ventas' },
  { clave: 'descuentos.aplicar', alcance: 'sucursal', grupo: 'Ventas', descripcion: 'Aplicar descuentos hasta su tope' },
  { clave: 'descuentos.sobre_tope', alcance: 'sucursal', grupo: 'Ventas', descripcion: 'Aplicar descuentos sobre el tope' },
  { clave: 'devoluciones.crear', alcance: 'sucursal', grupo: 'Ventas', descripcion: 'Hacer devoluciones con nota de crédito' },
  { clave: 'pedidos.ver', alcance: 'sucursal', grupo: 'Venta a empresas', descripcion: 'Ver pedidos de venta y guías de despacho' },
  { clave: 'pedidos.crear', alcance: 'sucursal', grupo: 'Venta a empresas', descripcion: 'Crear, confirmar, cerrar y anular pedidos de venta' },
  { clave: 'pedidos.preparar', alcance: 'sucursal', grupo: 'Venta a empresas', descripcion: 'Preparar pedidos para despacharlos' },
  { clave: 'despachos.emitir', alcance: 'sucursal', grupo: 'Venta a empresas', descripcion: 'Emitir y anular guías de despacho' },
  { clave: 'pedidos.facturar', alcance: 'sucursal', grupo: 'Venta a empresas', descripcion: 'Facturar pedidos y guías de despacho' },
  { clave: 'contratos.gestionar', alcance: 'sucursal', grupo: 'Venta a empresas', descripcion: 'Crear, activar, terminar y anular contratos marco de venta y de compra' },
  { clave: 'caja.abrir', alcance: 'sucursal', grupo: 'Caja', descripcion: 'Abrir su turno de caja' },
  { clave: 'caja.cerrar', alcance: 'sucursal', grupo: 'Caja', descripcion: 'Cerrar su turno de caja' },
  { clave: 'caja.retirar', alcance: 'sucursal', grupo: 'Caja', descripcion: 'Hacer retiros de caja' },
  { clave: 'mesas.atender', alcance: 'sucursal', grupo: 'Restaurante', descripcion: 'Atender mesas: abrirlas, tomar pedidos y aprobar los de los comensales' },
  { clave: 'mesas.todas', alcance: 'sucursal', grupo: 'Restaurante', descripcion: 'Atender también las mesas de otros mozos' },
  { clave: 'propinas.entregar', alcance: 'sucursal', grupo: 'Restaurante', descripcion: 'Ver las propinas de todos y anotar su entrega' },
  { clave: 'productos.editar', alcance: 'sucursal', grupo: 'Inventario', descripcion: 'Crear y editar productos' },
  { clave: 'precios.editar', alcance: 'sucursal', grupo: 'Inventario', descripcion: 'Cambiar precios, listas de precios y promociones' },
  { clave: 'stock.ajustar', alcance: 'sucursal', grupo: 'Inventario', descripcion: 'Ingresar mercadería y ajustar stock' },
  { clave: 'stock.trasladar', alcance: 'sucursal', grupo: 'Inventario', descripcion: 'Trasladar mercadería entre sucursales y recibirla' },
  { clave: 'servicio.gestionar', alcance: 'sucursal', grupo: 'Servicio técnico', descripcion: 'Recibir, reparar y entregar equipos, con sus repuestos y garantías' },
  { clave: 'clientes.editar', alcance: 'sucursal', grupo: 'Clientes', descripcion: 'Crear y editar clientes' },
  { clave: 'compras.ver', alcance: 'sucursal', grupo: 'Compras', descripcion: 'Ver proveedores, compras, órdenes de compra y cuentas por pagar' },
  { clave: 'compras.editar', alcance: 'sucursal', grupo: 'Compras', descripcion: 'Registrar compras, revisar documentos de proveedores y crear órdenes de compra' },
  { clave: 'compras.aprobar', alcance: 'sucursal', grupo: 'Compras', descripcion: 'Aprobar órdenes de compra y aceptar o reclamar documentos ante el SII' },
  { clave: 'compras.solicitar', alcance: 'sucursal', grupo: 'Compras', descripcion: 'Pedir compras para su sucursal' },
  { clave: 'recurrentes.gestionar', alcance: 'sucursal', grupo: 'Venta a empresas', descripcion: 'Crear y administrar ventas y compras que se repiten solas' },
  { clave: 'pagos.crear', alcance: 'empresa', grupo: 'Compras', descripcion: 'Registrar y anular pagos a proveedores' },
  { clave: 'contabilidad.ver', alcance: 'empresa', grupo: 'Contabilidad', descripcion: 'Ver el plan de cuentas, los libros y los reportes contables' },
  { clave: 'contabilidad.asientos', alcance: 'empresa', grupo: 'Contabilidad', descripcion: 'Registrar asientos manuales, reversas, recurrentes y saldos de apertura, y recontabilizar' },
  { clave: 'contabilidad.configurar', alcance: 'empresa', grupo: 'Contabilidad', descripcion: 'Editar el plan de cuentas, la determinación de cuentas, los centros de costo y las dimensiones' },
  { clave: 'contabilidad.cerrar', alcance: 'empresa', grupo: 'Contabilidad', descripcion: 'Cerrar meses y ejercicios contables' },
  { clave: 'contabilidad.reabrir', alcance: 'empresa', grupo: 'Contabilidad', descripcion: 'Reabrir meses y ejercicios contables cerrados' },
  { clave: 'contabilidad.politicas', alcance: 'empresa', grupo: 'Contabilidad', descripcion: 'Editar las políticas contables y el mapeo de las cuentas a los estados financieros' },
  {
    clave: 'contabilidad.ajustes',
    alcance: 'empresa',
    grupo: 'Contabilidad',
    descripcion: 'Calcular y registrar los ajustes IFRS, editar y emitir las notas a los estados financieros y aplicar la transición a IFRS',
  },
  { clave: 'activos.gestionar', alcance: 'empresa', grupo: 'Activo fijo', descripcion: 'Dar de alta, modificar y dar de baja activos fijos, y generar la depreciación' },
  { clave: 'tesoreria.ver', alcance: 'empresa', grupo: 'Tesorería', descripcion: 'Ver bancos, cartolas, conciliación, flujo de caja, créditos e inversiones' },
  { clave: 'tesoreria.conciliar', alcance: 'empresa', grupo: 'Tesorería', descripcion: 'Importar cartolas y confirmar o deshacer conciliaciones' },
  { clave: 'tesoreria.gestionar', alcance: 'empresa', grupo: 'Tesorería', descripcion: 'Administrar cuentas de tesorería, créditos, inversiones, cheques, rendiciones y caja chica' },
  { clave: 'cobranza.ver', alcance: 'sucursal', grupo: 'Tesorería', descripcion: 'Ver cuentas por cobrar y su antigüedad' },
  { clave: 'cobros.crear', alcance: 'sucursal', grupo: 'Tesorería', descripcion: 'Registrar y anular cobros, castigar, ceder facturas y cobrar intereses por mora' },
  { clave: 'credito.autorizar', alcance: 'sucursal', grupo: 'Tesorería', descripcion: 'Vender a crédito sobre el límite o a un cliente bloqueado, y editar las condiciones de crédito' },
  { clave: 'sueldos.gestionar', alcance: 'empresa', grupo: 'Tesorería', descripcion: 'Ver y anotar los sueldos del mes y sus pagos' },
  { clave: 'nominas.aprobar', alcance: 'empresa', grupo: 'Tesorería', descripcion: 'Aprobar nóminas de pago a proveedores' },
  { clave: 'impuestos.ver', alcance: 'empresa', grupo: 'Impuestos', descripcion: 'Ver libros de compras y ventas, cuadraturas del RCV y propuestas de F29' },
  {
    clave: 'impuestos.gestionar',
    alcance: 'empresa',
    grupo: 'Impuestos',
    descripcion: 'Importar el RCV y los honorarios, recalcular y anotar la presentación y el pago del F29, y editar el régimen, la tasa de PPM y la UTM',
  },
  { clave: 'presupuestos.ver', alcance: 'empresa', grupo: 'Presupuestos', descripcion: 'Ver los presupuestos y el real contra presupuesto' },
  { clave: 'presupuestos.editar', alcance: 'empresa', grupo: 'Presupuestos', descripcion: 'Crear, editar, importar, aprobar y eliminar versiones del presupuesto' },
  { clave: 'presupuestos.aprobar_exceso', alcance: 'empresa', grupo: 'Presupuestos', descripcion: 'Aprobar órdenes que exceden el presupuesto' },
  { clave: 'recetas.ver', alcance: 'sucursal', grupo: 'Producción', descripcion: 'Ver recetas y sus costos' },
  { clave: 'recetas.editar', alcance: 'sucursal', grupo: 'Producción', descripcion: 'Crear, editar y desactivar recetas, y recalcular sus costos estándar' },
  { clave: 'produccion.operar', alcance: 'sucursal', grupo: 'Producción', descripcion: 'Planificar, iniciar, terminar y anular órdenes de producción' },
  { clave: 'produccion.ver', alcance: 'sucursal', grupo: 'Producción', descripcion: 'Ver órdenes de producción y el costo estándar contra el real' },
  { clave: 'consolidacion.ver', alcance: 'empresa', grupo: 'Consolidación', descripcion: 'Ver los estados consolidados de los grupos de empresas' },
  { clave: 'consolidacion.gestionar', alcance: 'empresa', grupo: 'Consolidación', descripcion: 'Crear grupos de empresas, sus miembros y las eliminaciones manuales' },
  { clave: 'documentos.leer', alcance: 'sucursal', grupo: 'Documentos y reportes', descripcion: 'Ver boletas, facturas y notas de crédito' },
  { clave: 'reportes.ver', alcance: 'sucursal', grupo: 'Documentos y reportes', descripcion: 'Ver reportes y cierres de caja' },
  { clave: 'reportes.disenar', alcance: 'sucursal', grupo: 'Documentos y reportes', descripcion: 'Crear reportes a medida y alertas propias con los datos que puede ver' },
  { clave: 'asistente.usar', alcance: 'sucursal', grupo: 'Documentos y reportes', descripcion: 'Preguntarle al asistente con IA por los datos que puede ver' },
  { clave: 'configuracion.editar', alcance: 'empresa', grupo: 'Administración', descripcion: 'Editar la empresa, sus sucursales y cajas' },
  { clave: 'usuarios.gestionar', alcance: 'empresa', grupo: 'Administración', descripcion: 'Administrar usuarios y roles' },
  { clave: 'auditoria.ver', alcance: 'empresa', grupo: 'Administración', descripcion: 'Ver el registro de auditoría' },
  { clave: 'integraciones.gestionar', alcance: 'empresa', grupo: 'Administración', descripcion: 'Administrar las llaves y las conexiones con otros sistemas' },
] as const satisfies readonly { clave: string; alcance: 'sucursal' | 'empresa'; grupo: string; descripcion: string }[];

export type Permiso = (typeof CATALOGO_PERMISOS)[number]['clave'];

export const TODOS_LOS_PERMISOS: Permiso[] = CATALOGO_PERMISOS.map((p) => p.clave);
const VALIDOS = new Set<string>(TODOS_LOS_PERMISOS);

const DE_EMPRESA = new Set<string>(CATALOGO_PERMISOS.filter((p) => p.alcance === 'empresa').map((p) => p.clave));

/** Los permisos que le quedan a quien está limitado a algunas sucursales. */
export const permisosDeSucursal = <P extends string>(permisos: readonly P[]): P[] => permisos.filter((p) => !DE_EMPRESA.has(p));

export function esPermiso(valor: string): valor is Permiso {
  return VALIDOS.has(valor);
}

export interface Autorizacion {
  esDueno: boolean;
  permisos: readonly string[];
}

export function tienePermiso(a: Autorizacion, permiso: Permiso): boolean {
  return a.esDueno || a.permisos.includes(permiso);
}

/** Lo que de verdad puede hacer: el dueño tiene todos los permisos. */
export function permisosEfectivos(a: Autorizacion): Permiso[] {
  return a.esDueno ? [...TODOS_LOS_PERMISOS] : a.permisos.filter(esPermiso);
}

/** Roles con que nace cada empresa. Se pueden editar, salvo Dueño. */
export const ROLES_PREDETERMINADOS: {
  nombre: string;
  esDueno: boolean;
  permisos: Permiso[];
  /** Permisos que suma en un restaurante. */
  enRestaurante?: Permiso[];
  /** Solo nace en los restaurantes. */
  soloRestaurante?: boolean;
}[] = [
  { nombre: 'Dueño', esDueno: true, permisos: [] },
  {
    nombre: 'Encargado',
    esDueno: false,
    enRestaurante: ['mesas.atender', 'mesas.todas', 'propinas.entregar'],
    permisos: [
      'ventas.crear', 'ventas.anular', 'descuentos.aplicar', 'descuentos.sobre_tope', 'devoluciones.crear',
      'caja.abrir', 'caja.cerrar', 'caja.retirar', 'stock.ajustar', 'clientes.editar', 'documentos.leer', 'reportes.ver',
      'compras.ver', 'compras.editar', 'cobranza.ver', 'cobros.crear', 'impuestos.ver', 'presupuestos.ver',
      'recetas.ver', 'recetas.editar', 'produccion.operar', 'produccion.ver',
      'stock.trasladar', 'pedidos.ver', 'pedidos.crear', 'despachos.emitir', 'pedidos.facturar', 'reportes.disenar', 'asistente.usar', 'servicio.gestionar', 'contratos.gestionar',
      'compras.solicitar', 'recurrentes.gestionar', 'pedidos.preparar',
    ],
  },
  { nombre: 'Mozo', esDueno: false, soloRestaurante: true, permisos: ['mesas.atender'] },
  { nombre: 'Cajero', esDueno: false, enRestaurante: ['mesas.atender', 'mesas.todas'], permisos: ['ventas.crear', 'descuentos.aplicar', 'caja.abrir', 'caja.cerrar', 'clientes.editar', 'cobranza.ver'] },
  {
    nombre: 'Bodega',
    esDueno: false,
    permisos: ['productos.editar', 'stock.ajustar', 'compras.ver', 'compras.solicitar', 'produccion.operar', 'produccion.ver', 'stock.trasladar', 'pedidos.ver', 'despachos.emitir', 'pedidos.preparar'],
  },
  {
    nombre: 'Contador',
    esDueno: false,
    permisos: [
      'documentos.leer', 'reportes.ver', 'compras.ver', 'compras.editar',
      'contabilidad.ver', 'contabilidad.asientos', 'contabilidad.configurar', 'contabilidad.cerrar', 'contabilidad.politicas', 'contabilidad.ajustes',
      'activos.gestionar', 'tesoreria.ver', 'tesoreria.conciliar', 'cobranza.ver', 'impuestos.ver', 'impuestos.gestionar',
      'presupuestos.ver', 'presupuestos.editar', 'recetas.ver', 'produccion.ver', 'consolidacion.ver', 'consolidacion.gestionar',
      'pedidos.ver', 'reportes.disenar', 'asistente.usar', 'sueldos.gestionar',
    ],
  },
];
