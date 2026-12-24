import { applyDecorators, INestApplication } from '@nestjs/common';
import { ApiHeader, ApiResponse, SwaggerModule } from '@nestjs/swagger';
import type { OpenAPIObject } from '@nestjs/swagger';
import { z, type ZodTypeAny } from 'zod';
import { documentoApi, esquemaJson } from '../comun/documentacion';
import { PERMISOS_INTEGRACION } from './permisos';

/*
 * Documento OpenAPI propio de la API de integración (/api/integracion/v1), para los equipos de otros sistemas: solo esas
 * rutas, con sus respuestas, encabezados, errores y el catálogo de eventos de webhook (x-webhooks). Se publica en
 * /api/integracion/docs y se guarda en docs/integraciones/openapi-integracion.json (npm run docs:integracion).
 * Las formas de respuesta de aquí son contrato público: se agregan campos, no se renombran ni se quitan (ver formas.ts).
 */

const marca = z.string().datetime().describe('Fecha y hora ISO 8601 en UTC');
const uuid = z.string().uuid();

export const ErrorSchema = z
  .object({
    estado: z.number().int().describe('Código HTTP'),
    mensaje: z.string().describe('Explicación en español, apta para mostrar'),
    errores: z.record(z.string(), z.array(z.string())).optional().describe('Solo en 400: por cada campo, sus errores. Por ejemplo { "razonSocial": ["Requerido"] }'),
  })
  .describe('Error');

export const ClienteSchema = z.object({
  id: uuid.describe('Id del cliente en ERP-IA'),
  rut: z.string().nullable().describe('RUT con puntos y guion (12.345.678-5); null en clientes extranjeros'),
  razonSocial: z.string(),
  giro: z.string().nullable(),
  direccion: z.string().nullable(),
  comuna: z.string().nullable(),
  ciudad: z.string().nullable(),
  email: z.string().nullable(),
  telefono: z.string().nullable(),
  actualizadoEn: marca,
  externos: z.array(z.object({ sistema: z.string(), externoId: z.string() })).describe('Ids del mismo cliente en otros sistemas'),
});

