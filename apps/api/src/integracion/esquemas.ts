import { z, type ZodTypeAny } from 'zod';

/*
 * Formas de lo que ve otro sistema: las mismas en las rutas GET de integración y en el campo `datos` de los avisos. De aquí
 * salen los tipos que arma formas.ts y la documentación. Son contrato público: se agregan campos, no se renombran ni se quitan.
 */

export const marca = z.string().datetime().describe('Fecha y hora ISO 8601 en UTC');
export const uuid = z.string().uuid();
const dia = z.string().describe('AAAA-MM-DD');
const pesos = z.number().int().describe('Pesos enteros');
const cantidad = z.number().describe('Hasta 3 decimales');
const camposPropios = z.record(z.string(), z.unknown()).describe('Los campos que agregó la empresa, por nombre: texto, número, fecha AAAA-MM-DD, verdadero o falso; null si está vacío');
const moneda = z.string().describe('CLP, USD, EUR o CLF');

export const ErrorSchema = z
  .object({
    estado: z.number().int().describe('Código HTTP'),
    mensaje: z.string().describe('Explicación en español, apta para mostrar'),
    codigo: z.string().optional().describe('Motivo que tu sistema puede reconocer, cuando lo hay. Por ejemplo sobre_limite'),
    errores: z.record(z.string(), z.array(z.string())).optional().describe('Solo en 400: por cada campo, sus errores. Por ejemplo { "razonSocial": ["Requerido"] }'),
  })
  .describe('Error');

const PersonaSchema = z.object({ id: uuid, rut: z.string().nullable().describe('Con puntos y guion; null si es del extranjero'), razonSocial: z.string() });
const TotalesSchema = z.object({ descuento: pesos, neto: pesos, exento: pesos, iva: pesos, impuestoAdicional: pesos, total: pesos });

const contactos = z.array(z.object({
  id: uuid, nombre: z.string(), cargo: z.string().nullable(), correo: z.string().nullable(), telefono: z.string().nullable(),
  usos: z.array(z.enum(['ventas', 'cobranza', 'compras', 'despacho'])), activo: z.boolean(),
}));
const direcciones = z.array(z.object({
  id: uuid, nombre: z.string(), direccion: z.string(), comuna: z.string().nullable(), ciudad: z.string().nullable(), contactoId: uuid.nullable(), indicaciones: z.string().nullable(),
  principal: z.boolean(), activa: z.boolean(),
}));

export const ClienteSchema = z.object({
  contactos,
  direcciones: direcciones.describe('Direcciones de entrega; la de la ficha es la tributaria'),
  id: uuid.describe('Id del cliente en ERP-IA'),
  rut: z.string().nullable().describe('RUT con puntos y guion (12.345.678-5); null en clientes extranjeros'),
  razonSocial: z.string(),
  giro: z.string().nullable(),
  direccion: z.string().nullable(),
  comuna: z.string().nullable(),
  ciudad: z.string().nullable(),
  email: z.string().nullable(),
  telefono: z.string().nullable(),
  diasCredito: z.number().int().describe('Días que tiene para pagar una factura a crédito'),
  limiteCredito: pesos.describe('Hasta cuánto se le vende a crédito, en pesos'),
  bloqueado: z.boolean().describe('No se le vende a crédito'),
  camposPropios,
  actualizadoEn: marca,
  externos: z.array(z.object({ sistema: z.string(), externoId: z.string() })).describe('Ids del mismo cliente en otros sistemas'),
});

export const ProductoSchema = z.object({
  id: uuid,
  sku: z.string(),
  nombre: z.string(),
  tipo: z.enum(['simple', 'pesable', 'servicio', 'pack']),
  unidad: z.string().describe('UN, KG, MT o LT'),
  categoria: z.object({ id: uuid, nombre: z.string() }).nullable(),
  codigosBarra: z.array(z.string()),
  precio: z.number().int().describe('Precio de venta al público, en pesos, con IVA'),
  exento: z.boolean().describe('Exento de IVA'),
  activo: z.boolean(),
  foto: z.string().nullable().describe('Ruta de la API donde está la imagen, con la misma llave. Cambia cuando cambia la foto'),
  camposPropios,
  actualizadoEn: marca,
});

export const paginaDe = (item: ZodTypeAny) =>
  z.object({
    datos: z.array(item),
    siguiente: z.string().nullable().describe('Cursor de la página siguiente; null en la última'),
  });

