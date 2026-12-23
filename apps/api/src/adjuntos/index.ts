import type { Provider, Type } from '@nestjs/common';
import { AdjuntosController } from './adjuntos.controller';
import { AdjuntosService } from './adjuntos.service';

/** Archivos adjuntos a compras, órdenes, proveedores, clientes, pedidos, asientos y activos. */
export const controladores: Type[] = [AdjuntosController];
export const proveedores: Provider[] = [AdjuntosService];
