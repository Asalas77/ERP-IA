import type { Provider, Type } from '@nestjs/common';
import { AlertasService } from './alertas.service';
import { NotificacionesService } from './notificaciones.service';
import { AlertasController, NotificacionesController, ReportesMedidaController } from './reportes-medida.controller';
import { ReportesMedidaService } from './reportes-medida.service';

/** Hito M4: reportes a medida, alertas propias y notificaciones. */
export const controladores: Type[] = [ReportesMedidaController, AlertasController, NotificacionesController];
export const proveedores: Provider[] = [ReportesMedidaService, AlertasService, NotificacionesService];
