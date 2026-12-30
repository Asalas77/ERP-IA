import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import Modal from '../../componentes/Modal';
import { fechaDia } from '../../formato';
import DialogoCobro from '../cobranza/DialogoCobro';
import { protestadosDe, type AnticiposClientes, type FichaCliente } from '../cobranza/tipos';
import { refrescarVenta } from './comun';
import type { PedidoDetalle } from './tipos';

/** Lo que el cliente pagó por adelantado de un pedido, y el botón para registrar otro anticipo. */
export default function AnticiposPedido({ pedido: p }: { pedido: PedidoDetalle }) {
  const qc = useQueryClient();
  const { puede } = useAuth();
  const [cobrando, setCobrando] = useState(false);
  const verCobranza = puede('cobranza.ver');
  const registrar = verCobranza && puede('cobros.crear') && p.estado !== 'anulado';
  const anticipos = p.anticipos ?? [];
  if (!anticipos.length && !registrar) return null;
  const disponible = anticipos.reduce((t, a) => t + a.disponible, 0);
  const favor = p.saldoAFavor ?? 0;

  return (
    <section className="tarjeta">
      <div className="tarjeta-encabezado saldo-favor-encabezado">
        <h2>Anticipos</h2>
        {registrar && <button type="button" className="boton secundario chico" onClick={() => setCobrando(true)}>Registrar anticipo</button>}
      </div>
      {anticipos.length === 0 ? (
        <p className="tenue">El cliente todavía no ha pagado nada por adelantado de este pedido.</p>
      ) : (
        <ul className="lista-simple">
          {anticipos.map((a) => (
            <li key={a.cobroId}>
              <span>Cobro N° {a.numero} <span className="tenue chico">{fechaDia(a.fecha)}</span></span>
              <span className="existencia">
                {formatearPesos(a.anticipo)}
                {a.disponible < a.anticipo && <small className="tenue linea-dialogo">{a.disponible > 0 ? `quedan ${formatearPesos(a.disponible)}` : 'ya usado'}</small>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {favor > 0 && <p className="tenue chico">En total, el cliente tiene {formatearPesos(favor)} a favor. {verCobranza && <Link to={`/cobranza/clientes/${p.cliente.id}`}>Ver su cuenta</Link>}</p>}
      {p.estado === 'anulado' && disponible > 0 && <Aviso tipo="practica">El pedido se anuló y quedan {formatearPesos(disponible)} de anticipo: úsalos en otra factura o devuélvelos desde la cuenta del cliente.</Aviso>}
      {cobrando && (
        <CobrarAnticipo
          pedido={p}
          alCerrar={() => setCobrando(false)}
          alCobrar={async () => {
            setCobrando(false);
            await Promise.all([refrescarVenta(qc), qc.invalidateQueries({ queryKey: ['tesoreria'] })]);
          }}
        />
      )}
    </section>
  );
}

/** El cobro muestra qué más debe el cliente: parte como anticipo, pero también se puede pagar eso. */
function CobrarAnticipo({ pedido: p, alCerrar, alCobrar }: { pedido: PedidoDetalle; alCerrar(): void; alCobrar(): Promise<void> }) {
  const ficha = useQuery({ queryKey: ['cobranza', 'cliente', p.cliente.id], queryFn: async () => (await api.get<FichaCliente>(`/cobranza/clientes/${p.cliente.id}`)).data, staleTime: 0 });
  // Con una copia guardada se espera la respuesta nueva: lo que debe tiene que ser lo de hoy.
  const f = ficha.isFetchedAfterMount ? ficha.data : undefined;
  if (!f) {
    return (
      <Modal titulo={`Registrar anticipo del pedido N° ${p.numero}`} alCerrar={alCerrar}>
        {ficha.error ? <Aviso tipo="error">{mensajeError(ficha.error)}</Aviso> : <p className="tenue">Cargando…</p>}
        <div className="acciones"><button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button></div>
      </Modal>
    );
  }
  return (
    <DialogoCobro
      cliente={f.cliente} ventas={f.ventas} chequesProtestados={protestadosDe(f)} pedido={{ id: p.id, numero: p.numero }}
      alCerrar={alCerrar} alCobrar={alCobrar}
    />
  );
}

/** Los anticipos con saldo de un cliente, para ofrecer usarlos al facturar. Sin permiso para ver la cobranza, no se ofrecen. */
export function useSaldoAFavor(clienteId: string) {
  const { puede } = useAuth();
  const consulta = useQuery({
    queryKey: ['cobranza', 'anticipos', clienteId],
    queryFn: async () => (await api.get<AnticiposClientes>('/cobros/anticipos', { params: { clienteId } })).data,
    enabled: puede('cobranza.ver'),
  });
  return consulta.data?.clientes.find((c) => c.cliente.id === clienteId) ?? null;
}

/** «Usar el saldo a favor ($X)» al facturar. La factura no pide el resto: queda por cobrar, y al contado vence hoy. */
export function CasillaSaldoAFavor({ disponible, alContado, valor, alCambiar }: { disponible: number; alContado: boolean; valor: boolean; alCambiar(v: boolean): void }) {
  return (
    <div className="cobro-credito">
      <label className="casilla">
        <input type="checkbox" checked={valor} onChange={(e) => alCambiar(e.target.checked)} />
        Usar el saldo a favor ({formatearPesos(disponible)})
      </label>
      <p className="tenue chico">Paga la factura hasta donde alcance. Lo que falte queda por cobrar{alContado ? ' en Cobranza y vence hoy' : ' con el vencimiento de la factura'}; lo que sobre sigue a favor del cliente.</p>
    </div>
  );
}
