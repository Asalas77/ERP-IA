import type { Provider, Type } from '@nestjs/common';
import { DespachosService } from './despachos.service';
import { FacturarService } from './facturar.service';
import { DespachosController, PedidosController } from './pedidos.controller';
import { PedidosService } from './pedidos.service';
import { PreparacionesController } from './preparaciones.controller';
import { PreparacionesService } from './preparaciones.service';

/** Hito M3: pedidos de venta, guías de despacho y facturación a empresas. */
export const controladores: Type[] = [PedidosController, DespachosController, PreparacionesController];
export const proveedores: Provider[] = [PedidosService, DespachosService, FacturarService, PreparacionesService];
