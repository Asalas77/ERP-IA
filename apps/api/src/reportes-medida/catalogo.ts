import { MEDIOS_PAGO } from '@erpia/dominio';
import { DISPONIBLE_COBRO_SQL, PROTESTO_PENDIENTE_SQL } from '../cobranza/credito';
import { DISPONIBLE_PAGO_SQL } from '../compras/anticipos';
import { SALDOS_SQL } from '../compras/compras.service';
import { EN_TRANSITO } from '../inventario/en-transito';
import type { Permiso } from '../permisos/catalogo';
import type { ClaveConjunto } from './definicion';

/**
 * Catálogo de los reportes a medida: qué datos hay, qué se puede medir, por qué se agrupa y se filtra, y quién lo ve. Todo
 * el SQL de los reportes está escrito aquí y en motor.ts; de la definición de una persona solo salen claves que se buscan
 * en este objeto.
 */

export type TipoDato = 'pesos' | 'numero' | 'porcentaje' | 'texto' | 'fecha' | 'booleano';

export interface Medida {
  nombre: string;
  descripcion: string;
  tipo: 'pesos' | 'numero' | 'porcentaje';
  /** Solo para quien puede ver costos (`veCostos`). */
  costos?: true;
  /** Agregado sobre las filas `h`; `si` dice de qué período. Una medida trae esto, o bien `de` y `formula`. */
  sql?: (si: string) => string;
  /** Otras medidas del conjunto con que se calcula. */
  de?: string[];
  formula?: (...medidas: string[]) => string;
  /** El total se redondea por asiento y categoría, como en la contabilidad, y se reparte entre las filas (usa h.grupo). */
  contable?: true;
}

export interface Entidad {
  tabla: string;
  nombre: (e: string) => string;
  /** Otras columnas por las que se puede buscar. */
  busca?: (e: string) => string[];
  /** Un grupo incluye los que cuelgan de él (`padre_id`). */
  arbol?: true;
  /** Condición para tablas sin RLS. */
  visible?: (e: string) => string;
}

export interface Campo {
  nombre: string;
  descripcion: string;
  tipo: TipoDato;
  /** Valor sobre `h` (una fila de hechos) y `pr` (su producto): un id si hay `entidad`, un código si hay `valores`. */
  sql: string;
  entidad?: Entidad;
  /** Cómo se muestra lo que no tiene. */
  vacio?: string;
  /** Códigos y nombres, en su orden natural. */
  valores?: Record<string, string>;
  /** Sus valores van de menor a mayor: admite comparaciones. */
  ordenada?: true;
  /** Ordena el reporte en el tiempo. No se filtra: para eso está el período. */
  tiempo?: true;
  /** Filtro con condición propia y el valor que rige si no se indica otro. */
  condicion?: (valor: string) => string;
  porDefecto?: string;
}

export interface Conjunto {
  nombre: string;
  descripcion: string;
  permiso: Permiso;
  /** Muestra cómo está hoy: no usa el período. */
  foto?: true;
  medidas: Record<string, Medida>;
  dimensiones: Record<string, Campo>;
  /** Campos que solo sirven para filtrar. */
  filtros?: Record<string, Campo>;
  /** Consultas con nombre que terminan en `hechos`: una fila por cada cosa que se suma, con `p` (0 el período, 1 el anterior). */
  sql: (x: { hoy: string; costos: boolean }) => string;
}

/* ------------------------------------------------------------------ piezas de SQL */

const suma = (columna: string, cuando = '') => (si: string) => `COALESCE(sum(${columna}) FILTER (WHERE ${si}${cuando && ` AND ${cuando}`}), 0)`;
const distintos = (columna: string, cuando = '') => (si: string) => `count(DISTINCT ${columna}) FILTER (WHERE ${si}${cuando && ` AND ${cuando}`})`;

const LOCAL = (instante: string) => `${instante} AT TIME ZONE 'America/Santiago'`;
const EN_PERIODO = (instante: string) => `${instante} >= pe.desde AND ${instante} < pe.hasta`;
const EN_FECHAS = (fecha: string) => `${fecha} BETWEEN pe.dia_desde AND pe.dia_hasta`;

/**
 * Las filas de `origen` más columnas con un monto repartido según un peso dentro de cada `grupo`. Mismo criterio que
 * `prorratear` de la contabilidad: cada parte al entero más cercano y la diferencia a la de mayor peso.
 */
export function repartir(origen: string, grupo: string, desempate: string, partes: Record<string, [monto: string, peso: string]>): string {
  const xs = Object.entries(partes);
  return `SELECT x.*, ${xs
    .map(([columna, [monto]], i) => `COALESCE(x.r${i}, 0) + CASE WHEN x.o${i} = 1 THEN x.${monto} - COALESCE(sum(x.r${i}) OVER (PARTITION BY ${grupo}), 0) ELSE 0 END AS ${columna}`)
    .join(', ')}
    FROM (SELECT y.*, ${xs
      .map(
        ([, [monto, peso]], i) =>
          `floor(y.${monto}::numeric * y.${peso} / NULLIF(sum(y.${peso}) OVER (PARTITION BY ${grupo}), 0) + 0.5) AS r${i}, row_number() OVER (PARTITION BY ${grupo} ORDER BY abs(y.${peso}) DESC, ${desempate}) AS o${i}`,
      )
      .join(', ')} FROM ${origen} y) x`;
}

/**
 * Busca por índice en `tabla` para cada fila de una consulta con nombre. Postgres cree que esas consultas traen una sola
 * fila y, con un JOIN común, puede recorrerlas enteras por cada fila de la tabla. OFFSET 0 le impide reordenarlo.
 */
const BUSCAR = (tabla: string, alias: string, condicion: string) => `CROSS JOIN LATERAL (SELECT * FROM ${tabla} t WHERE ${condicion} OFFSET 0) ${alias}`;

/** Suma de la línea en un documento con neto e IVA aparte: las exentas valen su total; las afectas se reparten `afecto`. */
const MONTO_LINEA = (afecto: string) => `CASE WHEN l.exento THEN sum(l.total) OVER (PARTITION BY o.p, o.id, l.exento) ELSE ${afecto} END`;

/**
 * Costo de las líneas de `detalle` según el kardex del documento con que salieron (venta, guía o devolución), con el mismo
 * emparejamiento que el margen por producto (reportes/margen.ts): con receta, por su línea; sin receta, el primer
 * movimiento del producto va a su primera línea, el segundo a la segunda. Lo que no calza queda en el producto del kardex.
 * Se emparejan con una ventana y no con un JOIN, por lo mismo que BUSCAR.
 * `columnas`: las del documento, que pasan a cada costo.
 */
