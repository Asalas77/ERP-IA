import { FormEvent, useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { fechaDia, fechaHora, plural } from '../../formato';
import Modal from '../../componentes/Modal';
import { TablaDeNota } from './NotaEeff';
import { hoy, type NotaEeff, type RespuestaNotas } from './tipos';

const fechaValida = (f: string | null) => !!f && /^\d{4}-\d{2}-\d{2}$/.test(f);

/**
 * Notas a los estados financieros: se generan desde los datos (entidad, bases, políticas, efectivo, deudores, PPE…)
 * con un texto inicial que el contador edita. Al emitirlas quedan congeladas; para corregirlas hay que reabrirlas.
 */
export default function Notas() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const editable = puede('contabilidad.ajustes');
  const [parametros, setParametros] = useSearchParams();
  const hastaParam = parametros.get('hasta');
  const hasta = fechaValida(hastaParam) ? hastaParam! : hoy();
  const [borradores, setBorradores] = useState<Record<string, string>>({});
  const [dialogo, setDialogo] = useState<'emitir' | 'reabrir' | null>(null);
  const [exito, setExito] = useState('');

  const clave = ['contabilidad', 'notas', hasta];
  const consulta = useQuery({
    queryKey: clave,
    queryFn: async () => (await api.get<RespuestaNotas>('/contabilidad/notas', { params: { hasta } })).data,
  });
  const d = consulta.data;
  const emitidas = d?.estado === 'emitida';
  const notas = [...(d?.notas ?? [])].sort((a, b) => a.orden - b.orden);
  const sinGuardar = notas.filter((n) => borradores[n.clave] !== undefined && borradores[n.clave] !== n.texto);

  const cambiarHasta = (f: string) => {
    if (!fechaValida(f)) return;
    setBorradores({});
    setExito('');
    setParametros({ hasta: f }, { replace: true });
  };
  const actualizar = (r: RespuestaNotas) => qc.setQueryData(['contabilidad', 'notas', r.hasta ?? hasta], r);

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/contabilidad">Contabilidad</Link><Link to={`/contabilidad/estados?hasta=${hasta}`}>Estados financieros</Link></p>
          <h1>Notas a los estados financieros</h1>
          <p className="tenue">
            Se generan desde la contabilidad con un texto sugerido. Revísalas y edítalas con tu contador; al emitirlas quedan fijas junto con los estados al {fechaDia(hasta)}.
          </p>
        </div>
        <div className="acciones-linea">
          <Link className="boton secundario" to={`/contabilidad/estados?hasta=${hasta}&notas=1`}>Imprimir estados y notas</Link>
          {editable && d && !emitidas && (
            <button className="boton primario" onClick={() => { setExito(''); setDialogo('emitir'); }}>Emitir notas</button>
          )}
          {editable && emitidas && (
            <button className="boton secundario" onClick={() => { setExito(''); setDialogo('reabrir'); }}>Reabrir</button>
          )}
        </div>
      </header>

      <section className="tarjeta filtros">
        <label className="filtro-fecha">
          <span>Estados al</span>
          <input type="date" value={hasta} max={hoy()} onChange={(e) => cambiarHasta(e.target.value)} required />
        </label>
        {d && (
          <span className="tenue chico">
            {d.estado === 'emitida' ? (
              <><span className="insignia exito">Emitidas</span>{d.emitidaEn ? ` el ${fechaHora(d.emitidaEn)}` : ''}{d.emitidaPor ? ` por ${d.emitidaPor}` : ''}</>
            ) : d.estado === 'borrador' ? (
              <span className="insignia practica">Borrador</span>
            ) : (
              <span className="insignia neutra">Generadas, sin guardar</span>
            )}
          </span>
        )}
      </section>

      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {exito && <Aviso tipo="exito">{exito}</Aviso>}
      {!d && !consulta.error && <p className="tenue">Generando las notas…</p>}
      {d && notas.length === 0 && <p className="vacio tenue">No hay notas para esta fecha.</p>}
      {d?.advertencias?.map((a, i) => <Aviso key={i} tipo="practica">{a}</Aviso>)}
      {emitidas && <Aviso tipo="info">Las notas están emitidas: no se pueden editar. Para corregirlas, reábrelas indicando el motivo.</Aviso>}

      {notas.map((n) => (
        <TarjetaNota
          key={n.clave}
          nota={n}
          hasta={hasta}
          editable={editable && !emitidas}
          borrador={borradores[n.clave]}
          alEscribir={(t) => setBorradores((b) => ({ ...b, [n.clave]: t }))}
          alGuardar={(r) => {
            actualizar(r);
            setBorradores((b) => {
              const resto = { ...b };
              delete resto[n.clave];
              return resto;
            });
          }}
        />
      ))}

      {dialogo === 'emitir' && d && (
        <DialogoEmitir
          hasta={hasta}
          sinGuardar={sinGuardar}
          alCerrar={() => setDialogo(null)}
          alListo={(r) => {
            actualizar(r);
            setBorradores({});
            setExito(`Notas emitidas al ${fechaDia(hasta)}.`);
          }}
        />
      )}
      {dialogo === 'reabrir' && (
        <DialogoReabrir
          hasta={hasta}
          alCerrar={() => setDialogo(null)}
          alListo={(r) => {
            actualizar(r);
            setExito('Notas reabiertas: vuelven a ser borrador.');
          }}
        />
      )}
    </div>
  );
}