export const ProductoSchema = z.object({
  id: uuid,
  sku: z.string(),
  nombre: z.string(),
  codigosBarra: z.array(z.string()),
  precio: z.number().int().describe('Precio de venta al público, en pesos, con IVA'),
  exento: z.boolean().describe('Exento de IVA'),
  activo: z.boolean(),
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

/* ------------------------------------------------------------------ eventos */

/** Sobre común de todo webhook, en ambos sentidos. */
export const SobreEventoSchema = z.object({
  id: z.string().describe('Id único del evento: el receptor lo usa para no aplicarlo dos veces'),
  evento: z.string().describe('Tipo de evento, por ejemplo cliente.guardado'),
  empresa: z.object({ rut: z.string().describe('RUT de la empresa, con puntos y guion') }),
  creadoEn: marca.describe('Cuándo ocurrió el hecho'),
  datos: z.unknown().describe('Contenido del evento; su forma depende del tipo'),
});

/** Eventos que ERP-IA envía hoy, con la forma de `datos`. */
export const EVENTOS_SALIENTES: Record<string, { descripcion: string; datos: ZodTypeAny }> = {
  ping: { descripcion: 'Prueba de conexión enviada desde Configuración › Integraciones.', datos: z.object({ mensaje: z.string() }) },
  'cliente.guardado': {
    descripcion: 'Un cliente se creó o se editó en ERP-IA (o llegó desde otro sistema conectado). No se envía de vuelta al sistema que originó el cambio.',
    datos: ClienteSchema,
  },
  'producto.guardado': {
    descripcion: 'Un producto se creó o se editó. La importación masiva no envía un evento por producto: léelos con GET /productos?desde=.',
    datos: ProductoSchema,
  },
};

/** Eventos que ERP-IA acepta hoy en POST /webhooks, por sistema. */
export const EVENTOS_ENTRANTES: Record<string, { sistemas: string[]; descripcion: string; datos: ZodTypeAny }> = {
  ping: { sistemas: ['crmv', 'rrhh', 'inventario'], descripcion: 'Prueba de conexión. Responde { ok: true }.', datos: z.object({}).passthrough() },
  'cliente.guardado': {
    sistemas: ['crmv'],
    descripcion:
      'Organización creada o editada en CRMV. Se busca por RUT; si el cliente de ERP-IA cambió después de actualizadoEn, se conserva el de ERP-IA y el cambio recibido queda en la auditoría.',
    datos: z.object({
      id: z.union([z.string(), z.number()]).describe('Id de la organización en CRMV'),
      rut: z.string().describe('RUT validado'),
      razonSocial: z.string().min(2).max(100),
      giro: z.string().max(40).nullable().optional(),
      direccion: z.string().max(70).nullable().optional(),
      comuna: z.string().max(20).nullable().optional(),
      ciudad: z.string().max(20).nullable().optional(),
      email: z.string().max(80).nullable().optional(),
      telefono: z.string().max(20).nullable().optional(),
      actualizadoEn: z.string().datetime({ offset: true }).describe('Hora del último cambio en CRMV'),
    }),
  },
};

/* ------------------------------------------------------------------ decoradores */

const ERRORES_LLAVE: Record<number, string> = {
  400: 'Datos inválidos',
  401: 'Falta la llave, no es válida o fue revocada',
  403: 'La llave no tiene el permiso, o la IP no está permitida',
  429: 'Límite de peticiones por minuto de la llave; espera los segundos de Retry-After',
};

/** Respuesta 200 con su esquema y los errores comunes de una ruta con llave. */
export function RespuestaIntegracion(esquema: ZodTypeAny, extra: Record<number, string> = {}) {
  const errores = { ...ERRORES_LLAVE, ...extra };
  return applyDecorators(
    ApiResponse({ status: 200, description: 'Correcto', schema: esquemaJson(esquema) as never }),
    ...Object.entries(errores).map(([estado, descripcion]) =>
      ApiResponse({ status: Number(estado), description: descripcion, schema: esquemaJson(ErrorSchema) as never }),
    ),
  );
}

export const EncabezadoIdempotencia = () =>
  ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Obligatoria, hasta 200 caracteres. Repetirla devuelve la misma respuesta sin volver a aplicar; usarla en otra ruta da 409.',
  });

/** Encabezados de un webhook entrante (los mismos que ERP-IA envía). */
export const EncabezadosWebhook = () =>
  applyDecorators(
    ApiHeader({ name: 'X-Integracion-Sistema', required: true, description: 'Quién envía: crmv, rrhh o inventario' }),
    ApiHeader({ name: 'X-Integracion-Empresa', required: true, description: 'RUT de la empresa (la conexión se busca por RUT)' }),
    ApiHeader({ name: 'X-Integracion-Id', required: true, description: 'Id único del evento, hasta 100 caracteres' }),
    ApiHeader({ name: 'X-Integracion-Evento', required: true, description: 'Tipo de evento, hasta 60 caracteres' }),
    ApiHeader({ name: 'X-Integracion-Timestamp', required: true, description: 'Segundos Unix; se rechaza si difiere más de 5 minutos' }),
    ApiHeader({ name: 'X-Integracion-Firma', required: true, description: 'v1=<hex de HMAC-SHA256(secreto, "timestamp.cuerpo")>' }),
    ApiResponse({ status: 200, description: 'Recibido (aplicado, ignorado o repetido)', schema: esquemaJson(RespuestaWebhookSchema) as never }),
    ApiResponse({ status: 400, description: 'El cuerpo no es JSON o sus datos no son válidos', schema: esquemaJson(ErrorSchema) as never }),
    ApiResponse({ status: 401, description: 'Rechazado: firma, marca de tiempo, empresa o conexión inválidas (el motivo no se revela)', schema: esquemaJson(ErrorSchema) as never }),
  );

