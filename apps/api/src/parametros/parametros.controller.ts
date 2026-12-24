import { BadRequestException, Body, Controller, Get, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { type ClaveParametro, CLAVES_PARAMETROS, errorParametro, PARAMETROS_INICIALES } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService } from '../comun/db.service';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { Cuerpo } from '../comun/documentacion';
import { parametros } from './parametros';

/** Solo lo que cambia. Con el valor inicial, el parámetro vuelve a seguir al sistema. */
const CambiarParametrosSchema = z.object({ valores: z.partialRecord(z.enum(CLAVES_PARAMETROS as [ClaveParametro, ...ClaveParametro[]]), z.number()) });

@ApiTags('Parámetros')
@Controller('parametros')
export class ParametrosController {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /** Topes, plazos y tolerancias de la empresa. */
  @SoloSesion()
  @Get()
  obtener(@SesionActual() s: Sesion) {
    return this.db.tx(s.tenantId, (q) => parametros(q));
  }

  @Requiere('configuracion.editar')
  @Put()
  @Cuerpo(CambiarParametrosSchema)
  cambiar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    const { valores } = CambiarParametrosSchema.parse(cuerpo);
    const pedidos = Object.entries(valores) as [ClaveParametro, number][];
    return this.db.tx(s.tenantId, async (q) => {
      const antes = await parametros(q);
      const cambios = pedidos.filter(([clave, valor]) => antes[clave] !== valor);
      // Los límites se revisan solo en lo que cambia: guardar la pantalla no falla por algo que no se tocó.
      const errores = cambios.map(([clave, valor]) => errorParametro(clave, valor)).filter((e) => e !== null);
      const despues = { ...antes, ...Object.fromEntries(cambios) };
      if (despues.deterioroMesesMinimo > despues.deterioroMeses) errores.push('La historia mínima del deterioro no puede ser mayor que la historia que se usa');
      if (errores.length) throw new BadRequestException(errores.join('. '));
      for (const [clave, valor] of cambios) {
        if (valor === PARAMETROS_INICIALES[clave]) await q(`DELETE FROM parametros WHERE clave = $1`, [clave]);
        else await q(`INSERT INTO parametros (tenant_id, clave, valor) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, clave) DO UPDATE SET valor = EXCLUDED.valor`, [s.tenantId, clave, valor]);
      }
      if (cambios.length) {
        await this.auditoria.registrar(q, {
          tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'parametros', accion: 'editar', ip: s.ip,
          cambios: Object.fromEntries(cambios.map(([clave, valor]) => [clave, { antes: antes[clave], despues: valor }])),
        });
      }
      return despues;
    });
  }
}
