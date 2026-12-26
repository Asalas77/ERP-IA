import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { fechaDia, fechaHora, NOMBRES_DTE, plural, rutVisible } from '../../formato';
import { ESTADOS_COMPRA } from '../compras/tipos';
import { DialogoImportar, EnlaceDocumento, SelectorPeriodo, usePeriodo } from './comun';
import { CAMPOS_RCV, nombreMes, type CuadraturaRcv, type DocErp, type RcvDoc, type ResultadoCuadratura, type TipoLibro } from './tipos';

const NOMBRES_RCV: Record<number, string> = { ...NOMBRES_DTE, 43: 'Liquidación factura', 46: 'Factura de compra', 110: 'Factura de exportación', 112: 'Nota de crédito de exportación' };
const nombreDte = (t: number | null, folio: number | null) => `${t ? NOMBRES_RCV[t] ?? `DTE ${t}` : 'Documento'}${folio ? ` N° ${folio}` : ''}`;
const rutDe = (d: { rut?: string | null; rutContraparte?: string | null }) => d.rutContraparte ?? d.rut ?? null;

/** Un valor de la comparación: montos en pesos, fechas legibles y el resto tal cual. */
function valor(campo: string, v: unknown) {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'number') return formatearPesos(v);
  if (campo === 'fecha' && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) return fechaDia(v.slice(0, 10));
  if (campo === 'rut' && typeof v === 'string') return rutVisible(v);
  if (campo === 'estado' && typeof v === 'string') return ESTADOS_COMPRA[v]?.texto ?? v.replace(/_/g, ' ');
  return String(v);
}

/** Si la API entrega la cuadratura guardada (con su fecha) o solo el resultado, se lleva a la misma forma. */
function normalizar(datos: CuadraturaRcv | ResultadoCuadratura | null): CuadraturaRcv | null {
  if (!datos) return null;
  if ('resultado' in datos && datos.resultado) return datos;
  return { resultado: datos as ResultadoCuadratura };
}

/**
 * Cuadratura con el Registro de Compras y Ventas del SII: se importa el CSV que se descarga de sii.cl y se compara
 * documento por documento (tipo, RUT y folio) con lo registrado en ERP-IA.
 */
