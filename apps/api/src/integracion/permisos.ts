/**
 * Permisos de las llaves de integración. Es un catálogo aparte del de las personas (permisos/catalogo.ts): una llave
 * autentica a otro sistema, no a un usuario, y solo puede tener estos.
 */
export const PERMISOS_INTEGRACION = [
  { clave: 'empresa.leer', descripcion: 'Leer los datos de la empresa y la cuadratura' },
  { clave: 'sucursales.leer', descripcion: 'Leer las sucursales' },
  { clave: 'clientes.leer', descripcion: 'Leer los clientes' },
  { clave: 'clientes.escribir', descripcion: 'Crear y actualizar clientes' },
  { clave: 'productos.leer', descripcion: 'Leer los productos y sus precios' },
  { clave: 'stock.leer', descripcion: 'Leer el stock y el costo' },
  { clave: 'cuentas_por_cobrar.leer', descripcion: 'Leer la deuda de los clientes' },
  { clave: 'contabilidad.escribir', descripcion: 'Enviar asientos contables (reservado)' },
  { clave: 'inventario.ajustar', descripcion: 'Enviar ajustes de inventario (reservado)' },
] as const;

export type PermisoIntegracion = (typeof PERMISOS_INTEGRACION)[number]['clave'];
export const CLAVES_PERMISOS_INTEGRACION = PERMISOS_INTEGRACION.map((p) => p.clave) as [PermisoIntegracion, ...PermisoIntegracion[]];

/** Sistemas con los que ERP-IA se conecta (webhooks en ambos sentidos). */
export const SISTEMAS = ['crmv', 'rrhh', 'inventario'] as const;
export type Sistema = (typeof SISTEMAS)[number];

/** Una llave puede ser también para un sistema sin conexión (por ejemplo, un programa propio de la empresa). */
export const SISTEMAS_LLAVE = ['crmv', 'rrhh', 'inventario', 'otro'] as const;
export type SistemaLlave = (typeof SISTEMAS_LLAVE)[number];

export const esSistema = (v: unknown): v is Sistema => typeof v === 'string' && (SISTEMAS as readonly string[]).includes(v);
