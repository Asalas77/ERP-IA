import { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { FiltroErrores } from './comun/errores';
import { cuerpoCrudoWebhooks } from './integracion/cuerpo-crudo';

/** Configuración común a la API en marcha y a las pruebas. */
export function configurarApp(app: INestApplication): void {
  // Los webhooks entrantes se firman sobre el cuerpo exacto: esa ruta lo recibe crudo (máximo 1 MB).
  app.use(cuerpoCrudoWebhooks);
  // La importación de productos envía hasta 5.000 filas en una petición.
  (app as NestExpressApplication).useBodyParser('json', { limit: '15mb' });
  app.setGlobalPrefix('api');
  const origenes = (process.env.CORS_ORIGIN ?? 'http://localhost:5180').split(',').map((o) => o.trim());
  app.enableCors({ origin: origenes, credentials: true });
  app.useGlobalFilters(new FiltroErrores());
}
