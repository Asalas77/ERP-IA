import { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { IncomingMessage } from 'node:http';
import type { NextFunction, Request, Response } from 'express';
import { FiltroErrores } from './comun/errores';
import { middlewarePeticion } from './comun/peticion';
import { cuerpoCrudoWebhooks } from './integracion/cuerpo-crudo';

/**
 * Rutas que reciben archivos grandes convertidos a JSON (planillas, RCV, cartolas, presupuestos) o en base64 (adjuntos): aceptan hasta
 * 15 MB. El resto, 1 MB.
 */
const RUTAS_IMPORTACION: { metodo: string; ruta: RegExp }[] = [
  { metodo: 'POST', ruta: /^\/api\/productos\/importar$/ }, // hasta 5.000 productos
  { metodo: 'POST', ruta: /^\/api\/impuestos\/rcv\/[^/]+$/ }, // RCV de compras o ventas, hasta 50.000 filas
  { metodo: 'POST', ruta: /^\/api\/impuestos\/honorarios$/ },
  { metodo: 'POST', ruta: /^\/api\/tesoreria\/cuentas\/[^/]+\/cartolas$/ }, // hasta 20.000 movimientos
  { metodo: 'POST', ruta: /^\/api\/presupuestos\/[^/]+\/importar$/ }, // texto de hasta 2 MB
  { metodo: 'POST', ruta: /^\/api\/adjuntos$/ }, // un archivo de hasta 10 MB
  { metodo: 'PUT', ruta: /^\/api\/presupuestos\/[^/]+\/lineas$/ }, // hasta 5.000 líneas
  { metodo: 'PUT', ruta: /^\/api\/empresa\/marca\/logo$/ }, // una imagen de hasta 1 MB, que en base64 crece un tercio
];

export function esRutaImportacion(metodo: string, url: string): boolean {
  const ruta = url.split('?')[0].replace(/\/+$/, '');
  return RUTAS_IMPORTACION.some((r) => r.metodo === metodo && r.ruta.test(ruta));
}

const esJson = (req: IncomingMessage) => /^application\/([\w.+-]+\+)?json\b/i.test(req.headers['content-type'] ?? '');
const urlDe = (req: IncomingMessage) => (req as Request).originalUrl ?? req.url ?? '';

/** Cabeceras de seguridad básicas (sin dependencias): la API solo responde JSON y no se incrusta en marcos. */
function cabecerasSeguridad(_req: Request, res: Response, siguiente: NextFunction) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (process.env.NODE_ENV === 'production') res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  siguiente();
}

/** Configuración común a la API en marcha y a las pruebas. */
export function configurarApp(app: INestApplication): void {
  const express = app as NestExpressApplication;
  // Detrás de un proxy (nginx, balanceador), TRUST_PROXY hace que req.ip sea la IP del cliente: la usan los límites
  // de intentos del login y las IP permitidas de las llaves. Valores: "true", un número de saltos o una lista de IP.
  const proxy = process.env.TRUST_PROXY?.trim();
  if (proxy) express.set('trust proxy', proxy === 'true' ? true : /^\d+$/.test(proxy) ? Number(proxy) : proxy);
  express.disable('x-powered-by');
  // Primero: id de petición (X-Request-Id) y log de acceso, para que cubran también los errores de los middlewares.
  app.use(middlewarePeticion);
  app.use(cabecerasSeguridad);
  // Los webhooks entrantes se firman sobre el cuerpo exacto: esa ruta lo recibe crudo (máximo 1 MB).
  app.use(cuerpoCrudoWebhooks);
  // Dos parsers JSON: el de 15 MB solo para las rutas de importación; el resto, 1 MB. El primero que lee el cuerpo
  // lo marca como leído y el otro lo salta.
  express.useBodyParser('json', { limit: '15mb', type: (req: IncomingMessage) => esJson(req) && esRutaImportacion(req.method ?? '', urlDe(req)) });
  express.useBodyParser('json', { limit: '1mb', type: (req: IncomingMessage) => esJson(req) && !esRutaImportacion(req.method ?? '', urlDe(req)) });
  app.setGlobalPrefix('api');
  const origenes = (process.env.CORS_ORIGIN ?? 'http://localhost:5180').split(',').map((o) => o.trim());
  app.enableCors({ origin: origenes, credentials: true, exposedHeaders: ['X-Request-Id'] });
  app.useGlobalFilters(new FiltroErrores());
}
