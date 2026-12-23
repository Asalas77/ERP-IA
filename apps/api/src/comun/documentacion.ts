import { applyDecorators, INestApplication } from '@nestjs/common';
import { ApiBody, ApiExtension, ApiQuery, DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { z, type ZodTypeAny } from 'zod';

/*
 * Documentación OpenAPI de la API, generada desde los mismos esquemas Zod que validan cada petición: no se desfasa del código.
 * Swagger UI queda en /api/docs y el documento en /api/docs-json. En producción se publica solo con DOCS_API=true.
 */

type EsquemaJson = Record<string, unknown>;

/** Esquema JSON de lo que la ruta recibe (la entrada, antes de transformaciones), en el dialecto de OpenAPI 3. */
export function esquemaJson(esquema: ZodTypeAny, target: 'openapi-3.0' | 'draft-2020-12' = 'openapi-3.0'): EsquemaJson {
  const { $schema: _, ...resto } = z.toJSONSchema(esquema, {
    target,
    io: 'input',
    reused: 'inline',
    unrepresentable: 'any',
    // Los límites del entero seguro de JavaScript son ruido para quien lee.
    override: ({ jsonSchema: j }) => {
      if (j.minimum === Number.MIN_SAFE_INTEGER) delete j.minimum;
      if (j.maximum === Number.MAX_SAFE_INTEGER) delete j.maximum;
    },
  }) as EsquemaJson;
  return resto;
}

/** Documenta el cuerpo JSON que la ruta valida con ese esquema. */
export const Cuerpo = (esquema: ZodTypeAny) => ApiBody({ schema: esquemaJson(esquema) as never });

/** Documenta los parámetros de consulta (?a=…&b=…) que la ruta valida con ese esquema de objeto. */
export function Consulta(esquema: ZodTypeAny) {
  const json = esquemaJson(esquema) as { properties?: Record<string, EsquemaJson>; required?: string[] };
  const requeridos = new Set(json.required ?? []);
  return applyDecorators(
    ...Object.entries(json.properties ?? {}).map(([nombre, prop]) =>
      ApiQuery({ name: nombre, required: requeridos.has(nombre), schema: prop as never, description: prop.description as string | undefined }),
    ),
  );
}

/** Marca cómo se autentica la ruta; documentarApi lo traduce a seguridad y descripción. Lo usan Requiere, Publico, SoloSesion e Integracion. */
export const Acceso = (tipo: 'publico' | 'sesion' | 'permisos' | 'integracion', permisos: string[] = []) =>
  ApiExtension('x-acceso', { tipo, permisos });

const DESCRIPCION = `
API de ERP-IA. Todas las rutas cuelgan de \`/api\` y responden JSON con fechas \`AAAA-MM-DD\` y montos en pesos enteros.

**Autenticación**
- **Sesión (bearer):** \`POST /api/auth/login\` entrega \`accessToken\` y \`refreshToken\`. Envía \`Authorization: Bearer <accessToken>\`.
  El token lleva la empresa activa; para operar en otra, \`POST /api/auth/cambiar-empresa\`. Cada ruta indica el permiso que exige; el rol dueño los tiene todos.
- **Llave de integración:** las rutas \`/api/integracion/v1\` usan \`Authorization: Bearer erpia_live_…\`, creada en Configuración › Integraciones,
  con sus propios permisos. Los webhooks entrantes se autentican con la firma HMAC de la conexión.

**Errores:** \`{ "estado", "mensaje", "errores"? }\` (errores por campo cuando los datos no son válidos). 400 datos inválidos, 401 sin sesión, 403 sin permiso, 404 no existe en la empresa, 409 conflicto de estado.
`.trim();

/** Arma el documento OpenAPI de la aplicación. */
export function documentoApi(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('ERP-IA')
    .setDescription(DESCRIPCION)
    .setVersion('1.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'accessToken de POST /api/auth/login' }, 'sesion')
    .addBearerAuth({ type: 'http', scheme: 'bearer', description: 'Llave de integración erpia_live_…' }, 'llave')
    .build();
  const documento = SwaggerModule.createDocument(app, config);
  for (const ruta of Object.values(documento.paths)) {
    for (const operacion of Object.values(ruta) as Array<Record<string, unknown> | undefined>) {
      if (!operacion || typeof operacion !== 'object' || !('responses' in operacion)) continue;
      const acceso = operacion['x-acceso'] as { tipo: string; permisos: string[] } | undefined;
      const nota =
        !acceso ? 'Exige sesión.'
        : acceso.tipo === 'publico' ? 'Ruta pública, sin autenticación.'
        : acceso.tipo === 'sesion' ? 'Exige sesión, sin un permiso en particular.'
        : acceso.tipo === 'integracion' ? `Exige llave de integración${acceso.permisos.length ? ` con el permiso \`${acceso.permisos.join('`, `')}\`` : ''}.`
        : `Exige el permiso ${acceso.permisos.map((p) => `\`${p}\``).join(' y ')}.`;
      operacion.security = acceso?.tipo === 'publico' ? [] : [{ [acceso?.tipo === 'integracion' ? 'llave' : 'sesion']: [] }];
      operacion.description = [nota, operacion.description].filter(Boolean).join('\n\n');
    }
  }
  return documento;
}

/** Publica Swagger UI en /api/docs, salvo en producción sin DOCS_API=true. */
export function publicarDocumentacion(app: INestApplication): boolean {
  const activa = process.env.DOCS_API ? process.env.DOCS_API === 'true' : process.env.NODE_ENV !== 'production';
  if (!activa) return false;
  SwaggerModule.setup('api/docs', app, () => documentoApi(app), {
    customSiteTitle: 'ERP-IA · API',
    jsonDocumentUrl: 'api/docs-json',
    swaggerOptions: { persistAuthorization: true, docExpansion: 'none', tagsSorter: 'alpha', filter: true },
  });
  return true;
}
