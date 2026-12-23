import type { Provider, Type } from '@nestjs/common';
import { RelacionadosController, RelacionadosService } from './relacionados';

/** Documentos relacionados: la cadena completa de una venta o de una compra. */
export const controladores: Type[] = [RelacionadosController];
export const proveedores: Provider[] = [RelacionadosService];