export const PingSchema = z.object({
  ok: z.literal(true),
  sistema: z.literal('erpia'),
  empresa: z.object({ rut: z.string(), razonSocial: z.string() }),
  llave: z.object({ nombre: z.string(), permisos: z.array(z.string()) }),
});

export const EmpresaSchema = z.object({
  rut: z.string(),
  razonSocial: z.string(),
  giro: z.string().nullable(),
  direccion: z.string().nullable(),
  comuna: z.string().nullable(),
  ciudad: z.string().nullable(),
  rubro: z.string().describe('minimarket, ferreteria, restaurante o comercio'),
});

export const SucursalesSchema = z.object({
  datos: z.array(z.object({ id: uuid, nombre: z.string(), direccion: z.string().nullable(), activa: z.boolean() })),
});

export const StockRespuestaSchema = z.object({
  datos: z.array(
    z.object({
      productoId: uuid,
      sucursalId: uuid,
      cantidad: z.number().describe('Existencia; puede ser negativa si se vendió sin stock ingresado'),
      costoPromedio: z.number().describe('Costo promedio ponderado unitario, sin IVA; en las bebidas incluye el impuesto adicional (ILA) pagado al proveedor'),
    }),
  ),
});

export const CuadraturaSchema = z.object({
  fecha: z.string().describe('AAAA-MM-DD, en hora de Chile'),
  totales: z.object({
    clientesActualizados: z.number().int(),
    productosActualizados: z.number().int(),
    eventosEmitidos: z.number().int().describe('Eventos generados ese día hacia el sistema de la llave'),
  }),
});

export const RespuestaWebhookSchema = z.object({
  ok: z.literal(true),
  resultado: z.enum(['aplicado', 'ignorado']).optional().describe('ignorado: evento desconocido o un cambio más antiguo que el de ERP-IA'),
  repetido: z.literal(true).optional().describe('El id ya se había recibido: no se volvió a aplicar'),
});

/* ------------------------------------------------------------------ ventas y documentos */

const DocumentoBreveSchema = z.object({
  id: uuid,
  tipoDte: z.number().int().describe('Código del SII: 33 factura, 34 exenta, 39 boleta, 41 boleta exenta, 52 guía, 56 nota de débito, 61 nota de crédito, 110 exportación'),
  folio: z.number().int().nullable().describe('null mientras no se emite'),
  estado: z.string().describe('por_emitir, emitido, encolado, enviado, aceptado, aceptado_con_reparos, rechazado o anulado'),
});

export const VentaSchema = z.object({
  id: uuid,
  numero: z.number().int(),
  canal: z.enum(['pos', 'empresa']).describe('pos: en la caja. empresa: factura de un pedido, de guías, de exportación o de intereses'),
  tipoDocumento: z.string().describe('boleta, factura, factura_exportacion o nota_debito'),
  estado: z.enum(['vigente', 'anulada']).describe('anulada: se anuló, o se devolvió completa'),
  fecha: dia.describe('AAAA-MM-DD, en hora de Chile'),
  sucursalId: uuid,
  caja: z.object({ id: uuid, nombre: z.string() }).nullable(),
  turnoId: uuid.nullable(),
  vendedor: z.string().describe('Nombre de quien vendió'),
  cliente: PersonaSchema.nullable(),
  pedidoId: uuid.nullable().describe('El pedido que cobra, si es uno solo. En cada línea va el suyo'),
  condicion: z.enum(['contado', 'credito']),
  vencimiento: dia.nullable(),
  moneda,
  tipoCambio: z.number().nullable(),
  totalOrigen: z.number().nullable().describe('Total en su moneda, si no es en pesos'),
  totales: TotalesSchema,
  redondeo: z.number().int().describe('Del efectivo: entre -5 y 4 pesos'),
  propina: pesos,
  garantias: pesos.describe('Garantías de envases cobradas junto con la venta'),
  saldo: pesos.describe('Lo que falta por cobrar de una venta a crédito'),
  estadoCobro: z.string().nullable().describe('pendiente, pagada, castigada o cedida; null al contado'),
  devuelto: pesos.describe('Suma de sus devoluciones'),
  documento: DocumentoBreveSchema.nullable().describe('Un cambio de su folio o de su estado se avisa como documento, no como venta'),
  lineas: z.array(
    z.object({
      linea: z.number().int(),
      productoId: uuid,
      sku: z.string(),
      descripcion: z.string(),
      cantidad,
      precioUnitario: pesos.describe('Con IVA, antes del descuento'),
      descuentoPorcentaje: z.number(),
      descuento: pesos,
      total: pesos.describe('Con IVA, con el descuento aplicado'),
      exento: z.boolean(),
      devuelta: cantidad.describe('Cuánto se devolvió'),
      series: z.array(z.string()).describe('Números de serie entregados'),
      pedidoId: uuid.nullable(),
      despachoId: uuid.nullable(),
    }),
  ),
  pagos: z.array(z.object({ medio: z.string().describe('efectivo, debito, credito o transferencia'), monto: pesos })).describe('Lo pagado en la caja; lo cobrado después está en los cobros'),
  devoluciones: z.array(z.object({ id: uuid, fecha: dia, total: pesos, motivo: z.string(), documentoId: uuid.nullable().describe('Su nota de crédito') })),
  creadaEn: marca,
  actualizadoEn: marca,
});

