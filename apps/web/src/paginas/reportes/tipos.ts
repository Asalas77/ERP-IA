/**
 * Hito C5.3: respuestas de /api/reportes (copiadas de las formas que publica la API). Montos en pesos enteros, fechas
 * 'AAAA-MM-DD', períodos 'AAAA-MM' y porcentajes como número (25 = 25 %).
 */

export type Libro = 'ifrs' | 'tributario';
export type Gravedad = 'alta' | 'media' | 'baja';

/** Un bloque del panel: sus datos, o { error } si ese bloque falló (los demás vienen igual). */
export type Bloque<T> = T | { error: string };
export const esError = (b: unknown): b is { error: string } => typeof b === 'object' && b !== null && 'error' in b;

/* =============================================================================== 1. Indicadores */
// GET /api/reportes/indicadores?hasta=AAAA-MM-DD&libro=ifrs|tributario   (por defecto: hoy e ifrs)

export type UnidadIndicador = 'veces' | '%' | 'dias' | 'pesos';
export type Semaforo = 'bien' | 'atencion' | 'mal' | null;

export interface Indicador {
  clave: string; // razon_corriente, prueba_acida, capital_trabajo, pasivo_patrimonio, pasivo_activo, margen_bruto,
  //                margen_operacional, margen_neto, roe, roa, dias_inventario, dias_cobro, dias_pago
  nombre: string;
  /** null si el denominador es 0 (la explicación va en `interpretacion`). veces: 2 decimales; %: 1 decimal; dias y pesos: enteros. */
  valor: number | null;
  /** El mismo indicador al mismo día del año anterior (null si no se puede calcular). */
  anterior: number | null;
  unidad: UnidadIndicador;
  formula: string;
  interpretacion: string;
  /** Umbrales orientativos (documentados en apps/api/src/reportes/indicadores.ts). null: sin umbral sensato. */
  semaforo: Semaforo;
}

export interface GrupoIndicadores {
  clave: 'liquidez' | 'endeudamiento' | 'rentabilidad' | 'actividad';
  titulo: string; // "Liquidez", "Endeudamiento", "Rentabilidad", "Actividad"
  indicadores: Indicador[];
}

export interface Indicadores {
  hasta: string;
  libro: Libro;
  /** Inicio del período de los resultados (1 de enero del año de `hasta`) y sus días (para anualizar y los días de actividad). */
  desde: string;
  dias: number;
  /** Fecha de comparación: el mismo día del año anterior. */
  anteriorAl: string;
  grupos: GrupoIndicadores[];
  advertencias: string[];
}

/* =============================================================================== 2. Margen por producto */
// GET /api/reportes/margen-productos?desde&hasta&sucursalId?&categoriaId?&orden=margen|venta|unidades|margen_pct
//     &direccion=desc|asc (por defecto desc)&limite=50 (1..500)&desde_n=0
//     desde/hasta por defecto: el mes en curso (1 del mes a hoy).
// GET /api/reportes/margen-productos.csv  (mismos filtros, sin paginar; ';' y BOM)

export interface MargenProducto {
  productoId: string;
  sku: string;
  nombre: string;
  categoriaId: string | null;
  categoria: string | null; // nombre de la categoría
  /** Unidades vendidas menos devueltas (puede tener decimales en pesables). */
  unidades: number;
  /** Venta neta sin IVA (ventas − devoluciones). */
  venta: number;
  /** Costo del kardex al vender (− lo que reingresó con devoluciones). */
  costo: number;
  margen: number; // venta − costo
  margenPct: number | null; // margen / venta × 100, 1 decimal; null si venta = 0
  participacionVenta: number | null; // % de la venta total, 1 decimal
  participacionMargen: number | null; // % del margen total, 1 decimal (null si el margen total es ≤ 0)
  alerta: 'margen_negativo' | null;
  /** Plato con receta de venta vigente: el costo es la suma de los insumos descontados al venderlo (C8.2). */
  conReceta?: boolean;
}

