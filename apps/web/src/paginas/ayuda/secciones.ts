import { type Area, areaDe } from '../../componentes/menu';

/** Las secciones del manual (manual.md), en su orden, con el área cuyo color y dibujo llevan. El título debe ser el del texto. */
export const SECCIONES = [
  { id: 'primeros-pasos', titulo: 'Primeros pasos', area: 'inicio' },
  { id: 'conocer-la-pantalla', titulo: 'Conocer la pantalla', area: 'inicio' },
  { id: 'vender-en-la-caja', titulo: 'Vender en la caja', area: 'ventas' },
  { id: 'restaurante-y-cocina', titulo: 'Restaurante y cocina', area: 'produccion' },
  { id: 'vender-sin-conexion', titulo: 'Vender sin conexión', area: 'ventas' },
  { id: 'productos-stock-y-precios', titulo: 'Productos, stock y precios', area: 'inventario' },
  { id: 'clientes-pedidos-y-cobranza', titulo: 'Clientes, pedidos y cobranza', area: 'empresas' },
  { id: 'compras-proveedores-y-recetas', titulo: 'Compras, proveedores y recetas', area: 'compras' },
  { id: 'bancos-impuestos-y-contabilidad', titulo: 'Bancos, impuestos y contabilidad', area: 'tesoreria' },
  { id: 'reportes-alertas-y-asistente', titulo: 'Reportes, alertas y asistente', area: 'reportes' },
  { id: 'configurar-la-empresa', titulo: 'Configurar la empresa', area: 'configuracion' },
  { id: 'problemas-frecuentes', titulo: 'Problemas frecuentes', area: 'inicio' },
  { id: 'palabras-que-conviene-conocer', titulo: 'Palabras que conviene conocer', area: 'inicio' },
] as const satisfies readonly { id: string; titulo: string; area: Area }[];

export type IdSeccion = (typeof SECCIONES)[number]['id'];

const DE_AREA: Record<Area, IdSeccion> = {
  inicio: 'conocer-la-pantalla',
  ventas: 'vender-en-la-caja',
  empresas: 'clientes-pedidos-y-cobranza',
  cobranza: 'clientes-pedidos-y-cobranza',
  precios: 'productos-stock-y-precios',
  inventario: 'productos-stock-y-precios',
  compras: 'compras-proveedores-y-recetas',
  produccion: 'compras-proveedores-y-recetas',
  tesoreria: 'bancos-impuestos-y-contabilidad',
  impuestos: 'bancos-impuestos-y-contabilidad',
  contabilidad: 'bancos-impuestos-y-contabilidad',
  reportes: 'reportes-alertas-y-asistente',
  configuracion: 'configurar-la-empresa',
};
/** Páginas que se explican en otra sección que la de su área. */
const DE_PAGINA: [string, IdSeccion][] = [
  ['/clientes', 'clientes-pedidos-y-cobranza'],
  ['/cotizaciones', 'clientes-pedidos-y-cobranza'],
  ['/servicio', 'clientes-pedidos-y-cobranza'],
  ['/ventas-sin-conexion', 'vender-sin-conexion'],
  ['/asistente', 'reportes-alertas-y-asistente'],
  ['/productos/modificadores', 'restaurante-y-cocina'],
  ['/configuracion/mesas', 'restaurante-y-cocina'],
  ['/propinas', 'restaurante-y-cocina'],
  ['/aprobaciones', 'configurar-la-empresa'],
  ['/mi-cuenta', 'primeros-pasos'],
];

/** Qué sección explica la página en que se está. */
export function seccionDeAyuda(ruta: string): IdSeccion {
  return DE_PAGINA.find(([p]) => ruta === p || ruta.startsWith(`${p}/`))?.[1] ?? DE_AREA[areaDe(ruta)];
}
