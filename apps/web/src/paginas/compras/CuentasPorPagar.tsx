import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { fechaDia, rutVisible } from '../../formato';
import Modal from '../pos/Modal';
import { hoy, MEDIOS_PAGO, nombreCompra, TRAMOS, type Compra, type CuentasPorPagar as TCuentas, type Pago, type ProveedorCorto } from './tipos';

/** Lo que se debe a proveedores, por antigüedad, y el registro de los pagos. */
export default function CuentasPorPagar() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const [pagando, setPagando] = useState<ProveedorCorto | null>(null);
  const [error, setError] = useState('');
  const resumen = useQuery({ queryKey: ['cuentas-por-pagar'], queryFn: async () => (await api.get<TCuentas>('/cuentas-por-pagar')).data });
  const pagos = useQuery({ queryKey: ['pagos-proveedores'], queryFn: async () => (await api.get<Pago[]>('/pagos-proveedores', { params: { limite: 20 } })).data });

  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['cuentas-por-pagar'] });
    await qc.invalidateQueries({ queryKey: ['pagos-proveedores'] });
    await qc.invalidateQueries({ queryKey: ['compras'] });
  };
  const anular = async (p: Pago) => {
    const motivo = window.prompt(`¿Por qué se anula el pago N° ${p.numero} de ${formatearPesos(p.monto)}? La deuda vuelve a quedar pendiente.`);
    if (!motivo) return;
    setError('');
    try {
      await api.post(`/pagos-proveedores/${p.id}/anular`, { motivo });
      await refrescar();
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  const r = resumen.data;
  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>Cuentas por pagar</h1>
        <p className="tenue">Documentos aceptados con saldo. La retención de honorarios no se le paga al proveedor: va al SII en el F29.</p>
      </header>
      {(error || resumen.error) && <Aviso tipo="error">{error || mensajeError(resumen.error)}</Aviso>}

      {r && (
        <section className="tarjeta cifras">
          <div className="cifra"><span className="tenue chico">Total por pagar</span><strong>{formatearPesos(r.totales.saldo)}</strong></div>
          <div className="cifra"><span className="tenue chico">Vencido</span><strong className={r.totales.vencido ? 'texto-peligro' : undefined}>{formatearPesos(r.totales.vencido)}</strong></div>
          <div className="cifra"><span className="tenue chico">Vence en 7 días</span><strong>{formatearPesos(r.totales.venceEstaSemana)}</strong></div>
        </section>
      )}

      <section className="tarjeta sin-relleno">
        {r && r.proveedores.length === 0 ? (
          <p className="vacio tenue">No se debe nada a proveedores.</p>
        ) : (
          <div className="tabla-desplazable">
            <table className="tabla">
              <thead>
                <tr>
                  <th>Proveedor</th>
                  {TRAMOS.map((t) => <th key={t.clave} className="numero solo-escritorio">{t.texto}</th>)}
                  <th className="numero">Saldo</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {r?.proveedores.map((p) => (
                  <tr key={p.proveedor.id}>
                    <td>
                      <strong>{p.proveedor.razonSocial}</strong>
                      <div className="tenue chico">{rutVisible(p.proveedor.rut)}{p.proximoVencimiento ? ` · próximo vencimiento ${fechaDia(p.proximoVencimiento)}` : ''}</div>
                    </td>
                    {TRAMOS.map((t) => (
                      <td key={t.clave} className={`numero solo-escritorio${t.clave !== 'porVencer' && p.tramos[t.clave] > 0 ? ' texto-peligro' : ''}`}>
                        {p.tramos[t.clave] ? formatearPesos(p.tramos[t.clave]) : <span className="tenue">—</span>}
                      </td>
                    ))}
                    <td className="numero"><strong>{formatearPesos(p.saldo)}</strong></td>
                    <td className="numero">{puede('pagos.crear') && p.saldo > 0 && <button className="boton secundario chico" onClick={() => setPagando(p.proveedor)}>Pagar</button>}</td>
                  </tr>
                ))}
              </tbody>
              {r && r.proveedores.length > 1 && (
                <tfoot>
                  <tr>
                    <th>Total</th>
                    {TRAMOS.map((t) => <th key={t.clave} className="numero solo-escritorio">{formatearPesos(r.totales.tramos[t.clave])}</th>)}
                    <th className="numero">{formatearPesos(r.totales.saldo)}</th>
                    <th />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
      </section>

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado"><h2>Pagos recientes</h2></div>
        {pagos.data && pagos.data.length === 0 ? (
          <p className="vacio tenue">Todavía no hay pagos registrados.</p>
        ) : (
          <table className="tabla">
            <thead><tr><th>Pago</th><th>Proveedor</th><th className="numero">Monto</th><th /></tr></thead>
            <tbody>
              {pagos.data?.map((p) => (
                <tr key={p.id} className={p.estado === 'anulado' ? 'inactiva' : undefined}>
                  <td>
                    <strong>N° {p.numero}</strong> {p.estado === 'anulado' && <span className="insignia neutra">Anulado</span>}
                    <div className="tenue chico">{fechaDia(p.fecha)} · {MEDIOS_PAGO[p.medio] ?? p.medio}{p.referencia ? ` · ${p.referencia}` : ''}</div>
                  </td>
                  <td>{p.proveedor.razonSocial}</td>
                  <td className="numero">{formatearPesos(p.monto)}</td>
                  <td className="numero">{p.estado === 'vigente' && puede('pagos.crear') && <button className="boton fantasma chico" onClick={() => anular(p)}>Anular</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {pagando && <DialogoPago proveedor={pagando} alCerrar={() => setPagando(null)} alPagar={refrescar} />}
    </div>
  );
}

/** Pago a un proveedor: se eligen los documentos (por defecto, los más antiguos primero) y cuánto se abona a cada uno. */
function DialogoPago({ proveedor, alCerrar, alPagar }: { proveedor: ProveedorCorto; alCerrar(): void; alPagar(): Promise<void> }) {
  const pendientes = useQuery({
    queryKey: ['cuentas-por-pagar', proveedor.id],
    queryFn: async () => (await api.get<Compra[]>(`/cuentas-por-pagar/${proveedor.id}`)).data.filter((c) => (c.saldo ?? 0) > 0),
  });
  const [montos, setMontos] = useState<Record<string, string>>({});
  const [medio, setMedio] = useState('transferencia');
  const [fecha, setFecha] = useState(hoy());
  const [referencia, setReferencia] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const total = Object.values(montos).reduce((t, m) => t + (Number(m) || 0), 0);

  const marcar = (c: Compra, si: boolean) => {
    const otros = { ...montos };
    if (si) otros[c.id] = String(c.saldo);
    else delete otros[c.id];
    setMontos(otros);
  };
  const todo = () => setMontos(Object.fromEntries((pendientes.data ?? []).map((c) => [c.id, String(c.saldo)])));

  const pagar = async (e: FormEvent) => {
    e.preventDefault();
    const aplicaciones = Object.entries(montos).map(([compraId, m]) => ({ compraId, monto: Math.round(Number(m)) })).filter((a) => a.monto > 0);
    if (!aplicaciones.length) return setError('Elige al menos un documento');
    setError('');
    setEnviando(true);
    try {
      await api.post('/pagos-proveedores', { proveedorId: proveedor.id, fecha, medio, referencia: referencia.trim() || undefined, aplicaciones });
      await alPagar();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={`Pagar a ${proveedor.razonSocial}`} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={pagar}>
        <table className="tabla">
          <thead><tr><th /><th>Documento</th><th>Vence</th><th className="numero">Saldo</th><th className="numero">A pagar</th></tr></thead>
          <tbody>
            {pendientes.data?.map((c) => (
              <tr key={c.id}>
                <td><input type="checkbox" aria-label={`Pagar ${nombreCompra(c.tipo, c.folio)}`} checked={c.id in montos} onChange={(e) => marcar(c, e.target.checked)} /></td>
                <td><Link to={`/compras/${c.id}`} target="_blank">{nombreCompra(c.tipo, c.folio)}</Link></td>
                <td>{c.fechaVencimiento ? fechaDia(c.fechaVencimiento) : '—'}</td>
                <td className="numero">{formatearPesos(c.saldo ?? 0)}</td>
                <td className="numero">
                  {c.id in montos && (
                    <input type="number" className="corto" min={1} max={c.saldo} aria-label="Monto a pagar" value={montos[c.id]} onChange={(e) => setMontos({ ...montos, [c.id]: e.target.value })} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {pendientes.data && pendientes.data.length > 1 && <button type="button" className="boton fantasma chico" onClick={todo}>Pagar todo</button>}
        <div className="rejilla-2">
          <label className="campo">
            <span className="etiqueta">Medio de pago</span>
            <select value={medio} onChange={(e) => setMedio(e.target.value)}>
              {Object.entries(MEDIOS_PAGO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <Campo etiqueta="Fecha" type="date" valor={fecha} alCambiar={setFecha} required max={hoy()} />
          <Campo etiqueta={medio === 'cheque' ? 'N° de cheque' : 'Referencia (opcional)'} valor={referencia} alCambiar={setReferencia} maxLength={60} required={medio === 'cheque'} />
        </div>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando || !total}>Registrar pago de {formatearPesos(total)}</button>
        </div>
      </form>
    </Modal>
  );
}
