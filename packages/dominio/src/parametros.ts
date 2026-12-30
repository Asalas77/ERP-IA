/**
 * Parámetros de la empresa: los topes, plazos y tolerancias que antes estaban en el código. Este catálogo dice qué es cada
 * uno, entre qué valores puede moverse y con cuál parte una empresa; lo que la empresa cambia se guarda en la base
 * (Configuración › Parámetros). Las tasas de impuestos van aparte, porque dependen de la fecha.
 */
interface Definicion {
  grupo: string;
  nombre: string;
  ayuda: string;
  unidad: string;
  inicial: number;
  minimo: number;
  maximo: number;
  /** Decimales que admite; sin él, solo enteros. */
  decimales?: number;
}

const CATALOGO = {
  pinIntentos: { grupo: 'Caja y autorizaciones', nombre: 'Intentos del PIN', ayuda: 'Cuántas veces seguidas se puede errar el PIN de un encargado antes de bloquearlo', unidad: 'veces', inicial: 5, minimo: 3, maximo: 10 },
  pinMinutosBloqueo: { grupo: 'Caja y autorizaciones', nombre: 'Bloqueo del PIN', ayuda: 'Cuánto queda bloqueado después de esos intentos', unidad: 'minutos', inicial: 15, minimo: 5, maximo: 1440 },
  autorizacionMinutosRespuesta: { grupo: 'Caja y autorizaciones', nombre: 'Espera de una autorización', ayuda: 'Cuánto tienen los encargados para responder una solicitud', unidad: 'minutos', inicial: 10, minimo: 2, maximo: 120 },
  autorizacionMinutosUso: { grupo: 'Caja y autorizaciones', nombre: 'Vigencia de una autorización', ayuda: 'Cuánto dura aprobada antes de usarse', unidad: 'minutos', inicial: 5, minimo: 1, maximo: 60 },
  cajaHorasSinConexion: { grupo: 'Caja y autorizaciones', nombre: 'Ventas sin conexión tardías', ayuda: 'Una venta sin conexión que tarda más que esto en subir queda por revisar', unidad: 'horas', inicial: 24, minimo: 1, maximo: 168 },
  cotizacionDias: { grupo: 'Caja y autorizaciones', nombre: 'Vigencia de las cotizaciones', ayuda: 'La que se propone; en cada cotización se puede cambiar', unidad: 'días', inicial: 15, minimo: 1, maximo: 90 },
  servicioCobroDias: { grupo: 'Caja y autorizaciones', nombre: 'Cobro del servicio técnico', ayuda: 'Cuánto valen en la caja los precios de una orden de servicio enviada a cobrar', unidad: 'días', inicial: 30, minimo: 1, maximo: 90 },
  cocinaMinutosAtencion: { grupo: 'Caja y autorizaciones', nombre: 'Pedido por apurar en la cocina', ayuda: 'Desde cuántos minutos de espera la pantalla de cocina lo muestra en amarillo', unidad: 'minutos', inicial: 8, minimo: 1, maximo: 120 },
  cocinaMinutosAtraso: { grupo: 'Caja y autorizaciones', nombre: 'Pedido atrasado en la cocina', ayuda: 'Desde cuántos minutos de espera lo muestra en rojo', unidad: 'minutos', inicial: 15, minimo: 1, maximo: 240 },
  propinaPorcentaje: { grupo: 'Caja y autorizaciones', nombre: 'Propina sugerida', ayuda: 'La que propone la caja de un restaurante. El cliente puede cambiarla o no dejarla. La ley pide sugerir al menos 10 %', unidad: '%', inicial: 10, minimo: 10, maximo: 30 },
  mesaPedidosPendientes: { grupo: 'Caja y autorizaciones', nombre: 'Pedidos por aprobar en una mesa', ayuda: 'Cuántos pedidos desde el QR puede tener una mesa esperando al mozo', unidad: 'pedidos', inicial: 6, minimo: 1, maximo: 30 },

  segundoFactorGraciaDias: { grupo: 'Acceso y aprobaciones', nombre: 'Plazo para activar el segundo factor', ayuda: 'Días que tiene una persona para activarlo desde que su rol se lo exige. Después solo puede activarlo; con 0, de inmediato', unidad: 'días', inicial: 7, minimo: 0, maximo: 60 },
  aprobacionRecordatorioHoras: { grupo: 'Acceso y aprobaciones', nombre: 'Recordatorio de una aprobación', ayuda: 'Cada cuántas horas se les recuerda una solicitud pendiente a quienes todavía no deciden', unidad: 'horas', inicial: 24, minimo: 1, maximo: 240 },

  compraToleranciaCosto: { grupo: 'Compras e inventario', nombre: 'Diferencia de costo aceptada', ayuda: 'Una factura avisa si su costo se aleja más que esto del de la orden de compra', unidad: '%', inicial: 2, minimo: 0, maximo: 50, decimales: 1 },
  coberturaDias: { grupo: 'Compras e inventario', nombre: 'Días de venta a cubrir', ayuda: 'Los que se proponen al sugerir compras y traslados', unidad: 'días', inicial: 14, minimo: 1, maximo: 120 },
  salidasDias: { grupo: 'Compras e inventario', nombre: 'Historia de salidas', ayuda: 'Días hacia atrás con que se calcula la venta diaria de cada producto', unidad: 'días', inicial: 28, minimo: 7, maximo: 365 },
  reposicionIgnorarQuiebres: { grupo: 'Compras e inventario', nombre: 'No contar los días sin stock', ayuda: 'Con 1, un día en que no había qué vender no baja la venta diaria al sugerir compras. Con 0, sí cuenta', unidad: '1 sí, 0 no', inicial: 1, minimo: 0, maximo: 1 },
  recetaAlertaCosto: { grupo: 'Compras e inventario', nombre: 'Alza de costo de una receta', ayuda: 'Desde qué diferencia con su costo estándar se destaca una receta', unidad: '%', inicial: 5, minimo: 0.1, maximo: 100, decimales: 1 },
  promocionDiasAntes: { grupo: 'Compras e inventario', nombre: 'Comparación de una promoción', ayuda: 'Días previos con que se compara la venta de una promoción. Conviene que sean semanas completas', unidad: 'días', inicial: 28, minimo: 7, maximo: 364 },
  devolucionProveedorDias: { grupo: 'Compras e inventario', nombre: 'Devolución sin nota de crédito', ayuda: 'Desde cuántos días después de devolver mercadería a un proveedor se avisa que falta su nota de crédito', unidad: 'días', inicial: 30, minimo: 1, maximo: 365 },
  trasladoDias: { grupo: 'Compras e inventario', nombre: 'Traslado sin recibir', ayuda: 'Desde cuántos días en camino se avisa', unidad: 'días', inicial: 3, minimo: 1, maximo: 60 },
  recurrentesAtrasadas: { grupo: 'Compras e inventario', nombre: 'Recurrentes atrasadas', ayuda: 'Si la app estuvo apagada, cuántas fechas atrasadas de una venta o compra recurrente se generan al volver; del resto solo se avisa', unidad: 'fechas', inicial: 3, minimo: 1, maximo: 12 },

  castigoDias: { grupo: 'Cobranza y bancos', nombre: 'Castigo de una deuda', ayuda: 'Solo se castiga una deuda vencida hace más días que estos. Consulta a tu contador antes de bajarlo', unidad: 'días', inicial: 90, minimo: 0, maximo: 1825 },
  tarjetaComisionMaxima: { grupo: 'Cobranza y bancos', nombre: 'Comisión máxima de tarjetas', ayuda: 'Hasta qué diferencia se reconoce un abono de Transbank como las ventas de un día', unidad: '%', inicial: 4, minimo: 0, maximo: 20, decimales: 2 },
  tarjetaDiasAbono: { grupo: 'Cobranza y bancos', nombre: 'Plazo del abono de tarjetas', ayuda: 'Hasta cuántos días hábiles después de la venta se busca el abono', unidad: 'días', inicial: 4, minimo: 1, maximo: 7 },
  bancoDiasDespues: { grupo: 'Cobranza y bancos', nombre: 'Atraso en el banco', ayuda: 'Hasta cuántos días después de un pago, cobro o depósito se busca su movimiento en la cartola', unidad: 'días', inicial: 5, minimo: 0, maximo: 10 },
  chequeDiasCobro: { grupo: 'Cobranza y bancos', nombre: 'Cobro de cheques girados', ayuda: 'Hasta cuántos días después de girarlo se busca un cheque en la cartola', unidad: 'días', inicial: 30, minimo: 1, maximo: 180 },
  bancoConfianza: { grupo: 'Cobranza y bancos', nombre: 'Confianza para confirmar en bloque', ayuda: 'Las conciliaciones propuestas con esta confianza o más se pueden confirmar juntas', unidad: '%', inicial: 90, minimo: 50, maximo: 100 },
  cobranzaDiasEntreAvisos: { grupo: 'Cobranza y bancos', nombre: 'Días entre avisos de cobranza', ayuda: 'Los que pasan como mínimo entre dos avisos por correo al mismo cliente. En un envío a mano se puede confirmar otro antes', unidad: 'días', inicial: 7, minimo: 3, maximo: 60 },
  correosDia: { grupo: 'Cobranza y bancos', nombre: 'Correos por día', ayuda: 'Hasta cuántos correos salen en un día, contando facturas, cotizaciones, órdenes de compra, estados de cuenta, avisos y alertas', unidad: 'correos', inicial: 500, minimo: 1, maximo: 5000 },

  tipoCambioDias: { grupo: 'Contabilidad y presupuesto', nombre: 'Tipo de cambio antiguo', ayuda: 'Desde cuántos días sin un valor nuevo se advierte (los arriendos en UF o dólares no se calculan)', unidad: 'días', inicial: 5, minimo: 0, maximo: 31 },
  tipoCambioSalto: { grupo: 'Contabilidad y presupuesto', nombre: 'Salto del tipo de cambio', ayuda: 'Un valor descargado que cambia más que esto de un día al siguiente no se guarda: se avisa para que lo confirmes a mano', unidad: '%', inicial: 10, minimo: 1, maximo: 100, decimales: 1 },
  presupuestoAtencion: { grupo: 'Contabilidad y presupuesto', nombre: 'Aviso del presupuesto', ayuda: 'Desde qué parte del presupuesto usado el semáforo pide atención', unidad: '%', inicial: 90, minimo: 1, maximo: 100 },
  deterioroMeses: { grupo: 'Contabilidad y presupuesto', nombre: 'Historia de deudas incobrables', ayuda: 'Meses hacia atrás con que se calculan las tasas del deterioro de clientes', unidad: 'meses', inicial: 24, minimo: 6, maximo: 60 },
  deterioroMesesMinimo: { grupo: 'Contabilidad y presupuesto', nombre: 'Historia mínima del deterioro', ayuda: 'Con menos meses que estos se usan las tasas por defecto', unidad: 'meses', inicial: 6, minimo: 1, maximo: 24 },
  guiasDiaLimite: { grupo: 'Contabilidad y presupuesto', nombre: 'Plazo para facturar guías', ayuda: 'Día del mes siguiente hasta el que el SII deja facturar las guías con fecha del mes de entrega', unidad: 'día del mes', inicial: 10, minimo: 1, maximo: 28 },

  webhookFallosPausa: { grupo: 'Integraciones', nombre: 'Pausa de un webhook que falla', ayuda: 'Cuántos avisos seguidos pueden quedar sin entregar, después de 24 horas de reintentos cada uno, antes de pausar el webhook', unidad: 'avisos', inicial: 50, minimo: 5, maximo: 1000 },
  webhookDiasReenvio: { grupo: 'Integraciones', nombre: 'Reenvío de un webhook', ayuda: 'De cuántos días hacia atrás se reenvía lo que no se entregó', unidad: 'días', inicial: 7, minimo: 1, maximo: 30 },

  contratoAvisoDias: { grupo: 'Avisos del panel', nombre: 'Contratos por vencer', ayuda: 'Con cuántos días de anticipación se avisa que un contrato termina', unidad: 'días', inicial: 30, minimo: 1, maximo: 180 },
  contratoAvisoConsumo: { grupo: 'Avisos del panel', nombre: 'Contrato casi consumido', ayuda: 'Desde qué parte de la cantidad pactada usada o reservada se avisa', unidad: '%', inicial: 90, minimo: 50, maximo: 100 },
  avisoCobranzaDias: { grupo: 'Avisos del panel', nombre: 'Facturas de clientes vencidas', ayuda: 'Avisa las que llevan más días vencidas que estos', unidad: 'días', inicial: 30, minimo: 0, maximo: 365 },
  avisoCaidaVentas: { grupo: 'Avisos del panel', nombre: 'Caída de las ventas', ayuda: 'Avisa si el mes va más abajo que esto contra el mes anterior', unidad: '%', inicial: 20, minimo: 1, maximo: 100 },
  avisoGastoVeces: { grupo: 'Avisos del panel', nombre: 'Gasto inusual', ayuda: 'Avisa si las compras del mes a un proveedor superan estas veces su promedio', unidad: 'veces', inicial: 3, minimo: 1.5, maximo: 20, decimales: 1 },
  avisoGastoMinimo: { grupo: 'Avisos del panel', nombre: 'Gasto inusual desde', ayuda: 'No avisa por un proveedor si sus compras del mes suman menos que esto. Con 0 avisa por cualquier monto', unidad: 'pesos', inicial: 200_000, minimo: 0, maximo: 100_000_000 },
  avisoF29Dia: { grupo: 'Avisos del panel', nombre: 'F29 sin presentar', ayuda: 'Avisa pasado este día del mes', unidad: 'día del mes', inicial: 12, minimo: 1, maximo: 28 },
  avisoGuiasDia: { grupo: 'Avisos del panel', nombre: 'Guías por facturar', ayuda: 'Desde este día del mes el aviso pasa a urgente', unidad: 'día del mes', inicial: 6, minimo: 1, maximo: 28 },
  avisoReclamoDias: { grupo: 'Avisos del panel', nombre: 'Plazo de reclamo de facturas', ayuda: 'Con cuántos días de anticipación se avisa que vence el plazo para reclamar una factura de proveedor', unidad: 'días', inicial: 2, minimo: 0, maximo: 7 },
} as const satisfies Record<string, Definicion>;

export type ClaveParametro = keyof typeof CATALOGO;
export type Parametros = Record<ClaveParametro, number>;
export const PARAMETROS: Record<ClaveParametro, Definicion> = CATALOGO;
export const CLAVES_PARAMETROS = Object.keys(CATALOGO) as ClaveParametro[];

/** Los de una empresa que no ha cambiado ninguno. */
export const PARAMETROS_INICIALES = Object.fromEntries(CLAVES_PARAMETROS.map((c) => [c, PARAMETROS[c].inicial])) as Parametros;

/** Por qué un valor no sirve, o null si sirve. */
export function errorParametro(clave: ClaveParametro, valor: number): string | null {
  const { nombre, minimo, maximo, decimales = 0 } = PARAMETROS[clave];
  if (!Number.isFinite(valor) || valor < minimo || valor > maximo) return `«${nombre}» va de ${minimo.toLocaleString('es-CL')} a ${maximo.toLocaleString('es-CL')}`;
  const escala = 10 ** decimales;
  if (Math.abs(valor * escala - Math.round(valor * escala)) > 1e-6) return decimales ? `«${nombre}» admite hasta ${decimales} ${decimales === 1 ? 'decimal' : 'decimales'}` : `«${nombre}» va en números enteros`;
  return null;
}
