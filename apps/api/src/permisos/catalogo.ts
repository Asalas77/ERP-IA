/**
 * Catálogo de permisos atómicos. Es el único lugar donde se definen: el código revisa permisos, nunca nombres de roles.
 * Los permisos de módulos que aún no existen (ventas, caja, inventario) ya están aquí para que los roles nazcan completos.
 */
export const CATALOGO_PERMISOS = [
  { clave: 'ventas.crear', grupo: 'Ventas', descripcion: 'Vender y cotizar' },
  { clave: 'ventas.anular', grupo: 'Ventas', descripcion: 'Anular ventas' },
  { clave: 'descuentos.aplicar', grupo: 'Ventas', descripcion: 'Aplicar descuentos hasta su tope' },
  { clave: 'descuentos.sobre_tope', grupo: 'Ventas', descripcion: 'Aplicar descuentos sobre el tope' },
  { clave: 'devoluciones.crear', grupo: 'Ventas', descripcion: 'Hacer devoluciones con nota de crédito' },
  { clave: 'pedidos.ver', grupo: 'Venta a empresas', descripcion: 'Ver pedidos de venta y guías de despacho' },
  { clave: 'pedidos.crear', grupo: 'Venta a empresas', descripcion: 'Crear, confirmar, cerrar y anular pedidos de venta' },
  { clave: 'despachos.emitir', grupo: 'Venta a empresas', descripcion: 'Emitir y anular guías de despacho' },
  { clave: 'pedidos.facturar', grupo: 'Venta a empresas', descripcion: 'Facturar pedidos y guías de despacho' },
  { clave: 'caja.abrir', grupo: 'Caja', descripcion: 'Abrir su turno de caja' },
  { clave: 'caja.cerrar', grupo: 'Caja', descripcion: 'Cerrar su turno de caja' },
  { clave: 'caja.retirar', grupo: 'Caja', descripcion: 'Hacer retiros de caja' },
  { clave: 'mesas.atender', grupo: 'Restaurante', descripcion: 'Atender mesas: abrirlas, tomar pedidos y aprobar los de los comensales' },
  { clave: 'mesas.todas', grupo: 'Restaurante', descripcion: 'Atender también las mesas de otros mozos' },
  { clave: 'propinas.entregar', grupo: 'Restaurante', descripcion: 'Ver las propinas de todos y anotar su entrega' },
  { clave: 'productos.editar', grupo: 'Inventario', descripcion: 'Crear y editar productos' },
  { clave: 'precios.editar', grupo: 'Inventario', descripcion: 'Cambiar precios, listas de precios y promociones' },
  { clave: 'stock.ajustar', grupo: 'Inventario', descripcion: 'Ingresar mercadería y ajustar stock' },
  { clave: 'stock.trasladar', grupo: 'Inventario', descripcion: 'Trasladar mercadería entre sucursales y recibirla' },
  { clave: 'servicio.gestionar', grupo: 'Servicio técnico', descripcion: 'Recibir, reparar y entregar equipos, con sus repuestos y garantías' },
  { clave: 'clientes.editar', grupo: 'Clientes', descripcion: 'Crear y editar clientes' },
  { clave: 'compras.ver', grupo: 'Compras', descripcion: 'Ver proveedores, compras, órdenes de compra y cuentas por pagar' },
  { clave: 'compras.editar', grupo: 'Compras', descripcion: 'Registrar compras, revisar documentos de proveedores y crear órdenes de compra' },
  { clave: 'compras.aprobar', grupo: 'Compras', descripcion: 'Aprobar órdenes de compra y aceptar o reclamar documentos ante el SII' },
  { clave: 'pagos.crear', grupo: 'Compras', descripcion: 'Registrar y anular pagos a proveedores' },
  { clave: 'contabilidad.ver', grupo: 'Contabilidad', descripcion: 'Ver el plan de cuentas, los libros y los reportes contables' },
  { clave: 'contabilidad.asientos', grupo: 'Contabilidad', descripcion: 'Registrar asientos manuales, reversas, recurrentes y saldos de apertura, y recontabilizar' },
  { clave: 'contabilidad.configurar', grupo: 'Contabilidad', descripcion: 'Editar el plan de cuentas, la determinación de cuentas, los centros de costo y las dimensiones' },
  { clave: 'contabilidad.cerrar', grupo: 'Contabilidad', descripcion: 'Cerrar meses y ejercicios contables' },
  { clave: 'contabilidad.reabrir', grupo: 'Contabilidad', descripcion: 'Reabrir meses y ejercicios contables cerrados' },
  { clave: 'contabilidad.politicas', grupo: 'Contabilidad', descripcion: 'Editar las políticas contables y el mapeo de las cuentas a los estados financieros' },
  {
    clave: 'contabilidad.ajustes',
    grupo: 'Contabilidad',
    descripcion: 'Calcular y registrar los ajustes IFRS, editar y emitir las notas a los estados financieros y aplicar la transición a IFRS',
  },
  { clave: 'activos.gestionar', grupo: 'Activo fijo', descripcion: 'Dar de alta, modificar y dar de baja activos fijos, y generar la depreciación' },
  { clave: 'tesoreria.ver', grupo: 'Tesorería', descripcion: 'Ver bancos, cartolas, conciliación, flujo de caja, créditos e inversiones' },
  { clave: 'tesoreria.conciliar', grupo: 'Tesorería', descripcion: 'Importar cartolas y confirmar o deshacer conciliaciones' },
  { clave: 'tesoreria.gestionar', grupo: 'Tesorería', descripcion: 'Administrar cuentas de tesorería, créditos, inversiones, cheques, rendiciones y caja chica' },
  { clave: 'cobranza.ver', grupo: 'Tesorería', descripcion: 'Ver cuentas por cobrar y su antigüedad' },
  { clave: 'cobros.crear', grupo: 'Tesorería', descripcion: 'Registrar y anular cobros, castigar, ceder facturas y cobrar intereses por mora' },
  { clave: 'credito.autorizar', grupo: 'Tesorería', descripcion: 'Vender a crédito sobre el límite o a un cliente bloqueado, y editar las condiciones de crédito' },
  { clave: 'nominas.aprobar', grupo: 'Tesorería', descripcion: 'Aprobar nóminas de pago a proveedores' },
  { clave: 'impuestos.ver', grupo: 'Impuestos', descripcion: 'Ver libros de compras y ventas, cuadraturas del RCV y propuestas de F29' },
  {
    clave: 'impuestos.gestionar',
    grupo: 'Impuestos',
    descripcion: 'Importar el RCV y los honorarios, recalcular y anotar la presentación y el pago del F29, y editar el régimen, la tasa de PPM y la UTM',
  },
  { clave: 'presupuestos.ver', grupo: 'Presupuestos', descripcion: 'Ver los presupuestos y el real contra presupuesto' },
  { clave: 'presupuestos.editar', grupo: 'Presupuestos', descripcion: 'Crear, editar, importar, aprobar y eliminar versiones del presupuesto' },
  { clave: 'presupuestos.aprobar_exceso', grupo: 'Presupuestos', descripcion: 'Aprobar órdenes que exceden el presupuesto' },
  { clave: 'recetas.ver', grupo: 'Producción', descripcion: 'Ver recetas y sus costos' },
  { clave: 'recetas.editar', grupo: 'Producción', descripcion: 'Crear, editar y desactivar recetas, y recalcular sus costos estándar' },
  { clave: 'produccion.operar', grupo: 'Producción', descripcion: 'Planificar, iniciar, terminar y anular órdenes de producción' },
  { clave: 'produccion.ver', grupo: 'Producción', descripcion: 'Ver órdenes de producción y el costo estándar contra el real' },
  { clave: 'consolidacion.ver', grupo: 'Consolidación', descripcion: 'Ver los estados consolidados de los grupos de empresas' },
  { clave: 'consolidacion.gestionar', grupo: 'Consolidación', descripcion: 'Crear grupos de empresas, sus miembros y las eliminaciones manuales' },
  { clave: 'documentos.leer', grupo: 'Documentos y reportes', descripcion: 'Ver boletas, facturas y notas de crédito' },
  { clave: 'reportes.ver', grupo: 'Documentos y reportes', descripcion: 'Ver reportes y cierres de caja' },
  { clave: 'reportes.disenar', grupo: 'Documentos y reportes', descripcion: 'Crear reportes a medida y alertas propias con los datos que puede ver' },
  { clave: 'asistente.usar', grupo: 'Documentos y reportes', descripcion: 'Preguntarle al asistente con IA por los datos que puede ver' },
  { clave: 'configuracion.editar', grupo: 'Administración', descripcion: 'Editar la empresa, sus sucursales y cajas' },
  { clave: 'usuarios.gestionar', grupo: 'Administración', descripcion: 'Administrar usuarios y roles' },
  { clave: 'auditoria.ver', grupo: 'Administración', descripcion: 'Ver el registro de auditoría' },
  { clave: 'integraciones.gestionar', grupo: 'Administración', descripcion: 'Administrar las llaves y las conexiones con otros sistemas' },
] as const;