export const DocumentoSchema = DocumentoBreveSchema.extend({
  tipo: z.string().describe('Nombre del documento'),
  fechaEmision: dia.nullable(),
  montoTotal: pesos,
  estadoSii: z.string().nullable(),
  glosaSii: z.string().nullable(),
  sucursalId: uuid,
  cliente: PersonaSchema.nullable(),
  ventaId: uuid.nullable(),
  devolucionId: uuid.nullable().describe('En una nota de crédito'),
  despachoId: uuid.nullable().describe('En una guía de despacho'),
  referenciaId: uuid.nullable().describe('El documento que corrige una nota'),
  pdf: z.string().nullable().describe('Ruta de la API donde está el PDF, con la misma llave; null mientras no tiene folio'),
  creadoEn: marca,
  actualizadoEn: marca,
});

export const PedidoSchema = z.object({
  id: uuid,
  numero: z.number().int(),
  estado: z.enum(['borrador', 'confirmado', 'cerrado', 'anulado']),
  estadoEntrega: z.enum(['pendiente', 'parcial', 'entregado']),
  estadoFacturacion: z.enum(['pendiente', 'parcial', 'facturado']),
  sucursalId: uuid,
  cliente: PersonaSchema,
  vendedor: z.string(),
  condicion: z.enum(['contado', 'credito']),
  fechaEntrega: dia.nullable(),
  ordenCliente: z.string().nullable().describe('N° de la orden de compra del cliente'),
  entrega: z.object({ direccion: z.string().nullable(), comuna: z.string().nullable(), ciudad: z.string().nullable() }).describe('Vacía si se entrega en la dirección del cliente'),
  nota: z.string().nullable(),
  totales: TotalesSchema,
  lineas: z.array(
    z.object({
      linea: z.number().int(),
      productoId: uuid,
      sku: z.string(),
      descripcion: z.string(),
      unidad: z.string(),
      cantidad,
      despachada: cantidad,
      facturada: cantidad,
      precioUnitario: pesos.describe('Con IVA, antes del descuento'),
      descuentoPorcentaje: z.number(),
      descuento: pesos,
      total: pesos.describe('Con IVA, con el descuento aplicado'),
      exento: z.boolean(),
    }),
  ),
  camposPropios,
  creadoEn: marca,
  confirmadoEn: marca.nullable(),
  cerradoEn: marca.nullable(),
  anuladoEn: marca.nullable(),
  motivo: z.string().nullable().describe('Por qué se cerró o se anuló'),
  actualizadoEn: marca,
});

export const DespachoSchema = z.object({
  id: uuid,
  numero: z.number().int(),
  tipo: z.enum(['venta', 'traslado', 'devolucion']).describe('venta: entrega un pedido. traslado: entre sucursales. devolucion: a un proveedor'),
  estado: z.enum(['emitido', 'facturado', 'anulado']),
  fecha: dia,
  sucursalId: uuid,
  cliente: PersonaSchema.nullable(),
  pedidoId: uuid.nullable(),
  trasladoId: uuid.nullable(),
  ventaId: uuid.nullable().describe('La factura que lo cobró'),
  destino: z.object({ direccion: z.string(), comuna: z.string(), ciudad: z.string().nullable() }),
  nota: z.string().nullable(),
  documento: DocumentoBreveSchema.nullable().describe('null sin facturación electrónica. Un cambio de su folio o de su estado se avisa como documento'),
  totales: TotalesSchema.omit({ descuento: true }),
  lineas: z.array(
    z.object({
      linea: z.number().int(),
      productoId: uuid,
      sku: z.string(),
      descripcion: z.string(),
      unidad: z.string(),
      cantidad,
      precioUnitario: pesos,
      descuentoPorcentaje: z.number(),
      total: pesos,
      exento: z.boolean(),
      pedidoLinea: z.number().int().nullable(),
      series: z.array(z.string()),
    }),
  ),
  creadoEn: marca,
  anuladoEn: marca.nullable(),
  motivoAnulacion: z.string().nullable(),
  actualizadoEn: marca,
});

