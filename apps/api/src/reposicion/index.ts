import type { Provider, Type } from '@nestjs/common';
import { ReposicionController } from './reposicion.controller';
import { AlternativosService } from './alternativos.service';
import { PronosticosService } from './pronosticos.service';
import { CondicionesService } from './condiciones.service';

/** Etapa S6: condiciones de compra por producto, pronósticos de venta y productos alternativos. */
export const controladores: Type[] = [ReposicionController];
export const proveedores: Provider[] = [CondicionesService, PronosticosService, AlternativosService];
