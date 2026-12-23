import type { Provider, Type } from '@nestjs/common';
import { BuscadorController, BuscadorService } from './buscador';

/** Hito M6: búsqueda global. */
export const controladores: Type[] = [BuscadorController];
export const proveedores: Provider[] = [BuscadorService];
