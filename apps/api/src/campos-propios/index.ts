import type { Provider, Type } from '@nestjs/common';
import { CamposPropiosController } from './campos-propios.controller';
import { CamposPropiosService } from './campos-propios.service';

/** Campos propios: los datos que cada empresa agrega a productos, clientes, proveedores, pedidos, órdenes de compra y activos. */
export const controladores: Type[] = [CamposPropiosController];
export const proveedores: Provider[] = [CamposPropiosService];
