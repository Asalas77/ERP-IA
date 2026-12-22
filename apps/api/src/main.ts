import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { cargarEntorno, validarEntorno } from './comun/entorno';
import { configurarApp } from './configurar-app';
import { LoggerJson, usarLogsJson } from './comun/registro';
import { publicarDocumentacion } from './comun/documentacion';
import { publicarDocumentacionIntegracion } from './integracion/documentacion-integracion';

async function iniciar() {
  cargarEntorno();
  // LOG_FORMATO=json (por defecto en producción): una línea JSON por evento. Si no, el logger de texto de Nest.
  const logger = usarLogsJson() ? new LoggerJson() : undefined;
  if (logger) Logger.overrideLogger(logger);
  validarEntorno();
  const app = await NestFactory.create(AppModule, logger ? { logger } : {});
  configurarApp(app);
  const docs = publicarDocumentacion(app);
  // La API de integración tiene además su propio documento, para los equipos de otros sistemas.
  if (docs) publicarDocumentacionIntegracion(app);
  app.enableShutdownHooks();
  const puerto = Number(process.env.PORT ?? 3110);
  await app.listen(puerto);
  new Logger('ERP-IA').log(`API en http://localhost:${puerto}/api${docs ? ` · documentación en http://localhost:${puerto}/api/docs y /api/integracion/docs` : ''}`);
}

iniciar().catch((e) => {
  new Logger('ERP-IA').fatal(`No se pudo iniciar la API: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