export default function Rcv() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const gestionar = puede('impuestos.gestionar');
  const { periodo, parametros, cambiar } = usePeriodo();
  const tipo: TipoLibro = parametros.get('tipo') === 'ventas' ? 'ventas' : 'compras';
  const compras = tipo === 'compras';
  const [importando, setImportando] = useState(false);
  const [error, setError] = useState('');
  const [cuadrando, setCuadrando] = useState(false);
  const consulta = useQuery({
    queryKey: ['impuestos', 'rcv', tipo, periodo],
    queryFn: async () => normalizar((await api.get<CuadraturaRcv | ResultadoCuadratura | null>(`/impuestos/rcv/${tipo}`, { params: { periodo } })).data || null),
  });
  const c = consulta.data;
  const r = c?.resultado;

  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['impuestos', 'rcv', tipo, periodo] });
  };
  const cuadrar = async () => {
    setError('');
    setCuadrando(true);
    try {
      await api.post(`/impuestos/rcv/${tipo}/cuadrar`, null, { params: { periodo } });
      await refrescar();
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setCuadrando(false);
    }
  };

  const enviar = async (filas: string[][], nombreArchivo: string): Promise<ReactNode> => {
    const { data } = await api.post<Record<string, unknown>>(`/impuestos/rcv/${tipo}`, { periodo, nombreArchivo, filas });
    await refrescar();
    const advertencias = Array.isArray(data?.advertencias) ? (data.advertencias as unknown[]).map(String) : [];
    const faltantes = Array.isArray(data?.faltantes) ? (data.faltantes as unknown[]).map(String) : [];
    const leidas = typeof data?.filas === 'number' ? data.filas : typeof data?.documentos === 'number' ? data.documentos : null;
    return (
      <>
        <Aviso tipo="exito">
          Registro de {tipo} de {nombreMes(periodo)} importado{leidas !== null ? `: ${plural(leidas, 'documento', 'documentos')}` : ''}. La cuadratura ya está al día.
        </Aviso>
        {faltantes.length > 0 && <Aviso tipo="practica">No encontramos estas columnas: {faltantes.join(', ')}.</Aviso>}
        {advertencias.map((a, i) => <Aviso key={i} tipo="practica">{a}</Aviso>)}
      </>
    );
  };

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Cuadratura con el RCV</h1>
          <p className="tenue">
            Compara lo que el SII tiene en tu Registro de Compras y Ventas con lo que hay en ERP-IA, documento por documento.
            {c?.calculadaEn ? ` Última cuadratura: ${fechaHora(c.calculadaEn)}.` : ''}
          </p>
        </div>
        {gestionar && (
          <div className="acciones-linea">
            {r && <button className="boton secundario" onClick={cuadrar} disabled={cuadrando}>{cuadrando ? 'Comparando…' : 'Volver a comparar'}</button>}
            <button className="boton primario" onClick={() => setImportando(true)}>Importar RCV de {tipo}</button>
          </div>
        )}
      </header>

      <section className="tarjeta filtros">
        <div className="segmentos pestanas" role="tablist" aria-label="Registro">
          <button role="tab" aria-selected={compras} className={compras ? 'activo' : ''} onClick={() => cambiar({ tipo: '' })}>Compras</button>
          <button role="tab" aria-selected={!compras} className={!compras ? 'activo' : ''} onClick={() => cambiar({ tipo: 'ventas' })}>Ventas</button>
        </div>
        <SelectorPeriodo periodo={periodo} alCambiar={(p) => cambiar({ periodo: p })} />
      </section>

      {(error || consulta.error) && <Aviso tipo="error">{error || mensajeError(consulta.error)}</Aviso>}
      {consulta.isLoading && <p className="tenue">Cargando…</p>}
      {consulta.isSuccess && !r && (
        <section className="tarjeta">
          <p>Todavía no importas el registro de {tipo} de {nombreMes(periodo)}.</p>
          <p className="tenue">En sii.cl entra al Registro de Compras y Ventas, elige el período y descarga el detalle en CSV. Luego impórtalo aquí tal cual.</p>
        </section>
      )}

      {r && (
        <>
          <section className="tarjeta cifras cifras-4">
            <div><span className="tenue chico">Coinciden</span><strong className="texto-exito">{r.resumen.coinciden}</strong></div>
            <div className={r.resumen.soloSii ? 'con-aviso' : undefined}><span className="tenue chico">Solo en el SII</span><strong>{r.resumen.soloSii}</strong></div>
            <div className={r.resumen.soloErp ? 'con-aviso' : undefined}><span className="tenue chico">Solo en ERP-IA</span><strong>{r.resumen.soloErp}</strong></div>
            <div className={r.resumen.distintos ? 'con-error' : undefined}><span className="tenue chico">Con montos distintos</span><strong>{r.resumen.distintos}</strong></div>
          </section>

          <section className="tarjeta sin-relleno">
            <table className="tabla compacta">
              <thead><tr><th /><th scope="col" className="numero">Documentos</th><th scope="col" className="numero">IVA</th><th scope="col" className="numero">Total</th></tr></thead>
              <tbody>
                <tr><td>Según el SII</td><td className="numero">{r.resumen.sii.cantidad.toLocaleString('es-CL')}</td><td className="numero">{formatearPesos(r.resumen.sii.iva)}</td><td className="numero">{formatearPesos(r.resumen.sii.total)}</td></tr>
                <tr><td>Según ERP-IA</td><td className="numero">{r.resumen.erp.cantidad.toLocaleString('es-CL')}</td><td className="numero">{formatearPesos(r.resumen.erp.iva)}</td><td className="numero">{formatearPesos(r.resumen.erp.total)}</td></tr>
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">Diferencia</th>
                  <th role="cell" className="numero">{(r.resumen.sii.cantidad - r.resumen.erp.cantidad).toLocaleString('es-CL')}</th>
                  <th role="cell" className={`numero${r.resumen.sii.iva !== r.resumen.erp.iva ? ' texto-peligro' : ''}`}>{formatearPesos(r.resumen.sii.iva - r.resumen.erp.iva)}</th>
                  <th role="cell" className={`numero${r.resumen.sii.total !== r.resumen.erp.total ? ' texto-peligro' : ''}`}>{formatearPesos(r.resumen.sii.total - r.resumen.erp.total)}</th>
                </tr>
              </tfoot>
            </table>
          </section>

          <ListaSoloSii docs={r.soloSii} compras={compras} />
          <ListaSoloErp docs={r.soloErp} compras={compras} />
          <ListaDistintos items={r.distintos} compras={compras} />
          {r.boletas.length > 0 && <ComparacionBoletas boletas={r.boletas} />}
          {r.resumen.soloSii + r.resumen.soloErp + r.resumen.distintos === 0 && (
            <Aviso tipo="exito">Todo cuadra: lo que tiene el SII es igual a lo registrado en ERP-IA.</Aviso>
          )}
        </>
      )}

      {importando && (
        <DialogoImportar
          titulo={`Importar RCV de ${tipo} · ${nombreMes(periodo)}`}
          boton="Importar y comparar"
          ayuda={
            <p>
              Sube el CSV del detalle de {tipo} que descargas del Registro de Compras y Ventas en sii.cl, sin modificarlo. Si ya habías importado este mes, el archivo nuevo reemplaza al anterior.
            </p>
          }
          alCerrar={() => setImportando(false)}
          enviar={enviar}
        />
      )}
    </div>
  );
}

