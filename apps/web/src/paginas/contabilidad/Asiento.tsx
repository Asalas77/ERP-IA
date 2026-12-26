import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import Adjuntos from '../../componentes/Adjuntos';
import { Aviso, Campo } from '../../componentes/Campos';
import { fechaDia, fechaHora, formatearMoneda, rutVisible, textoTipoCambio } from '../../formato';
import Modal from '../../componentes/Modal';
import { AUXILIARES, hoy, LIBROS, nombreOrigen, numeroAsiento, TIPOS_ASIENTO, type Asiento as TAsiento, type TipoAuxiliar } from './tipos';

/** Un asiento con sus líneas, el hecho que lo originó y, si corresponde, su reversa. */
export default function Asiento() {
  const { id } = useParams();
  const { puede } = useAuth();
  const [reversando, setReversando] = useState(false);
  const consulta = useQuery({ queryKey: ['contabilidad', 'asiento', id], queryFn: async () => (await api.get<TAsiento>(`/contabilidad/asientos/${id}`)).data });
  const a = consulta.data;

  if (consulta.error) return <div className="pagina"><Aviso tipo="error">{mensajeError(consulta.error)}</Aviso></div>;
  if (!a) return <div className="pagina tenue">Cargando…</div>;

  const tipo = TIPOS_ASIENTO[a.tipo] ?? { texto: a.tipo, tono: 'neutra' as const };
  const totalDebe = a.lineas.reduce((t, l) => t + l.debe, 0);
  const totalHaber = a.lineas.reduce((t, l) => t + l.haber, 0);
  const conLibro = a.lineas.some((l) => l.libro !== 'ambos');
  const conCentro = a.lineas.some((l) => l.centroCosto);
  const reversable = a.vigente && !a.reversadoPor && a.tipo !== 'reversa' && puede('contabilidad.asientos');

  return (
    <div className="pagina imprimible">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/contabilidad">Contabilidad</Link><Link to="/contabilidad/asientos">Asientos</Link></p>
          <h1>
            Asiento {numeroAsiento(a)} <span className={`insignia ${tipo.tono}`}>{tipo.texto}</span>
            {!a.vigente && <> <span className="insignia neutra">Reversado</span></>}
          </h1>
          <p className="tenue">
            {fechaDia(a.fecha)} · {a.glosa}
            {a.origen ? ` · ${nombreOrigen(a.origen)}` : ''}
          </p>
          <p className="tenue chico">Registrado por {a.creadoPor} el {fechaHora(a.creadoEn)}</p>
        </div>
        <div className="acciones-linea">
          <button className="boton fantasma" onClick={() => window.print()}>Imprimir</button>
          {reversable && <button className="boton secundario" onClick={() => setReversando(true)}>Reversar</button>}
        </div>
      </header>

      {a.enlace && (
        <Aviso tipo="info">Viene de <Link to={a.enlace.ruta}>{a.enlace.texto}</Link>.</Aviso>
      )}
      {a.reversaDe && (
        <Aviso tipo="info">Reversa el <Link to={`/contabilidad/asientos/${a.reversaDe}`}>asiento original</Link>.</Aviso>
      )}
      {a.reversadoPor && (
        <Aviso tipo="practica">Este asiento fue reversado: ya no cuenta en los saldos. <Link to={`/contabilidad/asientos/${a.reversadoPor}`}>Ver la reversa</Link></Aviso>
      )}

      <section className="tarjeta sin-relleno">
        <div className="tabla-desplazable sin-marco">
          <table className="tabla tabla-asiento">
            <thead>
              <tr>
                <th scope="col">Cuenta</th>
                <th scope="col">Detalle</th>
                {conCentro && <th scope="col" className="solo-escritorio">Centro de costo</th>}
                {conLibro && <th scope="col">Libro</th>}
                <th scope="col" className="numero">Debe</th>
                <th scope="col" className="numero">Haber</th>
              </tr>
            </thead>
            <tbody>
              {a.lineas.map((l) => (
                <tr key={l.linea}>
                  <td>
                    <Link to={`/contabilidad/mayor?cuentaId=${l.cuenta.id}&desde=${a.fecha.slice(0, 4)}-01-01&hasta=${a.fecha.slice(0, 4)}-12-31`} className="enlace-cuenta">
                      <span className="codigo-cuenta">{l.cuenta.codigo}</span> {l.cuenta.nombre}
                    </Link>
                  </td>
                  <td className="chico">
                    {l.auxiliar && (
                      <div>
                        {AUXILIARES[l.auxiliar.tipo as TipoAuxiliar] ?? l.auxiliar.tipo}: {l.auxiliar.nombre}
                        {l.auxiliar.rut ? <span className="tenue"> · {rutVisible(l.auxiliar.rut)}</span> : null}
                      </div>
                    )}
                    {l.dimensiones.map((d) => <div key={d.dimension} className="tenue">{d.dimension}: {d.valor}</div>)}
                    {l.glosa && <div className="tenue">{l.glosa}</div>}
                    {l.moneda && l.montoOrigen != null && (
                      <div className="tenue">
                        {formatearMoneda(l.montoOrigen, l.moneda)}{l.tipoCambio ? ` a ${textoTipoCambio(l.tipoCambio)}` : ''}
                      </div>
                    )}
                    {!l.auxiliar && !l.dimensiones.length && !l.glosa && !(l.moneda && l.montoOrigen != null) && <span className="tenue">—</span>}
                  </td>
                  {conCentro && <td className="solo-escritorio chico">{l.centroCosto ? `${l.centroCosto.codigo} · ${l.centroCosto.nombre}` : '—'}</td>}
                  {conLibro && <td className="chico">{LIBROS.find((x) => x.valor === l.libro)?.texto ?? l.libro}</td>}
                  <td className="numero">{l.debe ? formatearPesos(l.debe) : ''}</td>
                  <td className="numero">{l.haber ? formatearPesos(l.haber) : ''}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" colSpan={2 + (conCentro ? 1 : 0) + (conLibro ? 1 : 0)}>Totales</th>
                <th role="cell" className="numero">{formatearPesos(totalDebe)}</th>
                <th role="cell" className="numero">{formatearPesos(totalHaber)}</th>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      <Adjuntos entidad="asiento" id={a.id} />

      {reversando && <DialogoReversar asiento={a} alCerrar={() => setReversando(false)} />}
    </div>
  );
}

/** Reversa: un asiento nuevo con debe y haber invertidos. El original queda, marcado como reversado. */
function DialogoReversar({ asiento, alCerrar }: { asiento: TAsiento; alCerrar(): void }) {
  const qc = useQueryClient();
  const navegar = useNavigate();
  const [motivo, setMotivo] = useState('');
  const [fecha, setFecha] = useState(hoy());
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<TAsiento>(`/contabilidad/asientos/${asiento.id}/reversar`, { motivo: motivo.trim(), fecha });
      await qc.invalidateQueries({ queryKey: ['contabilidad'] });
      alCerrar();
      navegar(`/contabilidad/asientos/${data.id}`);
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Reversar el asiento ${numeroAsiento(asiento)}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">Se registra un asiento con el debe y el haber invertidos. El original no se borra: queda marcado como reversado.</p>
        {asiento.origen && (
          <Aviso tipo="practica">Este asiento viene de {asiento.enlace?.texto ?? nombreOrigen(asiento.origen).toLowerCase()}. Si el hecho está mal, lo normal es anularlo allí: su asiento se reversa solo.</Aviso>
        )}
        <Campo etiqueta="Motivo" valor={motivo} alCambiar={setMotivo} required minLength={3} maxLength={200} placeholder="Ej.: se registró en la cuenta equivocada" />
        <Campo etiqueta="Fecha de la reversa" type="date" valor={fecha} alCambiar={setFecha} required min={asiento.fecha} ayuda="Debe caer en un período abierto." />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton peligro" disabled={enviando}>{enviando ? 'Reversando…' : 'Reversar'}</button>
        </div>
      </form>
    </Modal>
  );
}
