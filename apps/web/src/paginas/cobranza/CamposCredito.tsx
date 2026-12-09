import { formatearPesos } from '@erpia/dominio';
import { Campo } from '../../componentes/Campos';
import { aEntero } from '../tesoreria/comun';

export interface DatosCredito {
  limiteCredito: string;
  diasCredito: string;
  bloqueado: boolean;
  motivoBloqueo: string;
}

export const datosCreditoIniciales = (c?: { limiteCredito?: number; diasCredito?: number; bloqueado?: boolean; motivoBloqueo?: string | null }): DatosCredito => ({
  limiteCredito: c?.limiteCredito ? String(c.limiteCredito) : '',
  diasCredito: String(c?.diasCredito ?? 30),
  bloqueado: c?.bloqueado ?? false,
  motivoBloqueo: c?.motivoBloqueo ?? '',
});

/** Cuerpo para PUT /cobranza/clientes/:id/credito. */
export const cuerpoCredito = (d: DatosCredito) => ({
  limiteCredito: aEntero(d.limiteCredito),
  diasCredito: Number(d.diasCredito) || 0,
  bloqueado: d.bloqueado,
  motivoBloqueo: d.bloqueado && d.motivoBloqueo.trim() ? d.motivoBloqueo.trim() : undefined,
});

/** Límite, plazo y bloqueo de crédito de un cliente. Solo lo ve quien puede autorizar crédito. */
export default function CamposCredito({ valor, alCambiar }: { valor: DatosCredito; alCambiar(d: DatosCredito): void }) {
  const cambiar = (p: Partial<DatosCredito>) => alCambiar({ ...valor, ...p });
  const limite = aEntero(valor.limiteCredito);
  return (
    <fieldset className="grupo-credito">
      <legend>Venta a crédito</legend>
      <div className="rejilla-2">
        <Campo etiqueta="Límite de crédito" inputMode="numeric" valor={valor.limiteCredito} alCambiar={(limiteCredito) => cambiar({ limiteCredito })}
          ayuda={limite > 0 ? `Puede deber hasta ${formatearPesos(limite)}` : 'Vacío o 0: solo compra al contado'} />
        <Campo etiqueta="Días para pagar" type="number" min={0} max={365} valor={valor.diasCredito} alCambiar={(diasCredito) => cambiar({ diasCredito })} required />
      </div>
      <label className="casilla">
        <input type="checkbox" checked={valor.bloqueado} onChange={(e) => cambiar({ bloqueado: e.target.checked })} />
        Bloquear: no se le puede vender a crédito
      </label>
      {valor.bloqueado && <Campo etiqueta="Motivo del bloqueo" valor={valor.motivoBloqueo} alCambiar={(motivoBloqueo) => cambiar({ motivoBloqueo })} maxLength={200} />}
    </fieldset>
  );
}
