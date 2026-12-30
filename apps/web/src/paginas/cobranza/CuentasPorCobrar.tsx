import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { rutVisible } from '../../formato';
import { hoy } from '../compras/tipos';
import { TRAMOS_COBRANZA, type Antiguedad } from './tipos';

/** Lo que deben los clientes, por antigüedad de la deuda. */
export default function CuentasPorCobrar() {
  const navegar = useNavigate();
  const { yo } = useAuth();
  const [al, setAl] = useState(hoy());
  const [texto, setTexto] = useState('');
  const consulta = useQuery({
    queryKey: ['cobranza', 'antiguedad', al],
    queryFn: async () => (await api.get<Antiguedad>('/cobranza/antiguedad', { params: { al } })).data,
    placeholderData: keepPreviousData,
  });
  const r = consulta.data;
  const totalGeneral = r ? r.totales.total ?? r.clientes.reduce((t, c) => t + c.total, 0) : 0;
  const vencido = r ? TRAMOS_COBRANZA.filter((t) => t.clave !== 'al_dia').reduce((s, t) => s + (r.totales[t.clave] ?? 0), 0) : 0;
  const aFavor = r?.totales.saldoAFavor ?? 0;
  const filtro = texto.trim().toLowerCase();
  const clientes = (r?.clientes ?? []).filter((c) => !filtro || c.cliente.razonSocial.toLowerCase().includes(filtro) || (c.cliente.rut ?? '').replace(/\./g, '').includes(filtro.replace(/\./g, '')));

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Cuentas por cobrar</h1>
          <p className="tenue">Facturas a crédito con saldo y cheques protestados, agrupados según cuántos días llevan vencidos. El saldo a favor de los clientes va aparte: no se resta.</p>
        </div>
        <div className="acciones-linea">
          {yo?.correoDisponible && <Link to="/cobranza/avisos" className="boton secundario">Avisar a los clientes</Link>}
          <Link to="/cobranza/cobros" className="boton secundario">Ver cobros</Link>
        </div>
      </header>
      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}

      {r && (
        <section className="tarjeta cifras cifras-4">
          <div><span className="tenue chico">Total por cobrar</span><strong>{formatearPesos(totalGeneral)}</strong></div>
          <div><span className="tenue chico">Vencido</span><strong className={vencido ? 'texto-peligro' : undefined}>{formatearPesos(vencido)}</strong></div>
          <div><span className="tenue chico">Más de 90 días</span><strong className={r.totales.mas_90 ? 'texto-peligro' : undefined}>{formatearPesos(r.totales.mas_90 ?? 0)}</strong></div>
          <div><span className="tenue chico">Saldo a favor de clientes</span><strong>{formatearPesos(aFavor)}</strong></div>
        </section>
      )}

      <section className="tarjeta filtros">
        <input type="search" placeholder="Buscar cliente por nombre o RUT…" aria-label="Buscar cliente" value={texto} onChange={(e) => setTexto(e.target.value)} />
        <label className="filtro-fecha"><span>Al</span><input type="date" value={al} onChange={(e) => e.target.value && setAl(e.target.value)} /></label>
      </section>

      <section className="tarjeta sin-relleno">
        {r && clientes.length === 0 ? (
          <p className="vacio tenue">{filtro ? 'Ningún cliente coincide.' : 'Ningún cliente debe nada. ¡Al día!'}</p>
        ) : (
          <div className="tabla-desplazable sin-marco">
            <table className="tabla">
              <thead>
                <tr>
                  <th scope="col">Cliente</th>
                  {TRAMOS_COBRANZA.map((t) => <th scope="col" key={t.clave} className="numero solo-escritorio">{t.texto}</th>)}
                  <th scope="col" className="numero">Total</th>
                  {aFavor > 0 && <th scope="col" className="numero">A favor</th>}
                </tr>
              </thead>
              <tbody>
                {clientes.map((c) => (
                  <tr key={c.cliente.id} className="fila-enlace" onClick={() => navegar(`/cobranza/clientes/${c.cliente.id}`)}>
                    <td>
                      <Link to={`/cobranza/clientes/${c.cliente.id}`} onClick={(ev) => ev.stopPropagation()}><strong>{c.cliente.razonSocial}</strong></Link>
                      {c.cliente.bloqueado && <> <span className="insignia peligro">Bloqueado</span></>}
                      <div className="tenue chico">
                        {rutVisible(c.cliente.rut)}{c.cliente.limiteCredito ? ` · límite ${formatearPesos(c.cliente.limiteCredito)}` : ''}
                      </div>
                    </td>
                    {TRAMOS_COBRANZA.map((t) => (
                      <td key={t.clave} className={`numero solo-escritorio${t.clave !== 'al_dia' && c.tramos[t.clave] > 0 ? ' texto-peligro' : ''}`}>
                        {c.tramos[t.clave] ? formatearPesos(c.tramos[t.clave]) : <span className="tenue">—</span>}
                      </td>
                    ))}
                    <td className="numero"><strong>{formatearPesos(c.total)}</strong></td>
                    {aFavor > 0 && <td className="numero">{c.saldoAFavor > 0 ? formatearPesos(c.saldoAFavor) : <span className="tenue">—</span>}</td>}
                  </tr>
                ))}
              </tbody>
              {r && clientes.length > 1 && !filtro && (
                <tfoot>
                  <tr>
                    <th scope="row">Total</th>
                    {TRAMOS_COBRANZA.map((t) => <th role="cell" key={t.clave} className="numero solo-escritorio">{formatearPesos(r.totales[t.clave] ?? 0)}</th>)}
                    <th role="cell" className="numero">{formatearPesos(totalGeneral)}</th>
                    {aFavor > 0 && <th role="cell" className="numero">{formatearPesos(aFavor)}</th>}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
