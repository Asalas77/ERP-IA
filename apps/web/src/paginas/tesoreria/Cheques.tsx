import { FormEvent, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { fechaDia, rutVisible } from '../../formato';
import { hoy } from '../compras/tipos';
import Modal from '../../componentes/Modal';
import { SelectorCuentaTesoreria } from './comun';
import { ESTADOS_CHEQUE, nombreBanco, type Cheque } from './tipos';

type Accion = { tipo: 'depositar' | 'protestar'; cheque: Cheque } | null;

/** Cheques recibidos de clientes (en cartera, depositados, protestados) y girados a proveedores. */
export default function Cheques() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const [tipo, setTipo] = useState<'recibido' | 'girado'>('recibido');
  const [estado, setEstado] = useState('');
  const [accion, setAccion] = useState<Accion>(null);
  const lista = useQuery({
    queryKey: ['tesoreria', 'cheques', tipo, estado],
    queryFn: async () => (await api.get<{ datos: Cheque[] }>('/tesoreria/cheques', { params: { tipo, estado: estado || undefined } })).data.datos,
    placeholderData: keepPreviousData,
  });
  const gestionar = puede('tesoreria.gestionar');
  const enCartera = (lista.data ?? []).filter((c) => c.estado === 'en_cartera').reduce((t, c) => t + c.monto, 0);

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/tesoreria">Tesorería</Link></p>
        <h1>Cheques</h1>
        <p className="tenue">Los cheques recibidos quedan en cartera hasta que se depositan. Los girados se marcan como cobrados al conciliar el cargo en el banco.</p>
      </header>

      <div className="segmentos pestanas" role="tablist" aria-label="Tipo de cheque">
        <button role="tab" aria-selected={tipo === 'recibido'} className={tipo === 'recibido' ? 'activo' : ''} onClick={() => setTipo('recibido')}>Recibidos de clientes</button>
        <button role="tab" aria-selected={tipo === 'girado'} className={tipo === 'girado' ? 'activo' : ''} onClick={() => setTipo('girado')}>Girados a proveedores</button>
      </div>

      <section className="tarjeta filtros">
        <select aria-label="Estado" value={estado} onChange={(e) => setEstado(e.target.value)}>
          <option value="">Todos los estados</option>
          {Object.entries(ESTADOS_CHEQUE).map(([k, v]) => <option key={k} value={k}>{v.texto}</option>)}
        </select>
        {tipo === 'recibido' && enCartera > 0 && <span className="tenue">En cartera: <strong>{formatearPesos(enCartera)}</strong></span>}
      </section>
      {lista.error && <Aviso tipo="error">{mensajeError(lista.error)}</Aviso>}

      <section className="tarjeta sin-relleno">
        {lista.data && lista.data.length === 0 ? (
          <p className="vacio tenue">No hay cheques {tipo === 'recibido' ? 'recibidos' : 'girados'}{estado ? ' en ese estado' : ''}.</p>
        ) : (
          <table className="tabla">
            <thead>
              <tr><th scope="col">Cheque</th><th scope="col">{tipo === 'recibido' ? 'Librador' : 'Proveedor'}</th><th scope="col">Fecha de cobro</th><th scope="col" className="numero">Monto</th><th scope="col">Estado</th><th /></tr>
            </thead>
            <tbody>
              {lista.data?.map((c) => {
                const e = ESTADOS_CHEQUE[c.estado] ?? { texto: c.estado, tono: 'neutra' as const };
                const alDia = !c.fechaCobro || c.fechaCobro <= hoy();
                return (
                  <tr key={c.id}>
                    <td><strong>N° {c.numero ?? '—'}</strong><div className="tenue chico">{nombreBanco(c.banco) || '—'}</div></td>
                    <td>
                      {c.contraparte?.nombre ?? c.libradorNombre ?? '—'}
                      {c.libradorRut && <div className="tenue chico">{rutVisible(c.libradorRut)}</div>}
                    </td>
                    <td>
                      {c.fechaCobro ? fechaDia(c.fechaCobro) : '—'}
                      {c.estado === 'en_cartera' && !alDia && <div className="tenue chico">A fecha: aún no se puede depositar</div>}
                    </td>
                    <td className="numero">{formatearPesos(c.monto)}</td>
                    <td><span className={`insignia ${e.tono}`}>{e.texto}</span></td>
                    <td className="numero">
                      {gestionar && c.tipo === 'recibido' && (
                        <div className="acciones-fila">
                          {c.estado === 'en_cartera' && <button className="boton secundario chico" onClick={() => setAccion({ tipo: 'depositar', cheque: c })}>Depositar</button>}
                          {(c.estado === 'depositado' || c.estado === 'en_cartera') && <button className="boton fantasma chico" onClick={() => setAccion({ tipo: 'protestar', cheque: c })}>Protestar</button>}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      {accion && <DialogoCheque accion={accion} alCerrar={() => setAccion(null)} alListo={async () => { setAccion(null); await qc.invalidateQueries({ queryKey: ['tesoreria'] }); await qc.invalidateQueries({ queryKey: ['cobranza'] }); }} />}
    </div>
  );
}

function DialogoCheque({ accion, alCerrar, alListo }: { accion: NonNullable<Accion>; alCerrar(): void; alListo(): Promise<void> }) {
  const { tipo, cheque } = accion;
  const [fecha, setFecha] = useState(hoy());
  const [cuentaId, setCuentaId] = useState('');
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      if (tipo === 'depositar') await api.post(`/tesoreria/cheques/${cheque.id}/depositar`, { cuentaTesoreriaId: cuentaId, fecha });
      else await api.post(`/tesoreria/cheques/${cheque.id}/protestar`, { fecha, motivo: motivo.trim() });
      await alListo();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={`${tipo === 'depositar' ? 'Depositar' : 'Protestar'} cheque N° ${cheque.numero ?? ''}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">{cheque.libradorNombre ?? cheque.contraparte?.nombre ?? ''} · {formatearPesos(cheque.monto)}</p>
        {tipo === 'depositar' ? (
          <>
            <SelectorCuentaTesoreria etiqueta="Cuenta donde se deposita" valor={cuentaId} alCambiar={setCuentaId} />
            <Campo etiqueta="Fecha del depósito" type="date" valor={fecha} alCambiar={setFecha} required max={hoy()} />
          </>
        ) : (
          <>
            <p className="tenue chico">El banco devolvió el cheque. La deuda vuelve al cliente y aparece en sus cuentas por cobrar hasta que la regularice.</p>
            <Campo etiqueta="Fecha del protesto" type="date" valor={fecha} alCambiar={setFecha} required max={hoy()} />
            <Campo etiqueta="Motivo" valor={motivo} alCambiar={setMotivo} required maxLength={200} placeholder="Falta de fondos" />
          </>
        )}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className={`boton ${tipo === 'protestar' ? 'peligro' : 'primario'}`} disabled={enviando}>{tipo === 'depositar' ? 'Registrar depósito' : 'Registrar protesto'}</button>
        </div>
      </form>
    </Modal>
  );
}
