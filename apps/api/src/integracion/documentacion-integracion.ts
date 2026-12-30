import { applyDecorators, INestApplication } from '@nestjs/common';
import { ApiHeader, ApiResponse, SwaggerModule } from '@nestjs/swagger';
import type { OpenAPIObject } from '@nestjs/swagger';
import { z, type ZodTypeAny } from 'zod';
import { documentoApi, esquemaJson } from '../comun/documentacion';
import * as formas from './esquemas';
import { ErrorSchema, RespuestaWebhookSchema, SobreEventoSchema } from './esquemas';
import { EVENTOS } from './eventos';
import { PREFIJO_INTEGRACION } from './formas';
import { PERMISOS_INTEGRACION } from './permisos';

/*
 * Documento OpenAPI propio de la API de integración (/api/integracion/v1), para los equipos de otros sistemas: solo esas
 * rutas, con sus respuestas, encabezados, errores y el catálogo de eventos de webhook (x-webhooks). Se publica en
 * /api/integracion/docs y se guarda en docs/integraciones/openapi-integracion.json (npm run docs:integracion).
 * Las formas de respuesta están en esquemas.ts.
 */

/* ------------------------------------------------------------------ eventos */

/** Eventos que ERP-IA envía hoy, con la forma de `datos`: el catálogo de eventos.ts y la prueba de conexión. */
export const EVENTOS_SALIENTES: Record<string, { descripcion: string; datos: ZodTypeAny; permiso?: string; filtros?: readonly string[] }> = {
  ping: { descripcion: 'Prueba de conexión enviada desde Configuración › Integraciones.', datos: z.object({ mensaje: z.string() }) },
  ...EVENTOS,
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
  403: 'La llave no tiene el permiso, su responsable tampoco, o la IP no está permitida',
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

/** Lo mismo para una ruta que entrega un archivo. */
export function RespuestaArchivo(tipos: string[], extra: Record<number, string> = {}) {
  return applyDecorators(
    ApiResponse({ status: 200, description: 'El archivo', content: Object.fromEntries(tipos.map((t) => [t, { schema: { type: 'string', format: 'binary' } }])) }),
    ...Object.entries({ ...ERRORES_LLAVE, ...extra }).map(([estado, descripcion]) => ApiResponse({ status: Number(estado), description: descripcion, schema: esquemaJson(ErrorSchema) as never })),
  );
}

export const EncabezadoIfMatch = () =>
  ApiHeader({
    name: 'If-Match',
    required: false,
    description: 'Opcional: el ETag con que leíste el recurso. Si cambió desde entonces responde 412 y no cambia nada.',
  });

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

export { PREFIJO_INTEGRACION };

const DESCRIPCION = `
API REST y webhooks de ERP-IA para otros sistemas (CRMV, RRHH, INVENTARIO o un sistema propio de la empresa).
La guía completa, con ejemplos en varios lenguajes, está en \`docs/integraciones/guia-api.md\` del repositorio.

**Autenticación:** \`Authorization: Bearer erpia_live_…\`, una llave creada en ERP-IA en Configuración › Integraciones.
Cada llave pertenece a una sola empresa y tiene sus permisos; todo lo que devuelve es de esa empresa.

**Escrituras:** llevan \`Idempotency-Key\` y quedan a nombre de la persona responsable de la llave, con sus permisos.

**Webhooks:** ERP-IA avisa a la dirección que elijas en Configuración › Integraciones › Webhooks; los eventos están en
\`x-webhooks\`. Hacia ERP-IA (\`POST /webhooks\`), sin llave y firmados con el secreto de la conexión.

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
        ...Object.fromEntries(
          (['Cliente', 'Producto', 'Venta', 'Documento', 'Pedido', 'Despacho', 'Cobro', 'PorCobrar', 'Proveedor', 'Compra', 'PorPagar', 'PagoProveedor', 'Categoria', 'ListaPrecios', 'Cuenta', 'Asiento', 'StockCambiado', 'Turno'] as const)
            .map((n) => [n, esquemaJson(formas[`${n}Schema`])]),
        ),
        SobreEvento: esquemaJson(SobreEventoSchema),
      } as never,
    },
    'x-permisos': PERMISOS_INTEGRACION.map((p) => ({ clave: p.clave, grupo: p.grupo, descripcion: p.descripcion })),
    'x-webhooks': {
      salientes: Object.fromEntries(
        Object.entries(EVENTOS_SALIENTES).map(([evento, e]) => [evento, { descripcion: e.descripcion, ...(e.permiso ? { permiso: e.permiso, filtros: e.filtros } : {}), cuerpo: conDatos(e.datos) }]),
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
