import type { Provider, Type } from '@nestjs/common';
import { AprobacionesController } from './aprobaciones.controller';
import { AprobacionesService } from './aprobaciones.service';

/** Aprobaciones por etapas. */
export const controladores: Type[] = [AprobacionesController];
export const proveedores: Provider[] = [AprobacionesService];