const COSTOS = (columnas: string[]) => {
  const de = (t: string) => columnas.map((c) => `${t}.${c}`).join(', ');
  return `
  salidas AS (SELECT DISTINCT ${de('d')}, d.salida_tipo, d.salida_id FROM detalle d),
  pares AS (
    SELECT ${de('s')}, s.salida_tipo, s.salida_id, false AS es_linea, m.producto_venta_id IS NOT NULL AS receta, COALESCE(m.producto_venta_id, m.producto_id) AS clave,
           CASE WHEN m.producto_venta_id IS NULL THEN row_number() OVER (PARTITION BY s.p, s.salida_id, m.producto_id, m.producto_venta_id IS NULL ORDER BY m.id) ELSE m.venta_linea END AS n,
           NULL::uuid AS producto_id, NULL::uuid AS promocion_id, NULL::uuid AS lista_precio_id, -m.cantidad * m.costo_unitario AS costo,
           format('%s:%s', CASE WHEN m.producto_venta_id IS NULL THEN pm.categoria_id ELSE pv.categoria_id END, pm.categoria_id) AS categorias
      FROM salidas s ${BUSCAR('movimientos_stock', 'm', 't.origen_tipo = s.salida_tipo AND t.origen_id = s.salida_id')}
      ${BUSCAR('productos', 'pm', 't.id = m.producto_id')} LEFT JOIN productos pv ON pv.id = m.producto_venta_id
     WHERE s.salida_tipo <> 'despacho' OR m.tipo = 'venta'
    UNION ALL
    SELECT ${de('d')}, d.salida_tipo, d.salida_id, true, x.receta, CASE WHEN x.receta THEN pr.id ELSE COALESCE(pr.pack_de, pr.id) END,
           CASE WHEN x.receta THEN d.salida_linea ELSE row_number() OVER (PARTITION BY d.p, d.salida_id, x.receta, COALESCE(pr.pack_de, pr.id) ORDER BY d.linea) END,
           d.producto_id, d.promocion_id, d.lista_precio_id, NULL, NULL
      FROM detalle d ${BUSCAR('productos', 'pr', 't.id = d.producto_id')} CROSS JOIN (VALUES (true), (false)) x(receta) WHERE pr.tipo <> 'servicio'
  ),
  costos AS (
    SELECT ${de('c')}, c.salida_tipo, c.salida_id, COALESCE(c.de_producto, c.clave) AS producto_id, c.de_promocion AS promocion_id, c.de_lista AS lista_precio_id, c.costo, c.categorias
      FROM (SELECT a.*, first_value(a.producto_id) OVER w AS de_producto, first_value(a.promocion_id) OVER w AS de_promocion, first_value(a.lista_precio_id) OVER w AS de_lista
              FROM pares a WINDOW w AS (PARTITION BY a.p, a.salida_id, a.receta, a.clave, a.n ORDER BY a.es_linea DESC)) c WHERE NOT c.es_linea
  )`;
};

/* ------------------------------------------------------------------ entidades y dimensiones comunes */

const PRODUCTOS: Entidad = { tabla: 'productos', nombre: (e) => `${e}.nombre`, busca: (e) => [`${e}.sku`] };
const CATEGORIAS: Entidad = { tabla: 'categorias', nombre: (e) => `${e}.nombre`, arbol: true };
const SUCURSALES: Entidad = { tabla: 'sucursales', nombre: (e) => `${e}.nombre` };
const CAJAS: Entidad = {
  tabla: 'cajas', nombre: (e) => `${e}.nombre || ' · ' || (SELECT su.nombre FROM sucursales su WHERE su.id = ${e}.sucursal_id)`, busca: (e) => [`${e}.nombre`],
};
const CLIENTES: Entidad = { tabla: 'clientes', nombre: (e) => `${e}.razon_social`, busca: (e) => [`${e}.rut || '-' || ${e}.dv`] };
const PROVEEDORES: Entidad = { tabla: 'proveedores', nombre: (e) => `${e}.razon_social`, busca: (e) => [`${e}.rut || '-' || ${e}.dv`] };
const USUARIOS: Entidad = {
  tabla: 'usuarios', nombre: (e) => `${e}.nombre`,
  visible: (e) => `EXISTS (SELECT 1 FROM membresias me WHERE me.usuario_id = ${e}.id AND me.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)`,
};
const CUENTAS: Entidad = { tabla: 'cuentas', nombre: (e) => `${e}.codigo || ' ' || ${e}.nombre`, busca: (e) => [`${e}.codigo`, `${e}.nombre`], arbol: true };
const CENTROS: Entidad = { tabla: 'centros_costo', nombre: (e) => `${e}.codigo || ' ' || ${e}.nombre`, busca: (e) => [`${e}.codigo`, `${e}.nombre`] };
const PROMOCIONES: Entidad = { tabla: 'promociones', nombre: (e) => `${e}.nombre` };
const LISTAS: Entidad = { tabla: 'listas_precios', nombre: (e) => `${e}.nombre` };
const GASTOS: Entidad = { tabla: 'categorias_gasto', nombre: (e) => `${e}.nombre` };

const entidad = (nombre: string, descripcion: string, sql: string, de: Entidad, vacio: string): Campo => ({ nombre, descripcion, tipo: 'texto', sql, entidad: de, vacio });
const lista = (nombre: string, descripcion: string, sql: string, valores: Record<string, string>, ordenada?: true): Campo => ({
  nombre, descripcion, tipo: 'texto', sql, valores, ...(ordenada ? { ordenada } : {}),
});

const DE_PRODUCTO = {
  producto: entidad('Producto', 'El producto o servicio', 'h.producto_id', PRODUCTOS, 'Sin producto'),
  categoria: entidad('Categoría', 'La categoría del producto; al filtrar incluye sus subcategorías', 'pr.categoria_id', CATEGORIAS, 'Sin categoría'),
  sku: { nombre: 'SKU', descripcion: 'El código interno del producto', tipo: 'texto', sql: 'pr.sku', vacio: 'Sin SKU' } satisfies Campo,
};
const SUCURSAL = entidad('Sucursal', 'La sucursal o local', 'h.sucursal_id', SUCURSALES, 'Sin sucursal');
const CLIENTE = entidad('Cliente', 'El cliente identificado en el documento', 'h.cliente_id', CLIENTES, 'Sin cliente');
const VENDEDOR = entidad('Vendedor', 'Quién hizo la venta', 'h.vendedor_id', USUARIOS, 'Sin vendedor');
const PROVEEDOR = entidad('Proveedor', 'A quién se le compró', 'h.proveedor_id', PROVEEDORES, 'Sin proveedor');
const PROMOCION = entidad('Promoción', 'La promoción que se aplicó', 'h.promocion_id', PROMOCIONES, 'Sin promoción');
const LISTA = entidad('Lista de precios', 'La lista con que se vendió', 'h.lista_precio_id', LISTAS, 'Precio normal');

