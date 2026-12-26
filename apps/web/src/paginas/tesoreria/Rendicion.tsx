import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { calcularIva, formatearPesos } from '@erpia/dominio';
import { useTasaIva } from '../../impuestos';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo, CampoRut } from '../../componentes/Campos';
import { type Confirmacion, useConfirmar } from '../../componentes/Confirmar';
import { fechaDia, fechaHora, rutVisible } from '../../formato';
import { hoy, type CategoriaGasto } from '../compras/tipos';
import { useCentrosCosto } from '../contabilidad/comun';
import Modal from '../../componentes/Modal';
import { aEntero, SelectorCuentaTesoreria } from './comun';
import { DOCUMENTOS_GASTO, ESTADOS_RENDICION, TIPOS_RENDICION, type RendicionDetalle } from './tipos';

/** Detalle de una rendición: sus gastos, rendirla (contabiliza) y cerrarla (repone la caja o salda la diferencia). */
export default function Rendicion() {
  const { id } = useParams();
  const { puede } = useAuth();
  const gestionar = puede('tesoreria.gestionar');
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const consulta = useQuery({ queryKey: ['tesoreria', 'rendicion', id], queryFn: async () => (await api.get<RendicionDetalle>(`/tesoreria/rendiciones/${id}`)).data });
  const [agregando, setAgregando] = useState(false);
  const [cerrando, setCerrando] = useState(false);
  const [error, setError] = useState('');
  const r = consulta.data;

  if (consulta.error) return <div className="pagina"><Aviso tipo="error">{mensajeError(consulta.error)}</Aviso></div>;
  if (!r) return <div className="pagina tenue">Cargando…</div>;
  const e = ESTADOS_RENDICION[r.estado] ?? { texto: r.estado, tono: 'neutra' as const };
  const esFondo = r.tipo === 'fondo_por_rendir';
  const diferencia = r.montoEntregado - r.totalGastos;

  const refrescar = () => qc.invalidateQueries({ queryKey: ['tesoreria'] });
  const accion = async (hacer: () => Promise<unknown>, aviso?: Confirmacion) => {
    if (aviso && !(await confirmar(aviso))) return;
    setError('');
    try {
      await hacer();
      await refrescar();
    } catch (err) {
      setError(mensajeError(err));
    }
  };
  const quitar = (gastoId: string) => accion(() => api.delete(`/tesoreria/rendiciones/${r.id}/gastos/${gastoId}`), { titulo: '¿Quitar este gasto de la rendición?', accion: 'Quitar gasto', peligro: true });
  const rendir = () => accion(() => api.post(`/tesoreria/rendiciones/${r.id}/rendir`), { titulo: '¿Rendir los gastos?', detalle: `Se registrará su asiento por ${formatearPesos(r.totalGastos)} y ya no se podrán modificar.`, accion: 'Rendir' });
  const cerrarCaja = () => accion(() => api.post(`/tesoreria/rendiciones/${r.id}/cerrar`, {}), { titulo: '¿Reponer la caja chica?', detalle: `Se pasarán ${formatearPesos(r.totalGastos)} desde el banco.`, accion: 'Reponer caja chica' });

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/tesoreria">Tesorería</Link><Link to="/tesoreria/rendiciones">Rendiciones</Link></p>
          <h1>Rendición N° {r.numero} <span className={`insignia ${e.tono}`}>{e.texto}</span></h1>
          <p className="tenue">
            {TIPOS_RENDICION[r.tipo]} · {esFondo ? r.responsableNombre : r.cuentaTesoreria?.nombre} · creada el {fechaHora(r.creadaEn)}
            {r.cerradaEn ? ` · cerrada el ${fechaHora(r.cerradaEn)}` : ''}
          </p>
        </div>
        {gestionar && (
          <div className="acciones-linea">
            {r.estado === 'abierta' && !agregando && <button className="boton secundario" onClick={() => setAgregando(true)}>Agregar gasto</button>}
            {r.estado === 'abierta' && r.gastos.length > 0 && <button className="boton primario" onClick={rendir}>Rendir</button>}
            {r.estado === 'rendida' && (esFondo
              ? <button className="boton primario" onClick={() => setCerrando(true)}>Cerrar rendición</button>
              : <button className="boton primario" onClick={cerrarCaja}>Reponer caja chica</button>)}
          </div>
        )}
      </header>
      {error && <Aviso tipo="error">{error}</Aviso>}

      <section className="tarjeta cifras">
        {esFondo && <div><span className="tenue chico">Entregado</span><strong>{formatearPesos(r.montoEntregado)}</strong></div>}
        <div><span className="tenue chico">Gastos</span><strong>{formatearPesos(r.totalGastos)}</strong></div>
        {esFondo && (
          <div>
            <span className="tenue chico">{diferencia >= 0 ? 'Debe devolver' : 'Hay que reembolsarle'}</span>
            <strong className={diferencia < 0 ? 'texto-peligro' : undefined}>{formatearPesos(Math.abs(diferencia))}</strong>
          </div>
        )}
      </section>

      {agregando && <FormGasto rendicionId={r.id} alCerrar={() => setAgregando(false)} alGuardar={async () => { await refrescar(); }} />}

      <section className="tarjeta sin-relleno">
        {r.gastos.length === 0 ? (
          <p className="vacio tenue">Todavía no hay gastos. Agrega cada boleta o factura.</p>
        ) : (
          <table className="tabla">
            <thead><tr><th scope="col">Fecha</th><th scope="col">Gasto</th><th scope="col">Documento</th><th scope="col" className="numero solo-escritorio">Neto</th><th scope="col" className="numero solo-escritorio">IVA</th><th scope="col" className="numero">Total</th><th /></tr></thead>
            <tbody>
              {r.gastos.map((g) => (
                <tr key={g.id}>
                  <td className="sin-salto">{fechaDia(g.fecha)}</td>
                  <td>
                    {g.descripcion}
                    <div className="tenue chico">{g.categoria?.nombre ?? 'Sin categoría'}{g.centroCosto ? ` · ${g.centroCosto.nombre}` : ''}</div>
                  </td>
                  <td>
                    {DOCUMENTOS_GASTO[g.tipoDocumento] ?? g.tipoDocumento}{g.folio ? ` N° ${g.folio}` : ''}
                    {g.rutEmisor && <div className="tenue chico">{rutVisible(g.rutEmisor)}</div>}
                  </td>
                  <td className="numero solo-escritorio">{formatearPesos(g.neto)}</td>
                  <td className="numero solo-escritorio">{g.iva ? formatearPesos(g.iva) : '—'}</td>
                  <td className="numero">{formatearPesos(g.total)}</td>
                  <td className="numero">{gestionar && r.estado === 'abierta' && <button className="boton fantasma chico" onClick={() => quitar(g.id)}>Quitar</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <p className="tenue chico">El IVA solo se recupera como crédito fiscal cuando el gasto tiene factura a nombre de la empresa.</p>

      {r.asientos && r.asientos.length > 0 && (
        <section className="tarjeta">
          <h2>Asientos</h2>
          <ul className="lista-simple">
            {r.asientos.map((a) => <li key={a.id}><Link to={`/contabilidad/asientos/${a.id}`}>{a.texto}</Link></li>)}
          </ul>
        </section>
      )}

      {cerrando && (
        <CerrarFondo diferencia={diferencia} alCerrar={() => setCerrando(false)}
          alConfirmar={async (cuentaTesoreriaId) => {
            await api.post(`/tesoreria/rendiciones/${r.id}/cerrar`, { cuentaTesoreriaId: cuentaTesoreriaId || undefined });
            setCerrando(false);
            await refrescar();
          }} />
      )}
    </div>
  );
}

function FormGasto({ rendicionId, alCerrar, alGuardar }: { rendicionId: string; alCerrar(): void; alGuardar(): Promise<void> }) {
  const categorias = useQuery({ queryKey: ['categorias-gasto'], queryFn: async () => (await api.get<CategoriaGasto[]>('/categorias-gasto')).data });
  const centros = useCentrosCosto();
  const [fecha, setFecha] = useState(hoy());
  const tasaIva = useTasaIva(fecha || undefined);
  const [descripcion, setDescripcion] = useState('');
  const [categoriaId, setCategoriaId] = useState('');
  const [tipoDocumento, setTipoDocumento] = useState<'boleta' | 'factura' | 'sin_documento'>('boleta');
  const [folio, setFolio] = useState('');
  const [rut, setRut] = useState('');
  const [monto, setMonto] = useState('');
  const [centroId, setCentroId] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  // Con factura se ingresa el neto y se calcula el IVA; con boleta o sin documento, el total pagado.
  const valor = aEntero(monto);
  const neto = valor;
  const iva = tipoDocumento === 'factura' ? calcularIva(neto, tasaIva) : 0;
  const total = neto + iva;

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    if (valor <= 0) return setError('Indica el monto del gasto');
    setError('');
    setEnviando(true);
    try {
      await api.post(`/tesoreria/rendiciones/${rendicionId}/gastos`, {
        fecha,
        descripcion: descripcion.trim(),
        categoriaGastoId: categoriaId,
        tipoDocumento,
        folio: tipoDocumento !== 'sin_documento' && folio.trim() ? folio.trim() : undefined,
        rutEmisor: tipoDocumento !== 'sin_documento' && rut ? rut : undefined,
        neto,
        iva,
        total,
        centroCostoId: centroId || undefined,
      });
      await alGuardar();
      setDescripcion('');
      setFolio('');
      setRut('');
      setMonto('');
      setEnviando(false);
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <section className="tarjeta">
      <h2>Agregar gasto</h2>
      <form className="formulario" onSubmit={guardar}>
        <div className="rejilla-2">
          <Campo etiqueta="Fecha" type="date" valor={fecha} alCambiar={setFecha} required max={hoy()} />
          <Campo etiqueta="Descripción" valor={descripcion} alCambiar={setDescripcion} required maxLength={200} placeholder="Artículos de aseo" />
          <label className="campo">
            <span className="etiqueta">Categoría del gasto</span>
            <select value={categoriaId} onChange={(e) => setCategoriaId(e.target.value)} required>
              <option value="" disabled>Elige una categoría…</option>
              {categorias.data?.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
            </select>
          </label>
          {(centros.data?.length ?? 0) > 0 && (
            <label className="campo">
              <span className="etiqueta">Centro de costo (opcional)</span>
              <select value={centroId} onChange={(e) => setCentroId(e.target.value)}>
                <option value="">Sin centro de costo</option>
                {centros.data?.filter((c) => c.activo).map((c) => <option key={c.id} value={c.id}>{c.codigo} · {c.nombre}</option>)}
              </select>
            </label>
          )}
          <label className="campo">
            <span className="etiqueta">Documento</span>
            <select value={tipoDocumento} onChange={(e) => setTipoDocumento(e.target.value as typeof tipoDocumento)}>
              {Object.entries(DOCUMENTOS_GASTO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <Campo etiqueta={tipoDocumento === 'factura' ? 'Monto neto (sin IVA)' : 'Monto pagado'} inputMode="numeric" valor={monto} alCambiar={setMonto} required
            ayuda={tipoDocumento === 'factura' && valor > 0 ? `IVA ${formatearPesos(iva)} · total ${formatearPesos(total)}` : undefined} />
          {tipoDocumento !== 'sin_documento' && <Campo etiqueta="Folio (opcional)" valor={folio} alCambiar={setFolio} maxLength={20} inputMode="numeric" />}
          {tipoDocumento !== 'sin_documento' && <CampoRut etiqueta={tipoDocumento === 'factura' ? 'RUT del emisor' : 'RUT del emisor (opcional)'} valor={rut} alCambiar={setRut} required={tipoDocumento === 'factura'} />}
        </div>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Listo</button>
          <button className="boton primario" disabled={enviando}>Agregar gasto de {formatearPesos(total)}</button>
        </div>
      </form>
    </section>
  );
}

function CerrarFondo({ diferencia, alCerrar, alConfirmar }: { diferencia: number; alCerrar(): void; alConfirmar(cuentaId: string): Promise<void> }) {
  const [cuentaId, setCuentaId] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      await alConfirmar(cuentaId);
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo="Cerrar rendición" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p>
          {diferencia > 0
            ? `La persona devuelve ${formatearPesos(diferencia)} que no gastó. ¿Dónde se depositó o guardó?`
            : diferencia < 0
              ? `La persona gastó ${formatearPesos(-diferencia)} más de lo entregado. ¿Desde dónde se le reembolsa?`
              : 'Los gastos cuadran exactamente con lo entregado.'}
        </p>
        {diferencia !== 0 && <SelectorCuentaTesoreria etiqueta={diferencia > 0 ? 'Entra a' : 'Sale desde'} valor={cuentaId} alCambiar={setCuentaId} tipos={['banco', 'caja_chica']} />}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>Cerrar rendición</button>
        </div>
      </form>
    </Modal>
  );
}
