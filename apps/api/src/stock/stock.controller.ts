import { Consulta, Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, Get, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { KardexSchema, MovimientoSchema, StockService } from './stock.service';

@ApiTags('Stock')
@Controller()
export class StockController {
  constructor(private readonly stock: StockService) {}

  @Requiere('stock.ajustar')
  @Post('stock/movimientos')
  @Cuerpo(MovimientoSchema)
  async mover(@SesionActual() s: Sesion, @Body() cuerpo: unknown, @Res({ passthrough: true }) res: Response) {
    const r = await this.stock.mover(s, MovimientoSchema.parse(cuerpo));
    if ('porAprobar' in r) res.status(202);
    return r;
  }

  @Requiere('stock.ajustar')
  @Get('stock/alertas')
  alertas(@SesionActual() s: Sesion) {
    return this.stock.alertas(s);
  }

  @Requiere('stock.ajustar')
  @Get('productos/:id/kardex')
  @Consulta(KardexSchema)
  kardex(@SesionActual() s: Sesion, @Param('id') id: string, @Query() query: unknown) {
    return this.stock.kardex(s, parsearId(id), KardexSchema.parse(query));
  }
}