export interface MargenCategoria {
  categoriaId: string | null; // null: "Sin categoría"
  nombre: string;
  venta: number;
  costo: number;
  margen: number;
  margenPct: number | null;
}

export interface MargenProductos {
  desde: string;
  hasta: string;
  datos: MargenProducto[]; // la página pedida, ya ordenada
  total: number; // productos en total (para paginar)
  totales: { venta: number; costo: number; margen: number; margenPct: number | null };
  porCategoria: MargenCategoria[]; // ordenadas por venta desc
  advertencias: string[];
}

/* =============================================================================== 3. Panel del dueño */
// GET /api/reportes/panel   ('reportes.ver')

export interface Panel {
  generadoEn: string; // ISO
  hoy: string;
  veCostos: boolean;
  /** null, igual que el IVA, el resultado y la proyección, si quien consulta está limitado a algunas sucursales. */
  caja: Bloque<PanelCaja> | null;
  semana: Bloque<PanelSemana>;
  ventas: Bloque<PanelVentas>;
  /** null si quien consulta no ve costos. */
  margen: Bloque<PanelMargen> | null;
  iva: Bloque<PanelIva> | null;
  resultado: Bloque<PanelResultado> | null;
  /** Ordenadas por gravedad (alta, media, baja). Si una regla falla se omite (el bloque entero casi nunca falla). */
  alertas: Bloque<AlertaPanel[]>;
}

export interface PanelCaja {
  /** Cuentas de tesorería activas de tipo banco, caja chica e inversión (las mismas del flujo de caja). */
  cuentas: { id: string; nombre: string; tipo: string; disponible: number }[];
  totalCuentas: number;
  /** Efectivo esperado en cada turno de caja abierto del POS. */
  turnos: { turnoId: string; caja: string; sucursal: string; abiertoEn: string /* ISO */; efectivo: number }[];
  totalTurnos: number;
  total: number; // totalCuentas + totalTurnos
}

export interface VencimientosSemana {
  /** Vence entre hoy y hoy + 6 días. */
  monto: number;
  cantidad: number;
  /** Ya vencido (antes de hoy) y aún con saldo. */
  vencido: number;
  cantidadVencida: number;
}

export interface PanelSemana {
  desde: string; // hoy
  hasta: string; // hoy + 6
  porPagar: VencimientosSemana; // documentos de proveedores aceptados con saldo
  porCobrar: VencimientosSemana; // ventas a crédito y cheques protestados con saldo
  neto: number; // porCobrar.monto − porPagar.monto
  proyeccion: {
    dias: 30;
    saldoInicial: number;
    /** Saldo proyectado al final de cada día (30 puntos, desde hoy). Mismos datos que /tesoreria/flujo. */
    serie: { fecha: string; saldo: number }[];
    minimo: { fecha: string; saldo: number };
  } | null;
}

export interface PanelVentas {
  hoy: number; // venta neta de hoy (sin IVA, menos devoluciones)
  mes: number; // del 1 del mes a hoy
  mesAnterior: number; // mismo período del mes anterior (del 1 al mismo día, o al último día si el mes es más corto)
  variacionPct: number | null; // (mes − mesAnterior) / mesAnterior × 100, 1 decimal
  numeroVentas: number; // ventas (boletas y facturas vigentes) del mes
  ticketPromedio: number | null; // venta neta de esas ventas / número (sin restar devoluciones)
  desde: string;
  hasta: string;
  anteriorDesde: string;
  anteriorHasta: string;
  /** Venta neta por día de los últimos 30 días (incluye hoy), en orden. */
  serie: { fecha: string; venta: number }[];
  /** Venta neta de los últimos 12 meses (AAAA-MM), con el mes en curso al final. */
  meses: { periodo: string; venta: number }[];
}