export type Permiso = (typeof CATALOGO_PERMISOS)[number]['clave'];

export const TODOS_LOS_PERMISOS: Permiso[] = CATALOGO_PERMISOS.map((p) => p.clave);
const VALIDOS = new Set<string>(TODOS_LOS_PERMISOS);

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
      'stock.trasladar', 'pedidos.ver', 'pedidos.crear', 'despachos.emitir', 'pedidos.facturar', 'reportes.disenar', 'asistente.usar', 'servicio.gestionar',
    ],
  },
  { nombre: 'Mozo', esDueno: false, soloRestaurante: true, permisos: ['mesas.atender'] },
  { nombre: 'Cajero', esDueno: false, enRestaurante: ['mesas.atender', 'mesas.todas'], permisos: ['ventas.crear', 'descuentos.aplicar', 'caja.abrir', 'caja.cerrar', 'clientes.editar', 'cobranza.ver'] },
  {
    nombre: 'Bodega',
    esDueno: false,
    permisos: ['productos.editar', 'stock.ajustar', 'compras.ver', 'produccion.operar', 'produccion.ver', 'stock.trasladar', 'pedidos.ver', 'despachos.emitir'],
  },
  {
    nombre: 'Contador',
    esDueno: false,
    permisos: [
      'documentos.leer', 'reportes.ver', 'compras.ver', 'compras.editar',
      'contabilidad.ver', 'contabilidad.asientos', 'contabilidad.configurar', 'contabilidad.cerrar', 'contabilidad.politicas', 'contabilidad.ajustes',
      'activos.gestionar', 'tesoreria.ver', 'tesoreria.conciliar', 'cobranza.ver', 'impuestos.ver', 'impuestos.gestionar',
      'presupuestos.ver', 'presupuestos.editar', 'recetas.ver', 'produccion.ver', 'consolidacion.ver', 'consolidacion.gestionar',
      'pedidos.ver', 'reportes.disenar', 'asistente.usar',
    ],
  },
];
