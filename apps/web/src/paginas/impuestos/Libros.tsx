import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { fechaDia, plural, rutVisible } from '../../formato';
import { descargarDesdeApi, EncabezadoImpresion, EnlaceDocumento, SelectorPeriodo, usePeriodo } from './comun';
import { nombreMes, type DocumentoLibro, type LibroImpuestos, type ResultadoLibroElectronico, type TipoLibro, type TotalesLibro } from './tipos';

const monto = (n: number | undefined) => (n ? formatearPesos(n) : '');

/** Documento con su folio, o el rango de folios si es un resumen diario de boletas. */
function textoDocumento(d: DocumentoLibro) {
  if (d.cantidad && (d.folioDesde || d.folioHasta)) {
    return `${d.tipoDte === 41 ? 'Boletas exentas' : 'Boletas'} N° ${d.folioDesde ?? '?'} al ${d.folioHasta ?? '?'} (${plural(d.cantidad, 'boleta', 'boletas')})`;
  }
  return undefined;
}

/** Libros de compras y de ventas del mes, por sección, con exportación a CSV y generación del libro electrónico. */
export default function Libros() {
  const { yo, puede } = useAuth();
  const { periodo, parametros, cambiar } = usePeriodo();
  const tipo: TipoLibro = parametros.get('tipo') === 'compras' ? 'compras' : 'ventas';
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');
  const [ocupado, setOcupado] = useState<'' | 'csv' | 'generar'>('');
  const consulta = useQuery({
    queryKey: ['impuestos', 'libros', tipo, periodo],
    queryFn: async () => (await api.get<LibroImpuestos>(`/impuestos/libros/${tipo}`, { params: { periodo } })).data,
    placeholderData: keepPreviousData,
  });
  const libro = consulta.data?.tipo === tipo && consulta.data.periodo === periodo ? consulta.data : undefined;
  const compras = tipo === 'compras';

  const exportar = async () => {
    setError('');
    setOcupado('csv');
    try {
      await descargarDesdeApi(`/impuestos/libros/${tipo}`, { periodo, formato: 'csv' }, `libro-${tipo}-${periodo}.csv`);
    } catch (e) {
      setError(mensajeError(e, 'No pudimos descargar el libro'));
    } finally {
      setOcupado('');
    }
  };

  const generar = async () => {
    setError('');
    setAviso('');
    setOcupado('generar');
    try {
      const { data } = await api.post<ResultadoLibroElectronico>(`/impuestos/libros/${tipo}/generar`, { periodo, enviar: false });
      setAviso(`Libro electrónico de ${tipo} de ${nombreMes(periodo)} generado (estado: ${data.estado}). Aún no se envía al SII.`);
    } catch (e) {
      setError(mensajeError(e, 'No pudimos generar el libro electrónico'));
    } finally {
      setOcupado('');
    }
  };

  const columnas: { clave: keyof TotalesLibro; texto: string; solo?: TipoLibro }[] = [
    { clave: 'exento', texto: 'Exento' },
    { clave: 'neto', texto: 'Neto' },
    { clave: 'iva', texto: compras ? 'IVA recuperable' : 'IVA' },
    { clave: 'ivaNoRecuperable', texto: 'IVA no recuperable', solo: 'compras' },
    { clave: 'otrosImpuestos', texto: 'Otros impuestos' },
    { clave: 'retencion', texto: 'Retención', solo: 'compras' },
    { clave: 'total', texto: 'Total' },
  ];
  const visibles = columnas.filter((c) => (!c.solo || c.solo === tipo) && (compras || c.clave !== 'otrosImpuestos' || !!libro?.totales.otrosImpuestos));
  const columnasFijas = compras ? 4 : 3;

  return (
    <div className="pagina pagina-ancha imprimible">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Libro de {tipo} · {nombreMes(periodo)}</h1>
          <p className="tenue no-imprimir">Los documentos del mes según su fecha de emisión. Es la base del F29.</p>
        </div>
        <div className="acciones-linea no-imprimir">
          <button className="boton secundario" onClick={() => window.print()} disabled={!libro}>Imprimir</button>
          <button className="boton secundario" onClick={exportar} disabled={!libro || ocupado !== ''}>{ocupado === 'csv' ? 'Descargando…' : 'Exportar CSV'}</button>
          {puede('impuestos.gestionar') && (
            <button className="boton secundario" onClick={generar} disabled={!libro || ocupado !== ''}>{ocupado === 'generar' ? 'Generando…' : 'Generar libro electrónico'}</button>
          )}
        </div>
      </header>

      <section className="tarjeta filtros no-imprimir">
        <div className="segmentos pestanas" role="tablist" aria-label="Libro">
          <button role="tab" aria-selected={tipo === 'ventas'} className={tipo === 'ventas' ? 'activo' : ''} onClick={() => cambiar({ tipo: '' })}>Ventas</button>
          <button role="tab" aria-selected={tipo === 'compras'} className={tipo === 'compras' ? 'activo' : ''} onClick={() => cambiar({ tipo: 'compras' })}>Compras</button>
        </div>
        <SelectorPeriodo periodo={periodo} alCambiar={(p) => cambiar({ periodo: p })} />
      </section>
      {yo && <EncabezadoImpresion titulo={`Libro de ${tipo}`} periodo={periodo} razonSocial={yo.empresa.razonSocial} rut={rutVisible(yo.empresa.rut)} />}

      {aviso && <Aviso tipo="exito">{aviso}</Aviso>}
      {(error || consulta.error) && <Aviso tipo="error">{error || mensajeError(consulta.error)}</Aviso>}
      {libro?.advertencias.map((a, i) => <Aviso key={i} tipo="practica">{a}</Aviso>)}

      {!libro && !consulta.error && <p className="tenue">Cargando…</p>}
      {libro && (
        <>
          <section className="tarjeta cifras cifras-4">
            <div><span className="tenue chico">Exento</span><strong>{formatearPesos(libro.totales.exento)}</strong></div>
            <div><span className="tenue chico">Neto</span><strong>{formatearPesos(libro.totales.neto)}</strong></div>
            <div><span className="tenue chico">{compras ? 'IVA recuperable' : 'IVA débito'}</span><strong>{formatearPesos(libro.totales.iva)}</strong></div>
            <div><span className="tenue chico">Total</span><strong>{formatearPesos(libro.totales.total)}</strong></div>
          </section>

          {libro.secciones.length === 0 && <section className="tarjeta"><p className="vacio tenue">No hay documentos en {nombreMes(periodo)}.</p></section>}
          {libro.secciones.map((s) => (
            <section key={s.clave} className="tarjeta sin-relleno">
              <h2 className="encabezado-tabla">{s.titulo} <span className="tenue chico">· {plural(s.documentos.length, 'línea', 'líneas')}</span></h2>
              {s.documentos.length === 0 ? (
                <p className="vacio tenue">Sin documentos.</p>
              ) : (
                <div className="tabla-desplazable sin-marco">
                  <table className="tabla compacta">
                    <thead>
                      <tr>
                        <th scope="col">Documento</th>
                        <th scope="col">Fecha</th>
                        <th scope="col">{compras ? 'Proveedor' : 'Cliente'}</th>
                        {compras && <th scope="col">Crédito</th>}
                        {visibles.map((c) => <th scope="col" key={c.clave} className="numero">{c.texto}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {s.documentos.map((d, i) => (
                        <tr key={`${d.id ?? 'x'}-${i}`}>
                          <td>
                            <EnlaceDocumento tipo={compras ? 'compra' : 'documento'} id={d.id} enlace={d.enlace} tipoDte={d.tipoDte} folio={d.folio} texto={textoDocumento(d)} />
                          </td>
                          <td>{d.fecha ? fechaDia(d.fecha.slice(0, 10)) : ''}</td>
                          <td>
                            {d.razonSocial ?? ''}
                            {d.rut && <div className="tenue chico">{rutVisible(d.rut)}</div>}
                          </td>
                          {compras && <td>{d.credito === undefined ? '' : d.credito ? 'Sí' : 'No'}</td>}
                          {visibles.map((c) => <td key={c.clave} className="numero">{monto(d[c.clave] as number)}</td>)}
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="fila-total">
                        <th scope="row" colSpan={columnasFijas}>Total {s.titulo.toLowerCase()}</th>
                        {visibles.map((c) => <th role="cell" key={c.clave} className="numero">{formatearPesos(s.totales[c.clave] ?? 0)}</th>)}
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </section>
          ))}
        </>
      )}
    </div>
  );
}
