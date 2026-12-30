import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { momentoEnChile } from '@erpia/dominio';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { DbService } from '../comun/db.service';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { Consulta, Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { ConVersion, VersionLeida } from '../comun/version';
import { CambioMasivoSchema, CambioMasivoService } from './cambio-masivo.service';
import { cargarContextoPrecios } from './contexto';
import { FichaPreciosService, TramosSchema } from './ficha.service';
import { ActualizarListaSchema, ListaSchema, ListasService, PreciosListaSchema, ProductosListaSchema } from './listas.service';
import { ActivarPromocionSchema, ListarPromocionesSchema, PromocionesService, PromocionSchema, SimularPromocionSchema } from './promociones.service';
import { SoloLee } from '../permisos/sucursales';

const VigentesSchema = z.object({ sucursalId: z.string().uuid(), clienteId: z.string().uuid().optional() });

@ApiTags('Precios')
@Controller('precios')
export class PreciosController {
  constructor(
    private readonly db: DbService,
    private readonly listas: ListasService,
    private readonly fichas: FichaPreciosService,
    private readonly promociones: PromocionesService,
    private readonly masivo: CambioMasivoService,
  ) {}

  /**
   * Lo que `preciar` necesita para calcular en el POS lo mismo que cobrará la API: la lista que corresponde, los precios por
   * cantidad y las promociones. `ahora` es la hora del servidor, por si el reloj del computador está mal puesto.
   */
  @SoloSesion()
  @Get('vigentes')
  @Consulta(VigentesSchema)
  vigentes(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    const { sucursalId, clienteId } = VigentesSchema.parse(consulta);
    return this.db.tx(s.tenantId, async (q) => {
      const [sucursal] = await q(`SELECT 1 FROM sucursales WHERE id = $1`, [sucursalId]);
      if (!sucursal) throw new NotFoundException('La sucursal no existe');
      const ahora = new Date();
      return { contexto: await cargarContextoPrecios(q, { sucursalId, clienteId, momento: momentoEnChile(ahora) }), ahora: ahora.toISOString() };
    });
  }

  @Requiere('precios.editar')
  @HttpCode(200)
  @Post('cambio-masivo')
  @Cuerpo(CambioMasivoSchema)
  cambioMasivo(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.masivo.cambiar(s, CambioMasivoSchema.parse(cuerpo));
  }

  /* ---------------------------------------------------------------- listas */

  @Requiere('precios.editar')
  @Get('listas')
  listar(@SesionActual() s: Sesion) {
    return this.listas.listar(s);
  }

  @Requiere('precios.editar')
  @Post('listas')
  @Cuerpo(ListaSchema)
  crearLista(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.listas.crear(s, ListaSchema.parse(cuerpo));
  }

  @Requiere('precios.editar')
  @Get('listas/:id')
  obtenerLista(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.listas.obtener(s, parsearId(id));
  }

  @Requiere('precios.editar')
  @Patch('listas/:id')
  @Cuerpo(ActualizarListaSchema)
  @ConVersion()
  actualizarLista(@SesionActual() s: Sesion, @Param('id') id: string, @VersionLeida() version: string | undefined, @Body() cuerpo: unknown) {
    return this.listas.actualizar(s, parsearId(id), ActualizarListaSchema.parse(cuerpo), version);
  }

  /** Solo si nada la usa ni la usó; si no, se desactiva. */
  @Requiere('precios.editar')
  @HttpCode(204)
  @Delete('listas/:id')
  async eliminarLista(@SesionActual() s: Sesion, @Param('id') id: string) {
    await this.listas.eliminar(s, parsearId(id));
  }

  @Requiere('precios.editar')
  @Get('listas/:id/productos')
  @Consulta(ProductosListaSchema)
  productosLista(@SesionActual() s: Sesion, @Param('id') id: string, @Query() consulta: unknown) {
    return this.listas.productos(s, parsearId(id), ProductosListaSchema.parse(consulta));
  }

  @Requiere('precios.editar')
  @Put('listas/:id/productos')
  @Cuerpo(PreciosListaSchema)
  @ConVersion()
  preciosLista(@SesionActual() s: Sesion, @Param('id') id: string, @VersionLeida() version: string | undefined, @Body() cuerpo: unknown) {
    return this.listas.guardarPrecios(s, parsearId(id), PreciosListaSchema.parse(cuerpo), version);
  }

  /* ---------------------------------------------------------------- un producto */

  /** Los precios los ve cualquiera que vende; el margen, solo quien ve costos. */
  @SoloSesion()
  @Get('productos/:id')
  ficha(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.fichas.obtener(s, parsearId(id));
  }

  @Requiere('precios.editar')
  @Put('productos/:id/tramos')
  @Cuerpo(TramosSchema)
  tramos(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.fichas.guardarTramos(s, parsearId(id), TramosSchema.parse(cuerpo));
  }

  /* ---------------------------------------------------------------- promociones */

  @Requiere('precios.editar')
  @Get('promociones')
  @Consulta(ListarPromocionesSchema)
  listarPromociones(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.promociones.listar(s, ListarPromocionesSchema.parse(consulta));
  }

  @Requiere('precios.editar')
  @Post('promociones')
  @Cuerpo(PromocionSchema)
  crearPromocion(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.promociones.crear(s, PromocionSchema.parse(cuerpo));
  }

  @Requiere('precios.editar')
  @HttpCode(200)
  @SoloLee()
  @Post('promociones/simular')
  @Cuerpo(SimularPromocionSchema)
  simularPromocion(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.promociones.simular(s, SimularPromocionSchema.parse(cuerpo));
  }

  @Requiere('precios.editar')
  @Get('promociones/:id')
  obtenerPromocion(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.promociones.obtener(s, parsearId(id));
  }

  @Requiere('precios.editar')
  @Put('promociones/:id')
  @Cuerpo(PromocionSchema)
  @ConVersion()
  actualizarPromocion(@SesionActual() s: Sesion, @Param('id') id: string, @VersionLeida() version: string | undefined, @Body() cuerpo: unknown) {
    return this.promociones.actualizar(s, parsearId(id), PromocionSchema.parse(cuerpo), version);
  }

  @Requiere('precios.editar')
  @Patch('promociones/:id')
  @Cuerpo(ActivarPromocionSchema)
  @ConVersion()
  activarPromocion(@SesionActual() s: Sesion, @Param('id') id: string, @VersionLeida() version: string | undefined, @Body() cuerpo: unknown) {
    return this.promociones.activar(s, parsearId(id), ActivarPromocionSchema.parse(cuerpo).activa, version);
  }

  /** Solo si no tiene ventas; si las tiene, se desactiva. */
  @Requiere('precios.editar')
  @HttpCode(204)
  @Delete('promociones/:id')
  async eliminarPromocion(@SesionActual() s: Sesion, @Param('id') id: string) {
    await this.promociones.eliminar(s, parsearId(id));
  }

  @Requiere('precios.editar')
  @Get('promociones/:id/resultados')
  resultadosPromocion(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.promociones.resultados(s, parsearId(id));
  }
}