/** Con comparación, el período anterior se corre (`h.corre`) para que cada fecha calce con la suya de ahora. */
const FECHA = 'h.local + h.corre';
const TIEMPO: Record<string, Campo> = {
  dia: {
    nombre: 'Día', descripcion: 'Cada día', tipo: 'fecha', tiempo: true,
    // Un día sin par en este período (el 31 contra un mes de 30) queda fuera de las filas; el total sí lo cuenta.
    sql: `CASE WHEN (${FECHA}) - h.corre = h.local THEN to_char(${FECHA}, 'YYYY-MM-DD') END`,
  },
  semana: { nombre: 'Semana', descripcion: 'Cada semana, por la fecha de su lunes', tipo: 'fecha', tiempo: true, sql: `to_char(date_trunc('week', ${FECHA}), 'YYYY-MM-DD')` },
  mes: { nombre: 'Mes', descripcion: 'Cada mes (AAAA-MM)', tipo: 'texto', tiempo: true, sql: `to_char(${FECHA}, 'YYYY-MM')` },
  trimestre: { nombre: 'Trimestre', descripcion: 'Cada trimestre (AAAA-T1)', tipo: 'texto', tiempo: true, sql: `to_char(${FECHA}, 'YYYY"-T"Q')` },
  anio: { nombre: 'Año', descripcion: 'Cada año', tipo: 'texto', tiempo: true, sql: `to_char(${FECHA}, 'YYYY')` },
  dia_semana: lista('Día de la semana', 'De lunes a domingo', 'extract(isodow FROM h.local)::int::text',
    { 1: 'Lunes', 2: 'Martes', 3: 'Miércoles', 4: 'Jueves', 5: 'Viernes', 6: 'Sábado', 7: 'Domingo' }, true),
};
const HORA = lista('Hora', 'La hora del día en que ocurrió', `to_char(h.local, 'HH24":00"')`,
  Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`${String(i).padStart(2, '0')}:00`, `${String(i).padStart(2, '0')}:00`])), true);

const TRAMO = lista('Atraso', 'Cuántos días lleva vencido, por tramos',
  `CASE WHEN h.dias <= 0 THEN 'al_dia' WHEN h.dias <= 30 THEN '1_30' WHEN h.dias <= 60 THEN '31_60' WHEN h.dias <= 90 THEN '61_90' ELSE 'mas_90' END`,
  { al_dia: 'Al día', '1_30': '1 a 30 días', '31_60': '31 a 60 días', '61_90': '61 a 90 días', mas_90: 'Más de 90 días' }, true);
const DIAS_VENCIDO: Campo = { nombre: 'Días de atraso', descripcion: 'Días desde el vencimiento; negativo si aún no vence', tipo: 'numero', sql: 'h.dias' };
const VENCIMIENTO: Campo = { nombre: 'Vencimiento', descripcion: 'La fecha en que vence', tipo: 'fecha', sql: 'h.vencimiento::text', vacio: 'Sin fecha' };

const TIPOS_VENTA = { boleta: 'Boleta', factura: 'Factura', factura_exportacion: 'Factura de exportación' };
const TIPOS_COMPRA = {
  factura: 'Factura', factura_exenta: 'Factura exenta', factura_compra: 'Factura de compra', nota_debito: 'Nota de débito', nota_credito: 'Nota de crédito',
  boleta_honorarios: 'Boleta de honorarios', boleta: 'Boleta', sin_documento: 'Sin documento', factura_extranjera: 'Factura extranjera',
};

/* ------------------------------------------------------------------ conjuntos */

/** Lo rebajado en una línea. Un precio fijo de promoción no deja descuento anotado: es la diferencia con el precio normal. */
const REBAJA = `CASE WHEN l.promocion_id IS NOT NULL AND l.descuento_promocion = 0 THEN GREATEST(round(l.precio_base * l.cantidad) - l.total, 0) ELSE l.descuento END`;

const DE_VENTA = ['p', 'corre', 'local', 'signo', 'id', 'sucursal_id', 'caja_id', 'vendedor_id', 'cliente_id', 'tipo_documento', 'canal', 'turno_id'];
const DE_GUIA = ['p', 'corre', 'local', 'id', 'tipo', 'estado', 'sucursal_id', 'cliente_id', 'comuna', 'usuario_id'];

