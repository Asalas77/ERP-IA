import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { DevolverDinero, HistorialUsos, porDocumento, UsarSaldo, usosDe } from '../../componentes/Anticipos';
import { Aviso } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { esPesos, fechaDia } from '../../formato';
import { MEDIOS_COBRO, nombreVenta, type AnticiposClientes, type FichaCliente, type UsoAnticipoCliente } from './tipos';

/** El saldo a favor de un cliente: de qué cobros viene, en qué se usó y las acciones para usarlo o devolverlo. */
export default function SaldoAFavor({ ficha: f, alCambiar }: { ficha: FichaCliente; alCambiar(): Promise<void> }) {
  const { puede } = useAuth();
  const { preguntar } = useConfirmar();
  const cobrar = puede('cobros.crear');
  const [dialogo, setDialogo] = useState<'usar' | 'devolver' | null>(null);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const c = f.cliente;
  const usos = usosDe(f.cobros);
  const origenes = useQuery({
    queryKey: ['cobranza', 'anticipos', c.id],
    queryFn: async () => (await api.get<AnticiposClientes>('/cobros/anticipos', { params: { clienteId: c.id } })).data,
    enabled: f.saldoAFavor > 0,
  });
  const cobros = f.saldoAFavor > 0 ? origenes.data?.clientes.find((x) => x.cliente.id === c.id)?.cobros ?? [] : [];
  // El saldo a favor es en pesos: solo paga facturas en pesos.
  const pendientes = f.ventas.filter((v) => v.estadoCobro === 'pendiente' && v.saldo > 0 && esPesos(v.moneda));
  if (f.saldoAFavor <= 0 && !usos.length) return null;

  const listo = async () => {
    setDialogo(null);
    await alCambiar();
  };
  const anular = async (u: UsoAnticipoCliente) => {
    const motivo = await preguntar({
      titulo: `¿Anular el uso N° ${u.numero}?`, etiqueta: 'Motivo', accion: 'Anular uso', peligro: true,
      detalle: `${formatearPesos(u.monto)} vuelven a quedar a favor del cliente${u.tipo === 'aplicacion' ? ' y las facturas que pagó quedan otra vez pendientes' : ''}. Se reversa su asiento.`,
    });
    if (!motivo) return;
    setError('');
    setOcupado(true);
    try {
      await api.post(`/cobros/anticipos/usos/${u.id}/anular`, { motivo });
      await alCambiar();
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <section className="tarjeta sin-relleno">
      <div className="tarjeta-encabezado encabezado-tabla saldo-favor-encabezado">
        <div>
          <h2>Saldo a favor: {formatearPesos(f.saldoAFavor)}</h2>
          <p className="tenue chico">Dinero que el cliente ya pagó y todavía no se usa en una factura.</p>
        </div>
        {cobrar && f.saldoAFavor > 0 && (
          <div className="acciones-linea">
            <button type="button" className="boton secundario chico" onClick={() => setDialogo('devolver')}>Devolver dinero</button>
            <button type="button" className="boton primario chico" disabled={!pendientes.length} title={pendientes.length ? undefined : 'No tiene facturas pendientes en pesos'} onClick={() => setDialogo('usar')}>Usar en facturas</button>
          </div>
        )}
      </div>
      {(error || origenes.error) && <div className="saldo-favor-aviso"><Aviso tipo="error">{error || mensajeError(origenes.error)}</Aviso></div>}
      {cobros.length > 0 && (
        <ul className="lista-simple saldo-favor-origenes">
          {cobros.map((x) => (
            <li key={x.cobroId}>
              <span>
                Cobro N° {x.numero} <span className="tenue chico">{fechaDia(x.fecha)} · {MEDIOS_COBRO[x.medio] ?? x.medio}</span>
                {x.pedido && <> · {puede('pedidos.ver') ? <Link to={`/pedidos/${x.pedido.id}`}>Pedido N° {x.pedido.numero}</Link> : `Pedido N° ${x.pedido.numero}`}</>}
              </span>
              <span className="existencia">{formatearPesos(x.disponible)}{x.disponible < x.anticipo && <small className="tenue linea-dialogo">de {formatearPesos(x.anticipo)}</small>}</span>
            </li>
          ))}
        </ul>
      )}
      {usos.length > 0 && (
        <>
          <h3 className="subtitulo encabezado-tabla">En qué se ha usado</h3>
          <HistorialUsos
            usos={usos} devolucion="Dinero devuelto al cliente" ocupado={ocupado} alAnular={cobrar ? anular : undefined}
            detalle={(u) => (
              <>
                {porDocumento(u.lineas, (l) => l.ventaId).map((l) => <div key={l.ventaId}>{nombreVenta({ numero: l.ventaNumero ?? 0, folio: l.folio })}: {formatearPesos(l.monto)}</div>)}
                <div className="tenue">Del {[...new Set(u.lineas.map((l) => l.cobroNumero))].map((n) => `cobro N° ${n}`).join(', ')}</div>
              </>
            )}
          />
        </>
      )}

      {dialogo === 'usar' && (
        <UsarSaldo
          titulo={`Usar el saldo a favor de ${c.razonSocial}`} disponible={f.saldoAFavor} vacio="El cliente no tiene facturas pendientes en pesos." alCerrar={() => setDialogo(null)} alListo={listo}
          documentos={pendientes.map((v) => ({ id: v.id, texto: nombreVenta(v), vence: v.vencimiento ?? v.fecha, saldo: v.saldo }))}
          enviar={(d) => api.post('/cobros/anticipos/aplicar', { clienteId: c.id, fecha: d.fecha, aplicaciones: d.aplicaciones.map((a) => ({ ventaId: a.id, monto: a.monto })) })}
        />
      )}
      {dialogo === 'devolver' && (
        <DevolverDinero
          titulo={`Devolver dinero a ${c.razonSocial}`} explicacion="Registra el dinero que le devuelves al cliente. La transferencia la haces en tu banco." etiquetaCuenta="Cuenta desde donde sale" accion="Devolver"
          disponible={f.saldoAFavor} alCerrar={() => setDialogo(null)} alListo={listo}
          enviar={(d) => api.post('/cobros/anticipos/devolver', { clienteId: c.id, ...d })}
        />
      )}
    </section>
  );
}
