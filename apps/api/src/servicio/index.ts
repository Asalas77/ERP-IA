import type { Provider, Type } from '@nestjs/common';
import { ServicioTecnicoService } from './ordenes.service';
import { ServicioController } from './servicio.controller';

/** Servicio técnico: órdenes para recibir, reparar y entregar equipos, con o sin garantía. */
export const controladores: Type[] = [ServicioController];
export const proveedores: Provider[] = [ServicioTecnicoService];