/** Respuesta de GET /reportes/meses. */
export interface MesAMes {
  anio: number;
  /** Primer año con contabilidad. */
  desdeAnio: number;
  meses: (CifrasMes & { periodo: string; conDatos: boolean; cerrado: boolean; f29: 'borrador' | 'presentada' | 'pagada' | null })[];
  total: CifrasMes;
}
export interface CifrasMes {
  ventas: number;
  costo: number;
  margen: number;
  gastos: number;
  otros: number;
  resultado: number;
}

export interface PanelMargen {
  desde: string;
  hasta: string;
  venta: number;
  costo: number;
  margen: number;
  margenPct: number | null;
  anterior: { desde: string; hasta: string; venta: number; costo: number; margen: number; margenPct: number | null };
  /** Diferencia en puntos porcentuales del margen % contra el mismo período del mes anterior (1 decimal). */
  variacionPuntos: number | null;
  /** Los 5 con más margen en pesos. */
  mejores: MargenProducto[];
  /** Los 5 con margen negativo o más bajo (de menor a mayor margen). */
  peores: MargenProducto[];
}

export interface PanelIva {
  periodo: string; // mes en curso
  debito: number; // línea 538
  credito: number; // créditos del mes: 537 − 504
  remanenteAnterior: number; // línea 504
  /** IVA a pagar estimado (línea 89); 0 si queda remanente. */
  ivaEstimado: number;
  /** Remanente para el mes siguiente (línea 77). */
  remanente: number;
  advertencias: string[];
}

export interface PanelResultado {
  libro: 'ifrs';
  hasta: string;
  /** Resultado del mes en curso (1 del mes a hoy). */
  mes: number;
  /** Resultado del año (1 de enero a hoy). */
  anio: number;
}

export interface AlertaPanel {
  clave: string; // documentos_rechazados, documentos_por_emitir, compras_plazo_reclamo, f29_sin_presentar, f29_sin_pagar,
  //                facturas_vencidas, margen_negativo, stock_bajo, caja_negativa, caida_ventas, gasto_inusual
  gravedad: Gravedad;
  texto: string;
  enlace: string | null; // ruta de la web
}

/* =============================================================================== 4. Bandeja del contador */
// GET /api/reportes/bandeja-contador   (solo sesión)

export type ClavePendiente = 'cierre_mes' | 'f29' | 'ajustes_ifrs' | 'compras' | 'bancos' | 'notas';

export interface PendienteBandeja {
  clave: ClavePendiente;
  texto: string;
  cantidad?: number;
  monto?: number;
  gravedad: Gravedad;
  /** Ruta de la web, de ESA empresa: la web hace cambiarEmpresa(empresaId) antes de navegar. */
  enlace: string;
}

export interface EmpresaBandeja {
  empresaId: string;
  nombre: string; // nombre de fantasía o razón social
  rut: string; // "76.123.456-7"
  rubro: string;
  rol: string; // nombre del rol del usuario en esa empresa
  /** Es la empresa de la sesión actual. */
  activa: boolean;
  /** La mayor gravedad de sus pendientes (alta si hubo error); null si no tiene pendientes. */
  gravedad: Gravedad | null;
  pendientes: PendienteBandeja[]; // ordenados por gravedad
  ultimoPeriodoCerrado: string | null; // 'AAAA-MM'
  f29: { periodo: string; estado: 'borrador' | 'presentada' | 'pagada' | null }; // F29 del mes anterior
  error?: string;
}

export interface BandejaContador {
  /** Ordenadas por la gravedad de sus pendientes (más graves primero), luego por nombre. Máximo 50. */
  empresas: EmpresaBandeja[];
  advertencias: string[]; // p. ej. "Tienes 63 empresas: se muestran las primeras 50"
}

/* =============================================================================== Ayudas de la web */

export const ORDEN_GRAVEDAD: Record<Gravedad, number> = { alta: 0, media: 1, baja: 2 };
export const TEXTO_GRAVEDAD: Record<Gravedad, string> = { alta: 'Urgente', media: 'Atención', baja: 'Aviso' };
export type OrdenMargen = 'margen' | 'venta' | 'unidades' | 'margen_pct';
