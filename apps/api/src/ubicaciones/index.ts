import type { Provider, Type } from '@nestjs/common';
import { UbicacionesController } from './ubicaciones.controller';
import { UbicacionesService } from './ubicaciones.service';

/** Ubicaciones dentro de cada sucursal. */
export const controladores: Type[] = [UbicacionesController];
export const proveedores: Provider[] = [UbicacionesService];
