import type { Provider, Type } from '@nestjs/common';
import { ContratosController } from './contratos.controller';
import { ContratosService } from './contratos.service';

export const controladores: Type[] = [ContratosController];
export const proveedores: Provider[] = [ContratosService];
