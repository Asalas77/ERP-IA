import type { Provider, Type } from '@nestjs/common';
import { CotizacionesCompraService } from './cotizaciones.service';
import { CotizacionesCompraController, SolicitudesCompraController } from './solicitudes-compra.controller';
import { SolicitudesService } from './solicitudes.service';

/** Solicitudes de compra y cotización a proveedores. */
export const controladores: Type[] = [SolicitudesCompraController, CotizacionesCompraController];
export const proveedores: Provider[] = [SolicitudesService, CotizacionesCompraService];
