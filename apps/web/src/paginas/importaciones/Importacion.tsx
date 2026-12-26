import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import Relacionados from '../../componentes/Relacionados';
import { IconoMas } from '../../componentes/Iconos';
import { esPesos, fechaDia, formatearMoneda, siglaMoneda, textoTipoCambio } from '../../formato';
import { ESTADOS_COMPRA, nombrePais } from '../compras/tipos';
import { CRITERIOS_PRORRATEO, ESTADOS_IMPORTACION, nombreImportacion, type CriterioProrrateo, type ImportacionDetalle } from './tipos';
import { SeccionLotes, TablaCosteo } from './ImportacionCosteo';
import { DialogoAnular, DialogoCostear, DialogoPagoDin, DialogoVincular } from './ImportacionDialogos';
import { BloqueDin } from './ImportacionDin';

type Dialogo = null | 'vincular' | 'pago' | 'costear' | 'anular';

/**
 * Una importación: la factura del proveedor extranjero, los gastos de internación y la DIN se acumulan en mercaderías
 * en tránsito; al costearla, el total se reparte entre los productos y entra al inventario con el costo unitario final.
 */
export default function Importacion() {
  const { id } = useParams();
  const { puede } = useAuth();
  const qc = useQueryClient();
  const consulta = useQuery({ queryKey: ['importacion', id], queryFn: async () => (await api.get<ImportacionDetalle>(`/importaciones/${id}`)).data });
  const d = consulta.data;
  const [dialogo, setDialogo] = useState<Dialogo>(null);
  const [error, setError] = useState('');
  const [exito, setExito] = useState('');
  const [ocupado, setOcupado] = useState(false);

  /** Toda acción devuelve el detalle actualizado: se guarda tal cual y se refresca la lista. */
  const listo = async (nuevo: ImportacionDetalle) => {
    qc.setQueryData(['importacion', id], nuevo);
    await qc.invalidateQueries({ queryKey: ['importaciones'] });
    await qc.invalidateQueries({ queryKey: ['compras'] });
  };
  const ejecutar = async (fn: () => Promise<{ data: ImportacionDetalle }>, mensaje = '') => {
    setError('');
    setExito('');
    setOcupado(true);
    try {
      const { data } = await fn();
      await listo(data);
      if (mensaje) setExito(mensaje);
      return true;
    } catch (e) {
      setError(mensajeError(e));
      return false;
    } finally {
      setOcupado(false);
    }
  };

  if (consulta.error) return <div className="pagina"><Aviso tipo="error">{mensajeError(consulta.error)}</Aviso></div>;
  if (!d) return <div className="pagina tenue">Cargando…</div>;

  const editable = d.estado === 'abierta' && puede('compras.editar');
  const pagada = !!d.din.pago;
  const estado = ESTADOS_IMPORTACION[d.estado] ?? { texto: d.estado, tono: 'neutra' as const };
  const mercaderia = d.documentos.filter((x) => x.clase === 'mercaderia');
  const gastos = d.documentos.filter((x) => x.clase === 'gasto');

  const desvincular = (compraId: string) => ejecutar(() => api.delete<ImportacionDetalle>(`/importaciones/${d.id}/documentos/${compraId}`), 'Documento desvinculado.');
  const cambiarCriterio = (criterio: CriterioProrrateo) => ejecutar(() => api.patch<ImportacionDetalle>(`/importaciones/${d.id}`, { criterio }));

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <Link to="/importaciones" className="tenue chico">← Importaciones</Link>
          <h1>{nombreImportacion(d)} <span className={`insignia ${estado.tono}`}>{estado.texto}</span></h1>
          <p className="tenue">
            {d.referencia} · <Link to={`/proveedores?ver=${d.proveedor.id}`}>{d.proveedor.razonSocial}</Link>
            {d.proveedor.pais ? ` (${nombrePais(d.proveedor.pais)})` : ''} · en {siglaMoneda(d.moneda)} · Destino: {d.sucursal.nombre}
          </p>
        </div>
        {editable && (
          <div className="acciones-linea">
            {!pagada && <button className="boton secundario" onClick={() => setDialogo('anular')} disabled={ocupado}>Anular</button>}
            <button
              className="boton primario"
              onClick={() => setDialogo('costear')}
              disabled={ocupado || d.pendientes.length > 0}
              title={d.pendientes.length ? d.pendientes.join('. ') : undefined}
            >
              Costear
            </button>
          </div>
        )}
      </header>

      {error && <Aviso tipo="error">{error}</Aviso>}
      {exito && <Aviso tipo="exito">{exito}</Aviso>}
      {d.anulacion && <Aviso tipo="info">Anulada el {fechaDia(d.anulacion.fecha)}: {d.anulacion.motivo}</Aviso>}
      {d.costeo && (
        <Aviso tipo="exito">
          Costeada el {fechaDia(d.costeo.fecha)}: entraron {formatearPesos(d.costeo.total)} al inventario de {d.sucursal.nombre}.
          {d.costeo.asientoId && <> <Link to={`/contabilidad/asientos/${d.costeo.asientoId}`}>Ver el asiento del costeo</Link>.</>}
          {' '}Un gasto que llegue después se registra como gasto normal, sin importación.
        </Aviso>
      )}
      {d.estado === 'abierta' && d.pendientes.length > 0 && (
        <Aviso tipo="practica">
          Para costear falta:
          <ul className="lista-advertencias">{d.pendientes.map((p, i) => <li key={i}>{p}</li>)}</ul>
        </Aviso>
      )}
      {d.advertencias.map((a, i) => <Aviso key={i} tipo="practica">{a}</Aviso>)}

      <section className="tarjeta cifras">
        <div><span className="tenue chico">{d.estado === 'costeada' ? 'Costo total' : 'Costo total estimado'}</span><strong>{formatearPesos(d.resumen.total)}</strong></div>
        <div><span className="tenue chico">En tránsito (contabilizado)</span><strong>{formatearPesos(d.resumen.transitoContabilizado)}</strong></div>
        <div><span className="tenue chico">IVA de importación (crédito fiscal)</span><strong>{formatearPesos(d.resumen.ivaImportacion)}</strong></div>
      </section>

      <BloqueDin importacion={d} editable={editable && !pagada} ocupado={ocupado} alGuardar={(din) => ejecutar(() => api.patch<ImportacionDetalle>(`/importaciones/${d.id}`, { din }), 'Datos de la DIN guardados.')} />

      <section className="tarjeta">
        <div className="tarjeta-encabezado">
          <h2>Pago de la DIN</h2>
          {editable && !pagada && <button className="boton primario chico" onClick={() => setDialogo('pago')} disabled={ocupado}>Registrar pago de la DIN</button>}
        </div>
        {d.din.pago ? (
          <p>
            Pagada el {fechaDia(d.din.pago.fecha)} desde {d.din.pago.cuentaTesoreria.nombre}: <strong>{formatearPesos(d.din.pago.total)}</strong>
            <span className="tenue"> (derechos y otros impuestos al costo; el IVA va al crédito fiscal del F29 de ese mes, línea 535).</span>
            {d.din.pago.asientoId && <> <Link to={`/contabilidad/asientos/${d.din.pago.asientoId}`}>Ver el asiento</Link></>}
          </p>
        ) : (
          <p className="tenue">Sin pagar. Con la DIN pagada, sus datos quedan fijos y el IVA de importación entra al F29 del mes del pago.</p>
        )}
      </section>

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado">
          <div>
            <h2>Documentos vinculados</h2>
            <p className="tenue chico">La factura del proveedor (mercadería) y los gastos de internación en pesos: agente de aduanas, flete local, almacenaje, seguro…</p>
          </div>
          {editable && (
            <div className="acciones-linea">
              <button className="boton secundario chico" onClick={() => setDialogo('vincular')} disabled={ocupado}>Vincular documento</button>
              <Link to={`/compras/nueva?importacionId=${d.id}`} className="boton secundario chico"><IconoMas tam={14} /> Nuevo documento</Link>
            </div>
          )}
        </div>
        {d.documentos.length === 0 ? (
          <p className="vacio tenue">Todavía no hay documentos. Vincula la factura del proveedor y los gastos de internación.</p>
        ) : (
          <table className="tabla">
            <thead>
              <tr><th scope="col">Documento</th><th scope="col">Proveedor</th><th scope="col" className="numero">Total</th><th scope="col" className="numero">Al costo</th><th scope="col">Estado</th><th /></tr>
            </thead>
            <tbody>
              {[...mercaderia, ...gastos].map((x) => {
                const e = ESTADOS_COMPRA[x.estado] ?? { texto: x.estado, tono: 'neutra' as const };
                return (
                  <tr key={x.compraId} className={x.estado === 'anulada' ? 'inactiva' : undefined}>
                    <td>
                      <Link to={`/compras/${x.compraId}`}><strong>{x.etiqueta}{x.folio ? ` N° ${x.folio}` : ''}</strong></Link>
                      <div className="tenue chico">{x.clase === 'mercaderia' ? 'Mercadería' : 'Gasto de internación'} · {fechaDia(x.fechaEmision)}</div>
                    </td>
                    <td>{x.proveedor.razonSocial}</td>
                    <td className="numero">
                      {!esPesos(x.moneda) && x.totalOrigen != null ? (
                        <>
                          {formatearMoneda(x.totalOrigen, x.moneda)}
                          <div className="tenue chico">{formatearPesos(x.total)}{x.tipoCambio ? ` a ${textoTipoCambio(x.tipoCambio)}` : ''}</div>
                        </>
                      ) : (
                        <>
                          {formatearPesos(x.total)}
                          {x.iva > 0 && <div className="tenue chico">IVA {formatearPesos(x.iva)} al crédito fiscal</div>}
                        </>
                      )}
                    </td>
                    <td className="numero">{formatearPesos(x.transito)}</td>
                    <td><span className={`insignia ${e.tono}`}>{e.texto}</span></td>
                    <td className="numero">
                      {editable && <button className="boton fantasma chico" onClick={() => desvincular(x.compraId)} disabled={ocupado}>Desvincular</button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado">
          <div>
            <h2>Costeo por producto</h2>
            <p className="tenue chico">
              Cada producto lleva su costo FOB al tipo de cambio de su factura; el resto se reparte {CRITERIOS_PRORRATEO.find((c) => c.valor === d.criterio)?.texto.toLowerCase()}.
              Las diferencias de cambio del pago al proveedor no son costo de la mercadería.
            </p>
          </div>
          <label className="campo campo-en-linea">
            <span className="etiqueta">Criterio de prorrateo</span>
            <select value={d.criterio} onChange={(e) => cambiarCriterio(e.target.value as CriterioProrrateo)} disabled={!editable || ocupado}>
              {CRITERIOS_PRORRATEO.map((c) => <option key={c.valor} value={c.valor}>{c.texto}</option>)}
            </select>
          </label>
        </div>
        <TablaCosteo
          importacion={d}
          editable={editable && d.criterio === 'peso'}
          ocupado={ocupado}
          alGuardarPesos={(pesos) => ejecutar(() => api.patch<ImportacionDetalle>(`/importaciones/${d.id}`, { pesos }), 'Pesos guardados.')}
        />
        <dl className="totales">
          <dt>Mercadería (FOB)</dt><dd>{formatearPesos(d.resumen.mercaderia)}</dd>
          {d.resumen.otrosCargos > 0 && <><dt>Otros cargos del proveedor</dt><dd>{formatearPesos(d.resumen.otrosCargos)}</dd></>}
          <dt>Derechos{d.resumen.otrosImpuestos ? ' y otros impuestos' : ''}</dt><dd>{formatearPesos(d.resumen.derechos + d.resumen.otrosImpuestos)}</dd>
          <dt>Gastos de internación</dt><dd>{formatearPesos(d.resumen.gastos)}</dd>
          <dt><strong>Total al inventario</strong></dt><dd><strong>{formatearPesos(d.resumen.total)}</strong></dd>
        </dl>
      </section>

      {d.estado !== 'anulada' && d.prorrateo.lineas.some((l) => l.producto.controlLotes) && (
        <SeccionLotes
          importacion={d}
          editable={editable}
          ocupado={ocupado}
          alGuardar={(lotes) => ejecutar(() => api.patch<ImportacionDetalle>(`/importaciones/${d.id}`, { lotes }), 'Lotes guardados.')}
        />
      )}

      <Relacionados tipo="importacion" documento={d} />
      <p className="tenue chico">Creada por {d.creadaPor} el {fechaDia(d.creadaEn.slice(0, 10))}.</p>

      {dialogo === 'vincular' && (
        <DialogoVincular importacion={d} alCerrar={() => setDialogo(null)} alVincular={(compraId) => ejecutar(() => api.post<ImportacionDetalle>(`/importaciones/${d.id}/documentos`, { compraId }), 'Documento vinculado.')} />
      )}
      {dialogo === 'pago' && <DialogoPagoDin importacion={d} alCerrar={() => setDialogo(null)} alListo={listo} />}
      {dialogo === 'costear' && <DialogoCostear importacion={d} alCerrar={() => setDialogo(null)} alListo={listo} />}
      {dialogo === 'anular' && <DialogoAnular importacion={d} alCerrar={() => setDialogo(null)} alListo={listo} />}
    </div>
  );
}
