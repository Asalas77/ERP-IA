import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { KardexSchema, MovimientoSchema, StockService } from './stock.service';

@Controller()
export class StockController {
  constructor(private readonly stock: StockService) {}

  @Requiere('stock.ajustar')
  @Post('stock/movimientos')
  mover(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.stock.mover(s, MovimientoSchema.parse(cuerpo));
  }

  @Requiere('stock.ajustar')
  @Get('stock/alertas')
  alertas(@SesionActual() s: Sesion) {
    return this.stock.alertas(s);
  }

  @Requiere('stock.ajustar')
  @Get('productos/:id/kardex')
  kardex(@SesionActual() s: Sesion, @Param('id') id: string, @Query() query: unknown) {
    return this.stock.kardex(s, parsearId(id), KardexSchema.parse(query));
  }
}
