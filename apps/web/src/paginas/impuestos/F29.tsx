import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { Link, useParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { useImpuestos } from '../../impuestos';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { type Confirmacion, useConfirmar } from '../../componentes/Confirmar';
import { fechaDia, fechaHora, rutVisible } from '../../formato';
import { hoy } from '../contabilidad/tipos';
import Modal from '../../componentes/Modal';
import { aEntero, SelectorCuentaTesoreria } from '../tesoreria/comun';
import { nombreCompra, USOS_IVA, type TipoCompra, type UsoIva } from '../compras/tipos';
import { EncabezadoImpresion, EnlaceDocumento } from './comun';
import {
  CODIGO_CANTIDAD,
  CODIGO_TASA_PPM,
  CODIGO_TOTAL_A_PAGAR,
  CODIGOS_QUE_RESTAN,
  CODIGOS_TOTAL,
  ESTADOS_DECLARACION,
  esPeriodo,
  nombreMes,
  SECCIONES_F29,
  textoAdvertencia,
  type DeclaracionF29,
  type DocumentoLineaF29,
  type LineaF29,
} from './tipos';

const CODIGOS_DE_CANTIDAD = new Set(Object.values(CODIGO_CANTIDAD));
const esCantidad = (codigo: number | null) => codigo !== null && CODIGOS_DE_CANTIDAD.has(codigo);
const numero = (n: number) => n.toLocaleString('es-CL', { maximumFractionDigits: 3 });

/** Las líneas agrupadas como en el formulario: cada sección con sus códigos en orden; lo que sobre, al final. */
function agrupar(lineas: LineaF29[]) {
  const usadas = new Set<LineaF29>();
  const secciones = SECCIONES_F29.map((s) => {
    const propias = s.seccion
      ? lineas.filter((l) => l.seccion === s.seccion)
      : lineas.filter((l) => l.seccion !== 'ila' && s.codigos.includes(l.codigo)).sort((a, b) => s.codigos.indexOf(a.codigo) - s.codigos.indexOf(b.codigo));
    propias.forEach((l) => usadas.add(l));
    return { titulo: s.titulo, lineas: propias };
  });
  const otras = lineas.filter((l) => !usadas.has(l));
  if (otras.length) secciones.push({ titulo: 'Otras líneas', lineas: otras });
  return secciones.filter((s) => s.lineas.length > 0);
}

/**
 * Propuesta del formulario 29 de un mes, con la apariencia del formulario del SII. Cada línea se despliega para ver
 * los documentos de los que sale. La declaración se presenta en sii.cl: aquí se anota el folio y luego el pago.
 */
export default function F29() {
  const { periodo = '' } = useParams();
  const { yo, puede } = useAuth();
  const qc = useQueryClient();
  const { confirmar, preguntar } = useConfirmar();
  const gestionar = puede('impuestos.gestionar');
  const impuestos = useImpuestos();
  const [dialogo, setDialogo] = useState<'presentar' | 'pagar' | 'remanente' | 'anticipo' | 'reembolso' | 'uso-iva' | 'ila' | null>(null);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const consulta = useQuery({
    queryKey: ['impuestos', 'f29', periodo],
    queryFn: async () => (await api.get<DeclaracionF29>(`/impuestos/f29/${periodo}`)).data,
    enabled: esPeriodo(periodo),
    retry: (n, e) => !(isAxiosError(e) && e.response?.status === 404) && n < 1,
  });
  const noExiste = isAxiosError(consulta.error) && consulta.error.response?.status === 404;
  const d = consulta.data;

  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['impuestos'] });
  };
  const accion = async (ruta: string, aviso?: Confirmacion) => {
    if (aviso && !(await confirmar(aviso))) return;
    setError('');
    setOcupado(true);
    try {
      await api.post(`/impuestos/f29/${periodo}/${ruta}`);
      await refrescar();
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };

  const anularReembolso = async (id: string) => {
    const motivo = await preguntar({ titulo: '¿Anular este reembolso?', etiqueta: 'Motivo', valor: '', accion: 'Anular', peligro: true, detalle: 'Se reversa su asiento y vuelve a quedar por recibir.' });
    if (!motivo) return;
    setError('');
    try {
      await api.post(`/impuestos/reembolsos-anticipo/${id}/anular`, { motivo });
      await refrescar();
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  if (!esPeriodo(periodo)) return <div className="pagina"><Aviso tipo="error">El período no es válido.</Aviso></div>;

  const totalAPagar = d?.lineas.find((l) => l.codigo === CODIGO_TOTAL_A_PAGAR)?.monto ?? 0;
  const remanenteActual = d?.lineas.find((l) => l.codigo === 504)?.monto ?? 0;
  const conAnticipo = !!d?.lineas.some((l) => l.codigo === 543);
  // Con ventas exentas y afectas, o si ya hay compras de uso común, importa para qué se usa cada compra.
  const conUsoComun = !!d && (d.lineas.some((l) => l.clave?.startsWith('uso_comun')) || d.advertencias.some((a) => textoAdvertencia(a).includes('uso común')));
  const conIla = !!d && (d.lineas.some((l) => l.seccion === 'ila') || d.advertencias.some((a) => textoAdvertencia(a).includes('ILA')));
  const estado = d ? ESTADOS_DECLARACION[d.estado] ?? { texto: d.estado, tono: 'neutra' as const } : null;

  return (
    <div className="pagina pagina-ancha imprimible">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga no-imprimir"><Link to="/impuestos">Impuestos</Link></p>
          <h1>
            Formulario 29 · {nombreMes(periodo)} {estado && <span className={`insignia ${estado.tono}`}>{estado.texto}</span>}
          </h1>
          {d?.calculadaEn && <p className="tenue chico">Calculado el {fechaHora(d.calculadaEn)}</p>}
        </div>
        {d && (
          <div className="acciones-linea no-imprimir">
            <button className="boton secundario" onClick={() => window.print()}>Imprimir</button>
            {gestionar && d.estado === 'borrador' && (
              <>
                <button className="boton secundario" onClick={() => accion('calcular')} disabled={ocupado}>{ocupado ? 'Recalculando…' : 'Recalcular'}</button>
                <button className="boton secundario" onClick={() => setDialogo('remanente')}>Ingresar remanente</button>
                {(conAnticipo || impuestos.adicionales.some((i) => i.activo && i.tratamiento === 'anticipo')) && <button className="boton secundario" onClick={() => setDialogo('anticipo')}>IVA anticipado</button>}
                {conUsoComun && <button className="boton secundario" onClick={() => setDialogo('uso-iva')}>IVA de uso común</button>}
                {conIla && <button className="boton secundario" onClick={() => setDialogo('ila')}>ILA</button>}
                <button className="boton primario" onClick={() => setDialogo('presentar')}>Marcar como presentada</button>
              </>
            )}
            {gestionar && d.estado === 'presentada' && <button className="boton primario" onClick={() => setDialogo('pagar')}>Registrar pago</button>}
            {gestionar && (d.estado === 'presentada' || d.estado === 'pagada') && (
              <button className="boton secundario" onClick={() => accion('rectificar', {
                titulo: `¿Rectificar el F29 de ${nombreMes(periodo)}?`,
                detalle: 'Se crea una propuesta nueva para corregirla; la declaración actual queda como rectificada cuando presentes la nueva.',
                accion: 'Rectificar',
              })} disabled={ocupado}>
                Rectificar
              </button>
            )}
          </div>
        )}
      </header>
      {yo && <EncabezadoImpresion titulo="Propuesta de formulario 29" periodo={periodo} razonSocial={yo.empresa.razonSocial} rut={rutVisible(yo.empresa.rut)} />}
      {error && <Aviso tipo="error">{error}</Aviso>}
      {consulta.error && !noExiste && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}

      {noExiste && (
        <section className="tarjeta">
          <p>Todavía no hay una propuesta de F29 para {nombreMes(periodo)}.</p>
          {gestionar && (
            <div className="acciones-linea">
              <button className="boton primario" onClick={() => accion('calcular')} disabled={ocupado}>{ocupado ? 'Calculando…' : 'Calcular la propuesta'}</button>
            </div>
          )}
        </section>
      )}
      {consulta.isLoading && <p className="tenue">Cargando…</p>}

      {d && (
        <>
          {d.advertencias.map((a, i) => <Aviso key={i} tipo="practica">{textoAdvertencia(a)}</Aviso>)}
          {d.rectificaId && <Aviso tipo="info">Esta propuesta rectifica una declaración ya presentada de este mes.</Aviso>}
          {d.estado === 'borrador' && (
            <Aviso tipo="info">
              Revisa la propuesta y preséntala en sii.cl con tu clave tributaria. Luego vuelve y márcala como presentada con el folio que te entrega el SII.
            </Aviso>
          )}

          {(d.presentadaEn || d.pagadaEn) && (
            <section className="tarjeta datos-fijos">
              {d.folio !== null && <div><span className="tenue chico">Folio SII</span><strong>{d.folio}</strong></div>}
              {d.presentadaEn && <div><span className="tenue chico">Presentada</span><strong>{fechaDia(d.presentadaEn.slice(0, 10))}</strong>{d.presentadaPor && <span className="tenue chico">por {d.presentadaPor}</span>}</div>}
              {d.pagadaEn && <div><span className="tenue chico">Pagada</span><strong>{fechaDia(d.pagadaEn.slice(0, 10))}</strong></div>}
              {d.montoPagado !== null && <div><span className="tenue chico">Monto pagado</span><strong>{formatearPesos(d.montoPagado)}</strong></div>}
              {d.asientoId && <div className="no-imprimir"><span className="tenue chico">Contabilidad</span><Link to={`/contabilidad/asientos/${d.asientoId}`}>Ver asiento del pago</Link></div>}
            </section>
          )}

          {d.devolucionAnticipo && (
            <section className="tarjeta no-imprimir">
              <div className="tarjeta-encabezado">
                <h2>Devolución de IVA anticipado</h2>
                {gestionar && d.devolucionAnticipo.pendiente > 0 && <button className="boton secundario" onClick={() => setDialogo('reembolso')}>Registrar reembolso</button>}
              </div>
              <p className="tenue">
                Pediste {formatearPesos(d.devolucionAnticipo.solicitada)} (código 558).{' '}
                {d.devolucionAnticipo.pendiente > 0 ? `Faltan ${formatearPesos(d.devolucionAnticipo.pendiente)} por recibir del SII.` : 'El SII ya la reembolsó completa.'}
              </p>
              {d.devolucionAnticipo.reembolsos.length > 0 && (
                <div className="tabla-ancha">
                  <table className="tabla compacta">
                    <thead><tr><th scope="col">Fecha</th><th scope="col">Cuenta</th><th scope="col" className="numero">Recibido</th><th scope="col" className="numero">Reajuste</th><th /></tr></thead>
                    <tbody>
                      {d.devolucionAnticipo.reembolsos.map((r) => (
                        <tr key={r.id}>
                          <td>{fechaDia(r.fecha)}</td>
                          <td>{r.cuenta}</td>
                          <td className="numero">{formatearPesos(r.monto)}</td>
                          <td className="numero">{r.reajuste ? formatearPesos(r.reajuste) : '—'}</td>
                          <td className="numero">
                            {r.asientoId && <Link to={`/contabilidad/asientos/${r.asientoId}`}>Ver asiento</Link>}
                            {gestionar && <> <button type="button" className="boton fantasma chico" onClick={() => anularReembolso(r.id)}>Anular</button></>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          <div className="formulario-29">
            {agrupar(d.lineas).map((s) => (
              <section key={s.titulo} className="tarjeta sin-relleno seccion-f29">
                <h2 className="encabezado-tabla">{s.titulo}</h2>
                <table className="tabla compacta tabla-f29">
                  <thead>
                    <tr>
                      <th scope="col" className="col-codigo">Código</th>
                      <th scope="col">Glosa</th>
                      <th scope="col" className="numero col-cantidad">Cantidad</th>
                      <th scope="col" className="numero col-monto">Monto</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.lineas.map((l, i) => <FilaLinea key={`${l.codigo ?? 'x'}-${i}`} linea={l} periodo={periodo} />)}
                  </tbody>
                </table>
              </section>
            ))}
            {d.lineas.length === 0 && <p className="vacio tenue">La propuesta no tiene líneas.</p>}
          </div>
        </>
      )}

      {d && dialogo === 'presentar' && <DialogoPresentar periodo={periodo} total={totalAPagar} alCerrar={() => setDialogo(null)} alListo={refrescar} />}
      {d && dialogo === 'pagar' && <DialogoPago periodo={periodo} total={totalAPagar} alCerrar={() => setDialogo(null)} alListo={refrescar} />}
      {d && dialogo === 'anticipo' && <DialogoAnticipo periodo={periodo} lineas={d.lineas} alCerrar={() => setDialogo(null)} alListo={refrescar} />}
      {d?.devolucionAnticipo && dialogo === 'reembolso' && <DialogoReembolso periodo={periodo} pendiente={d.devolucionAnticipo.pendiente} alCerrar={() => setDialogo(null)} alListo={refrescar} />}
      {d && dialogo === 'uso-iva' && <DialogoUsoIva periodo={periodo} lineas={d.lineas} alCerrar={() => setDialogo(null)} alListo={refrescar} />}
      {d && dialogo === 'ila' && <DialogoIla periodo={periodo} lineas={d.lineas} alCerrar={() => setDialogo(null)} alListo={refrescar} />}
      {d && dialogo === 'remanente' && <DialogoRemanente periodo={periodo} actual={remanenteActual} alCerrar={() => setDialogo(null)} alListo={refrescar} />}
    </div>
  );
}

/** Una línea del formulario. Si sale de documentos, un clic despliega el detalle (que se pide aparte a la API). */
function FilaLinea({ linea: l, periodo }: { linea: LineaF29; periodo: string }) {
  const [abierta, setAbierta] = useState(false);
  const conDocumentos = l.origen.tipo === 'documentos' || (l.documentos?.length ?? 0) > 0;
  const restan = l.codigo !== null && CODIGOS_QUE_RESTAN.has(l.codigo);
  const total = l.codigo !== null && CODIGOS_TOTAL.has(l.codigo);
  const codigoCantidad = l.codigoCantidad ?? (l.codigo !== null ? CODIGO_CANTIDAD[l.codigo] : undefined);

  let monto: string;
  if (l.codigo === CODIGO_TASA_PPM || l.clave?.endsWith('_porcentaje')) monto = `${numero(l.monto)} %`;
  else if (esCantidad(l.codigo)) monto = numero(l.monto);
  else monto = `${restan && l.monto ? '− ' : ''}${formatearPesos(Math.abs(l.monto))}`;

  return (
    <>
      <tr className={`${total ? 'fila-total-f29' : ''}${l.codigo === null ? ' fila-informativa' : ''}`}>
        <td className="col-codigo">{l.codigo !== null ? <span className="codigo-f29">{l.codigo}</span> : <span className="tenue">—</span>}</td>
        <td>
          {conDocumentos ? (
            <button type="button" className="enlace-boton" aria-expanded={abierta} onClick={() => setAbierta(!abierta)}>
              <span className="no-imprimir" aria-hidden="true">{abierta ? '▾' : '▸'} </span>{l.glosa}
            </button>
          ) : (
            l.glosa
          )}
          {restan && !/resta/i.test(l.glosa) && <span className="tenue chico"> (se resta)</span>}
          {l.origen.tipo === 'manual' && <span className="insignia neutra">Ingresado a mano</span>}
          {l.origen.detalle && <div className="tenue chico">{l.origen.detalle}</div>}
        </td>
        <td className="numero col-cantidad">
          {l.cantidad !== undefined && l.cantidad !== null ? (
            <>
              {numero(l.cantidad)}
              {codigoCantidad && <div className="tenue chico">cód. {codigoCantidad}</div>}
            </>
          ) : null}
        </td>
        <td className="numero col-monto">{total ? <strong>{monto}</strong> : monto}</td>
      </tr>
      {abierta && (
        <tr className="fila-detalle">
          <td colSpan={4}><DetalleLinea linea={l} periodo={periodo} /></td>
        </tr>
      )}
    </>
  );
}

function DetalleLinea({ linea, periodo }: { linea: LineaF29; periodo: string }) {
  const consulta = useQuery({
    queryKey: ['impuestos', 'f29', periodo, 'linea', linea.codigo],
    queryFn: async () => (await api.get<{ documentos: DocumentoLineaF29[] }>(`/impuestos/f29/${periodo}/lineas/${linea.codigo}`)).data.documentos,
    enabled: linea.codigo !== null,
  });
  const documentos = linea.codigo === null ? linea.documentos ?? [] : consulta.data;
  if (consulta.error) return <div className="detalle-f29"><Aviso tipo="error">{mensajeError(consulta.error)}</Aviso></div>;
  if (!documentos) return <div className="detalle-f29"><p className="tenue chico">Cargando documentos…</p></div>;
  if (!documentos.length) return <div className="detalle-f29"><p className="tenue chico">No hay documentos en esta línea.</p></div>;
  const conFecha = documentos.some((x) => x.fecha);
  const conContraparte = documentos.some((x) => x.razonSocial || x.rut);
  const suma = documentos.reduce((t, x) => t + x.monto, 0);
  return (
    <div className="detalle-f29">
      <table className="tabla compacta">
        <thead>
          <tr>
            <th scope="col">Documento</th>
            {conFecha && <th scope="col">Fecha</th>}
            {conContraparte && <th scope="col">Cliente o proveedor</th>}
            <th scope="col" className="numero">Monto</th>
          </tr>
        </thead>
        <tbody>
          {documentos.map((x, i) => (
            <tr key={`${x.id}-${i}`}>
              <td>
                <EnlaceDocumento tipo={x.tipo} id={x.id} enlace={x.enlace} tipoDte={x.tipoDte} folio={x.folio} texto={!x.tipoDte && x.tipo === 'venta' ? 'Venta sin documento electrónico' : undefined} />
              </td>
              {conFecha && <td>{x.fecha ? fechaDia(x.fecha.slice(0, 10)) : ''}</td>}
              {conContraparte && <td>{x.razonSocial ?? ''} {x.rut && <span className="tenue chico">{rutVisible(x.rut)}</span>}</td>}
              <td className="numero">{formatearPesos(x.monto)}</td>
            </tr>
          ))}
        </tbody>
        {documentos.length > 1 && (
          <tfoot>
            <tr>
              <th scope="row" colSpan={1 + (conFecha ? 1 : 0) + (conContraparte ? 1 : 0)}>{documentos.length.toLocaleString('es-CL')} documentos</th>
              <th role="cell" className="numero">{formatearPesos(suma)}</th>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

function DialogoPresentar({ periodo, total, alCerrar, alListo }: { periodo: string; total: number; alCerrar(): void; alListo(): Promise<void> }) {
  const [folio, setFolio] = useState('');
  const [fecha, setFecha] = useState(hoy());
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      await api.post(`/impuestos/f29/${periodo}/presentar`, { folio: folio.trim(), fecha });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Marcar como presentado el F29 de ${nombreMes(periodo)}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <Aviso tipo="info">Preséntala en sii.cl con tu clave. ERP-IA no guarda tu clave tributaria.</Aviso>
        <p className="tenue">Total a pagar según la propuesta (código 91): <strong>{formatearPesos(total)}</strong>. Si al presentarla cambiaste algún monto, rectifícala después para que ERP-IA quede igual que el SII.</p>
        <div className="rejilla-2">
          <Campo etiqueta="Folio del SII" valor={folio} alCambiar={(v) => setFolio(v.replace(/\D/g, ''))} inputMode="numeric" required maxLength={20} ayuda="Aparece en el comprobante de la declaración" />
          <Campo etiqueta="Fecha de presentación" type="date" valor={fecha} alCambiar={setFecha} required max={hoy()} />
        </div>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando || !folio}>{enviando ? 'Guardando…' : 'Marcar como presentada'}</button>
        </div>
      </form>
    </Modal>
  );
}

function DialogoPago({ periodo, total, alCerrar, alListo }: { periodo: string; total: number; alCerrar(): void; alListo(): Promise<void> }) {
  const [fecha, setFecha] = useState(hoy());
  const [monto, setMonto] = useState(String(total));
  const [cuentaId, setCuentaId] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const valor = aEntero(monto);
  const diferencia = valor - total;
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (valor < 0) return setError('Indica el monto pagado');
    if (!cuentaId) return setError('Elige la cuenta desde donde pagaste');
    setError('');
    setEnviando(true);
    try {
      await api.post(`/impuestos/f29/${periodo}/pagar`, { fecha, monto: valor, cuentaTesoreriaId: cuentaId });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Registrar el pago del F29 de ${nombreMes(periodo)}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <div className="rejilla-2">
          <Campo etiqueta="Fecha de pago" type="date" valor={fecha} alCambiar={setFecha} required max={hoy()} />
          <Campo etiqueta="Monto pagado" inputMode="numeric" valor={monto} alCambiar={setMonto} required ayuda={`Total a pagar (código 91): ${formatearPesos(total)}`} />
        </div>
        <SelectorCuentaTesoreria etiqueta="Pagado desde" valor={cuentaId} alCambiar={setCuentaId} />
        {diferencia > 0 && <Aviso tipo="practica">Pagaste {formatearPesos(diferencia)} más que el total: se registra como multas, intereses y reajustes fiscales.</Aviso>}
        {diferencia < 0 && <Aviso tipo="practica">Pagaste {formatearPesos(-diferencia)} menos que el total: la diferencia se registra en la cuenta de multas e intereses fiscales. Revisa que el monto esté bien.</Aviso>}
        <p className="tenue chico">Se registra el asiento del pago: se cierran el IVA débito y crédito, las retenciones, el ILA y el PPM, y sale el dinero de la cuenta elegida.</p>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Registrando…' : `Registrar pago de ${formatearPesos(valor)}`}</button>
        </div>
      </form>
    </Modal>
  );
}

interface CompraConIva {
  id: string;
  tipo: TipoCompra;
  folio: number | null;
  fecha: string;
  razonSocial: string;
  iva: number;
  usoIva: UsoIva;
  estado: string;
}

/** Para qué se usa cada compra del mes, y el porcentaje de crédito si el contador usa otro. */
function DialogoUsoIva({ periodo, lineas, alCerrar, alListo }: { periodo: string; lineas: LineaF29[]; alCerrar(): void; alListo(): Promise<void> }) {
  const { puede } = useAuth();
  const linea = lineas.find((l) => l.clave === 'uso_comun_porcentaje');
  const [usos, setUsos] = useState<Record<string, UsoIva>>({});
  const [manual, setManual] = useState(linea?.origen.tipo === 'manual' ? String(linea.monto).replace('.', ',') : '');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const consulta = useQuery({
    queryKey: ['impuestos', 'f29', periodo, 'uso-iva'],
    queryFn: async () => (await api.get<{ datos: CompraConIva[] }>(`/impuestos/f29/${periodo}/uso-iva`)).data.datos,
  });
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const porcentaje = manual.trim() ? Number(manual.replace(',', '.')) : null;
    if (porcentaje !== null && !(porcentaje >= 0 && porcentaje <= 100)) return setError('El porcentaje va de 0 a 100');
    setError('');
    setEnviando(true);
    try {
      for (const c of consulta.data ?? []) if (usos[c.id] && usos[c.id] !== c.usoIva) await api.put(`/compras/${c.id}/uso-iva`, { uso: usos[c.id] });
      // Guardar el porcentaje también recalcula la propuesta con los usos nuevos.
      await api.put(`/impuestos/f29/${periodo}/proporcion`, { porcentaje: porcentaje === null ? null : Math.round(porcentaje * 10) / 10 });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      await consulta.refetch();
      setEnviando(false);
    }
  };
  return (
    <Modal titulo="IVA de uso común" alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">Indica para qué se usa cada compra. Lo que sirve a la vez para ventas con IVA y exentas (arriendo, luz, contador) es de uso común: da crédito en la proporción de tus ventas con IVA. Lo de ventas exentas no da crédito.</p>
        {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
        {consulta.isLoading && <p className="tenue">Cargando compras…</p>}
        {consulta.data && !consulta.data.length && <p className="tenue">No hay compras con IVA en este mes.</p>}
        {!!consulta.data?.length && (
          <div className="tabla-ancha">
            <table className="tabla compacta">
              <thead><tr><th scope="col">Documento</th><th scope="col" className="numero">IVA</th><th scope="col">Se usa para</th></tr></thead>
              <tbody>
                {consulta.data.map((c) => (
                  <tr key={c.id}>
                    <td>
                      {c.razonSocial}
                      <div className="tenue chico">{nombreCompra(c.tipo, c.folio)} · {fechaDia(c.fecha)}{c.estado === 'por_revisar' ? ' · por revisar: aún no cuenta' : ''}</div>
                    </td>
                    <td className="numero">{formatearPesos(c.iva)}</td>
                    <td>
                      <select aria-label={`Uso de ${nombreCompra(c.tipo, c.folio)} de ${c.razonSocial}`} value={usos[c.id] ?? c.usoIva} disabled={!puede('compras.editar')} onChange={(e) => setUsos({ ...usos, [c.id]: e.target.value as UsoIva })}>
                        {Object.entries(USOS_IVA).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Campo etiqueta="Porcentaje de crédito (opcional)" inputMode="decimal" valor={manual} alCambiar={setManual} ayuda="Vacío: se calcula con tus ventas acumuladas del año. Úsalo si tu contador determinó otro." />
        <p className="tenue chico">Las próximas compras al mismo proveedor toman el mismo uso.</p>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando || !consulta.data}>{enviando ? 'Guardando…' : 'Guardar y recalcular'}</button>
        </div>
      </form>
    </Modal>
  );
}

/** El SII depositó la devolución pedida: entra al banco y baja la cuenta del IVA anticipado. */
function DialogoReembolso({ periodo, pendiente, alCerrar, alListo }: { periodo: string; pendiente: number; alCerrar(): void; alListo(): Promise<void> }) {
  const qc = useQueryClient();
  const [id] = useState(() => crypto.randomUUID());
  const [fecha, setFecha] = useState(hoy());
  const [monto, setMonto] = useState(String(pendiente));
  const [reajuste, setReajuste] = useState<string | null>(null);
  const [cuentaId, setCuentaId] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const valor = aEntero(monto);
  // Lo que pasa de lo pedido es reajuste, salvo que se escriba otro.
  const deReajuste = reajuste === null ? Math.max(0, valor - pendiente) : reajuste.trim() ? aEntero(reajuste) : 0;
  const queda = pendiente - (valor - deReajuste);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (!(valor > 0)) return setError('Indica el monto recibido');
    if (!cuentaId) return setError('Elige la cuenta donde llegó el dinero');
    setError('');
    setEnviando(true);
    try {
      await api.post(`/impuestos/f29/${periodo}/reembolsos`, { id, fecha, monto: valor, reajuste: deReajuste, cuentaTesoreriaId: cuentaId });
      await qc.invalidateQueries({ queryKey: ['tesoreria'] });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo="Registrar el reembolso del SII" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <div className="rejilla-2">
          <Campo etiqueta="Fecha del depósito" type="date" valor={fecha} alCambiar={setFecha} required max={hoy()} />
          <Campo etiqueta="Monto recibido" inputMode="numeric" valor={monto} alCambiar={setMonto} required ayuda={`Por recibir: ${formatearPesos(pendiente)}`} />
        </div>
        <Campo etiqueta="De eso, reajuste" inputMode="numeric" valor={reajuste ?? String(deReajuste)} alCambiar={setReajuste} ayuda="Lo que el SII agrega sobre lo que pediste" />
        <SelectorCuentaTesoreria etiqueta="Llegó a" valor={cuentaId} alCambiar={setCuentaId} />
        {queda > 0 && valor > 0 && <Aviso tipo="practica">Quedarán {formatearPesos(queda)} por recibir.</Aviso>}
        <p className="tenue chico">El dinero entra a la cuenta elegida y baja el IVA anticipado en la contabilidad. En Bancos, concilia el depósito de la cartola con este reembolso.</p>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Registrando…' : 'Registrar reembolso'}</button>
        </div>
      </form>
    </Modal>
  );
}

function DialogoAnticipo({ periodo, lineas, alCerrar, alListo }: { periodo: string; lineas: DeclaracionF29['lineas']; alCerrar(): void; alListo(): Promise<void> }) {
  const manual = (codigo: number) => {
    const l = lineas.find((x) => x.codigo === codigo && x.origen.tipo === 'manual');
    return l ? String(l.monto) : '';
  };
  const [remanente, setRemanente] = useState(manual(557));
  const [devolucion, setDevolucion] = useState(manual(558));
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      await api.put(`/impuestos/f29/${periodo}/anticipo`, { remanente: remanente.trim() ? aEntero(remanente) : null, devolucion: devolucion.trim() ? aEntero(devolucion) : null });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo="IVA anticipado de harina y carne" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">El anticipo de las facturas del mes se suma solo. Completa esto si traías un remanente de antes de usar ERP-IA o si pediste su devolución al SII.</p>
        <Campo etiqueta="Remanente del mes anterior (código 557)" inputMode="numeric" valor={remanente} alCambiar={setRemanente} placeholder="Calculado por ERP-IA" ayuda="Vacío: se usa el del F29 anterior, reajustado por la UTM" />
        <Campo etiqueta="Devolución solicitada (código 558)" inputMode="numeric" valor={devolucion} alCambiar={setDevolucion} placeholder="0" ayuda="Se resta del anticipo disponible" />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </form>
    </Modal>
  );
}

function DialogoIla({ periodo, lineas, alCerrar, alListo }: { periodo: string; lineas: LineaF29[]; alCerrar(): void; alListo(): Promise<void> }) {
  const manual = (l?: LineaF29) => (l?.origen.tipo === 'manual' ? String(l.monto).replace('.', ',') : '');
  const [porcentaje, setPorcentaje] = useState(manual(lineas.find((l) => l.clave === 'ila_porcentaje')));
  const [remanente, setRemanente] = useState(manual(lineas.find((l) => l.codigo === 508)));
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const proporcion = porcentaje.trim() ? Math.round(Number(porcentaje.replace(',', '.')) * 10) / 10 : null;
    if (proporcion !== null && !(proporcion >= 0 && proporcion <= 100)) return setError('El porcentaje va de 0 a 100');
    setError('');
    setEnviando(true);
    try {
      await api.put(`/impuestos/f29/${periodo}/ila`, { proporcion, remanente: remanente.trim() ? aEntero(remanente) : null });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo="Impuesto adicional a las bebidas (ILA)" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">El ILA de tus compras da crédito en la proporción de lo que vendes a otros comerciantes. Completa esto si tu contador determinó otro porcentaje o si traías un remanente de antes de usar ERP-IA.</p>
        <Campo etiqueta="Porcentaje de crédito (opcional)" inputMode="decimal" valor={porcentaje} alCambiar={setPorcentaje} ayuda="Vacío: se calcula con las ventas del mes de esos productos" />
        <Campo etiqueta="Remanente del mes anterior (código 508)" inputMode="numeric" valor={remanente} alCambiar={setRemanente} placeholder="Calculado por ERP-IA" ayuda="Vacío: se usa el del F29 anterior, reajustado por la UTM" />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </form>
    </Modal>
  );
}

function DialogoRemanente({ periodo, actual, alCerrar, alListo }: { periodo: string; actual: number; alCerrar(): void; alListo(): Promise<void> }) {
  const [monto, setMonto] = useState(actual ? String(actual) : '');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      await api.put(`/impuestos/f29/${periodo}/remanente`, { monto: aEntero(monto) });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo="Ingresar remanente del mes anterior" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">
          Es el remanente de crédito fiscal que quedó en tu F29 del mes anterior (código 77). Aquí se suma a los créditos como código 504. Úsalo si ese mes no lo declaraste con ERP-IA.
        </p>
        <Campo etiqueta="Remanente" inputMode="numeric" valor={monto} alCambiar={setMonto} required placeholder="0" />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </form>
    </Modal>
  );
}
