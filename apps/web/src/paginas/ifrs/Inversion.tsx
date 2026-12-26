import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { fechaDia, fechaHora } from '../../formato';
import { hoy, leerMonto, numeroAsiento } from '../contabilidad/tipos';
import { ConfirmarEnLinea } from '../impuestos/comun-renta';
import Modal from '../../componentes/Modal';
import { AdvertenciasIfrs, monto, NIVELES_VALOR_RAZONABLE, nombreTipoInversion } from './comun';
import type { Inversion as TipoInversion, InversionResumen } from './tipos';

/** Ficha de una inversión a valor razonable: sus valorizaciones, agregar una y anular la última. */
export default function Inversion() {
  const { id } = useParams();
  const { puede } = useAuth();
  const qc = useQueryClient();
  const editable = puede('contabilidad.ajustes');
  const [dialogo, setDialogo] = useState<'valorizar' | 'editar' | null>(null);
  const [error, setError] = useState('');
  const [exito, setExito] = useState('');
  const [anulando, setAnulando] = useState('');
  const consulta = useQuery({
    queryKey: ['ifrs', 'inversiones', id],
    queryFn: async () => (await api.get<TipoInversion>(`/inversiones/${id}`)).data,
  });
  const inv = consulta.data;

  if (consulta.error) {
    return (
      <div className="pagina">
        <p className="miga"><Link to="/contabilidad/inversiones">Inversiones a valor razonable</Link></p>
        <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>
      </div>
    );
  }
  if (!inv) return <div className="pagina tenue">Cargando…</div>;

  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['ifrs', 'inversiones'] });
    await qc.invalidateQueries({ queryKey: ['contabilidad'] });
  };
  const anular = async (valorizacionId: string) => {
    setError('');
    setExito('');
    setAnulando(valorizacionId);
    try {
      await api.post(`/inversiones/valorizaciones/${valorizacionId}/anular`);
      setExito('Valorización anulada: su asiento quedó reversado.');
      await refrescar();
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setAnulando('');
    }
  };
  const vigente = inv.estado === 'vigente';

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/contabilidad">Contabilidad</Link><Link to="/contabilidad/inversiones">Inversiones a valor razonable</Link></p>
          <h1>{inv.nombre} <span className={`insignia ${vigente ? 'exito' : 'neutra'}`}>{vigente ? 'Vigente' : 'Vendida'}</span></h1>
          <p className="tenue">{nombreTipoInversion(inv.tipo)} · nivel {inv.nivel} · cambios en {inv.cambiosEn === 'ori' ? 'otros resultados integrales' : 'resultado'}</p>
        </div>
        {editable && (
          <div className="acciones-linea">
            <button className="boton secundario" onClick={() => { setExito(''); setDialogo('editar'); }}>Editar</button>
            {vigente && <button className="boton primario" onClick={() => { setExito(''); setDialogo('valorizar'); }}>Agregar valorización</button>}
          </div>
        )}
      </header>

      {error && <Aviso tipo="error">{error}</Aviso>}
      {exito && <Aviso tipo="exito">{exito}</Aviso>}
      <AdvertenciasIfrs advertencias={inv.advertencias} />

      <section className="tarjeta datos-fijos">
        <div><span className="tenue chico">Cuenta</span><strong><span className="codigo-cuenta">{inv.cuenta.codigo}</span> {inv.cuenta.nombre}</strong></div>
        <div><span className="tenue chico">Costo</span><strong>{monto(inv.costo)}</strong></div>
        <div><span className="tenue chico">Valor libros IFRS</span><strong>{monto(inv.valorLibros)}</strong></div>
        <div><span className="tenue chico">Ajustes acumulados</span><strong>{monto(inv.valorLibros - inv.costo)}</strong></div>
        <div>
          <span className="tenue chico">Último valor razonable</span>
          <strong>{inv.ultimaValorizacion ? `${monto(inv.ultimaValorizacion.valorRazonable)} al ${fechaDia(inv.ultimaValorizacion.fecha)}` : 'Sin valorizar'}</strong>
        </div>
        <div><span className="tenue chico">Técnica de valoración</span><strong>{inv.tecnica || '—'}</strong></div>
      </section>

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado">
          <div>
            <h2>Valorizaciones</h2>
            <p className="tenue chico">
              Cada una registra en el libro IFRS la diferencia entre el valor razonable y el valor libros: contra {inv.cambiosEn === 'ori' ? '«Reserva de valor razonable» (patrimonio)' : 'ingresos o costos financieros'}.
              Solo se puede anular la última, con su período abierto.
            </p>
          </div>
        </div>
        {inv.valorizaciones.length === 0 ? (
          <p className="vacio tenue">Aún no hay valorizaciones.</p>
        ) : (
          <div className="tabla-desplazable sin-marco">
            <table className="tabla compacta">
              <thead>
                <tr><th scope="col">Fecha</th><th scope="col" className="numero">Valor libros antes</th><th scope="col" className="numero">Valor razonable</th><th scope="col" className="numero">Ajuste</th><th scope="col">Fuente</th><th scope="col">Asiento</th><th /></tr>
              </thead>
              <tbody>
                {inv.valorizaciones.map((v) => (
                  <tr key={v.id} className={v.anulada ? 'inactiva' : undefined}>
                    <td>
                      {fechaDia(v.fecha)}
                      {v.anulada && <> <span className="insignia neutra">Anulada</span></>}
                      <div className="tenue chico">{v.creadoPor ? `${v.creadoPor} · ` : ''}{fechaHora(v.creadoEn)}</div>
                    </td>
                    <td className="numero">{monto(v.valorLibrosAntes)}</td>
                    <td className="numero">{monto(v.valorRazonable)}</td>
                    <td className="numero">{monto(v.ajuste)}<div className="tenue chico">{v.ajuste > 0 ? 'ganancia' : v.ajuste < 0 ? 'pérdida' : 'sin cambio'}</div></td>
                    <td>{v.fuente || <span className="tenue">—</span>}</td>
                    <td>{v.asiento ? <Link to={`/contabilidad/asientos/${v.asiento.id}`}>{numeroAsiento(v.asiento)}</Link> : <span className="tenue">—</span>}</td>
                    <td>{editable && v.anulable && <ConfirmarEnLinea texto="Anular" pregunta="¿Anular y reversar su asiento?" ocupado={anulando === v.id} alConfirmar={() => void anular(v.id)} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {dialogo === 'valorizar' && (
        <DialogoValorizar
          inversion={inv}
          alCerrar={() => setDialogo(null)}
          alListo={async () => { setExito('Valorización registrada en el libro IFRS.'); await refrescar(); }}
        />
      )}
      {dialogo === 'editar' && (
        <DialogoEditar inversion={inv} alCerrar={() => setDialogo(null)} alListo={async () => { setExito('Cambios guardados.'); await refrescar(); }} />
      )}
    </div>
  );
}

function DialogoValorizar({ inversion, alCerrar, alListo }: { inversion: TipoInversion; alCerrar(): void; alListo(): Promise<void> }) {
  const [fecha, setFecha] = useState(hoy());
  const [valor, setValor] = useState('');
  const [fuente, setFuente] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const nValor = leerMonto(valor);
  const ajuste = Number.isFinite(nValor) && valor.trim() ? nValor - inversion.valorLibros : null;

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (!Number.isFinite(nValor) || nValor < 0) return setError('El valor razonable debe ser un monto en pesos (0 o más)');
    setError('');
    setEnviando(true);
    try {
      await api.post(`/inversiones/${inversion.id}/valorizaciones`, { fecha, valorRazonable: nValor, fuente: fuente.trim() || null });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Valorizar ${inversion.nombre}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <div className="rejilla-2">
          <Campo etiqueta="Fecha" type="date" valor={fecha} alCambiar={setFecha} required max={hoy()} />
          <Campo etiqueta="Valor razonable ($)" valor={valor} alCambiar={setValor} inputMode="numeric" required />
        </div>
        <Campo etiqueta="Fuente" valor={fuente} alCambiar={setFuente} maxLength={200} placeholder="Ej.: cartola de la corredora al 31-12" />
        {ajuste !== null && (
          <p className="chico">
            Valor libros hoy {monto(inversion.valorLibros)} → ajuste estimado <strong>{monto(ajuste)}</strong> ({ajuste >= 0 ? 'ganancia' : 'pérdida'}). El servidor usa el valor libros a la fecha elegida.
          </p>
        )}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Registrando…' : 'Registrar valorización'}</button>
        </div>
      </form>
    </Modal>
  );
}

function DialogoEditar({ inversion, alCerrar, alListo }: { inversion: TipoInversion; alCerrar(): void; alListo(): Promise<void> }) {
  const [nombre, setNombre] = useState(inversion.nombre);
  const [nivel, setNivel] = useState<1 | 2 | 3>(inversion.nivel);
  const [tecnica, setTecnica] = useState(inversion.tecnica ?? '');
  const [estado, setEstado] = useState<InversionResumen['estado']>(inversion.estado);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (nombre.trim().length < 2) return setError('Escribe el nombre de la inversión');
    setError('');
    setEnviando(true);
    try {
      await api.put(`/inversiones/${inversion.id}`, { nombre: nombre.trim(), nivel, tecnica: tecnica.trim() || null, estado });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Editar ${inversion.nombre}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <Campo etiqueta="Nombre" valor={nombre} alCambiar={setNombre} required minLength={2} maxLength={150} />
        <div className="rejilla-2">
          <div className="campo">
            <label htmlFor="editar-nivel">Nivel de la jerarquía</label>
            <select id="editar-nivel" value={nivel} onChange={(e) => setNivel(Number(e.target.value) as 1 | 2 | 3)}>
              {NIVELES_VALOR_RAZONABLE.map((n) => <option key={n.valor} value={n.valor}>{n.texto}</option>)}
            </select>
          </div>
          <div className="campo">
            <label htmlFor="editar-estado">Estado</label>
            <select id="editar-estado" value={estado} onChange={(e) => setEstado(e.target.value as InversionResumen['estado'])}>
              <option value="vigente">Vigente</option>
              <option value="vendida">Vendida</option>
            </select>
          </div>
        </div>
        <Campo etiqueta="Técnica de valoración" valor={tecnica} alCambiar={setTecnica} maxLength={300} />
        {estado === 'vendida' && inversion.estado === 'vigente' && (
          <p className="tenue chico">Marcarla como vendida no registra la venta: el asiento de la venta se hace aparte.</p>
        )}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </form>
    </Modal>
  );
}
