import type { Provider, Type } from '@nestjs/common';
import { MesasController, QrController } from './mesas.controller';
import { MesasService } from './mesas.service';
import { QrService } from './qr.service';

/** Mesas de restaurante, con pedidos de los comensales desde el QR. Ver docs/diseno-mesas.md. */
export const controladores: Type[] = [MesasController, QrController];
export const proveedores: Provider[] = [MesasService, QrService];
