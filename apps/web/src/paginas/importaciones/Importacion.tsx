import { FormEvent, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { textoTasa, useTasaIva } from '../../impuestos';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import Relacionados from '../../componentes/Relacionados';
import { IconoMas } from '../../componentes/Iconos';
import { aPesos, esPesos, fechaDia, formatearMoneda, leerDecimalMoneda, siglaMoneda, textoTipoCambio } from '../../formato';
import { ESTADOS_COMPRA, hoy, nombreCompra, nombrePais, type Compra } from '../compras/tipos';
import { aEntradas, aEscritos, EditorLotes, errorLotes, type LoteEscrito } from '../inventario/EditorLotes';
import Modal from '../pos/Modal';
import { aEntero, SelectorCuentaTesoreria } from '../tesoreria/comun';
import { CRITERIOS_PRORRATEO, ESTADOS_IMPORTACION, nombreImportacion, type CriterioProrrateo, type Din, type ImportacionDetalle, type LineaProrrateo } from './tipos';

type Dialogo = null | 'vincular' | 'pago' | 'costear' | 'anular';

/** Número con decimales para mostrar en un campo ("1234.5" -> "1234,5"); vacío si es 0 o no hay. */
const aTexto = (n: number | null | undefined) => (n ? String(n).replace('.', ',') : '');
/** Monto de origen desde el campo: 0 si está vacío. */
const leerOrigen = (t: string) => (t.trim() ? leerDecimalMoneda(t) : 0);
const claveLinea = (l: { compraId: string; linea: number }) => `${l.compraId}:${l.linea}`;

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
              <tr><th>Documento</th><th>Proveedor</th><th className="numero">Total</th><th className="numero">Al costo</th><th>Estado</th><th /></tr>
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

/* ------------------------------------------------------------------ DIN */

interface FormDin {
  numero: string;
  fechaAceptacion: string;
  tipoCambio: string;
  fob: string;
  flete: string;
  seguro: string;
  derechosPorcentaje: string;
  derechos: string;
  iva: string;
  otrosImpuestos: string;
}

const formDin = (din: Din): FormDin => ({
  numero: din.numero ?? '',
  fechaAceptacion: din.fechaAceptacion ?? '',
  tipoCambio: aTexto(din.tipoCambio),
  fob: aTexto(din.fob),
  flete: aTexto(din.flete),
  seguro: aTexto(din.seguro),
  derechosPorcentaje: String(din.derechosPorcentaje).replace('.', ','),
  derechos: din.derechos ? String(din.derechos) : '',
  iva: din.iva ? String(din.iva) : '',
  otrosImpuestos: din.otrosImpuestos ? String(din.otrosImpuestos) : '',
});

/**
 * Datos de la DIN: FOB, flete y seguro en la moneda de la importación; el CIF y su equivalente en pesos se calculan.
 * Los derechos y el IVA se proponen con la fórmula (su tasa sobre el CIF; la del IVA sobre CIF más derechos) y se pueden cambiar.
 */
function BloqueDin({ importacion: d, editable, ocupado, alGuardar }: { importacion: ImportacionDetalle; editable: boolean; ocupado: boolean; alGuardar(din: Record<string, unknown>): Promise<boolean> }) {
  const [f, setF] = useState<FormDin>(() => formDin(d.din));
  const [manual, setManual] = useState({ derechos: false, iva: false });
  const [cambiado, setCambiado] = useState(false);
  useEffect(() => {
    setF(formDin(d.din));
    setManual({ derechos: false, iva: false });
    setCambiado(false);
  }, [d.din]);
  const cambiar = (p: Partial<FormDin>) => {
    setF({ ...f, ...p });
    setCambiado(true);
  };

  const tasaIva = useTasaIva(f.fechaAceptacion || undefined);
  const tc = leerDecimalMoneda(f.tipoCambio);
  const cif = Math.round((leerOrigen(f.fob) + leerOrigen(f.flete) + leerOrigen(f.seguro)) * 10_000) / 10_000;
  const cifPesos = tc > 0 ? aPesos(cif, tc) : 0;
  const porcentaje = leerOrigen(f.derechosPorcentaje);
  const derechosCalculados = Math.round((cifPesos * porcentaje) / 100);
  const derechos = manual.derechos ? aEntero(f.derechos) : derechosCalculados;
  const ivaCalculado = Math.round(((cifPesos + derechos) * tasaIva) / 100);
  const iva = manual.iva ? aEntero(f.iva) : ivaCalculado;
  const invalido = [f.fob, f.flete, f.seguro, f.tipoCambio, f.derechosPorcentaje].some((t) => t.trim() !== '' && Number.isNaN(leerDecimalMoneda(t)));

  const guardar = (e: FormEvent) => {
    e.preventDefault();
    if (invalido) return;
    void alGuardar({
      numero: f.numero.trim() || null,
      fechaAceptacion: f.fechaAceptacion || null,
      tipoCambio: tc > 0 ? tc : null,
      fob: leerOrigen(f.fob),
      flete: leerOrigen(f.flete),
      seguro: leerOrigen(f.seguro),
      derechosPorcentaje: porcentaje,
      otrosImpuestos: aEntero(f.otrosImpuestos),
      // Sin cambio a mano, la API los recalcula con la fórmula.
      ...(manual.derechos ? { derechos } : {}),
      ...(manual.iva ? { iva } : {}),
    });
  };

  const sigla = siglaMoneda(d.moneda);
  if (!editable) {
    const din = d.din;
    return (
      <section className="tarjeta">
        <h2>DIN (declaración de ingreso)</h2>
        <dl className="datos-din">
          <dt>N° de DIN</dt><dd>{din.numero ?? <span className="tenue">—</span>}</dd>
          <dt>Fecha de aceptación</dt><dd>{din.fechaAceptacion ? fechaDia(din.fechaAceptacion) : <span className="tenue">—</span>}</dd>
          <dt>Tipo de cambio de Aduana</dt><dd>{din.tipoCambio ? textoTipoCambio(din.tipoCambio) : <span className="tenue">—</span>}</dd>
          <dt>FOB</dt><dd>{formatearMoneda(din.fob, d.moneda)}</dd>
          <dt>Flete</dt><dd>{formatearMoneda(din.flete, d.moneda)}</dd>
          <dt>Seguro</dt><dd>{formatearMoneda(din.seguro, d.moneda)}</dd>
          <dt>CIF</dt><dd>{formatearMoneda(din.cif, d.moneda)} <span className="tenue">({formatearPesos(din.cifPesos)})</span></dd>
          <dt>Derechos ad valorem ({String(din.derechosPorcentaje).replace('.', ',')} %)</dt><dd>{formatearPesos(din.derechos)}</dd>
          {din.otrosImpuestos > 0 && <><dt>Otros impuestos</dt><dd>{formatearPesos(din.otrosImpuestos)}</dd></>}
          <dt>IVA de importación</dt><dd>{formatearPesos(din.iva)}</dd>
        </dl>
        {d.estado === 'abierta' && d.din.pago && <p className="tenue chico">Con la DIN pagada sus datos ya no se cambian.</p>}
      </section>
    );
  }

  return (
    <section className="tarjeta">
      <h2>DIN (declaración de ingreso)</h2>
      <form className="formulario" onSubmit={guardar}>
        <div className="rejilla-3">
          <Campo etiqueta="N° de DIN" valor={f.numero} alCambiar={(numero) => cambiar({ numero })} maxLength={30} />
          <Campo etiqueta="Fecha de aceptación" type="date" valor={f.fechaAceptacion} alCambiar={(fechaAceptacion) => cambiar({ fechaAceptacion })} max={hoy()} />
          <Campo
            etiqueta={`Tipo de cambio de Aduana (pesos por ${sigla})`}
            inputMode="decimal"
            valor={f.tipoCambio}
            alCambiar={(tipoCambio) => cambiar({ tipoCambio })}
            error={f.tipoCambio && !(tc > 0) ? 'Indica un número mayor que cero' : undefined}
            ayuda="El que indica la DIN"
          />
          <Campo etiqueta={`FOB (${sigla})`} inputMode="decimal" valor={f.fob} alCambiar={(fob) => cambiar({ fob })} error={f.fob && Number.isNaN(leerDecimalMoneda(f.fob)) ? 'Número no válido' : undefined} />
          <Campo etiqueta={`Flete (${sigla})`} inputMode="decimal" valor={f.flete} alCambiar={(flete) => cambiar({ flete })} error={f.flete && Number.isNaN(leerDecimalMoneda(f.flete)) ? 'Número no válido' : undefined} />
          <Campo etiqueta={`Seguro (${sigla})`} inputMode="decimal" valor={f.seguro} alCambiar={(seguro) => cambiar({ seguro })} error={f.seguro && Number.isNaN(leerDecimalMoneda(f.seguro)) ? 'Número no válido' : undefined} />
          <div className="campo">
            <span className="etiqueta">CIF (calculado)</span>
            <strong className="valor-fijo">{formatearMoneda(cif, d.moneda)}</strong>
            <small className="campo-ayuda">{tc > 0 ? `${formatearPesos(cifPesos)} al tipo de cambio de Aduana` : 'Falta el tipo de cambio de Aduana'}</small>
          </div>
          <Campo
            etiqueta="Derechos ad valorem (%)"
            inputMode="decimal"
            valor={f.derechosPorcentaje}
            alCambiar={(derechosPorcentaje) => cambiar({ derechosPorcentaje })}
            ayuda="6 % general; 0 % si hay tratado de libre comercio"
          />
          <Campo
            etiqueta="Derechos (pesos)"
            inputMode="numeric"
            valor={manual.derechos ? f.derechos : String(derechosCalculados)}
            alCambiar={(t) => { setManual({ ...manual, derechos: true }); cambiar({ derechos: t }); }}
            ayuda={manual.derechos ? <button type="button" className="boton fantasma chico" onClick={() => setManual({ ...manual, derechos: false })}>Usar el calculado ({formatearPesos(derechosCalculados)})</button> : 'Calculado sobre el CIF en pesos'}
          />
          <Campo etiqueta="Otros impuestos (pesos)" inputMode="numeric" valor={f.otrosImpuestos} alCambiar={(otrosImpuestos) => cambiar({ otrosImpuestos })} ayuda="Van al costo, como los derechos" />
          <Campo
            etiqueta="IVA de importación (pesos)"
            inputMode="numeric"
            valor={manual.iva ? f.iva : String(ivaCalculado)}
            alCambiar={(t) => { setManual({ ...manual, iva: true }); cambiar({ iva: t }); }}
            ayuda={manual.iva ? <button type="button" className="boton fantasma chico" onClick={() => setManual({ ...manual, iva: false })}>Usar el calculado ({formatearPesos(ivaCalculado)})</button> : `${textoTasa(tasaIva)} sobre CIF más derechos`}
          />
        </div>
        <p className="tenue chico">Total a pagar en la DIN: {formatearPesos(derechos + aEntero(f.otrosImpuestos) + iva)}.</p>
        {cambiado && (
          <div className="acciones">
            <button type="button" className="boton secundario" onClick={() => { setF(formDin(d.din)); setManual({ derechos: false, iva: false }); setCambiado(false); }} disabled={ocupado}>Descartar</button>
            <button className="boton primario" disabled={ocupado || invalido}>Guardar la DIN</button>
          </div>
        )}
      </form>
    </section>
  );
}

/* ------------------------------------------------------------------ costeo */

function TablaCosteo({ importacion: d, editable, ocupado, alGuardarPesos }: {
  importacion: ImportacionDetalle;
  editable: boolean;
  ocupado: boolean;
  alGuardarPesos(pesos: { compraId: string; linea: number; peso: number | null }[]): Promise<boolean>;
}) {
  const lineas = d.prorrateo.lineas;
  const [pesos, setPesos] = useState<Record<string, string>>({});
  useEffect(() => {
    setPesos(Object.fromEntries(d.prorrateo.lineas.map((l) => [claveLinea(l), aTexto(l.peso)])));
  }, [d.prorrateo.lineas]);
  const cambiados = lineas.filter((l) => (pesos[claveLinea(l)] ?? '') !== aTexto(l.peso));
  const pesoInvalido = cambiados.some((l) => {
    const t = pesos[claveLinea(l)] ?? '';
    return t.trim() !== '' && !(leerDecimalMoneda(t) > 0);
  });

  if (lineas.length === 0) return <p className="vacio tenue">Sin productos todavía: vincula la factura del proveedor con sus líneas clasificadas como producto.</p>;

  const verPeso = d.criterio === 'peso';
  const total = (campo: keyof Pick<LineaProrrateo, 'costoFob' | 'fleteSeguro' | 'derechos' | 'gastos' | 'costoTotal'>) => lineas.reduce((s, l) => s + l[campo], 0);
  return (
    <>
      <div className="tabla-desplazable sin-marco">
        <table className="tabla compacta">
          <thead>
            <tr>
              <th>Producto</th>
              <th className="numero">Cantidad</th>
              {verPeso && <th className="numero">Peso (kg)</th>}
              <th className="numero">Costo FOB</th>
              <th className="numero">Flete y seguro</th>
              <th className="numero">Derechos</th>
              <th className="numero">Gastos</th>
              <th className="numero">Costo total</th>
              <th className="numero">Costo unitario</th>
              <th className="numero">Anterior</th>
            </tr>
          </thead>
          <tbody>
            {lineas.map((l) => (
              <tr key={claveLinea(l)}>
                <td>
                  <Link to={`/productos/${l.productoId}`}><strong>{l.producto.nombre}</strong></Link>
                  <div className="tenue chico">{l.producto.sku} · {formatearMoneda(l.valorOrigen, d.moneda)} en origen</div>
                </td>
                <td className="numero">{l.cantidad.toLocaleString('es-CL')}</td>
                {verPeso && (
                  <td className="numero">
                    {editable ? (
                      <input
                        className="corto"
                        inputMode="decimal"
                        aria-label={`Peso de ${l.producto.nombre} en kg`}
                        value={pesos[claveLinea(l)] ?? ''}
                        onChange={(e) => setPesos({ ...pesos, [claveLinea(l)]: e.target.value })}
                      />
                    ) : l.peso != null ? l.peso.toLocaleString('es-CL') : <span className="texto-peligro">Falta</span>}
                  </td>
                )}
                <td className="numero">{formatearPesos(l.costoFob)}</td>
                <td className="numero">{formatearPesos(l.fleteSeguro)}</td>
                <td className="numero">{formatearPesos(l.derechos)}</td>
                <td className="numero">{formatearPesos(l.gastos)}</td>
                <td className="numero"><strong>{formatearPesos(l.costoTotal)}</strong></td>
                <td className="numero"><strong>{formatearPesos(Math.round(l.costoUnitario))}</strong></td>
                <td className="numero">
                  {l.costoUnitarioAnterior != null ? formatearPesos(Math.round(l.costoUnitarioAnterior)) : <span className="tenue">—</span>}
                  {l.variacion != null && l.variacion !== 0 && (
                    <div className={`chico ${l.variacion > 0 ? 'texto-peligro' : 'texto-exito'}`}>{l.variacion > 0 ? '+' : ''}{l.variacion.toLocaleString('es-CL', { maximumFractionDigits: 1 })} %</div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
          {lineas.length > 1 && (
            <tfoot>
              <tr>
                <th colSpan={verPeso ? 3 : 2}>Total</th>
                <th className="numero">{formatearPesos(total('costoFob'))}</th>
                <th className="numero">{formatearPesos(total('fleteSeguro'))}</th>
                <th className="numero">{formatearPesos(total('derechos'))}</th>
                <th className="numero">{formatearPesos(total('gastos'))}</th>
                <th className="numero">{formatearPesos(total('costoTotal'))}</th>
                <th colSpan={2} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {editable && cambiados.length > 0 && (
        <div className="acciones encabezado-tabla">
          {pesoInvalido && <span className="texto-peligro chico">Los pesos deben ser números mayores que cero.</span>}
          <button
            className="boton primario chico"
            disabled={ocupado || pesoInvalido}
            onClick={() => alGuardarPesos(cambiados.map((l) => {
              const t = pesos[claveLinea(l)] ?? '';
              return { compraId: l.compraId, linea: l.linea, peso: t.trim() ? leerDecimalMoneda(t) : null };
            }))}
          >
            Guardar pesos
          </button>
        </div>
      )}
    </>
  );
}

/** Con qué lotes entrará cada producto que los controla. Se guardan antes de costear. */
function SeccionLotes({ importacion: d, editable, ocupado, alGuardar }: {
  importacion: ImportacionDetalle;
  editable: boolean;
  ocupado: boolean;
  alGuardar(lotes: { compraId: string; linea: number; lotes: ReturnType<typeof aEntradas> }[]): Promise<boolean>;
}) {
  const lineas = d.prorrateo.lineas.filter((l) => l.producto.controlLotes);
  const [cambios, setCambios] = useState<Record<string, LoteEscrito[]>>({});
  const unidades = (l: LineaProrrateo) => Math.round(l.cantidad * (l.producto.packCantidad ?? 1) * 1000) / 1000;
  const cambiadas = lineas.filter((l) => cambios[claveLinea(l)]);
  const malas = cambiadas.some((l) => cambios[claveLinea(l)].length > 0 && errorLotes(cambios[claveLinea(l)], unidades(l)));
  return (
    <section className="tarjeta">
      <h2>Lotes</h2>
      {editable && <p className="tenue chico">Indica en qué lotes llega cada producto. Entran al costear; lo que no indiques queda sin lote.</p>}
      {lineas.map((l) => (
        <div key={claveLinea(l)}>
          <strong>{l.producto.nombre}</strong> <span className="tenue">· {l.cantidad.toLocaleString('es-CL')}</span>
          {editable ? (
            <EditorLotes
              lotes={cambios[claveLinea(l)] ?? aEscritos(l.lotes)}
              alCambiar={(lotes) => setCambios({ ...cambios, [claveLinea(l)]: lotes })}
              total={unidades(l)}
              unidad={l.producto.packCantidad ? 'UN' : l.producto.unidad}
              de={l.producto.nombre}
            />
          ) : l.lotes?.length ? (
            l.lotes.map((x) => <div key={x.codigo} className="tenue chico">Lote {x.codigo}{x.vencimiento ? `, vence ${fechaDia(x.vencimiento)}` : ''}: {x.cantidad.toLocaleString('es-CL')}</div>)
          ) : (
            <div className="tenue chico">Sin lotes indicados</div>
          )}
        </div>
      ))}
      {editable && cambiadas.length > 0 && (
        <div className="acciones">
          <button type="button" className="boton secundario" disabled={ocupado} onClick={() => setCambios({})}>Descartar</button>
          <button
            type="button"
            className="boton primario"
            disabled={ocupado || malas}
            onClick={async () => {
              if (await alGuardar(cambiadas.map((l) => ({ compraId: l.compraId, linea: l.linea, lotes: aEntradas(cambios[claveLinea(l)]) })))) setCambios({});
            }}
          >
            Guardar lotes
          </button>
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ diálogos */

/** Elige un documento sin importación: facturas del mismo proveedor en la moneda de la importación, o gastos chilenos en pesos. */
function DialogoVincular({ importacion: d, alCerrar, alVincular }: { importacion: ImportacionDetalle; alCerrar(): void; alVincular(compraId: string): Promise<boolean> }) {
  const [texto, setTexto] = useState('');
  const [buscar, setBuscar] = useState('');
  const [enviando, setEnviando] = useState('');
  useEffect(() => {
    const espera = setTimeout(() => setBuscar(texto.trim()), 250);
    return () => clearTimeout(espera);
  }, [texto]);
  const lista = useQuery({
    queryKey: ['compras', 'sin-importacion', buscar],
    queryFn: async () => (await api.get<Compra[]>('/compras', { params: { sinImportacion: 1, buscar: buscar || undefined, limite: 100 } })).data,
  });
  const vigentes = (lista.data ?? []).filter((c) => c.estado !== 'anulada' && c.estado !== 'reclamada' && c.tipo !== 'nota_credito');
  const mercaderia = vigentes.filter((c) => c.proveedor?.id === d.proveedor.id && (c.moneda ?? 'CLP') === d.moneda);
  const gastos = vigentes.filter((c) => esPesos(c.moneda) && !c.proveedor?.extranjero && c.proveedor?.id !== d.proveedor.id);

  const vincular = async (compraId: string) => {
    setEnviando(compraId);
    if (await alVincular(compraId)) alCerrar();
    else setEnviando('');
  };

  const filas = (compras: Compra[], vacio: string) =>
    compras.length === 0 ? (
      <p className="tenue chico">{vacio}</p>
    ) : (
      <table className="tabla compacta">
        <thead><tr><th>Documento</th><th>Proveedor</th><th className="numero">Total</th><th /></tr></thead>
        <tbody>
          {compras.map((c) => (
            <tr key={c.id}>
              <td>
                <strong>{nombreCompra(c.tipo, c.folio)}</strong>
                <div className="tenue chico">{fechaDia(c.fechaEmision)} · {ESTADOS_COMPRA[c.estado]?.texto ?? c.estado}</div>
              </td>
              <td>{c.proveedor?.razonSocial}</td>
              <td className="numero">{!esPesos(c.moneda) && c.totalOrigen != null ? formatearMoneda(c.totalOrigen, c.moneda) : formatearPesos(c.total)}</td>
              <td className="numero"><button type="button" className="boton secundario chico" onClick={() => vincular(c.id)} disabled={!!enviando}>{enviando === c.id ? 'Vinculando…' : 'Vincular'}</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    );

  return (
    <Modal titulo="Vincular documento" alCerrar={alCerrar} ancho>
      <div className="formulario">
        <input type="search" placeholder="Buscar por proveedor, RUT o folio…" aria-label="Buscar documentos" value={texto} onChange={(e) => setTexto(e.target.value)} />
        {lista.error && <Aviso tipo="error">{mensajeError(lista.error)}</Aviso>}
        {lista.isLoading ? (
          <p className="tenue">Cargando documentos…</p>
        ) : (
          <>
            <h3 className="subtitulo">Mercadería de {d.proveedor.razonSocial} en {siglaMoneda(d.moneda)}</h3>
            {filas(mercaderia, `No hay facturas de ${d.proveedor.razonSocial} en ${siglaMoneda(d.moneda)} sin importación.`)}
            <h3 className="subtitulo">Gastos de internación (en pesos)</h3>
            {filas(gastos, buscar ? 'Ningún documento en pesos coincide.' : 'No hay documentos en pesos sin importación.')}
            <p className="tenue chico">Si ya aceptaste un documento que ingresó mercadería al stock, no se puede vincular: vincúlalo antes de aceptarlo.</p>
          </>
        )}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cerrar</button>
        </div>
      </div>
    </Modal>
  );
}

function DialogoPagoDin({ importacion: d, alCerrar, alListo }: { importacion: ImportacionDetalle; alCerrar(): void; alListo(x: ImportacionDetalle): Promise<void> }) {
  const [fecha, setFecha] = useState(hoy());
  const [cuentaId, setCuentaId] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const total = d.din.derechos + d.din.otrosImpuestos + d.din.iva;
  const pagar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<ImportacionDetalle>(`/importaciones/${d.id}/pago-din`, { fecha, cuentaTesoreriaId: cuentaId || undefined });
      await alListo(data);
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo="Registrar pago de la DIN" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={pagar}>
        <dl className="totales">
          <dt>Derechos</dt><dd>{formatearPesos(d.din.derechos)}</dd>
          {d.din.otrosImpuestos > 0 && <><dt>Otros impuestos</dt><dd>{formatearPesos(d.din.otrosImpuestos)}</dd></>}
          <dt>IVA de importación</dt><dd>{formatearPesos(d.din.iva)}</dd>
          <dt><strong>Total</strong></dt><dd><strong>{formatearPesos(total)}</strong></dd>
        </dl>
        <div className="rejilla-2">
          <Campo etiqueta="Fecha de pago" type="date" valor={fecha} alCambiar={setFecha} required max={hoy()} />
          <SelectorCuentaTesoreria etiqueta="Sale desde" valor={cuentaId} alCambiar={setCuentaId} opcional="La cuenta bancaria principal" />
        </div>
        <p className="tenue chico">
          Los derechos y otros impuestos se suman al costo de la mercadería; el IVA queda como crédito fiscal en el F29 del mes del pago (línea 535). Después del pago, los datos de la DIN no se cambian.
        </p>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando || total <= 0}>{enviando ? 'Registrando…' : `Registrar pago de ${formatearPesos(total)}`}</button>
        </div>
      </form>
    </Modal>
  );
}

function DialogoCostear({ importacion: d, alCerrar, alListo }: { importacion: ImportacionDetalle; alCerrar(): void; alListo(x: ImportacionDetalle): Promise<void> }) {
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const costear = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<ImportacionDetalle>(`/importaciones/${d.id}/costear`);
      await alListo(data);
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Costear la ${nombreImportacion(d).toLowerCase()}`} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={costear}>
        <p>
          Entran <strong>{formatearPesos(d.resumen.total)}</strong> al inventario de {d.sucursal.nombre} y mercaderías en tránsito queda en cero. Cada producto entra con su costo unitario
          final, que se promedia con el stock que ya tenía:
        </p>
        <ul className="lista-advertencias">
          {d.prorrateo.lineas.map((l) => (
            <li key={claveLinea(l)}>
              <strong>{l.producto.nombre}</strong>: {l.cantidad.toLocaleString('es-CL')} a {formatearPesos(Math.round(l.costoUnitario))} c/u ({formatearPesos(l.costoTotal)})
            </li>
          ))}
        </ul>
        <p className="tenue chico">Después de costearla no se pueden vincular más documentos: un gasto que llegue después se registra como gasto normal.</p>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Costeando…' : 'Costear'}</button>
        </div>
      </form>
    </Modal>
  );
}

function DialogoAnular({ importacion: d, alCerrar, alListo }: { importacion: ImportacionDetalle; alCerrar(): void; alListo(x: ImportacionDetalle): Promise<void> }) {
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const anular = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<ImportacionDetalle>(`/importaciones/${d.id}/anular`, { motivo: motivo.trim() });
      await alListo(data);
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Anular la ${nombreImportacion(d).toLowerCase()}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={anular}>
        <p className="tenue">La importación queda anulada y no se puede deshacer. Solo se puede anular mientras la DIN no esté pagada.</p>
        <Campo etiqueta="Motivo" valor={motivo} alCambiar={setMotivo} required minLength={3} maxLength={200} />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton peligro" disabled={enviando}>{enviando ? 'Anulando…' : 'Anular'}</button>
        </div>
      </form>
    </Modal>
  );
}
