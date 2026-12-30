/**
 * Permisos de las llaves de integración. Es un catálogo aparte del de las personas: una llave autentica a otro sistema, no a
 * un usuario, y solo puede tener estos. Lo usan la API (qué deja hacer cada llave) y la web (Configuración › Integraciones).
 */
interface DefinicionPermiso {
  clave: string;
  grupo: string;
  descripcion: string;
  /**
   * Los permisos de la app que hacen falta para lo mismo. Los debe tener la persona responsable de la llave, y también quien la
   * crea o la edita: una llave nunca puede más que ellos. Vacío: lo puede ver cualquiera de la empresa.
   */
  requiere: readonly string[];
  /** Basta uno de estos. */
  requiereAlguno?: readonly string[];
  /** Otros permisos de la app que la llave usa si su responsable los tiene (por ejemplo, para cambiar precios). */
  admite?: readonly string[];
  /** Crea o cambia datos: exige que la persona responsable siga activa. */
  escribe?: boolean;
}

const CATALOGO = [
  { clave: 'empresa.leer', grupo: 'Empresa', descripcion: 'Leer los datos de la empresa y la cuadratura', requiere: [] },
  { clave: 'sucursales.leer', grupo: 'Empresa', descripcion: 'Leer las sucursales', requiere: [] },
  { clave: 'clientes.leer', grupo: 'Clientes', descripcion: 'Leer los clientes', requiere: [] },
  { clave: 'clientes.escribir', grupo: 'Clientes', descripcion: 'Crear y actualizar clientes', requiere: ['clientes.editar'], escribe: true },
  { clave: 'productos.leer', grupo: 'Productos y stock', descripcion: 'Leer los productos, sus fotos, sus categorías y sus precios', requiere: [] },
  { clave: 'productos.escribir', grupo: 'Productos y stock', descripcion: 'Crear y editar productos y sus precios', requiere: ['productos.editar'], admite: ['precios.editar'], escribe: true },
  { clave: 'stock.leer', grupo: 'Productos y stock', descripcion: 'Leer el stock y el costo', requiere: [], requiereAlguno: ['productos.editar', 'stock.ajustar', 'reportes.ver'] },
  { clave: 'inventario.ajustar', grupo: 'Productos y stock', descripcion: 'Enviar ingresos, mermas, ajustes y conteos de inventario', requiere: ['stock.ajustar'], escribe: true },
  { clave: 'ventas.leer', grupo: 'Ventas', descripcion: 'Leer las ventas de la caja y a empresas', requiere: ['documentos.leer'] },
  { clave: 'documentos.leer', grupo: 'Ventas', descripcion: 'Leer boletas, facturas, guías y notas de crédito, y su PDF', requiere: ['documentos.leer'] },
  { clave: 'pedidos.leer', grupo: 'Ventas', descripcion: 'Leer los pedidos de venta y las guías de despacho', requiere: ['pedidos.ver'] },
  {
    clave: 'pedidos.escribir', grupo: 'Ventas', descripcion: 'Crear, confirmar y anular pedidos de venta',
    requiere: ['pedidos.crear'], admite: ['pedidos.ver', 'descuentos.aplicar', 'descuentos.sobre_tope'], escribe: true,
  },
  { clave: 'cuentas_por_cobrar.leer', grupo: 'Cobranza', descripcion: 'Leer la deuda de los clientes y sus cobros', requiere: ['cobranza.ver'] },
  { clave: 'cobros.escribir', grupo: 'Cobranza', descripcion: 'Registrar cobros de clientes', requiere: ['cobros.crear'], admite: ['cobranza.ver'], escribe: true },
  { clave: 'compras.leer', grupo: 'Compras', descripcion: 'Leer proveedores, compras, cuentas por pagar y pagos, con sus costos', requiere: ['compras.ver'] },
  { clave: 'contabilidad.leer', grupo: 'Contabilidad y reportes', descripcion: 'Leer el plan de cuentas y los asientos', requiere: ['contabilidad.ver'] },
  { clave: 'contabilidad.escribir', grupo: 'Contabilidad y reportes', descripcion: 'Registrar asientos manuales', requiere: ['contabilidad.asientos'], admite: ['contabilidad.ver'], escribe: true },
  { clave: 'reportes.leer', grupo: 'Contabilidad y reportes', descripcion: 'Leer los reportes a medida marcados «Disponible por la API»', requiere: ['reportes.ver'] },
] as const satisfies readonly DefinicionPermiso[];

export type PermisoIntegracion = (typeof CATALOGO)[number]['clave'];
export const PERMISOS_INTEGRACION: readonly (DefinicionPermiso & { clave: PermisoIntegracion })[] = CATALOGO;
export const CLAVES_PERMISOS_INTEGRACION = CATALOGO.map((p) => p.clave) as [PermisoIntegracion, ...PermisoIntegracion[]];
