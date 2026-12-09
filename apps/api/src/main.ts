import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { cargarEntorno, validarEntorno } from './comun/entorno';
import { configurarApp } from './configurar-app';
import { publicarDocumentacion } from './comun/documentacion';

async function iniciar() {
  cargarEntorno();
  validarEntorno();
  const app = await NestFactory.create(AppModule);
  configurarApp(app);
  const docs = publicarDocumentacion(app);
  app.enableShutdownHooks();
  const puerto = Number(process.env.PORT ?? 3110);
  await app.listen(puerto);
  new Logger('ERP-IA').log(`API en http://localhost:${puerto}/api${docs ? ` · documentación en http://localhost:${puerto}/api/docs` : ''}`);
}

iniciar().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
