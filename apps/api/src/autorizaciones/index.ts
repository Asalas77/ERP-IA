import type { Provider, Type } from '@nestjs/common';
import { AutorizacionesController } from './autorizaciones.controller';
import { AutorizacionesService } from './autorizaciones.service';

/** PIN del encargado y autorizaciones de una sola operación. */
export const controladores: Type[] = [AutorizacionesController];
export const proveedores: Provider[] = [AutorizacionesService];
