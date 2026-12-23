import { DefinicionSchema } from './definicion';

/** Reportes listos para abrir. Guardar uno crea una copia propia. Cada persona ve los que sus permisos dejan ejecutar. */
const lista: { clave: string; nombre: string; descripcion: string; definicion: Record<string, unknown> }[] = [
  {
    clave: 'mas_vendido', nombre: 'Lo más vendido del mes', descripcion: 'Los productos que más venta dejan este mes, contra el mes anterior',
    definicion: { conjunto: 'ventas', medidas: ['venta_neta', 'unidades'], dimensiones: ['producto'], comparar: 'periodo_anterior', limite: 20, grafico: 'barras' },
  },
  {
    clave: 'ventas_por_dia', nombre: 'Ventas por día', descripcion: 'Cómo va la venta en los últimos 30 días',
    definicion: { conjunto: 'ventas', medidas: ['venta_neta', 'documentos', 'ticket'], dimensiones: ['dia'], periodo: { tipo: 'ultimos_dias', dias: 30 }, grafico: 'lineas' },
  },
  {
    clave: 'hora_y_dia', nombre: 'Ventas por hora y día', descripcion: 'A qué hora se vende más cada día de la semana, para ordenar los turnos',
    definicion: { conjunto: 'ventas', medidas: ['venta_neta', 'documentos'], dimensiones: ['dia_semana', 'hora'], periodo: { tipo: 'ultimos_dias', dias: 28 }, limite: 200 },
  },
  {
    clave: 'margen_bajo', nombre: 'Productos con margen bajo', descripcion: 'Lo vendido este mes que deja menos de 15 % de margen',
    definicion: {
      conjunto: 'ventas', medidas: ['margen_pct', 'margen', 'venta_neta', 'costo'], dimensiones: ['producto'], filtros: [{ campo: 'margen_pct', operador: 'menor', valor: 15 }],
      orden: { campo: 'margen_pct', direccion: 'asc' },
    },
  },
  {
    clave: 'mejores_clientes', nombre: 'Clientes que más compran', descripcion: 'Quiénes compran más este año y cuánto gastan cada vez',
    definicion: {
      conjunto: 'ventas', medidas: ['venta_neta', 'documentos', 'ticket'], dimensiones: ['cliente'], filtros: [{ campo: 'cliente', operador: 'no_vacio' }], periodo: { tipo: 'este_anio' },
      limite: 20, grafico: 'barras',
    },
  },
  {
    clave: 'por_vendedor', nombre: 'Ventas por vendedor', descripcion: 'Cuánto vendió cada persona este mes y con qué descuentos',
    definicion: { conjunto: 'ventas', medidas: ['venta_neta', 'documentos', 'ticket', 'descuento'], dimensiones: ['vendedor'], comparar: 'periodo_anterior', grafico: 'barras' },
  },
  {
    clave: 'promociones', nombre: 'Resultado de promociones', descripcion: 'Cuánto vendió y cuánto margen dejó cada promoción en los últimos 90 días',
    definicion: {
      conjunto: 'ventas', medidas: ['venta_neta', 'unidades', 'descuento', 'margen', 'margen_pct'], dimensiones: ['promocion'], filtros: [{ campo: 'promocion', operador: 'no_vacio' }],
      periodo: { tipo: 'ultimos_dias', dias: 90 },
    },
  },
  {
    clave: 'medios_pago', nombre: 'Cobros por medio de pago', descripcion: 'Cuánto entró en efectivo, tarjeta y transferencia este mes',
    definicion: { conjunto: 'medios_pago', medidas: ['cobrado', 'devuelto', 'neto', 'pagos'], dimensiones: ['medio'], grafico: 'barras' },
  },
  {
    clave: 'vencimientos', nombre: 'Vencimientos por categoría', descripcion: 'Lo que ya venció o está por vencer, y cuánto costó',
    definicion: {
      conjunto: 'lotes', medidas: ['unidades', 'lotes', 'valor_costo'], dimensiones: ['categoria', 'estado'], filtros: [{ campo: 'estado', operador: 'en', valor: ['vencido', 'por_vencer'] }],
      orden: { campo: 'valor_costo', direccion: 'desc' },
    },
  },
  {
    clave: 'bajo_minimo', nombre: 'Productos bajo el mínimo', descripcion: 'Lo que queda por debajo de su stock mínimo',
    definicion: {
      conjunto: 'stock', medidas: ['unidades', 'valor_venta'], dimensiones: ['producto', 'categoria'], filtros: [{ campo: 'bajo_minimo', operador: 'igual', valor: true }],
      orden: { campo: 'unidades', direccion: 'asc' }, limite: 200,
    },
  },
  {
    clave: 'mermas', nombre: 'Mermas por producto', descripcion: 'Qué se perdió en los últimos 90 días y cuánto costó',
    definicion: {
      conjunto: 'movimientos', medidas: ['costo_salidas', 'salidas'], dimensiones: ['producto'], filtros: [{ campo: 'tipo', operador: 'igual', valor: 'merma' }],
      periodo: { tipo: 'ultimos_dias', dias: 90 }, grafico: 'barras',
    },
  },
  {
    clave: 'por_proveedor', nombre: 'Compras por proveedor', descripcion: 'A quién se le compra más este año, contra el año pasado',
    definicion: { conjunto: 'compras', medidas: ['compra_neta', 'documentos'], dimensiones: ['proveedor'], periodo: { tipo: 'este_anio' }, comparar: 'anio_anterior', limite: 20, grafico: 'barras' },
  },
  {
    clave: 'deudas_vencidas', nombre: 'Clientes con deuda vencida', descripcion: 'Quién debe, cuánto y hace cuánto tiempo',
    definicion: {
      conjunto: 'por_cobrar', medidas: ['vencido', 'documentos'], dimensiones: ['cliente', 'atraso'], filtros: [{ campo: 'dias_vencido', operador: 'mayor', valor: 0 }],
      orden: { campo: 'vencido', direccion: 'desc' },
    },
  },
  {
    clave: 'por_entregar', nombre: 'Pedidos por entregar', descripcion: 'Lo que falta despachar a cada cliente de los pedidos de los últimos 90 días',
    definicion: {
      conjunto: 'pedidos', medidas: ['neto_por_entregar', 'por_entregar', 'pedidos'], dimensiones: ['cliente', 'producto'], filtros: [{ campo: 'por_entregar', operador: 'mayor', valor: 0 }],
      periodo: { tipo: 'ultimos_dias', dias: 90 },
    },
  },
];

export const PLANTILLAS = lista.map((p) => ({ ...p, definicion: DefinicionSchema.parse(p.definicion) }));