function ListaSoloSii({ docs, compras }: { docs: RcvDoc[]; compras: boolean }) {
  if (!docs.length) return null;
  return (
    <section className="tarjeta sin-relleno">
      <div className="encabezado-tabla">
        <h2>Solo en el SII <span className="tenue chico">· {docs.length}</span></h2>
        <p className="tenue chico">
          {compras
            ? 'Factura que el SII tiene y tú no registraste: revísala en Compras (puede faltar sincronizar o hay que reclamarla).'
            : 'Documentos que el SII tiene a tu nombre y que no están en ERP-IA: revisa si se emitieron desde otro sistema.'}
        </p>
      </div>
      <div className="tabla-desplazable sin-marco">
        <table className="tabla compacta">
          <thead><tr><th scope="col">Documento</th><th scope="col">Fecha</th><th scope="col">{compras ? 'Proveedor' : 'Cliente'}</th><th scope="col" className="numero">IVA</th><th scope="col" className="numero">Total</th></tr></thead>
          <tbody>
            {docs.map((d, i) => (
              <tr key={i}>
                <td>
                  {nombreDte(d.tipoDte, d.folio)}
                </td>
                <td>{d.fecha ? fechaDia(d.fecha.slice(0, 10)) : ''}</td>
                <td>{d.razonSocial ?? ''} {rutDe(d) && <div className="tenue chico">{rutVisible(rutDe(d)!)}</div>}</td>
                <td className="numero">{formatearPesos(d.iva)}</td>
                <td className="numero">{formatearPesos(d.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function ListaSoloErp({ docs, compras }: { docs: DocErp[]; compras: boolean }) {
  if (!docs.length) return null;
  return (
    <section className="tarjeta sin-relleno">
      <div className="encabezado-tabla">
        <h2>Solo en ERP-IA <span className="tenue chico">· {docs.length}</span></h2>
        <p className="tenue chico">
          {compras
            ? 'Están registradas en ERP-IA pero el SII no las tiene: revisa el folio y el RUT, o si el proveedor la anuló. Si fue sin factura electrónica, no aparecerá en el SII.'
            : 'Documentos emitidos que el SII no muestra en el registro: revisa su estado en Documentos.'}
        </p>
      </div>
      <div className="tabla-desplazable sin-marco">
        <table className="tabla compacta">
          <thead><tr><th scope="col">Documento</th><th scope="col">Fecha</th><th scope="col">{compras ? 'Proveedor' : 'Cliente'}</th>{compras && <th scope="col">Estado</th>}<th scope="col" className="numero">IVA</th><th scope="col" className="numero">Total</th></tr></thead>
          <tbody>
            {docs.map((d, i) => (
              <tr key={`${d.id}-${i}`}>
                <td>
                  <EnlaceDocumento tipo={compras ? 'compra' : 'documento'} id={d.id} enlace={d.enlace} tipoDte={d.tipoDte} folio={d.folio} texto={nombreDte(d.tipoDte, d.folio)} />
                </td>
                <td>{d.fecha ? fechaDia(d.fecha.slice(0, 10)) : ''}</td>
                <td>{d.razonSocial ?? ''} {rutDe(d) && <div className="tenue chico">{rutVisible(rutDe(d)!)}</div>}</td>
                {compras && <td><EstadoCompra estado={d.estado} /></td>}
                <td className="numero">{formatearPesos(d.iva)}</td>
                <td className="numero">{formatearPesos(d.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function EstadoCompra({ estado }: { estado?: string | null }) {
  if (!estado) return null;
  const e = ESTADOS_COMPRA[estado] ?? { texto: estado, tono: 'neutra' as const };
  return (
    <>
      <span className={`insignia ${e.tono}`}>{e.texto}</span>
      {estado === 'por_revisar' && <div className="tenue chico">Acéptala o recházala antes de 8 días desde su recepción.</div>}
    </>
  );
}

function ListaDistintos({ items, compras }: { items: ResultadoCuadratura['distintos']; compras: boolean }) {
  if (!items.length) return null;
  return (
    <section className="tarjeta sin-relleno">
      <div className="encabezado-tabla">
        <h2>Con diferencias <span className="tenue chico">· {items.length}</span></h2>
        <p className="tenue chico">Están en los dos lados pero no calzan. Corrige el registro en ERP-IA o, si el error es del emisor, pide una nota de crédito.</p>
      </div>
      <div className="tabla-desplazable sin-marco">
        <table className="tabla compacta">
          <thead><tr><th scope="col">Documento</th>{compras && <th scope="col">Estado en ERP-IA</th>}<th scope="col">Qué cambia</th><th scope="col" className="numero">SII</th><th scope="col" className="numero">ERP-IA</th></tr></thead>
          <tbody>
            {items.map((x, i) =>
              (x.diferencias.length ? x.diferencias : [{ campo: '', sii: null, erp: null }]).map((dif, j) => (
                <tr key={`${i}-${j}`}>
                  {j === 0 && (
                    <td rowSpan={Math.max(1, x.diferencias.length)}>
                      <EnlaceDocumento tipo={compras ? 'compra' : 'documento'} id={x.erp.id} enlace={x.erp.enlace} tipoDte={x.erp.tipoDte ?? x.sii.tipoDte} folio={x.erp.folio ?? x.sii.folio} texto={nombreDte(x.erp.tipoDte ?? x.sii.tipoDte, x.erp.folio ?? x.sii.folio)} />
                      <div className="tenue chico">{x.erp.razonSocial ?? x.sii.razonSocial ?? ''}</div>
                      {(x.mensaje || x.erp.mensaje) && <div className="tenue chico">{x.mensaje || x.erp.mensaje}</div>}
                    </td>
                  )}
                  {compras && j === 0 && <td rowSpan={Math.max(1, x.diferencias.length)}><EstadoCompra estado={x.erp.estado} /></td>}
                  <td>{CAMPOS_RCV[dif.campo] ?? dif.campo}</td>
                  <td className="numero">{valor(dif.campo, dif.sii)}</td>
                  <td className="numero">{valor(dif.campo, dif.erp)}</td>
                </tr>
              )),
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function ComparacionBoletas({ boletas }: { boletas: ResultadoCuadratura['boletas'] }) {
  return (
    <section className="tarjeta sin-relleno">
      <div className="encabezado-tabla">
        <h2>Boletas</h2>
        <p className="tenue chico">El SII informa las boletas como resúmenes: se comparan por {boletas.some((b) => b.dia) ? 'día' : 'el total del mes'}.</p>
      </div>
      <div className="tabla-desplazable sin-marco">
        <table className="tabla compacta">
          <thead>
            <tr>
              <th scope="col">Tipo</th><th scope="col">Día</th>
              <th scope="col" className="numero">Cantidad SII</th><th scope="col" className="numero">Cantidad ERP-IA</th>
              <th scope="col" className="numero">Total SII</th><th scope="col" className="numero">Total ERP-IA</th><th scope="col" className="numero">Diferencia</th>
            </tr>
          </thead>
          <tbody>
            {boletas.map((b, i) => {
              const dif = b.sii.total - b.erp.total;
              return (
                <tr key={i}>
                  <td>{NOMBRES_RCV[b.tipoDte] ?? `DTE ${b.tipoDte}`}</td>
                  <td>{b.dia ? fechaDia(b.dia.slice(0, 10)) : 'Todo el mes'}</td>
                  <td className="numero">{b.sii.cantidad.toLocaleString('es-CL')}</td>
                  <td className={`numero${b.sii.cantidad !== b.erp.cantidad ? ' texto-peligro' : ''}`}>{b.erp.cantidad.toLocaleString('es-CL')}</td>
                  <td className="numero">{formatearPesos(b.sii.total)}</td>
                  <td className="numero">{formatearPesos(b.erp.total)}</td>
                  <td className={`numero${dif ? ' texto-peligro' : ''}`}>{dif ? formatearPesos(dif) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
