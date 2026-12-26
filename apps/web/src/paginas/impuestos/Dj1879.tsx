import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { fechaDia, plural, rutVisible } from '../../formato';
import { MESES } from '../contabilidad/tipos';
import { descargarDesdeApi } from './comun';
import { AdvertenciasRenta, DialogoPresentarAnual, SelectorAnio, useAnio } from './comun-renta';
import { ESTADOS_DECLARACION_ANUAL, type Dj1879 as TipoDj1879, type FilaDj1879 } from './tipos-renta';

const MESES_CORTOS = MESES.map((m) => m.slice(0, 3));

/** Honorario y retención de un mes de una fila (los 12 vienen siempre, pero se busca por número por si acaso). */
const delMes = (f: FilaDj1879, mes: number) => f.meses.find((m) => m.mes === mes) ?? { mes, bruto: 0, retencion: 0 };

/**
 * Declaración jurada 1879: honorarios pagados y retenciones del año, por prestador y mes, desde las boletas de
 * honorarios recibidas (no anuladas). Se descarga en CSV para cargarla en sii.cl y aquí se anota el folio.
 */
export default function Dj1879() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const gestionar = puede('impuestos.gestionar');
  const { anio, cambiar } = useAnio();
  const [presentando, setPresentando] = useState(false);
  const [error, setError] = useState('');
  const [descargando, setDescargando] = useState(false);

  const consulta = useQuery({
    queryKey: ['impuestos', 'dj1879', anio],
    queryFn: async () => (await api.get<TipoDj1879>(`/impuestos/dj1879/${anio}`)).data,
  });
  const d = consulta.data;
  const decl = d?.declaracion ?? null;
  const estadoDecl = decl ? ESTADOS_DECLARACION_ANUAL[decl.estado] ?? { texto: decl.estado, tono: 'neutra' as const } : null;
  const presentada = decl && decl.estado !== 'borrador';

  const descargar = async () => {
    setError('');
    setDescargando(true);
    try {
      await descargarDesdeApi(`/impuestos/dj1879/${anio}/archivo`, {}, `dj1879-${anio}.csv`);
    } catch (e) {
      setError(mensajeError(e, 'No pudimos descargar el archivo'));
    } finally {
      setDescargando(false);
    }
  };

  const totalMes = (mes: number) =>
    (d?.filas ?? []).reduce((t, f) => {
      const m = delMes(f, mes);
      return { bruto: t.bruto + m.bruto, retencion: t.retencion + m.retencion };
    }, { bruto: 0, retencion: 0 });

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/impuestos">Impuestos</Link><Link to="/impuestos/honorarios">Boletas de honorarios</Link></p>
          <h1>
            DJ 1879 · Año tributario {anio + 1} {estadoDecl && <span className={`insignia ${estadoDecl.tono}`}>{estadoDecl.texto}</span>}
          </h1>
          <p className="tenue">Honorarios pagados en {anio} y sus retenciones, por prestador y mes, según las boletas de honorarios recibidas. Se carga en sii.cl.</p>
        </div>
        <div className="acciones-linea">
          <SelectorAnio anio={anio} alCambiar={(a) => { setError(''); cambiar({ anio: String(a) }); }} />
          {d && <button className="boton secundario" onClick={descargar} disabled={descargando || !d.filas.length}>{descargando ? 'Descargando…' : 'Descargar CSV'}</button>}
          {d && gestionar && !presentada && (
            <button className="boton primario" onClick={() => setPresentando(true)} disabled={!d.filas.length}>Marcar como presentada</button>
          )}
        </div>
      </header>

      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {error && <Aviso tipo="error">{error}</Aviso>}
      {consulta.isLoading && <p className="tenue">Cargando…</p>}

      {d && (
        <>
          <AdvertenciasRenta
            advertencias={d.advertencias}
            nota="El formato del archivo y la agrupación por mes son una propuesta: revísalos con tu contador antes de cargar la declaración en sii.cl."
          />
          {decl && (decl.folio !== null || decl.presentadaEn) && (
            <section className="tarjeta datos-fijos">
              {decl.folio !== null && <div><span className="tenue chico">Folio SII</span><strong>{decl.folio}</strong></div>}
              {decl.presentadaEn && <div><span className="tenue chico">Presentada</span><strong>{fechaDia(decl.presentadaEn.slice(0, 10))}</strong></div>}
            </section>
          )}

          <div className="cifras">
            <div><span className="tenue chico">Prestadores informados</span><strong>{d.totales.informados.toLocaleString('es-CL')}</strong></div>
            <div><span className="tenue chico">Honorarios brutos</span><strong>{formatearPesos(d.totales.bruto)}</strong></div>
            <div><span className="tenue chico">Retenciones</span><strong>{formatearPesos(d.totales.retencion)}</strong></div>
          </div>

          <section className="tarjeta sin-relleno">
            <div className="encabezado-tabla">
              <h2>Por prestador y mes</h2>
              <p className="tenue chico">En cada mes, el honorario bruto y debajo la retención. {plural(d.filas.length, 'prestador', 'prestadores')}.</p>
            </div>
            {d.filas.length === 0 ? (
              <p className="vacio tenue">No hay boletas de honorarios recibidas en {anio}. Impórtalas en <Link to="/impuestos/honorarios">Boletas de honorarios</Link>.</p>
            ) : (
              <div className="tabla-desplazable">
                <table className="tabla compacta tabla-dj1879">
                  <thead>
                    <tr>
                      <th scope="col">Prestador</th>
                      {MESES_CORTOS.map((m) => <th scope="col" key={m} className="numero">{m}</th>)}
                      <th scope="col" className="numero">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.filas.map((f) => (
                      <tr key={f.rut}>
                        <td>
                          {f.nombre}
                          <div className="tenue chico">{rutVisible(f.rut)}</div>
                        </td>
                        {MESES_CORTOS.map((_, i) => <CeldaMes key={i} {...delMes(f, i + 1)} />)}
                        <CeldaMes bruto={f.totalBruto} retencion={f.totalRetencion} fuerte />
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row">Total</th>
                      {MESES_CORTOS.map((_, i) => <CeldaMes key={i} {...totalMes(i + 1)} fuerte />)}
                      <CeldaMes bruto={d.totales.bruto} retencion={d.totales.retencion} fuerte />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      {presentando && (
        <DialogoPresentarAnual
          titulo={`Marcar como presentada la DJ 1879 del año tributario ${anio + 1}`}
          ruta={`/impuestos/dj1879/${anio}/presentar`}
          nota="Se guarda una copia de las filas de esta declaración tal como están ahora."
          alCerrar={() => setPresentando(false)}
          alListo={async () => { await qc.invalidateQueries({ queryKey: ['impuestos'] }); }}
        />
      )}
    </div>
  );
}

function CeldaMes({ bruto, retencion, fuerte }: { bruto: number; retencion: number; fuerte?: boolean }) {
  if (!bruto && !retencion) return <td className="numero tenue">—</td>;
  return (
    <td className="numero">
      {fuerte ? <strong>{formatearPesos(bruto)}</strong> : formatearPesos(bruto)}
      <div className="tenue chico">{formatearPesos(retencion)}</div>
    </td>
  );
}