/* ------------------------------------------------------------------ documento */

export const PREFIJO_INTEGRACION = '/api/integracion/v1';

const DESCRIPCION = `
API REST y webhooks de ERP-IA para otros sistemas (CRMV, RRHH, INVENTARIO o un sistema propio de la empresa).
La guía completa, con ejemplos en varios lenguajes, está en \`docs/integraciones/guia-api.md\` del repositorio.

**Autenticación:** \`Authorization: Bearer erpia_live_…\`, una llave creada en ERP-IA en Configuración › Integraciones.
Cada llave pertenece a una sola empresa y tiene sus permisos; todo lo que devuelve es de esa empresa.

**Webhooks hacia ERP-IA** (\`POST /webhooks\`): sin llave, firmados con el secreto de la conexión. Los eventos que ERP-IA
envía a tu sistema están en \`x-webhooks\`.

**Formatos:** JSON UTF-8; fechas \`AAAA-MM-DD\` o ISO 8601 en UTC; montos en pesos enteros; RUT con puntos y guion.

**Errores:** \`{ "estado", "mensaje", "errores"? }\`.

**Versión:** \`v1\`. Dentro de una versión solo se agregan rutas, campos y eventos; nunca se quitan ni se renombran.
`.trim();

/** Documento OpenAPI de la API de integración, derivado del documento completo para que no se desfase. */
export function documentoIntegracion(app: INestApplication): OpenAPIObject {
  const completo = documentoApi(app);
  const paths = Object.fromEntries(Object.entries(completo.paths).filter(([ruta]) => ruta.startsWith(PREFIJO_INTEGRACION)));
  const sobre = esquemaJson(SobreEventoSchema) as { properties: Record<string, unknown> };
  const conDatos = (datos: ZodTypeAny) => ({ ...sobre, properties: { ...sobre.properties, datos: esquemaJson(datos) } });
  return {
    ...completo,
    info: { title: 'ERP-IA · API de integración', version: '1.0', description: DESCRIPCION },
    servers: [{ url: '/', description: 'La misma dirección de la API de ERP-IA de la empresa' }],
    tags: [{ name: 'Integraciones', description: 'Rutas para otros sistemas' }],
    paths,
    components: {
      securitySchemes: { llave: { type: 'http', scheme: 'bearer', description: 'Llave de integración erpia_live_…' } },
      schemas: {
        Error: esquemaJson(ErrorSchema),
        Cliente: esquemaJson(ClienteSchema),
        Producto: esquemaJson(ProductoSchema),
        SobreEvento: esquemaJson(SobreEventoSchema),
      } as never,
    },
    'x-permisos': PERMISOS_INTEGRACION.map((p) => ({ clave: p.clave, descripcion: p.descripcion })),
    'x-webhooks': {
      salientes: Object.fromEntries(
        Object.entries(EVENTOS_SALIENTES).map(([evento, e]) => [evento, { descripcion: e.descripcion, cuerpo: conDatos(e.datos) }]),
      ),
      entrantes: Object.fromEntries(
        Object.entries(EVENTOS_ENTRANTES).map(([evento, e]) => [evento, { sistemas: e.sistemas, descripcion: e.descripcion, cuerpo: conDatos(e.datos) }]),
      ),
    },
  } as OpenAPIObject;
}

/** Publica Swagger UI de la API de integración en /api/integracion/docs (con las mismas reglas que /api/docs). */
export function publicarDocumentacionIntegracion(app: INestApplication): void {
  SwaggerModule.setup('api/integracion/docs', app, () => documentoIntegracion(app), {
    customSiteTitle: 'ERP-IA · API de integración',
    jsonDocumentUrl: 'api/integracion/docs-json',
    swaggerOptions: { persistAuthorization: true, docExpansion: 'list' },
  });
}