/* ------------------------------------------------------------------ cobranza */

export const CobroSchema = z.object({
  id: uuid,
  numero: z.number().int(),
  estado: z.enum(['vigente', 'anulado']),
  fecha: dia,
  cliente: PersonaSchema,
  medio: z.string().describe('transferencia, cheque, efectivo, tarjeta o compensacion'),
  monto: pesos,
  moneda,
  montoOrigen: z.number().nullable(),
  tipoCambio: z.number().nullable(),
  referencia: z.string().nullable(),
  nota: z.string().nullable(),
  pedidoId: uuid.nullable().describe('El pedido por el que se recibió el anticipo'),
  saldoAFavor: pesos.describe('Lo que no pagó nada y quedó a favor del cliente'),
  saldoAFavorDisponible: pesos.describe('Lo que queda de eso por usar'),
  aplicaciones: z.array(z.object({ ventaId: uuid.nullable(), chequeId: uuid.nullable(), monto: pesos, montoOrigen: z.number().nullable() })).describe('Qué pagó'),
  creadoEn: marca,
  anuladoEn: marca.nullable(),
  actualizadoEn: marca,
});

export const PorCobrarSchema = z.object({
  ventaId: uuid,
  numero: z.number().int(),
  tipoDocumento: z.string(),
  documento: DocumentoBreveSchema.nullable(),
  cliente: PersonaSchema,
  sucursalId: uuid,
  fecha: dia,
  vencimiento: dia.nullable(),
  diasAtraso: z.number().int().describe('0 si todavía no vence'),
  moneda,
  total: pesos,
  saldo: pesos,
  saldoOrigen: z.number().nullable(),
  actualizadoEn: marca,
});
export const CuentasPorCobrarSchema = paginaDe(PorCobrarSchema).extend({
  cliente: PersonaSchema.extend({
    deuda: pesos.describe('Saldo de sus ventas a crédito más sus cheques protestados sin regularizar'),
    saldoAFavor: pesos,
    limiteCredito: pesos,
    disponible: pesos.describe('Lo que se le puede vender a crédito'),
    bloqueado: z.boolean(),
  }).nullable().describe('Solo con clienteId'),
});

/* ------------------------------------------------------------------ compras */

export const ProveedorSchema = z.object({
  contactos,
  id: uuid,
  rut: z.string().nullable().describe('Con puntos y guion; null en proveedores extranjeros'),
  razonSocial: z.string(),
  extranjero: z.boolean(),
  pais: z.string().nullable().describe('Código de dos letras, si es extranjero'),
  identificadorFiscal: z.string().nullable(),
  moneda,
  giro: z.string().nullable(),
  direccion: z.string().nullable(),
  comuna: z.string().nullable(),
  email: z.string().nullable(),
  telefono: z.string().nullable(),
  contacto: z.string().nullable(),
  diasCredito: z.number().int(),
  activo: z.boolean(),
  camposPropios,
  actualizadoEn: marca,
});

