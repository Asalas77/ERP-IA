import type { Provider, Type } from '@nestjs/common';
import { InventarioController } from './inventario.controller';
import { LotesService } from './lotes.service';
import { TrasladosService } from './traslados.service';

/** Hito M2: traslados entre sucursales y lotes con vencimiento. */
export const controladores: Type[] = [InventarioController];
export const proveedores: Provider[] = [TrasladosService, LotesService];
