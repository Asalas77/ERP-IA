import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { fecha as fechaTexto } from '../../formato';
import Modal from '../../componentes/Modal';
import { aEntero, SelectorCuentaTesoreria, useCuentasTesoreria } from './comun';
import { ESTADOS_RENDICION, TIPOS_RENDICION, type Rendicion, type TipoRendicion } from './tipos';

/** Cajas chicas y fondos por rendir: el dinero entregado y los gastos que lo justifican. */
export default function Rendiciones() {
  const { puede } = useAuth();
  const navegar = useNavigate();
  const qc = useQueryClient();
  const [creando, setCreando] = useState(false);
  const cuentas = useCuentasTesoreria();
  const cajas = (cuentas.data ?? []).filter((c) => c.tipo === 'caja_chica' && c.activa);
  const lista = useQuery({ queryKey: ['tesoreria', 'rendiciones'], queryFn: async () => (await api.get<{ datos: Rendicion[] }>('/tesoreria/rendiciones')).data.datos });

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/tesoreria">Tesorería</Link></p>
          <h1>Caja chica y rendiciones</h1>
          <p className="tenue">Registra los gastos pagados con la caja chica o con dinero entregado a una persona. Al rendir se contabilizan; al cerrar se repone la caja o se devuelve la diferencia.</p>
        </div>
        {puede('tesoreria.gestionar') && <button className="boton primario" onClick={() => setCreando(true)}><IconoMas tam={16} /> Nueva rendición</button>}
      </header>

      {cajas.length > 0 && (
        <section className="tarjeta cifras">
          {cajas.map((c) => (
            <div key={c.id}>
              <span className="tenue chico">{c.nombre} · disponible</span>
              <strong className={(c.disponible ?? 0) < (c.montoFondo ?? 0) * 0.2 ? 'texto-peligro' : undefined}>{formatearPesos(c.disponible ?? 0)}</strong>
              <span className="tenue chico">de un fondo de {formatearPesos(c.montoFondo ?? 0)}</span>
            </div>
          ))}
        </section>
      )}
      {lista.error && <Aviso tipo="error">{mensajeError(lista.error)}</Aviso>}

      <section className="tarjeta sin-relleno">
        {lista.data && lista.data.length === 0 ? (
          <p className="vacio tenue">Todavía no hay rendiciones.</p>
        ) : (
          <table className="tabla">
            <thead><tr><th scope="col">Rendición</th><th scope="col">Responsable o caja</th><th scope="col" className="numero">Entregado</th><th scope="col" className="numero">Gastos</th><th scope="col">Estado</th></tr></thead>
            <tbody>
              {lista.data?.map((r) => {
                const e = ESTADOS_RENDICION[r.estado] ?? { texto: r.estado, tono: 'neutra' as const };
                return (
                  <tr key={r.id} className="fila-enlace" onClick={() => navegar(`/tesoreria/rendiciones/${r.id}`)}>
                    <td>
                      <Link to={`/tesoreria/rendiciones/${r.id}`} onClick={(ev) => ev.stopPropagation()}><strong>N° {r.numero}</strong></Link>
                      <div className="tenue chico">{TIPOS_RENDICION[r.tipo]} · {fechaTexto(r.creadaEn)}</div>
                    </td>
                    <td>{r.tipo === 'fondo_por_rendir' ? r.responsableNombre : r.cuentaTesoreria?.nombre}</td>
                    <td className="numero">{r.tipo === 'fondo_por_rendir' ? formatearPesos(r.montoEntregado) : <span className="tenue">—</span>}</td>
                    <td className="numero">{formatearPesos(r.totalGastos)}</td>
                    <td><span className={`insignia ${e.tono}`}>{e.texto}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      {creando && (
        <NuevaRendicion
          hayCajas={cajas.length > 0}
          alCerrar={() => setCreando(false)}
          alCrear={async (id) => {
            await qc.invalidateQueries({ queryKey: ['tesoreria'] });
            navegar(`/tesoreria/rendiciones/${id}`);
          }}
        />
      )}
    </div>
  );
}

function NuevaRendicion({ hayCajas, alCerrar, alCrear }: { hayCajas: boolean; alCerrar(): void; alCrear(id: string): Promise<void> }) {
  const [tipo, setTipo] = useState<TipoRendicion>(hayCajas ? 'caja_chica' : 'fondo_por_rendir');
  const [responsable, setResponsable] = useState('');
  const [cuentaId, setCuentaId] = useState('');
  const [monto, setMonto] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const crear = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    const cuerpo =
      tipo === 'caja_chica'
        ? { tipo, cuentaTesoreriaId: cuentaId }
        : { tipo, responsableNombre: responsable.trim(), cuentaTesoreriaId: cuentaId, monto: aEntero(monto) };
    if (tipo === 'fondo_por_rendir' && aEntero(monto) <= 0) return setError('Indica cuánto se entrega');
    setEnviando(true);
    try {
      const { data } = await api.post<{ id: string }>('/tesoreria/rendiciones', cuerpo);
      await alCrear(data.id);
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo="Nueva rendición" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={crear}>
        <div className="segmentos" role="radiogroup" aria-label="Tipo de rendición">
          <button type="button" role="radio" aria-checked={tipo === 'caja_chica'} className={tipo === 'caja_chica' ? 'activo' : ''} onClick={() => { setTipo('caja_chica'); setCuentaId(''); }} disabled={!hayCajas}>Gastos de caja chica</button>
          <button type="button" role="radio" aria-checked={tipo === 'fondo_por_rendir'} className={tipo === 'fondo_por_rendir' ? 'activo' : ''} onClick={() => { setTipo('fondo_por_rendir'); setCuentaId(''); }}>Fondo por rendir</button>
        </div>
        {tipo === 'caja_chica' ? (
          <>
            <p className="tenue chico">Junta las boletas y facturas pagadas con la caja chica. Al cerrar la rendición, se repone el fondo desde el banco.</p>
            <SelectorCuentaTesoreria etiqueta="Caja chica" valor={cuentaId} alCambiar={setCuentaId} tipos={['caja_chica']} />
          </>
        ) : (
          <>
            <p className="tenue chico">Dinero que se entrega a una persona para gastos (viajes, compras urgentes). Después rinde con sus boletas y devuelve lo que sobre.</p>
            <Campo etiqueta="¿A quién se entrega?" valor={responsable} alCambiar={setResponsable} required maxLength={100} />
            <div className="rejilla-2">
              <Campo etiqueta="Monto entregado" inputMode="numeric" valor={monto} alCambiar={setMonto} required />
              <SelectorCuentaTesoreria etiqueta="Sale desde" valor={cuentaId} alCambiar={setCuentaId} tipos={['banco', 'caja_chica']} />
            </div>
          </>
        )}
        {!hayCajas && tipo === 'fondo_por_rendir' && <p className="tenue chico">Para rendir gastos de caja chica, primero crea una cuenta de tipo caja chica en Tesorería.</p>}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>Crear rendición</button>
        </div>
      </form>
    </Modal>
  );
}