const VENTAS: Conjunto = {
  nombre: 'Ventas', permiso: 'reportes.ver',
  descripcion: 'Lo vendido con boleta o factura, menos lo devuelto. Lo entregado con guía cuenta cuando se factura',
  medidas: {
    venta_neta: { nombre: 'Venta neta', descripcion: 'Lo vendido sin IVA, menos lo devuelto', tipo: 'pesos', sql: suma('h.venta') },
    venta_con_iva: { nombre: 'Venta con IVA', descripcion: 'Lo vendido con IVA, menos lo devuelto', tipo: 'pesos', sql: suma('h.con_iva') },
    unidades: { nombre: 'Unidades', descripcion: 'Cantidad vendida, menos la devuelta', tipo: 'numero', sql: suma('h.unidades') },
    documentos: { nombre: 'Boletas y facturas', descripcion: 'Cuántas ventas se hicieron; las devoluciones no restan', tipo: 'numero', sql: distintos('h.documento') },
    ticket: {
      nombre: 'Ticket promedio', descripcion: 'Venta neta promedio por boleta o factura, antes de devoluciones', tipo: 'pesos',
      sql: (si) => `round(sum(h.venta) FILTER (WHERE ${si} AND h.documento IS NOT NULL) / NULLIF(${distintos('h.documento')(si)}, 0))`,
    },
    descuento: { nombre: 'Descuentos', descripcion: 'Lo rebajado por descuentos y promociones, con IVA', tipo: 'pesos', sql: suma('h.descuento') },
    costo: { nombre: 'Costo', descripcion: 'Lo que costó la mercadería vendida', tipo: 'pesos', costos: true, contable: true, sql: suma('h.costo') },
    margen: { nombre: 'Margen', descripcion: 'Venta neta menos costo', tipo: 'pesos', costos: true, de: ['venta_neta', 'costo'], formula: (v, c) => `${v} - ${c}` },
    margen_pct: {
      nombre: 'Margen %', descripcion: 'Margen como porcentaje de la venta neta', tipo: 'porcentaje', costos: true, de: ['venta_neta', 'costo'],
      formula: (v, c) => `floor((${v} - ${c}) * 1000 / NULLIF(abs(${v}), 0) + 0.5) / 10`,
    },
    devoluciones: { nombre: 'Devoluciones', descripcion: 'Venta neta devuelta', tipo: 'pesos', sql: (si) => `-${suma('h.venta', 'h.signo < 0')(si)}` },
  },
  dimensiones: {
    ...DE_PRODUCTO,
    sucursal: SUCURSAL,
    caja: entidad('Caja', 'La caja donde se vendió', 'h.caja_id', CAJAS, 'Sin caja'),
    vendedor: VENDEDOR,
    cliente: CLIENTE,
    tipo_documento: lista('Tipo de documento', 'Boleta o factura', 'h.tipo_documento', TIPOS_VENTA),
    canal: lista('Canal', 'Por caja, a empresas con pedido, o exportación', `CASE WHEN h.tipo_documento = 'factura_exportacion' THEN 'exportacion' ELSE h.canal END`,
      { pos: 'Caja', empresa: 'Venta a empresas', exportacion: 'Exportación' }),
    promocion: PROMOCION,
    lista_precio: LISTA,
    ...TIEMPO,
    hora: HORA,
  },
  // Una devolución vuelve a calcularse como su asiento: en netos si hubo documento tributario, con IVA si no.
  sql: ({ costos }) => `
  docs AS (
    SELECT pe.p, pe.corre, 1 AS signo, v.id, v.id AS venta_id, ${LOCAL('v.creada_en')} AS local, v.neto, v.total, false AS en_netos, v.tipo_documento, v.canal, v.turno_id,
           v.sucursal_id, v.caja_id, v.vendedor_id, v.cliente_id
      FROM periodos pe JOIN ventas v ON ${EN_PERIODO('v.creada_en')}
     WHERE v.estado = 'pagada' AND v.tipo_documento IN ('boleta', 'factura', 'factura_exportacion')
    UNION ALL
    SELECT pe.p, pe.corre, -1, d.id, v.id, ${LOCAL('d.creada_en')}, NULL, d.total, v.tipo_documento = 'factura' OR EXISTS (SELECT 1 FROM documentos x WHERE x.venta_id = v.id),
           v.tipo_documento, v.canal, NULL, v.sucursal_id, v.caja_id, v.vendedor_id, v.cliente_id
      FROM periodos pe JOIN devoluciones d ON ${EN_PERIODO('d.creada_en')} JOIN ventas v ON v.id = d.venta_id WHERE v.tipo_documento IN ('boleta', 'factura')
  ),
  detalle AS (
    SELECT o.*, l.linea, l.producto_id, l.promocion_id, l.lista_precio_id, l.exento, l.cantidad, l.total::numeric AS peso, ${REBAJA}::numeric AS rebaja,
           CASE WHEN l.despacho_id IS NULL THEN 'venta' ELSE 'despacho' END AS salida_tipo, COALESCE(l.despacho_id, o.id) AS salida_id, COALESCE(l.despacho_linea, l.linea) AS salida_linea
      FROM docs o ${BUSCAR('venta_lineas', 'l', 't.venta_id = o.venta_id')} WHERE o.signo = 1
    UNION ALL
    SELECT o.*, l.linea, l.producto_id, l.promocion_id, l.lista_precio_id, l.exento, dl.cantidad,
           b.bruto - CASE WHEN dl.descuento_promocion > 0 THEN dl.descuento_promocion ELSE round(b.bruto * l.descuento_porcentaje / 100) END,
           CASE WHEN dl.descuento_promocion > 0 THEN dl.descuento_promocion ELSE round(${REBAJA} * dl.cantidad / l.cantidad) END, 'devolucion', o.id, dl.linea
      FROM docs o ${BUSCAR('devolucion_lineas', 'dl', 't.devolucion_id = o.id')} ${BUSCAR('venta_lineas', 'l', 't.venta_id = o.venta_id AND t.linea = dl.linea')}
      CROSS JOIN LATERAL (SELECT round(dl.cantidad * l.precio_unitario) AS bruto) b WHERE o.signo = -1
  ),
  montos AS (
    SELECT d.*, CASE WHEN d.exento THEN sum(d.peso) OVER g
                     WHEN d.signo = 1 THEN d.neto
                     WHEN d.en_netos THEN sum(floor((d.peso * 200 + 119) / 238)) OVER g
                     ELSE floor((sum(d.peso) OVER g * 200 + 119) / 238) END AS monto_neto,
           CASE WHEN d.exento THEN sum(d.peso) OVER g ELSE d.total - COALESCE(sum(d.peso) FILTER (WHERE d.exento) OVER (PARTITION BY d.p, d.id), 0) END AS monto_total
      FROM detalle d WINDOW g AS (PARTITION BY d.p, d.id, d.exento)
  ),${costos ? `${COSTOS(DE_VENTA)},` : ''}
  hechos AS (
    SELECT ${DE_VENTA.join(', ')}, producto_id, promocion_id, lista_precio_id, signo * venta AS venta, signo * con_iva AS con_iva, signo * cantidad AS unidades, signo * rebaja AS descuento,
           NULL::numeric AS costo, CASE WHEN signo = 1 THEN id END AS documento, NULL AS grupo
      FROM (${repartir('montos', 'p, id, exento', 'linea', { venta: ['monto_neto', 'peso'], con_iva: ['monto_total', 'peso'] })}) r
    ${costos ? `UNION ALL SELECT ${DE_VENTA.join(', ')}, producto_id, promocion_id, lista_precio_id, 0, 0, 0, 0, costo, NULL,
           format('%s:%s', CASE WHEN salida_tipo = 'venta' AND tipo_documento = 'boleta' THEN turno_id ELSE salida_id END, categorias) FROM costos` : ''}
  )`,
};

