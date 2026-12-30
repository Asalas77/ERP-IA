import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import {
  AsignarLoteSchema, CorregirLoteSchema, LotesProductoSchema, LotesService, QuitarLoteSchema, RastroSchema, VencimientosSchema,
} from './lotes.service';
import { AnotarSeriesVentaSchema, CambiarSerieSchema, IngresarSeriesSchema, ListarSeriesSchema, ResumenSeriesSchema, SeriesService } from './series.service';
import {
  AnularTrasladoSchema, EditarTrasladoSchema, EnviarTrasladoSchema, ListarTrasladosSchema, RecibirTrasladoSchema, SugerenciasSchema, TrasladoSchema, TrasladosService,
} from './traslados.service';
import { DeSucursal, DestinoLibre } from '../permisos/sucursales';

@ApiTags('Inventario')
@Controller('inventario')
export class InventarioController {
  constructor(
    private readonly traslados: TrasladosService,
    private readonly lotes: LotesService,
    private readonly series: SeriesService,
  ) {}

  /* ------------------------------------------------------------ números de serie y garantía */

  /** Busca por el comienzo del número. Lo usan quien vende (una garantía en el mostrador) y quien maneja el stock. */
  @SoloSesion()
  @Get('series')
  @Consulta(ListarSeriesSchema)
  listarSeries(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.series.listar(s, ListarSeriesSchema.parse(consulta));
  }

  @SoloSesion()
  @Get('series/resumen')
  @Consulta(ResumenSeriesSchema)
  resumenSeries(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.series.resumen(s, ResumenSeriesSchema.parse(consulta).productoId);
  }

  /** El número con su venta, su garantía y toda su historia. */
  @SoloSesion()
  @Get('series/:id')
  obtenerSerie(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.series.obtener(s, parsearId(id));
  }

  /** Anota los números de mercadería que ya está en stock; el stock no cambia. */
  @Requiere('stock.ajustar')
  @Post('series')
  @Cuerpo(IngresarSeriesSchema)
  ingresarSeries(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.series.ingresar(s, IngresarSeriesSchema.parse(cuerpo));
  }

  @Requiere('stock.ajustar')
  @DeSucursal('series')
  @Patch('series/:id')
  @Cuerpo(CambiarSerieSchema)
  cambiarSerie(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.series.cambiar(s, parsearId(id), CambiarSerieSchema.parse(cuerpo));
  }

  /** Anota los números que faltan en una venta ya hecha. */
  @Requiere('ventas.crear')
  @DeSucursal('ventas', { param: 'ventaId' })
  @Post('series/ventas/:ventaId')
  @HttpCode(200)
  @Cuerpo(AnotarSeriesVentaSchema)
  anotarSeries(@SesionActual() s: Sesion, @Param('ventaId') ventaId: string, @Body() cuerpo: unknown) {
    return this.series.anotarEnVenta(s, parsearId(ventaId), AnotarSeriesVentaSchema.parse(cuerpo));
  }

  /* ------------------------------------------------------------ traslados entre sucursales */

  @Requiere('stock.trasladar')
  @Get('traslados')
  @Consulta(ListarTrasladosSchema)
  listar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.traslados.listar(s, ListarTrasladosSchema.parse(consulta));
  }

  @Requiere('stock.trasladar')
  @Get('traslados/sugerencias')
  @Consulta(SugerenciasSchema)
  sugerir(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.traslados.sugerir(s, SugerenciasSchema.parse(consulta));
  }

  @Requiere('stock.trasladar')
  @DeSucursal('traslados')
  @Get('traslados/:id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.traslados.obtener(s, parsearId(id));
  }

  @Requiere('stock.trasladar')
  @DestinoLibre()
  @Post('traslados')
  @Cuerpo(TrasladoSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.traslados.crear(s, TrasladoSchema.parse(cuerpo));
  }

  /** Solo un borrador. Las líneas que se envíen reemplazan a las que tenía. */
  @Requiere('stock.trasladar')
  @DeSucursal('traslados', { columna: 'origen_id' })
  @DestinoLibre()
  @Patch('traslados/:id')
  @Cuerpo(EditarTrasladoSchema)
  editar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.traslados.editar(s, parsearId(id), EditarTrasladoSchema.parse(cuerpo));
  }

  /** Sin stock suficiente responde 409 con `codigo: 'sin_stock'` y el detalle; con `permitirNegativo` se envía igual. */
  @Requiere('stock.trasladar')
  @HttpCode(200)
  @DeSucursal('traslados', { columna: 'origen_id' })
  @Post('traslados/:id/enviar')
  @Cuerpo(EnviarTrasladoSchema)
  enviar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.traslados.enviar(s, parsearId(id), EnviarTrasladoSchema.parse(cuerpo ?? {}));
  }

  @Requiere('stock.trasladar')
  @HttpCode(200)
  @DeSucursal('traslados', { columna: 'destino_id' })
  @Post('traslados/:id/recibir')
  @Cuerpo(RecibirTrasladoSchema)
  recibir(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.traslados.recibir(s, parsearId(id), RecibirTrasladoSchema.parse(cuerpo));
  }

  @Requiere('stock.trasladar')
  @HttpCode(200)
  @DeSucursal('traslados', { columna: 'origen_id' })
  @Post('traslados/:id/anular')
  @Cuerpo(AnularTrasladoSchema)
  anular(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.traslados.anular(s, parsearId(id), AnularTrasladoSchema.parse(cuerpo ?? {}));
  }

  /* ------------------------------------------------------------ lotes y vencimientos */

  @Requiere('stock.ajustar')
  @Get('vencimientos')
  @Consulta(VencimientosSchema)
  vencimientos(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.lotes.vencimientos(s, VencimientosSchema.parse(consulta));
  }

  /** Lotes de un producto por sucursal. Basta la sesión, como para ver su stock. */
  @SoloSesion()
  @Get('lotes')
  @Consulta(LotesProductoSchema)
  lotesDeProducto(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.lotes.porProducto(s, LotesProductoSchema.parse(consulta).productoId);
  }

  @Requiere('stock.ajustar')
  @Post('lotes/asignar')
  @Cuerpo(AsignarLoteSchema)
  asignar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.lotes.asignar(s, AsignarLoteSchema.parse(cuerpo));
  }

  @Requiere('stock.ajustar')
  @Post('lotes/quitar')
  @Cuerpo(QuitarLoteSchema)
  quitar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.lotes.quitar(s, QuitarLoteSchema.parse(cuerpo));
  }

  @Requiere('stock.ajustar')
  @Get('lotes/:id')
  @Consulta(RastroSchema)
  rastrear(@SesionActual() s: Sesion, @Param('id') id: string, @Query() consulta: unknown) {
    return this.lotes.rastrear(s, parsearId(id), RastroSchema.parse(consulta));
  }

  @Requiere('stock.ajustar')
  @Get('lotes/:id/trazabilidad.csv')
  async rastroCsv(@SesionActual() s: Sesion, @Param('id') id: string) {
    const a = await this.lotes.rastroCsv(s, parsearId(id));
    return new StreamableFile(Buffer.from(a.contenido, 'utf8'), { type: 'text/csv; charset=utf-8', disposition: `attachment; filename="${a.nombre}"` });
  }

  @Requiere('stock.ajustar')
  @Patch('lotes/:id')
  @Cuerpo(CorregirLoteSchema)
  corregir(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.lotes.corregir(s, parsearId(id), CorregirLoteSchema.parse(cuerpo));
  }
}
