import type { Provider, Type } from '@nestjs/common';
import { CambioMasivoService } from './cambio-masivo.service';
import { FichaPreciosService } from './ficha.service';
import { ListasService } from './listas.service';
import { PreciosController } from './precios.controller';
import { PromocionesService } from './promociones.service';

/** Hito M1: listas de precios, precios por cantidad y promociones. */
export const controladores: Type[] = [PreciosController];
export const proveedores: Provider[] = [ListasService, FichaPreciosService, PromocionesService, CambioMasivoService];