const MEDIOS: Conjunto = {
  nombre: 'Medios de pago', permiso: 'reportes.ver',
  descripcion: 'Lo que se cobró y devolvió en caja por cada medio, con propinas. No incluye los cobros de ventas a crédito',
  medidas: {
    cobrado: { nombre: 'Cobrado', descripcion: 'Lo recibido de los clientes al vender', tipo: 'pesos', sql: suma('h.cobrado') },
    devuelto: { nombre: 'Devuelto', descripcion: 'Lo entregado a los clientes por devoluciones', tipo: 'pesos', sql: suma('h.devuelto') },
    neto: { nombre: 'Cobrado menos devuelto', descripcion: 'Lo que quedó por cada medio', tipo: 'pesos', sql: suma('h.cobrado - h.devuelto') },
    pagos: { nombre: 'Pagos', descripcion: 'Cuántos pagos se recibieron', tipo: 'numero', sql: distintos('h.pago') },
  },
  dimensiones: {
    medio: lista('Medio de pago', 'Efectivo, tarjeta o transferencia', 'h.medio', Object.fromEntries(MEDIOS_PAGO.map((m) => [m.codigo, m.nombre]))),
    sucursal: SUCURSAL,
    caja: entidad('Caja', 'La caja donde se cobró o se devolvió', 'h.caja_id', CAJAS, 'Sin caja'),
    usuario: entidad('Quién cobró', 'La persona que cobró o hizo la devolución', 'h.usuario_id', USUARIOS, 'Sin nombre'),
    ...TIEMPO,
    hora: HORA,
  },
  sql: () => `
  hechos AS (
    SELECT pe.p, pe.corre, ${LOCAL('v.creada_en')} AS local, pa.medio, v.sucursal_id, v.caja_id, v.vendedor_id AS usuario_id, pa.monto AS cobrado, 0::bigint AS devuelto, pa.id AS pago
      FROM periodos pe JOIN ventas v ON ${EN_PERIODO('v.creada_en')} JOIN pagos pa ON pa.venta_id = v.id WHERE v.estado = 'pagada'
    UNION ALL
    -- El efectivo devuelto se redondea a $10, como sale de la caja.
    SELECT pe.p, pe.corre, ${LOCAL('d.creada_en')}, d.medio, v.sucursal_id, COALESCE(t.caja_id, v.caja_id), d.usuario_id, 0,
           CASE WHEN d.medio = 'efectivo' THEN (d.total - d.aplicado_saldo + 4) / 10 * 10 ELSE d.total - d.aplicado_saldo END, NULL
      FROM periodos pe JOIN devoluciones d ON ${EN_PERIODO('d.creada_en')} JOIN ventas v ON v.id = d.venta_id LEFT JOIN turnos_caja t ON t.id = d.turno_id
     WHERE d.total > d.aplicado_saldo
  )`,
};

const COMPRAS: Conjunto = {
  nombre: 'Compras', permiso: 'compras.ver',
  descripcion: 'Documentos de proveedores aceptados, por fecha de emisión. Las notas de crédito restan',
  medidas: {
    compra_neta: { nombre: 'Compra neta', descripcion: 'Lo comprado sin IVA', tipo: 'pesos', sql: suma('h.compra') },
    compra_total: { nombre: 'Compra total', descripcion: 'Lo comprado, con IVA y otros impuestos', tipo: 'pesos', sql: suma('h.con_iva') },
    unidades: { nombre: 'Unidades', descripcion: 'Cantidad de productos comprados', tipo: 'numero', sql: suma('h.unidades') },
    documentos: { nombre: 'Documentos', descripcion: 'Cuántos documentos de proveedores', tipo: 'numero', sql: distintos('h.id') },
  },
  dimensiones: {
    proveedor: PROVEEDOR,
    ...DE_PRODUCTO,
    categoria_gasto: entidad('Tipo de gasto', 'La clasificación de los gastos que no son mercadería', 'h.categoria_gasto_id', GASTOS, 'Sin tipo de gasto'),
    tipo_documento: lista('Tipo de documento', 'Factura, boleta, nota de crédito…', 'h.tipo', TIPOS_COMPRA),
    sucursal: SUCURSAL,
    ...TIEMPO,
  },
  sql: () => `
  detalle AS (
    SELECT pe.p, pe.corre, c.fecha_emision::timestamp AS local, c.id, c.proveedor_id, c.tipo, c.sucursal_id, x.signo, x.signo * (c.neto + c.exento) AS monto_neto, x.signo * c.total AS monto_total,
           l.linea, l.producto_id, l.categoria_gasto_id, COALESCE(l.total, 0) AS peso, CASE WHEN l.producto_id IS NULL THEN 0 ELSE x.signo * l.cantidad * l.factor END AS unidades
      FROM periodos pe JOIN compras c ON ${EN_FECHAS('c.fecha_emision')} CROSS JOIN LATERAL (SELECT CASE WHEN c.tipo = 'nota_credito' THEN -1 ELSE 1 END AS signo) x
      LEFT JOIN compra_lineas l ON l.compra_id = c.id WHERE c.estado = 'aceptada'
  ),
  hechos AS (${repartir('detalle', 'p, id', 'linea', { compra: ['monto_neto', 'peso'], con_iva: ['monto_total', 'peso'] })})`,
};

const STOCK: Conjunto = {
  nombre: 'Stock de hoy', permiso: 'reportes.ver', foto: true,
  descripcion: 'Lo que hay ahora en cada sucursal. No incluye lo que va en camino entre sucursales',
  medidas: {
    unidades: { nombre: 'Unidades', descripcion: 'Existencia en las sucursales, sin lo que va en camino', tipo: 'numero', sql: suma('h.cantidad') },
    productos: { nombre: 'Productos', descripcion: 'Cuántos productos distintos', tipo: 'numero', sql: distintos('h.producto_id') },
    valor_costo: { nombre: 'Valor al costo', descripcion: 'La existencia a su costo promedio', tipo: 'pesos', costos: true, sql: suma('h.costo') },
    valor_venta: { nombre: 'Valor a precio de venta', descripcion: 'La existencia a su precio normal con IVA', tipo: 'pesos', sql: suma('h.venta') },
  },
  dimensiones: {
    ...DE_PRODUCTO,
    sucursal: { ...SUCURSAL, vacio: 'Sin existencias' },
    bajo_minimo: {
      nombre: 'Bajo el mínimo', descripcion: 'Si queda menos que el stock mínimo, sumando todas las sucursales y lo que va en camino', tipo: 'booleano', sql: 'h.bajo_minimo',
    },
  },
  // «Bajo el mínimo» es la misma regla de la alerta de stock (stock/stock.service.ts). Un plato con receta no lleva stock propio.
  sql: () => `
  hechos AS (
    SELECT 0 AS p, p.id AS producto_id, s.sucursal_id, COALESCE(s.cantidad, 0) AS cantidad, round(COALESCE(s.cantidad, 0) * p.costo_promedio) AS costo,
           round(COALESCE(s.cantidad, 0) * p.precio) AS venta,
           p.activo AND p.stock_minimo > 0 AND r.producto_id IS NULL AND COALESCE(sum(s.cantidad) OVER (PARTITION BY p.id), 0) + COALESCE(t.cantidad, 0) < p.stock_minimo AS bajo_minimo
      FROM productos p LEFT JOIN stock s ON s.producto_id = p.id
      LEFT JOIN (SELECT producto_id, sum(cantidad) AS cantidad FROM ${EN_TRANSITO} x GROUP BY producto_id) t ON t.producto_id = p.id
      LEFT JOIN recetas r ON r.producto_id = p.id AND r.vigente AND r.modo = 'venta'
     WHERE p.tipo IN ('simple', 'pesable') AND (COALESCE(s.cantidad, 0) <> 0 OR (p.activo AND r.producto_id IS NULL))
  )`,
};

