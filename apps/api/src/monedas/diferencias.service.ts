import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { periodoDeRuta } from '../ajustes/ajustes.service';
import { periodoTexto } from '../ajustes/calculo';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { contabilizar } from '../contabilidad/automaticos';
import { periodoCerrado, reversarAsiento } from '../contabilidad/motor';
import { asegurarPlan } from '../contabilidad/plan';
import { asientoDelPeriodo, calcularDiferencias, estadoDiferencias, ORIGEN_DIFERENCIA } from './diferencias';

/**
 * Ajuste mensual de las diferencias de cambio no realizadas (hito C7.1), con el mismo esquema que los ajustes IFRS:
 * se calcula, se revisa y se registra como un asiento por período. Registrar de nuevo reversa el asiento anterior del
 * período y crea otro, así que dos registros dejan un solo efecto.
 */
@Injectable()
export class DiferenciasCambioService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  private tx<T>(s: Sesion, fn: (q: Q) => Promise<T>): Promise<T> {
    return this.db.tx(s.tenantId, async (q) => {
      await asegurarPlan(q, s.tenantId);
      return fn(q);
    });
  }

  private async respuesta(q: Q, periodo: string) {
    const r = await estadoDiferencias(q, periodo);
    return {
      periodo: r.periodo,
      fecha: r.fecha,
      estado: r.estado,
      partidas: r.partidas.map(({ cuentaId: _c, proveedorId: _p, clienteId: _l, ...x }) => x),
      total: r.total,
      asientoId: r.asiento?.id ?? null,
      asiento: r.asiento,
      advertencias: r.advertencias,
      periodoCerrado: await periodoCerrado(q, r.fecha),
    };
  }

  obtener(s: Sesion, periodo: string) {
    return this.tx(s, (q) => this.respuesta(q, periodoDeRuta(periodo)));
  }

  registrar(s: Sesion, periodoRuta: string) {
    return this.tx(s, async (q) => {
      const periodo = periodoDeRuta(periodoRuta);
      if (periodo > hoyEnChile().slice(0, 7)) throw new BadRequestException(`El período ${periodoTexto(periodo)} aún no empieza`);
      const calculo = await calcularDiferencias(q, periodo);
      if (await periodoCerrado(q, calculo.fecha)) throw new ConflictException(`El período ${periodoTexto(periodo)} está cerrado: reábrelo para registrar las diferencias de cambio`);
      // Un ajuste posterior ya registrado partió de este: rehacer este dejaría al otro desfasado.
      const [posterior] = await q<{ periodo: string }>(
        `SELECT d.periodo FROM diferencias_cambio d JOIN asientos a ON a.id = d.asiento_id AND a.vigente WHERE d.periodo > $1 ORDER BY d.periodo LIMIT 1`,
        [periodo],
      );
      if (posterior) {
        throw new ConflictException(`Ya están registradas las diferencias de cambio de ${periodoTexto(posterior.periodo)}: reversa ese ajuste antes de rehacer ${periodoTexto(periodo)}`);
      }
      const previo = await asientoDelPeriodo(q, periodo);
      if (previo) {
        await reversarAsiento(q, s.tenantId, previo.id, { glosa: `Se registra de nuevo el ajuste de diferencias de cambio de ${periodoTexto(periodo)}`, creadoPor: s.usuarioId });
      }
      const asientoId = await contabilizar(q, s.tenantId, { tipo: ORIGEN_DIFERENCIA, id: periodo }, s.usuarioId);
      const partidas = calculo.partidas.map(({ cuentaId: _c, proveedorId: _p, clienteId: _l, ...x }) => x);
      await q(
        `INSERT INTO diferencias_cambio (tenant_id, periodo, fecha, partidas, total, asiento_id, registrado_por) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (tenant_id, periodo) DO UPDATE SET fecha = EXCLUDED.fecha, partidas = EXCLUDED.partidas, total = EXCLUDED.total, asiento_id = EXCLUDED.asiento_id,
           registrado_por = EXCLUDED.registrado_por, registrado_en = now()`,
        [s.tenantId, periodo, calculo.fecha, JSON.stringify(partidas), calculo.total, asientoId, s.usuarioId],
      );
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'diferencias_cambio', entidadId: asientoId, accion: previo ? 'registrar_de_nuevo' : 'registrar',
        cambios: { periodo, total: calculo.total, partidas: partidas.length, reversado: previo?.id ?? null }, ip: s.ip,
      });
      return { ...(await this.respuesta(q, periodo)), registrado: true };
    });
  }
}