export const CompraSchema = z.object({
  id: uuid,
  tipo: z.string().describe('factura, factura_exenta, factura_compra, nota_debito, nota_credito, boleta_honorarios, boleta, factura_extranjera o sin_documento'),
  tipoDte: z.number().int().nullable(),
  folio: z.number().int().nullable(),
  estado: z.enum(['por_revisar', 'aceptada', 'reclamada', 'anulada']),
  estadoSii: z.string().nullable(),
  proveedor: PersonaSchema,
  sucursalId: uuid,
  fechaEmision: dia,
  fechaVencimiento: dia,
  moneda,
  tipoCambio: z.number().nullable(),
  totalOrigen: z.number().nullable(),
  totales: z.object({ neto: pesos, exento: pesos, iva: pesos, otrosImpuestos: pesos, retencion: pesos, total: pesos }),
  saldo: pesos.describe('Lo que falta por pagar; negativo en una nota de crédito sin factura'),
  ordenCompraId: uuid.nullable(),
  referenciaId: uuid.nullable().describe('La compra que corrige una nota'),
  nota: z.string().nullable(),
  lineas: z.array(
    z.object({
      linea: z.number().int(),
      descripcion: z.string(),
      productoId: uuid.nullable(),
      sku: z.string().nullable(),
      categoriaGasto: z.string().nullable(),
      cantidad,
      factor: z.number().describe('Unidades del producto por cada una del documento'),
      costoUnitario: z.number().describe('Sin IVA'),
      total: pesos,
      exento: z.boolean(),
    }),
  ),
  creadaEn: marca,
  actualizadoEn: marca,
});

export const PorPagarSchema = z.object({
  compraId: uuid,
  tipo: z.string(),
  folio: z.number().int().nullable(),
  proveedor: PersonaSchema,
  sucursalId: uuid,
  fechaEmision: dia,
  fechaVencimiento: dia,
  diasAtraso: z.number().int(),
  moneda,
  total: pesos,
  saldo: pesos,
  saldoOrigen: z.number().nullable(),
  actualizadoEn: marca,
});

export const PagoProveedorSchema = z.object({
  id: uuid,
  numero: z.number().int(),
  estado: z.enum(['vigente', 'anulado']),
  fecha: dia,
  proveedor: PersonaSchema,
  medio: z.string(),
  monto: pesos,
  moneda,
  montoOrigen: z.number().nullable(),
  tipoCambio: z.number().nullable(),
  referencia: z.string().nullable(),
  nota: z.string().nullable(),
  ordenCompraId: uuid.nullable(),
  anticipo: pesos.describe('Lo pagado por adelantado, sin documento'),
  anticipoDisponible: pesos,
  aplicaciones: z.array(z.object({ compraId: uuid, monto: pesos, montoOrigen: z.number().nullable() })),
  creadoEn: marca,
  anuladoEn: marca.nullable(),
  actualizadoEn: marca,
});

/* ------------------------------------------------------------------ catálogo y contabilidad */

export const CategoriaSchema = z.object({ id: uuid, nombre: z.string(), padreId: uuid.nullable(), orden: z.number().int(), activa: z.boolean(), actualizadoEn: marca });

export const ListaPreciosSchema = z.object({
  id: uuid,
  nombre: z.string(),
  activa: z.boolean(),
  ajustePorcentaje: z.number().describe('Sobre el precio de góndola: -10 rebaja un 10 %'),
  redondeo: z.number().int(),
  categorias: z.array(z.object({ categoriaId: uuid, ajustePorcentaje: z.number() })).describe('Ajustes propios de algunas categorías'),
  productos: z.array(z.object({ productoId: uuid, precio: pesos })).describe('Precios propios de algunos productos'),
  actualizadoEn: marca,
});

export const PreciosSchema = z.object({
  fecha: marca.describe('Cuándo rigen'),
  datos: z.array(
    z.object({
      productoId: uuid,
      sku: z.string(),
      precioBase: pesos.describe('De góndola, con IVA'),
      precio: pesos.describe('El que se cobraría hoy por una unidad, con IVA'),
      origen: z.object({
        tipo: z.enum(['gondola', 'lista', 'cantidad', 'promocion']),
        id: uuid.nullable(),
        nombre: z.string().nullable(),
      }),
    }),
  ),
});

export const CuentaSchema = z.object({
  id: uuid,
  codigo: z.string(),
  nombre: z.string(),
  tipo: z.string().describe('activo, pasivo, patrimonio, ingreso, costo o gasto'),
  padreId: uuid.nullable(),
  imputable: z.boolean().describe('Recibe asientos; si no, agrupa otras cuentas'),
  exigeAuxiliar: z.string().nullable().describe('cliente, proveedor o banco'),
  exigeCentroCosto: z.boolean(),
  activa: z.boolean(),
  actualizadoEn: marca,
});