const MOVIMIENTOS: Conjunto = {
  nombre: 'Movimientos de stock', permiso: 'reportes.ver',
  descripcion: 'Lo que entró y salió de las sucursales: ingresos, ventas, mermas, ajustes, traslados y producción',
  medidas: {
    entradas: { nombre: 'Entradas', descripcion: 'Unidades que entraron', tipo: 'numero', sql: suma('h.cantidad', 'h.cantidad > 0') },
    salidas: { nombre: 'Salidas', descripcion: 'Unidades que salieron', tipo: 'numero', sql: (si) => `-${suma('h.cantidad', 'h.cantidad < 0')(si)}` },
    variacion: { nombre: 'Entradas menos salidas', descripcion: 'Cuánto cambió el stock', tipo: 'numero', sql: suma('h.cantidad') },
    movimientos: { nombre: 'Movimientos', descripcion: 'Cuántos movimientos hubo', tipo: 'numero', sql: (si) => `count(*) FILTER (WHERE ${si})` },
    costo_entradas: { nombre: 'Costo de lo que entró', descripcion: 'Entradas a su costo', tipo: 'pesos', costos: true, sql: suma('h.costo', 'h.cantidad > 0') },
    costo_salidas: { nombre: 'Costo de lo que salió', descripcion: 'Salidas a su costo', tipo: 'pesos', costos: true, sql: (si) => `-${suma('h.costo', 'h.cantidad < 0')(si)}` },
  },
  dimensiones: {
    tipo: lista('Tipo de movimiento', 'Por qué cambió el stock', 'h.tipo', {
      inicial: 'Stock inicial', ingreso: 'Ingreso', venta: 'Venta', devolucion: 'Devolución', merma: 'Merma', ajuste: 'Ajuste', traslado_salida: 'Traslado enviado',
      traslado_entrada: 'Traslado recibido', produccion_consumo: 'Consumo de producción', produccion_ingreso: 'Ingreso de producción',
      devolucion_proveedor: 'Devolución a proveedor',
    }),
    ...DE_PRODUCTO,
    sucursal: SUCURSAL,
    usuario: entidad('Quién lo hizo', 'La persona que hizo el movimiento', 'h.usuario_id', USUARIOS, 'Automático'),
    ...TIEMPO,
    hora: HORA,
  },
  sql: () => `
  hechos AS (
    SELECT pe.p, pe.corre, ${LOCAL('m.creado_en')} AS local, m.tipo, m.producto_id, m.sucursal_id, m.usuario_id, m.cantidad, round(m.cantidad * m.costo_unitario) AS costo
      FROM periodos pe JOIN movimientos_stock m ON ${EN_PERIODO('m.creado_en')}
  )`,
};

const LOTES: Conjunto = {
  nombre: 'Lotes y vencimientos', permiso: 'stock.ajustar', foto: true,
  descripcion: 'Los lotes que hay ahora en cada sucursal, con su vencimiento. No incluye lo que va en camino',
  medidas: {
    unidades: { nombre: 'Unidades', descripcion: 'Existencia de los lotes', tipo: 'numero', sql: suma('h.cantidad') },
    lotes: { nombre: 'Lotes', descripcion: 'Cuántos lotes distintos', tipo: 'numero', sql: distintos('h.lote_id') },
    valor_costo: { nombre: 'Valor al costo', descripcion: 'La existencia de los lotes a su costo promedio', tipo: 'pesos', costos: true, sql: suma('h.costo') },
  },
  dimensiones: {
    ...DE_PRODUCTO,
    sucursal: SUCURSAL,
    lote: { nombre: 'Lote', descripcion: 'El código del lote', tipo: 'texto', sql: 'h.lote' },
    vencimiento: VENCIMIENTO,
    mes_vencimiento: { nombre: 'Mes de vencimiento', descripcion: 'El mes en que vence (AAAA-MM)', tipo: 'texto', sql: `to_char(h.vencimiento, 'YYYY-MM')`, vacio: 'Sin fecha' },
    estado: lista('Estado', 'Vencido, por vencer según el aviso del producto, o vigente',
      `CASE WHEN h.dias IS NULL THEN 'sin_fecha' WHEN h.dias < 0 THEN 'vencido' WHEN h.dias <= pr.dias_aviso_vencimiento THEN 'por_vencer' ELSE 'vigente' END`,
      { vencido: 'Vencido', por_vencer: 'Por vencer', vigente: 'Vigente', sin_fecha: 'Sin fecha' }),
  },
  filtros: { dias_para_vencer: { nombre: 'Días para vencer', descripcion: 'Días que faltan; negativo si ya venció', tipo: 'numero', sql: 'h.dias' } },
  sql: ({ hoy }) => `
  hechos AS (
    SELECT 0 AS p, sl.producto_id, sl.sucursal_id, sl.cantidad, round(sl.cantidad * p.costo_promedio) AS costo, l.id AS lote_id, l.codigo AS lote, l.vencimiento, l.vencimiento - ${hoy} AS dias
      FROM stock_lotes sl JOIN lotes l ON l.id = sl.lote_id JOIN productos p ON p.id = sl.producto_id WHERE sl.cantidad > 0
  )`,
};

const DE_DEUDA: Record<string, Medida> = {
  saldo: { nombre: 'Saldo', descripcion: 'Lo que falta pagar', tipo: 'pesos', sql: suma('h.saldo') },
  vencido: { nombre: 'Vencido', descripcion: 'La parte del saldo que ya venció', tipo: 'pesos', sql: suma('h.saldo', 'h.saldo > 0 AND h.dias > 0') },
  documentos: { nombre: 'Documentos', descripcion: 'Cuántos documentos tienen saldo', tipo: 'numero', sql: distintos('h.id', 'h.saldo <> 0') },
  saldo_a_favor: { nombre: 'Saldo a favor', descripcion: 'Los anticipos sin usar. No están descontados del saldo', tipo: 'pesos', sql: suma('h.a_favor') },
};

