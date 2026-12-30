import type { Provider, Type } from '@nestjs/common';
import { RecurrentesController } from './recurrentes.controller';
import { RecurrentesService } from './recurrentes.service';

/** Ventas y compras que se repiten solas. */
export const controladores: Type[] = [RecurrentesController];
export const proveedores: Provider[] = [RecurrentesService];
