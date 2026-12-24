import type { Provider, Type } from '@nestjs/common';
import { InventarioController } from './inventario.controller';
import { SeriesService } from './series.service';
import { LotesService } from './lotes.service';
import { TrasladosService } from './traslados.service';

/** Hito M2: traslados entre sucursales y lotes con vencimiento. Y los números de serie, con su garantía. */
export const controladores: Type[] = [InventarioController];
export const proveedores: Provider[] = [TrasladosService, LotesService, SeriesService];