const POR_COBRAR: Conjunto = {
  nombre: 'Por cobrar', permiso: 'cobranza.ver', foto: true,
  descripcion: 'Lo que los clientes deben hoy: ventas a crédito y cheques protestados. Sus anticipos sin usar van aparte, en el saldo a favor',
  medidas: DE_DEUDA,
  dimensiones: {
    cliente: CLIENTE,
    atraso: TRAMO,
    vencimiento: VENCIMIENTO,
    tipo_documento: lista('Tipo de documento', 'Factura, boleta o cheque protestado', 'h.tipo', { ...TIPOS_VENTA, nota_debito: 'Nota de débito', cheque_protestado: 'Cheque protestado', anticipo: 'Anticipo' }),
    vendedor: VENDEDOR,
    sucursal: SUCURSAL,
  },
  filtros: { dias_vencido: DIAS_VENCIDO },
  sql: ({ hoy }) => `
  hechos AS (
    SELECT 0 AS p, x.*, 0::numeric AS a_favor, ${hoy} - x.vencimiento AS dias FROM (
      SELECT v.id, v.cliente_id, v.sucursal_id, v.vendedor_id, v.tipo_documento AS tipo, v.vencimiento, v.saldo::numeric AS saldo FROM ventas v
       WHERE v.condicion = 'credito' AND v.estado = 'pagada' AND v.estado_cobro = 'pendiente'
      UNION ALL
      SELECT ch.id, ch.cliente_id, NULL, NULL, 'cheque_protestado', ch.fecha_protesto, ${PROTESTO_PENDIENTE_SQL} FROM cheques ch
       WHERE ch.tipo = 'recibido' AND ch.estado = 'protestado' AND ch.cliente_id IS NOT NULL) x
     WHERE x.saldo > 0
    UNION ALL
    SELECT * FROM (SELECT 0, cx.id, cx.cliente_id, NULL::uuid, NULL::uuid, 'anticipo', NULL::date, 0::numeric, (${DISPONIBLE_COBRO_SQL})::numeric AS a_favor, 0
                     FROM cobros cx WHERE cx.estado = 'vigente' AND cx.anticipo > 0) y WHERE y.a_favor > 0
  )`,
};

const POR_PAGAR: Conjunto = {
  nombre: 'Por pagar', permiso: 'compras.ver', foto: true,
  descripcion: 'Lo que se debe hoy a los proveedores. Las notas de crédito a favor restan; los anticipos sin usar van aparte, en el saldo a favor',
  medidas: DE_DEUDA,
  dimensiones: {
    proveedor: PROVEEDOR,
    atraso: TRAMO,
    vencimiento: VENCIMIENTO,
    tipo_documento: lista('Tipo de documento', 'Factura, boleta, nota de crédito…', 'h.tipo', { ...TIPOS_COMPRA, anticipo: 'Anticipo' }),
    sucursal: SUCURSAL,
  },
  filtros: { dias_vencido: DIAS_VENCIDO },
  sql: ({ hoy }) => `
  saldos AS (${SALDOS_SQL}),
  hechos AS (
    SELECT 0 AS p, c.id, c.proveedor_id, c.sucursal_id, c.tipo, c.fecha_vencimiento AS vencimiento, sa.saldo::numeric AS saldo, 0::numeric AS a_favor,
           CASE WHEN sa.saldo > 0 THEN ${hoy} - c.fecha_vencimiento ELSE 0 END AS dias
      FROM compras c JOIN saldos sa ON sa.id = c.id WHERE sa.saldo <> 0
    UNION ALL
    SELECT * FROM (SELECT 0, px.id, px.proveedor_id, NULL::uuid, 'anticipo', NULL::date, 0::numeric, (${DISPONIBLE_PAGO_SQL})::numeric AS a_favor, 0
                     FROM pagos_proveedores px WHERE px.estado = 'vigente' AND px.anticipo > 0) y WHERE y.a_favor > 0
  )`,
};

const CONTABILIDAD: Conjunto = {
  nombre: 'Contabilidad', permiso: 'contabilidad.ver',
  descripcion: 'Los movimientos de los asientos, como en el libro mayor. Usa el libro IFRS si no se filtra otro',
  medidas: {
    saldo: { nombre: 'Debe menos haber', descripcion: 'Cuánto cambió la cuenta; los ingresos y los pasivos que suben salen negativos', tipo: 'pesos', sql: suma('h.debe - h.haber') },
    debe: { nombre: 'Debe', descripcion: 'La suma de los cargos', tipo: 'pesos', sql: suma('h.debe') },
    haber: { nombre: 'Haber', descripcion: 'La suma de los abonos', tipo: 'pesos', sql: suma('h.haber') },
    movimientos: { nombre: 'Movimientos', descripcion: 'Cuántas líneas de asientos', tipo: 'numero', sql: (si) => `count(*) FILTER (WHERE ${si})` },
  },
  dimensiones: {
    cuenta: entidad('Cuenta', 'La cuenta contable; al filtrar incluye sus subcuentas', 'h.cuenta_id', CUENTAS, 'Sin cuenta'),
    tipo_cuenta: lista('Tipo de cuenta', 'Activo, pasivo, ingreso, gasto…', 'h.tipo_cuenta',
      { activo: 'Activo', pasivo: 'Pasivo', patrimonio: 'Patrimonio', ingreso: 'Ingreso', costo: 'Costo', gasto: 'Gasto' }),
    centro_costo: entidad('Centro de costo', 'El centro de costo de la línea', 'h.centro_costo_id', CENTROS, 'Sin centro de costo'),
    tipo_asiento: lista('Tipo de asiento', 'Automático, manual, ajuste, cierre…', 'h.tipo_asiento',
      { apertura: 'Apertura', automatico: 'Automático', manual: 'Manual', recurrente: 'Recurrente', reversa: 'Reversa', ajuste: 'Ajuste', cierre: 'Cierre' }),
    registro: lista('En qué libro está', 'Si la línea está en ambos libros o en uno solo', 'h.libro', { ambos: 'Ambos libros', ifrs: 'Solo IFRS', tributario: 'Solo tributario' }),
    ...TIEMPO,
  },
  filtros: {
    // Una línea en ambos libros cuenta en los dos: mezclarlos sumaría dos veces.
    libro: {
      ...lista('Libro', 'IFRS o tributario', 'h.libro', { ifrs: 'IFRS', tributario: 'Tributario' }), condicion: (valor) => `h.libro IN ('ambos', ${valor})`, porDefecto: 'ifrs',
    },
  },
  sql: () => `
  hechos AS (
    SELECT pe.p, pe.corre, a.fecha::timestamp AS local, a.tipo AS tipo_asiento, l.cuenta_id, c.tipo AS tipo_cuenta, l.centro_costo_id, l.libro, l.debe, l.haber
      FROM periodos pe JOIN asientos a ON ${EN_FECHAS('a.fecha')} JOIN asiento_lineas l ON l.asiento_id = a.id JOIN cuentas c ON c.id = l.cuenta_id
  )`,
};

