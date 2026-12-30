import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { BotonRelacionados } from '../../componentes/Relacionados';
import { useConfirmar } from '../../componentes/Confirmar';
import { esPesos, fechaDia, formatearMoneda, rutVisible, textoTipoCambio } from '../../formato';
import { MEDIOS_COBRO, type Cobro } from './tipos';

/** Cobros a clientes registrados, con la opción de anularlos. */
export default function Cobros() {
  const { puede } = useAuth();
  const { confirmar } = useConfirmar();
  const qc = useQueryClient();
  const [error, setError] = useState('');
  const lista = useQuery({ queryKey: ['cobranza', 'cobros'], queryFn: async () => (await api.get<{ datos: Cobro[] }>('/cobros')).data.datos });

  const anular = async (c: Cobro) => {
    const seguro = await confirmar({
      titulo: `¿Anular el cobro N° ${c.numero}?`,
      detalle: `Es de ${formatearPesos(c.monto)}, de ${c.cliente.razonSocial}. Las facturas vuelven a quedar pendientes${c.anticipo ? `, se quitan los ${formatearPesos(c.anticipo)} que dejó a favor` : ''} y se reversa su asiento.`,
      accion: 'Anular cobro', peligro: true,
    });
    if (!seguro) return;
    setError('');
    try {
      await api.post(`/cobros/${c.id}/anular`);
      await qc.invalidateQueries({ queryKey: ['cobranza'] });
      await qc.invalidateQueries({ queryKey: ['tesoreria'] });
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/cobranza">Cuentas por cobrar</Link></p>
        <h1>Cobros</h1>
        <p className="tenue">Pagos recibidos de clientes por sus facturas a crédito, y los anticipos que quedan a su favor. Para registrar uno nuevo, entra a la ficha del cliente.</p>
      </header>
      {(error || lista.error) && <Aviso tipo="error">{error || mensajeError(lista.error)}</Aviso>}

      <section className="tarjeta sin-relleno">
        {lista.data && lista.data.length === 0 ? (
          <p className="vacio tenue">Todavía no hay cobros registrados.</p>
        ) : (
          <table className="tabla">
            <thead><tr><th scope="col">Cobro</th><th scope="col">Cliente</th><th scope="col" className="numero">Monto</th><th /></tr></thead>
            <tbody>
              {lista.data?.map((c) => (
                <tr key={c.id} className={c.estado === 'anulado' ? 'inactiva' : undefined}>
                  <td>
                    <strong>N° {c.numero}</strong> {c.estado === 'anulado' && <span className="insignia neutra">Anulado</span>}
                    <div className="tenue chico">{fechaDia(c.fecha)} · {MEDIOS_COBRO[c.medio] ?? c.medio}{c.referencia ? ` · ${c.referencia}` : ''}</div>
                  </td>
                  <td>
                    <Link to={`/cobranza/clientes/${c.cliente.id}`}>{c.cliente.razonSocial}</Link>
                    <div className="tenue chico">{rutVisible(c.cliente.rut)}</div>
                  </td>
                  <td className="numero">
                    {formatearPesos(c.monto)}
                    {!esPesos(c.moneda) && c.montoOrigen != null && <div className="tenue chico">{formatearMoneda(c.montoOrigen, c.moneda)}{c.tipoCambio ? ` a ${textoTipoCambio(c.tipoCambio)}` : ''}</div>}
                    {c.anticipo > 0 && <div className="tenue chico">{formatearPesos(c.anticipo)} a favor{c.pedido ? `, pedido N° ${c.pedido.numero}` : ''}</div>}
                  </td>
                  <td className="numero">
                    <div className="acciones-fila">
                      <BotonRelacionados tipo="cobro" id={c.id} />
                      {c.asientoId && <Link to={`/contabilidad/asientos/${c.asientoId}`} className="boton fantasma chico">Asiento</Link>}
                      {c.estado === 'vigente' && puede('cobros.crear') && <button className="boton fantasma chico" onClick={() => anular(c)}>Anular</button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
