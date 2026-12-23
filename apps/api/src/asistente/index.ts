import type { Provider, Type } from '@nestjs/common';
import { AsistenteController } from './asistente.controller';
import { AsistenteService } from './asistente.service';
import { ClienteIA } from './cliente-ia';
import { PlanillasService } from './planillas.service';
import { RespuestasService } from './respuestas.service';

/** Hito M5: asistente con IA. */
export const controladores: Type[] = [AsistenteController];
export const proveedores: Provider[] = [ClienteIA, AsistenteService, RespuestasService, PlanillasService];