const PEDIDOS: Conjunto = {
  nombre: 'Pedidos de clientes', permiso: 'pedidos.ver',
  descripcion: 'Los pedidos de venta por la fecha en que se tomaron, sin los anulados',
  medidas: {
    pedidos: { nombre: 'Pedidos', descripcion: 'Cuántos pedidos', tipo: 'numero', sql: distintos('h.id') },
    neto: { nombre: 'Monto neto', descripcion: 'Lo pedido sin IVA', tipo: 'pesos', sql: suma('h.venta') },
    total: { nombre: 'Monto con IVA', descripcion: 'Lo pedido con IVA', tipo: 'pesos', sql: suma('h.con_iva') },
    unidades: { nombre: 'Unidades', descripcion: 'Cantidad pedida', tipo: 'numero', sql: suma('h.cantidad') },
    por_entregar: { nombre: 'Unidades por entregar', descripcion: 'Lo que falta despachar de los pedidos confirmados', tipo: 'numero', sql: suma('h.pendiente') },
    neto_por_entregar: { nombre: 'Neto por entregar', descripcion: 'El valor sin IVA de lo que falta despachar', tipo: 'pesos', sql: suma('round(h.venta * h.pendiente / h.cantidad)') },
  },
  dimensiones: {
    cliente: CLIENTE,
    ...DE_PRODUCTO,
    vendedor: { ...VENDEDOR, descripcion: 'Quién tomó el pedido' },
    sucursal: SUCURSAL,
    estado: lista('Estado', 'En qué va el pedido', 'h.estado', { borrador: 'Borrador', confirmado: 'Confirmado', cerrado: 'Cerrado' }),
    condicion: lista('Forma de pago', 'Contado o crédito', 'h.condicion', { contado: 'Contado', credito: 'Crédito' }),
    fecha_entrega: { nombre: 'Fecha de entrega', descripcion: 'Cuándo se prometió entregar', tipo: 'fecha', sql: 'h.fecha_entrega::text', vacio: 'Sin fecha' },
    promocion: PROMOCION,
    lista_precio: LISTA,
    ...TIEMPO,
  },
  sql: () => `
  detalle AS (
    SELECT o.*, l.linea, l.producto_id, l.promocion_id, l.lista_precio_id, l.exento, l.cantidad, CASE WHEN o.estado = 'confirmado' THEN l.cantidad - l.despachada ELSE 0 END AS pendiente,
           l.total AS peso, ${MONTO_LINEA('o.monto')} AS monto_neto, ${MONTO_LINEA('o.monto + o.iva')} AS monto_total
      FROM (SELECT pe.p, pe.corre, ${LOCAL('d.creado_en')} AS local, d.id, d.cliente_id, d.vendedor_id, d.sucursal_id, d.estado, d.condicion, d.fecha_entrega, d.neto AS monto, d.iva
              FROM periodos pe JOIN pedidos d ON ${EN_PERIODO('d.creado_en')} WHERE d.estado <> 'anulado') o
      JOIN pedido_lineas l ON l.pedido_id = o.id
  ),
  hechos AS (${repartir('detalle', 'p, id, exento', 'linea', { venta: ['monto_neto', 'peso'], con_iva: ['monto_total', 'peso'] })})`,
};

const GUIAS: Conjunto = {
  nombre: 'Guías de despacho', permiso: 'pedidos.ver',
  descripcion: 'Lo despachado con guía, por la fecha de la guía, sin las anuladas',
  medidas: {
    guias: { nombre: 'Guías', descripcion: 'Cuántas guías', tipo: 'numero', sql: distintos('h.id') },
    neto: { nombre: 'Monto neto', descripcion: 'Lo despachado sin IVA', tipo: 'pesos', sql: suma('h.venta') },
    total: { nombre: 'Monto con IVA', descripcion: 'Lo despachado con IVA', tipo: 'pesos', sql: suma('h.con_iva') },
    unidades: { nombre: 'Unidades', descripcion: 'Cantidad despachada', tipo: 'numero', sql: suma('h.cantidad') },
    por_facturar: { nombre: 'Neto por facturar', descripcion: 'Lo entregado a clientes que aún no se factura, sin IVA', tipo: 'pesos', sql: suma('h.venta', `h.tipo = 'venta' AND h.estado = 'emitido'`) },
    costo: { nombre: 'Costo', descripcion: 'Lo que costó la mercadería entregada a clientes', tipo: 'pesos', costos: true, sql: suma('h.costo') },
  },
  dimensiones: {
    cliente: CLIENTE,
    ...DE_PRODUCTO,
    sucursal: { ...SUCURSAL, descripcion: 'La sucursal desde donde salió' },
    tipo: lista('Motivo', 'Venta, traslado entre sucursales o devolución a un proveedor', 'h.tipo', { venta: 'Venta', traslado: 'Traslado entre sucursales', devolucion: 'Devolución a proveedor' }),
    estado: lista('Estado', 'Emitida o ya facturada', 'h.estado', { emitido: 'Emitida', facturado: 'Facturada' }),
    comuna: { nombre: 'Comuna de destino', descripcion: 'La comuna donde se entrega', tipo: 'texto', sql: 'h.comuna' },
    usuario: entidad('Quién la emitió', 'La persona que emitió la guía', 'h.usuario_id', USUARIOS, 'Sin nombre'),
    ...TIEMPO,
  },
  sql: ({ costos }) => `
  docs AS (
    SELECT pe.p, pe.corre, d.fecha::timestamp AS local, d.id, d.tipo, d.estado, d.sucursal_id, d.cliente_id, d.destino_comuna AS comuna, d.creado_por AS usuario_id, d.neto, d.iva
      FROM periodos pe JOIN despachos d ON ${EN_FECHAS('d.fecha')} WHERE d.estado <> 'anulado'
  ),
  detalle AS (
    SELECT o.*, l.linea, l.producto_id, NULL::uuid AS promocion_id, NULL::uuid AS lista_precio_id, l.exento, l.cantidad, l.total AS peso, 'despacho'::text AS salida_tipo, o.id AS salida_id,
           l.linea AS salida_linea, ${MONTO_LINEA('o.neto')} AS monto_neto, ${MONTO_LINEA('o.neto + o.iva')} AS monto_total
      FROM docs o ${BUSCAR('despacho_lineas', 'l', 't.despacho_id = o.id')}
  ),${costos ? `${COSTOS(DE_GUIA)},` : ''}
  hechos AS (
    SELECT ${DE_GUIA.join(', ')}, producto_id, cantidad, venta, con_iva, 0::numeric AS costo
      FROM (${repartir('detalle', 'p, id, exento', 'linea', { venta: ['monto_neto', 'peso'], con_iva: ['monto_total', 'peso'] })}) r
    ${costos ? `UNION ALL SELECT ${DE_GUIA.join(', ')}, producto_id, 0, 0, 0, round(costo) FROM costos` : ''}
  )`,
};

export const CATALOGO: Record<ClaveConjunto, Conjunto> = {
  ventas: VENTAS, medios_pago: MEDIOS, compras: COMPRAS, stock: STOCK, movimientos: MOVIMIENTOS, lotes: LOTES, por_cobrar: POR_COBRAR, por_pagar: POR_PAGAR,
  contabilidad: CONTABILIDAD, pedidos: PEDIDOS, guias: GUIAS,
};
