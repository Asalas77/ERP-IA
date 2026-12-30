import type { Provider, Type } from '@nestjs/common';
import { ContactosController } from './contactos.controller';
import { ContactosService } from './contactos.service';

export const controladores: Type[] = [ContactosController];
export const proveedores: Provider[] = [ContactosService];
