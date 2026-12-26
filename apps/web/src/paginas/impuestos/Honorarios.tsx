import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { fechaDia, plural, rutVisible } from '../../formato';
import { DialogoImportar, EnlaceDocumento, SelectorPeriodo, usePeriodo } from './comun';
import { nombreMes, type BoletaReportada, type LibroImpuestos, type ResultadoHonorarios } from './tipos';

/** La sección de boletas de honorarios del libro de compras. */
const esHonorarios = (s: { clave: string; titulo: string }) => /honorario/i.test(s.clave) || /honorario/i.test(s.titulo);

function textoBoleta(b: BoletaReportada) {
  const numero = b.numero ?? b.folio;
  const nombre = b.nombre ?? b.razonSocial;
  return [numero !== undefined ? `Boleta N° ${numero}` : b.fila !== undefined ? `Fila ${b.fila}` : 'Boleta', nombre, b.rut ? rutVisible(b.rut) : null].filter(Boolean).join(' · ');
}

const mostrar = (v: unknown) => (typeof v === 'number' ? formatearPesos(v) : v === null || v === undefined ? '—' : String(v));

/** Importa el informe de boletas de honorarios recibidas del SII y muestra las del mes con su retención. */
export default function Honorarios() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const { periodo, cambiar } = usePeriodo();
  const [importando, setImportando] = useState(false);
  const libro = useQuery({
    queryKey: ['impuestos', 'libros', 'compras', periodo],
    queryFn: async () => (await api.get<LibroImpuestos>('/impuestos/libros/compras', { params: { periodo } })).data,
  });
  const seccion = libro.data?.secciones.find(esHonorarios);
  const boletas = seccion?.documentos ?? [];
  const bruto = boletas.reduce((t, b) => t + b.total, 0);
  const retencion = boletas.reduce((t, b) => t + b.retencion, 0);

  const enviar = async (filas: string[][], nombreArchivo: string): Promise<ReactNode> => {
    const { data } = await api.post<ResultadoHonorarios>('/impuestos/honorarios', { nombreArchivo, filas });
    await qc.invalidateQueries({ queryKey: ['impuestos'] });
    await qc.invalidateQueries({ queryKey: ['compras'] });
    return <ResultadoImportacion r={data} />;
  };

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Boletas de honorarios recibidas</h1>
          <p className="tenue">
            Importa el informe de boletas de honorarios electrónicas recibidas de sii.cl: las que falten se registran en Compras con su retención y su asiento. La retención se declara en el F29 (código 151).
          </p>
        </div>
        {puede('impuestos.gestionar') && (
          <div className="acciones-linea">
            <button className="boton primario" onClick={() => setImportando(true)}>Importar informe del SII</button>
          </div>
        )}
      </header>

      <section className="tarjeta filtros">
        <SelectorPeriodo periodo={periodo} alCambiar={(p) => cambiar({ periodo: p })} />
      </section>
      {libro.error && <Aviso tipo="error">{mensajeError(libro.error)}</Aviso>}

      {boletas.length > 0 && (
        <section className="tarjeta cifras">
          <div><span className="tenue chico">Boletas</span><strong>{boletas.length.toLocaleString('es-CL')}</strong></div>
          <div><span className="tenue chico">Honorarios brutos</span><strong>{formatearPesos(bruto)}</strong></div>
          <div><span className="tenue chico">Retención a declarar</span><strong>{formatearPesos(retencion)}</strong></div>
        </section>
      )}

      <section className="tarjeta sin-relleno">
        <h2 className="encabezado-tabla">Boletas de {nombreMes(periodo)}</h2>
        {libro.isLoading ? (
          <p className="cargando tenue">Cargando…</p>
        ) : !libro.data ? null : boletas.length === 0 ? (
          <p className="vacio tenue">No hay boletas de honorarios aceptadas en {nombreMes(periodo)}.</p>
        ) : (
          <table className="tabla compacta">
            <thead>
              <tr><th scope="col">Boleta</th><th scope="col">Fecha</th><th scope="col">Emisor</th><th scope="col" className="numero">Bruto</th><th scope="col" className="numero">Retención</th><th scope="col" className="numero">Líquido</th></tr>
            </thead>
            <tbody>
              {boletas.map((b, i) => (
                <tr key={`${b.id ?? 'x'}-${i}`}>
                  <td><EnlaceDocumento tipo="compra" id={b.id} enlace={b.enlace} tipoDte={null} folio={b.folio} texto={`Boleta N° ${b.folio ?? '—'}`} /></td>
                  <td>{b.fecha ? fechaDia(b.fecha.slice(0, 10)) : ''}</td>
                  <td>{b.razonSocial ?? ''}{b.rut && <div className="tenue chico">{rutVisible(b.rut)}</div>}</td>
                  <td className="numero">{formatearPesos(b.total)}</td>
                  <td className="numero">{formatearPesos(b.retencion)}</td>
                  <td className="numero">{formatearPesos(b.total - b.retencion)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="fila-total">
                <th scope="row" colSpan={3}>Total</th>
                <th role="cell" className="numero">{formatearPesos(bruto)}</th>
                <th role="cell" className="numero">{formatearPesos(retencion)}</th>
                <th role="cell" className="numero">{formatearPesos(bruto - retencion)}</th>
              </tr>
            </tfoot>
          </table>
        )}
      </section>
      <p className="tenue chico">Solo aparecen las boletas aceptadas. Las que estén por revisar se ven en <Link to="/compras">Compras</Link>.</p>

      {importando && (
        <DialogoImportar
          titulo="Importar boletas de honorarios recibidas"
          boton="Importar boletas"
          ayuda={
            <p>
              En sii.cl, en Boletas de honorarios electrónicas, consulta las boletas recibidas, descarga el informe en Excel o CSV y súbelo tal cual. Puedes importar el mismo informe más de una vez: las boletas que ya están no se duplican.
            </p>
          }
          alCerrar={() => setImportando(false)}
          enviar={enviar}
        />
      )}
    </div>
  );
}

function ResultadoImportacion({ r }: { r: ResultadoHonorarios }) {
  return (
    <>
      <Aviso tipo="exito">Informe importado.</Aviso>
      <div className="cifras cifras-4">
        <div><span className="tenue chico">Filas leídas</span><strong>{r.filas}</strong></div>
        <div><span className="tenue chico">Boletas nuevas</span><strong>{r.nuevas}</strong></div>
        <div><span className="tenue chico">Ya estaban</span><strong>{r.existentes}</strong></div>
        <div className={r.distintas.length + r.anuladas.length ? 'con-aviso' : undefined}><span className="tenue chico">Para revisar</span><strong>{r.distintas.length + r.anuladas.length}</strong></div>
      </div>
      {r.distintas.length > 0 && (
        <div>
          <h3 className="subtitulo">Con montos distintos a los de Compras</h3>
          <ul className="lista-errores">
            {r.distintas.map((b, i) => (
              <li key={i}>
                {b.compraId ? <Link to={`/compras/${b.compraId}`}>{textoBoleta(b)}</Link> : textoBoleta(b)}
                {b.mensaje && `: ${b.mensaje}`}
                {b.diferencias?.map((d, j) => (
                  <div key={j} className="tenue chico">{d.campo}: SII {mostrar(d.sii ?? d.archivo)}, ERP-IA {mostrar(d.erp)}</div>
                ))}
              </li>
            ))}
          </ul>
        </div>
      )}
      {r.anuladas.length > 0 && (
        <div>
          <h3 className="subtitulo">Anuladas en el SII</h3>
          <ul className="lista-errores">
            {r.anuladas.map((b, i) => (
              <li key={i}>
                {b.compraId ? <Link to={`/compras/${b.compraId}`}>{textoBoleta(b)}</Link> : textoBoleta(b)}: {b.mensaje ?? 'Está anulada en el SII; anúlala en Compras'}
              </li>
            ))}
          </ul>
        </div>
      )}
      {r.ignoradas.length > 0 && (
        <details>
          <summary>{plural(r.ignoradas.length, 'fila ignorada', 'filas ignoradas')}</summary>
          <ul className="lista-errores">
            {r.ignoradas.map((x, i) => <li key={i}>Fila {x.fila}: {x.motivo}</li>)}
          </ul>
        </details>
      )}
    </>
  );
}