export const AsientoSchema = z.object({
  id: uuid,
  anio: z.number().int(),
  numero: z.number().int(),
  fecha: dia,
  tipo: z.string(),
  glosa: z.string(),
  origen: z.string().nullable().describe('El hecho que lo generó: venta, compra, cobro…'),
  origenId: z.string().nullable(),
  total: pesos,
  vigente: z.boolean().describe('false si se reversó'),
  reversaDe: uuid.nullable(),
  reversadoPor: uuid.nullable(),
  lineas: z.array(
    z.object({
      linea: z.number().int(),
      cuenta: z.object({ codigo: z.string(), nombre: z.string() }),
      debe: pesos,
      haber: pesos,
      libro: z.enum(['ambos', 'ifrs', 'tributario']),
      centroCosto: z.object({ codigo: z.string(), nombre: z.string() }).nullable(),
      auxiliar: z.object({ tipo: z.string(), id: uuid, rut: z.string().nullable() }).nullable(),
      glosa: z.string().nullable(),
    }),
  ),
  creadoEn: marca,
  actualizadoEn: marca,
});

export const ReportesSchema = z.object({
  datos: z.array(z.object({ id: uuid, nombre: z.string(), descripcion: z.string().nullable(), creador: z.string(), actualizadoEn: marca })),
});
export const DatosReporteSchema = z.object({
  id: uuid,
  nombre: z.string(),
  periodo: z.object({ desde: dia, hasta: dia }),
  columnas: z.array(z.object({ clave: z.string(), nombre: z.string(), tipo: z.string(), esMedida: z.boolean() })),
  filas: z.array(z.record(z.string(), z.unknown())).describe('Cada fila por la clave de sus columnas'),
  totales: z.record(z.string(), z.number()),
  truncado: z.boolean().describe('Hay más de 10.000 filas: acorta el período'),
});

/* ------------------------------------------------------------------ solo en avisos */

export const StockCambiadoSchema = z.object({
  sucursalId: uuid,
  productos: z.array(z.object({ productoId: uuid, cantidad: cantidad.describe('Existencia que quedó'), disponible: cantidad.describe('Existencia menos lo comprometido en pedidos confirmados') })),
  motivo: z.string().describe('venta, devolucion, ingreso, ajuste, merma, inicial, produccion_consumo, produccion_ingreso, traslado_salida, traslado_entrada o devolucion_proveedor'),
});

export const TurnoSchema = z.object({
  id: uuid,
  sucursalId: uuid,
  caja: z.object({ id: uuid, nombre: z.string() }),
  abiertoEn: marca,
  cerradoEn: marca,
  ventas: z.number().int().describe('Cuántas'),
  total: pesos.describe('Lo vendido'),
  diferencia: z.number().int().describe('Lo contado menos lo esperado: negativo si falta'),
});

/** Sobre común de todo aviso, en ambos sentidos. */
export const SobreEventoSchema = z.object({
  id: z.string().describe('Id único del evento: el receptor lo usa para no aplicarlo dos veces'),
  evento: z.string().describe('Tipo de evento, por ejemplo cliente.guardado'),
  empresa: z.object({ rut: z.string().describe('RUT de la empresa, con puntos y guion') }),
  creadoEn: marca.describe('Cuándo ocurrió el hecho'),
  datos: z.unknown().describe('Contenido del evento; su forma depende del tipo'),
});

export const ContratoSchema = z.object({
  id: uuid,
  numero: z.number().int(),
  tipo: z.literal('venta'),
  nombre: z.string(),
  estado: z.enum(['borrador', 'vigente', 'terminado', 'anulado']),
  desde: z.string(),
  hasta: z.string(),
  cliente: z.object({ id: uuid, rut: z.string().nullable(), razonSocial: z.string() }),
  sucursalIds: z.array(uuid).describe('Vacío: en todas'),
  lineas: z.array(z.object({ productoId: uuid, sku: z.string(), cantidad: z.number().nullable(), precio: z.number(), reservado: z.number(), consumido: z.number() })),
  actualizadoEn: z.string(),
});

export const SolicitudCompraSchema = z.object({
  id: uuid,
  numero: z.number().int(),
  estado: z.enum(['enviada', 'en_cotizacion', 'atendida', 'rechazada', 'anulada']),
  sucursalId: uuid,
  solicitante: z.string(),
  para: dia.nullable(),
  motivo: z.string().nullable(),
  lineas: z.array(z.object({ linea: z.number().int(), productoId: uuid.nullable(), sku: z.string().nullable(), descripcion: z.string(), cantidad: z.number() })),
  creadaEn: z.string(),
});