function TarjetaNota({
  nota: n,
  hasta,
  editable,
  borrador,
  alEscribir,
  alGuardar,
}: {
  nota: NotaEeff;
  hasta: string;
  editable: boolean;
  borrador: string | undefined;
  alEscribir(t: string): void;
  alGuardar(r: RespuestaNotas): void;
}) {
  const id = useId();
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const texto = borrador ?? n.texto;
  const cambiado = texto !== n.texto;

  const guardar = async (t: string) => {
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.put<RespuestaNotas>(`/contabilidad/notas/${n.clave}`, { hasta, texto: t });
      alGuardar(data);
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setEnviando(false);
    }
  };

  return (
    <section className="tarjeta nota-eeff">
      <div className="tarjeta-encabezado">
        <h2>{n.orden}. {n.titulo}</h2>
        <div className="acciones-linea">
          {n.editada && <span className="insignia neutra">Texto editado</span>}
          {editable && cambiado && <span className="insignia practica">Sin guardar</span>}
        </div>
      </div>
      {n.datos?.tablas?.map((t, i) => <TablaDeNota key={i} tabla={t} />)}
      {editable ? (
        <form className="formulario" onSubmit={(e) => { e.preventDefault(); void guardar(texto); }}>
          <div className="campo">
            <label htmlFor={id}>Texto de la nota</label>
            <textarea id={id} value={texto} onChange={(e) => alEscribir(e.target.value)} rows={Math.min(14, Math.max(4, texto.split('\n').length + 1))} maxLength={20000} />
          </div>
          {error && <Aviso tipo="error">{error}</Aviso>}
          <div className="acciones">
            {n.textoSugerido && texto !== n.textoSugerido && (
              <button type="button" className="boton fantasma" onClick={() => alEscribir(n.textoSugerido)} disabled={enviando}>Volver al texto sugerido</button>
            )}
            <button className="boton primario" disabled={enviando || (!cambiado && n.guardada)}>{enviando ? 'Guardando…' : 'Guardar texto'}</button>
          </div>
        </form>
      ) : (
        n.texto && <p className="nota-texto">{n.texto}</p>
      )}
    </section>
  );
}

function DialogoEmitir({ hasta, sinGuardar, alCerrar, alListo }: { hasta: string; sinGuardar: NotaEeff[]; alCerrar(): void; alListo(r: RespuestaNotas): void }) {
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<RespuestaNotas>('/contabilidad/notas/emitir', { hasta });
      alListo(data);
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Emitir las notas al ${fechaDia(hasta)}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p>Las tablas y los textos quedan fijos: aunque cambie la contabilidad, las notas emitidas no cambian. Para corregirlas habrá que reabrirlas, y queda en la auditoría.</p>
        {sinGuardar.length > 0 && (
          <Aviso tipo="practica">
            Hay {plural(sinGuardar.length, 'nota', 'notas')} con cambios sin guardar ({sinGuardar.map((n) => n.titulo).join(', ')}): se emitirán con el último texto guardado.
          </Aviso>
        )}
        <p className="tenue chico">Revisa en especial «Hechos posteriores»: el texto sugerido dice que no existen.</p>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Emitiendo…' : 'Emitir notas'}</button>
        </div>
      </form>
    </Modal>
  );
}

function DialogoReabrir({ hasta, alCerrar, alListo }: { hasta: string; alCerrar(): void; alListo(r: RespuestaNotas): void }) {
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<RespuestaNotas>('/contabilidad/notas/reabrir', { hasta, motivo: motivo.trim() });
      alListo(data);
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo="Reabrir las notas" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">Las notas vuelven a ser borrador: sus tablas se actualizan con la contabilidad y los textos se pueden editar. Queda registrado en la auditoría.</p>
        <Campo etiqueta="Motivo" valor={motivo} alCambiar={setMotivo} required minLength={5} maxLength={300} placeholder="Ej.: el auditor pidió ampliar la nota de deudores" />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton peligro" disabled={enviando || motivo.trim().length < 5}>{enviando ? 'Reabriendo…' : 'Reabrir'}</button>
        </div>
      </form>
    </Modal>
  );
}
