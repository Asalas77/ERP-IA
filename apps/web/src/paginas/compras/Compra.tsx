import { FormEvent, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import Adjuntos from '../../componentes/Adjuntos';
import { Aviso, Campo } from '../../componentes/Campos';
import Relacionados from '../../componentes/Relacionados';
import { SelectorProducto } from '../../componentes/SelectorProducto';
import { useConfirmar } from '../../componentes/Confirmar';
import { esPesos, fechaDia, formatearMoneda, textoTipoCambio } from '../../formato';
import { aEntradas, aEscritos, errorLotes, LotesDeLinea, type LoteEscrito } from '../inventario/EditorLotes';
import Modal from '../../componentes/Modal';
import { refrescarDevoluciones } from './Devolucion';
import { SelectorClasificacion, useClasesActivo } from './SelectorClasificacion';
import AcreditarDevolucion from './AcreditarDevolucion';
import { ESTADOS_COMPRA, identificacionProveedor, nombreCompra, nombreMedioPago, USOS_IVA, type CategoriaGasto, type CompraDetalle, type LineaCompra, type Orden } from './tipos';

interface Borrador {
  descripcion: string;
  codigo: string | null;
  producto: { id: string; nombre: string | null } | null;
  categoriaGastoId: string;
  claseActivoId: string;
  cantidad: number;
  factor: number;
  costoUnitario: number;
  exento: boolean;
  total: number;
  /** Unidades de cada pack, si el producto es un pack: sus lotes van en unidades del producto base. */
  porPack: number;
  lotes: LoteEscrito[];
}

const aBorrador = (l: LineaCompra): Borrador => ({
  descripcion: l.descripcion,
  codigo: l.codigo,
  producto: l.productoId ? { id: l.productoId, nombre: l.producto?.nombre ?? null } : null,
  categoriaGastoId: l.categoriaGastoId ?? '',
  claseActivoId: l.claseActivoId ?? '',
  cantidad: l.cantidad,
  factor: l.factor,
  costoUnitario: l.costoUnitario,
  exento: l.exento,
  total: l.total,
  porPack: l.producto?.packCantidad ?? 1,
  lotes: l.producto?.controlLotes ? aEscritos(l.lotes) : [],
});

/** Un documento de proveedor: clasificar sus líneas, cruzarlo con la orden de compra y aceptarlo o reclamarlo. */
export default function Compra() {
  const { id } = useParams();
  const { puede } = useAuth();
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const consulta = useQuery({ queryKey: ['compra', id], queryFn: async () => (await api.get<CompraDetalle>(`/compras/${id}`)).data });
  const c = consulta.data;
  const categorias = useQuery({ queryKey: ['categorias-gasto'], queryFn: async () => (await api.get<CategoriaGasto[]>('/categorias-gasto')).data });
  const clases = useClasesActivo();
  const ordenes = useQuery({
    queryKey: ['ordenes-compra', 'abiertas', c?.proveedor.id],
    queryFn: async () => (await api.get<Orden[]>('/ordenes-compra', { params: { estado: 'abiertas', proveedorId: c!.proveedor.id } })).data,
    enabled: !!c && c.estado === 'por_revisar',
  });

  const [lineas, setLineas] = useState<Borrador[]>([]);
  const [ordenId, setOrdenId] = useState('');
  const [ingresaStock, setIngresaStock] = useState(true);
  /** Nota de crédito: la devolución de mercadería que acredita al aceptarla. */
  const [devolucionId, setDevolucionId] = useState('');
  const [cambiado, setCambiado] = useState(false);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [dialogo, setDialogo] = useState<'reclamar' | 'acuse' | null>(null);
  useEffect(() => {
    if (!c) return;
    setLineas(c.lineas.map(aBorrador));
    setOrdenId(c.ordenCompraId ?? '');
    setIngresaStock(c.ingresaStock);
    setDevolucionId(c.devolucionProveedor?.id ?? '');
    setCambiado(false);
  }, [c]);

  if (consulta.error) return <div className="pagina"><Aviso tipo="error">{mensajeError(consulta.error)}</Aviso></div>;
  if (!c) return <div className="pagina tenue">Cargando…</div>;

  const editable = c.estado === 'por_revisar' && puede('compras.editar');
  const devolvible = c.estado === 'aceptada' && !['nota_credito', 'nota_debito', 'boleta_honorarios'].includes(c.tipo) && puede('compras.editar') && c.lineas.some((l) => l.productoId);
  const estado = ESTADOS_COMPRA[c.estado] ?? { texto: c.estado, tono: 'neutra' as const };
  const pendienteSii = c.origen === 'api_sii' && c.estadoSii === 'pendiente';
  const plazoVencido = !!c.plazoReclamo && c.plazoReclamo < new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' });
  const enOrigen = !esPesos(c.moneda);
  const sinClasificar = lineas.filter((l) => !l.producto && !l.categoriaGastoId && !l.claseActivoId).length;

  // Lo de una importación entra al costearla: sus lotes se indican ahí. Una nota de crédito no trae mercadería.
  const conLotes = ingresaStock && !c.importacion && c.tipo !== 'nota_credito';
  const unidadesDe = (l: Borrador) => Math.round(l.cantidad * l.factor * l.porPack * 1000) / 1000;
  const lotesMalos = conLotes && lineas.some((l) => l.producto && l.lotes.length > 0 && errorLotes(l.lotes, unidadesDe(l)));

  const cambiarLinea = (i: number, p: Partial<Borrador>) => {
    setLineas(lineas.map((l, j) => (j === i ? { ...l, ...p } : l)));
    setCambiado(true);
  };
  const todasA = (categoriaGastoId: string) => {
    setLineas(lineas.map((l) => (l.producto || l.categoriaGastoId || l.claseActivoId ? l : { ...l, categoriaGastoId })));
    setCambiado(true);
  };

  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['compra', id] });
    await qc.invalidateQueries({ queryKey: ['compras'] });
  };
  const ejecutar = async (fn: () => Promise<unknown>) => {
    setError('');
    setOcupado(true);
    try {
      await fn();
      await refrescar();
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };
  const guardar = () =>
    api.patch(`/compras/${c.id}`, {
      lineas: lineas.map((l) => ({
        descripcion: l.descripcion, productoId: l.producto?.id ?? null, categoriaGastoId: l.producto ? null : l.categoriaGastoId || null,
        claseActivoId: l.producto ? null : l.claseActivoId || null,
        cantidad: l.cantidad, factor: l.factor, costoUnitario: l.costoUnitario, exento: l.exento, ...(l.producto ? { lotes: aEntradas(l.lotes) } : {}),
      })),
      ordenCompraId: ordenId || null,
      ingresaStock,
    });
  const aceptar = () =>
    ejecutar(async () => {
      if (cambiado) await guardar();
      await api.post(`/compras/${c.id}/aceptar`, {
        // Nulo deshace la que se indicó al registrar la nota.
        devolucionProveedorId: c.tipo === 'nota_credito' ? devolucionId || (c.devolucionProveedor ? null : undefined) : undefined,
      });
      await refrescarDevoluciones(qc);
    });
  const anular = async () => {
    const seguir = await confirmar({ titulo: `¿Anular ${nombreCompra(c.tipo, c.folio)}?`, detalle: c.devolucionProveedor && c.estado === 'aceptada' ? `La devolución N° ${c.devolucionProveedor.numero} vuelve a quedar a la espera de su nota de crédito.` : 'Si ingresó mercadería, se descuenta del stock.', accion: 'Anular documento', peligro: true });
    if (!seguir) return;
    void ejecutar(async () => {
      await api.post(`/compras/${c.id}/anular`);
      if (c.tipo === 'nota_credito') await refrescarDevoluciones(qc);
    });
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <Link to="/compras" className="tenue chico">← Compras</Link>
          <h1>{nombreCompra(c.tipo, c.folio)} <span className={`insignia ${estado.tono}`}>{estado.texto}</span></h1>
          <p className="tenue">
            <Link to={`/proveedores?ver=${c.proveedor.id}`}>{c.proveedor.razonSocial}</Link> · {identificacionProveedor(c.proveedor)} · Emitida el {fechaDia(c.fechaEmision)}
            {c.fechaVencimiento ? ` · Vence el ${fechaDia(c.fechaVencimiento)}` : ''}
          </p>
        </div>
        <div className="acciones-linea">
          {c.estado === 'aceptada' && c.origen === 'api_sii' && !c.acuseRecibo && puede('compras.editar') && (
            <button className="boton secundario" onClick={() => setDialogo('acuse')}>Acuse de recibo</button>
          )}
          {devolvible && <Link to={`/devoluciones-proveedor/nueva?compraId=${c.id}`} className="boton secundario">Devolver mercadería</Link>}
          {c.origen === 'manual' && c.estado !== 'anulada' && puede('compras.editar') && (
            <button className="boton secundario" onClick={anular} disabled={ocupado}>Anular</button>
          )}
          {editable && pendienteSii && !plazoVencido && puede('compras.aprobar') && (
            <button className="boton peligro" onClick={() => setDialogo('reclamar')} disabled={ocupado}>Reclamar</button>
          )}
          {editable && cambiado && (
            <button className="boton secundario" onClick={() => ejecutar(guardar)} disabled={ocupado || lotesMalos}>Guardar</button>
          )}
          {editable && (
            <button className="boton primario" onClick={aceptar} disabled={ocupado || sinClasificar > 0 || lotesMalos} title={sinClasificar ? 'Clasifica todas las líneas primero' : lotesMalos ? 'Corrige los lotes primero' : undefined}>
              Aceptar documento
            </button>
          )}
        </div>
      </header>

      {error && <Aviso tipo="error">{error}</Aviso>}
      {editable && pendienteSii && c.plazoReclamo && (
        plazoVencido ? (
          <Aviso tipo="info">El plazo para reclamar venció el {fechaDia(c.plazoReclamo)}: el SII ya lo da por aceptado. Clasifícalo y acéptalo para registrarlo.</Aviso>
        ) : (
          <Aviso tipo="practica">Tienes hasta el {fechaDia(c.plazoReclamo)} para reclamarlo ante el SII si no corresponde. Al aceptarlo se avisa al SII.</Aviso>
        )
      )}
      {editable && lineas.some((l) => !l.producto && l.claseActivoId) && (
        <Aviso tipo="info">Al aceptar el documento se crea un activo fijo por cada línea clasificada como activo. Podrás ajustarlo en Activos fijos mientras no tenga depreciación.</Aviso>
      )}
      {c.estadoSii === 'rechazado' && <Aviso tipo="info">Reclamado ante el SII: no se paga ni da crédito fiscal.</Aviso>}
      {c.importacion && (
        <Aviso tipo="info">
          Pertenece a la <Link to={`/importaciones/${c.importacion.id}`}>importación N° {c.importacion.numero}</Link> ({c.importacion.referencia}): no mueve stock al aceptarlo y su{' '}
          {enOrigen ? 'valor' : 'neto'} va a mercaderías en tránsito hasta que se costee la importación.
        </Aviso>
      )}
      {c.referencia && (
        <Aviso tipo="info">Corrige a <Link to={`/compras/${c.referencia.id}`}>{nombreCompra(c.referencia.tipo, c.referencia.folio)}</Link> y rebaja su saldo.</Aviso>
      )}
      {!editable && c.devolucionProveedor && (
        <Aviso tipo="info">Acredita la <Link to={`/devoluciones-proveedor/${c.devolucionProveedor.id}`}>devolución de mercadería N° {c.devolucionProveedor.numero}</Link>.</Aviso>
      )}
      {editable && c.tipo === 'nota_credito' && <AcreditarDevolucion devoluciones={c.devolucionesPorAcreditar ?? []} neto={c.neto + c.exento} valor={devolucionId} alCambiar={setDevolucionId} />}

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado">
          <h2>Detalle</h2>
          {editable && sinClasificar > 0 && categorias.data && (
            <label className="chico">
              <span className="tenue">Sin clasificar ({sinClasificar}): </span>
              <select aria-label="Clasificar las líneas pendientes como gasto" value="" onChange={(e) => e.target.value && todasA(e.target.value)}>
                <option value="">todas como gasto de…</option>
                {categorias.data.map((g) => <option key={g.id} value={g.id}>{g.nombre}</option>)}
              </select>
            </label>
          )}
        </div>
        <table className="tabla">
          <thead>
            <tr><th scope="col">Línea</th><th scope="col">Es</th><th scope="col" className="numero">Cantidad</th><th scope="col" className="numero">Costo unitario</th><th scope="col" className="numero">Total</th></tr>
          </thead>
          <tbody>
            {lineas.map((l, i) => (
              <tr key={i}>
                <td>
                  <strong>{l.descripcion}</strong>
                  {l.codigo && <div className="tenue chico">Código del proveedor: {l.codigo}</div>}
                  {l.exento && <span className="insignia neutra">Exento</span>}
                </td>
                <td className="celda-clasificar">
                  {editable ? (
                    <>
                      <SelectorProducto etiqueta="Producto" valor={l.producto} alCambiar={(p) => cambiarLinea(i, { producto: p, categoriaGastoId: '', claseActivoId: '', porPack: 1, lotes: [] })} tipos={['simple', 'pesable']} />
                      {!l.producto && (
                        <SelectorClasificacion
                          valor={{ categoriaGastoId: l.categoriaGastoId, claseActivoId: l.claseActivoId }}
                          alCambiar={(x) => cambiarLinea(i, x)}
                          categorias={categorias.data}
                          clases={clases.data}
                          vacio="…o es un gasto o un activo fijo"
                        />
                      )}
                      {l.producto && (
                        <label className="chico">
                          Unidades por cada una{' '}
                          <input type="number" min={0.001} step="any" className="corto" value={l.factor} onChange={(e) => cambiarLinea(i, { factor: Number(e.target.value) || 1 })} />
                        </label>
                      )}
                      {l.producto && conLotes && (
                        <LotesDeLinea productoId={l.producto.id} lotes={l.lotes} alCambiar={(lotes) => cambiarLinea(i, { lotes })} total={unidadesDe(l)} de={l.producto.nombre ?? l.descripcion} />
                      )}
                    </>
                  ) : c.lineas[i]?.producto ? (
                    <span>
                      {c.lineas[i].producto!.nombre}{l.factor !== 1 ? <span className="tenue chico"> · ×{l.factor}</span> : null}
                      {c.lineas[i].lotes?.map((x) => <span key={x.codigo} className="tenue chico linea-dialogo">Lote {x.codigo}{x.vencimiento ? `, vence ${fechaDia(x.vencimiento)}` : ''}: {x.cantidad.toLocaleString('es-CL')}</span>)}
                    </span>
                  ) : c.lineas[i]?.claseActivoId ? (
                    <span className="tenue">
                      Activo fijo: {c.lineas[i].claseActivo ?? clases.data?.find((x) => x.id === c.lineas[i].claseActivoId)?.nombre ?? 'clase sin nombre'}
                    </span>
                  ) : c.lineas[i]?.categoria ? (
                    <span className="tenue">Gasto: {c.lineas[i].categoria}</span>
                  ) : (
                    <span className="insignia practica">Sin clasificar</span>
                  )}
                </td>
                <td className="numero">{l.cantidad.toLocaleString('es-CL')}</td>
                <td className="numero">
                  {formatearPesos(l.costoUnitario)}
                  {enOrigen && c.lineas[i]?.costoUnitarioOrigen != null && <div className="tenue chico">{formatearMoneda(c.lineas[i].costoUnitarioOrigen!, c.moneda)}</div>}
                </td>
                <td className="numero">
                  {formatearPesos(l.total)}
                  {(c.lineas[i]?.impuesto ?? 0) > 0 && <div className="tenue chico">+ {formatearPesos(c.lineas[i].impuesto)} de ILA</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="totales">
          {c.neto > 0 && <><dt>Neto</dt><dd>{formatearPesos(c.neto)}</dd></>}
          {c.exento > 0 && <><dt>Exento</dt><dd>{formatearPesos(c.exento)}</dd></>}
          {c.iva > 0 && <><dt>IVA{c.ivaNoRecuperable ? ' (no recuperable)' : ''}</dt><dd>{formatearPesos(c.iva)}</dd></>}
          {c.usoIva && (puede('compras.editar') && (c.estado === 'por_revisar' || c.estado === 'aceptada') ? (
            <>
              <dt><label htmlFor="uso-iva">La compra se usa para</label></dt>
              <dd>
                <select id="uso-iva" value={c.usoIva} disabled={ocupado || cambiado} title={cambiado ? 'Guarda primero los cambios' : undefined} onChange={(e) => { const uso = e.target.value; void ejecutar(() => api.put(`/compras/${c.id}/uso-iva`, { uso })); }}>
                  {Object.entries(USOS_IVA).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
                </select>
              </dd>
            </>
          ) : c.usoIva !== 'afecto' && <><dt>La compra se usa para</dt><dd>{USOS_IVA[c.usoIva]}</dd></>)}
          {c.impuestoCosto > 0 && <><dt>Impuesto adicional (al costo)</dt><dd>{formatearPesos(c.impuestoCosto)}</dd></>}
          {c.ivaAnticipado > 0 && <><dt>IVA anticipado (se descuenta en el F29)</dt><dd>{formatearPesos(c.ivaAnticipado)}</dd></>}
          {c.otrosImpuestos > c.impuestoCosto + c.ivaAnticipado && <><dt>Otros impuestos</dt><dd>{formatearPesos(c.otrosImpuestos - c.impuestoCosto - c.ivaAnticipado)}</dd></>}
          <dt><strong>Total</strong></dt><dd><strong>{formatearPesos(c.total)}</strong></dd>
          {enOrigen && c.totalOrigen != null && (
            <>
              <dt>Total en {c.moneda === 'CLF' ? 'UF' : c.moneda}</dt><dd>{formatearMoneda(c.totalOrigen, c.moneda)}</dd>
              {c.tipoCambio ? <><dt>Tipo de cambio del documento</dt><dd>{textoTipoCambio(c.tipoCambio)}</dd></> : null}
            </>
          )}
          {c.retencion > 0 && <><dt>Retención (se paga al SII)</dt><dd>−{formatearPesos(c.retencion)}</dd></>}
          {c.saldo !== undefined && c.estado === 'aceptada' && c.tipo !== 'nota_credito' && <><dt>Saldo por pagar</dt><dd>{formatearPesos(c.saldo)}{enOrigen && c.saldoOrigen != null ? <div className="tenue chico">{formatearMoneda(c.saldoOrigen, c.moneda)}</div> : null}</dd></>}
        </dl>
      </section>

      {editable && (
        <section className="tarjeta">
          <h2>Recepción</h2>
          <div className="rejilla-2">
            <label className="campo">
              <span className="etiqueta">Orden de compra</span>
              <select value={ordenId} onChange={(e) => { setOrdenId(e.target.value); setCambiado(true); }}>
                <option value="">Sin orden de compra</option>
                {ordenes.data?.map((o) => <option key={o.id} value={o.id}>OC N° {o.numero} · {formatearPesos(o.neto)} neto</option>)}
                {c.ordenCompraId && !ordenes.data?.some((o) => o.id === c.ordenCompraId) && <option value={c.ordenCompraId}>La orden asociada</option>}
              </select>
            </label>
            {!c.importacion && c.tipo !== 'nota_credito' && <label className="casilla">
              <input type="checkbox" checked={ingresaStock} onChange={(e) => { setIngresaStock(e.target.checked); setCambiado(true); }} />
              <span>Al aceptarlo, la mercadería entra al stock<small className="tenue"> (si la orden ya se recibió en bodega, no se suma dos veces)</small></span>
            </label>}
          </div>
        </section>
      )}

      {c.cruce && (
        <section className="tarjeta sin-relleno">
          <div className="tarjeta-encabezado">
            <h2>Cruce con la <Link to={`/ordenes-compra/${c.cruce.ordenCompraId}`}>orden de compra</Link></h2>
            {c.cruce.cuadra ? <span className="insignia exito">Cuadra</span> : <span className="insignia practica">Revisar diferencias</span>}
          </div>
          <table className="tabla">
            <thead><tr><th scope="col">Producto</th><th scope="col" className="numero">Pedido</th><th scope="col" className="numero">Recibido</th><th scope="col" className="numero">Facturado</th><th scope="col">Observaciones</th></tr></thead>
            <tbody>
              {c.cruce.lineas.map((l) => (
                <tr key={l.productoId}>
                  <td>{l.nombre}</td>
                  <td className="numero">{l.pedido}</td>
                  <td className="numero">{l.recibido}</td>
                  <td className="numero">{l.facturado}</td>
                  <td className="chico">{l.avisos.length ? l.avisos.join('. ') : <span className="tenue">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {(c.pagos.length > 0 || c.notas.length > 0) && (
        <section className="tarjeta">
          <h2>Pagos y notas</h2>
          <ul className="lista-simple">
            {c.pagos.map((p, i) => (
              <li key={i}>
                Pago N° {p.numero} · {fechaDia(p.fecha)} · {nombreMedioPago(p.medio)} · <strong>{formatearPesos(p.monto)}</strong>
                {!esPesos(p.moneda) && p.montoOrigen != null && <span className="tenue"> · {formatearMoneda(p.montoOrigen, p.moneda)}{p.tipoCambio ? ` a ${textoTipoCambio(p.tipoCambio)}` : ''}</span>}
              </li>
            ))}
            {c.notas.map((n) => (
              <li key={n.id}><Link to={`/compras/${n.id}`}>{nombreCompra(n.tipo, n.folio)}</Link> · {formatearPesos(n.total)} · {ESTADOS_COMPRA[n.estado ?? '']?.texto ?? n.estado}</li>
            ))}
          </ul>
        </section>
      )}
      {c.nota && <p className="tenue">Nota: {c.nota}</p>}
      <Relacionados tipo="compra" documento={c} />
      <Adjuntos entidad="compra" id={c.id} />

      {dialogo === 'reclamar' && <DialogoReclamar id={c.id} alCerrar={() => setDialogo(null)} alListo={refrescar} />}
      {dialogo === 'acuse' && <DialogoAcuse id={c.id} alCerrar={() => setDialogo(null)} alListo={refrescar} />}
    </div>
  );
}

function DialogoReclamar({ id, alCerrar, alListo }: { id: string; alCerrar(): void; alListo(): Promise<void> }) {
  const [glosa, setGlosa] = useState('');
  const [error, setError] = useState('');
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await api.post(`/compras/${id}/reclamar`, { glosa });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
    }
  };
  return (
    <Modal titulo="Reclamar ante el SII" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">El reclamo se informa al SII y al proveedor, y no se puede deshacer. El documento no se paga ni da crédito fiscal.</p>
        <Campo etiqueta="Motivo" valor={glosa} alCambiar={setGlosa} required minLength={3} maxLength={256} placeholder="Ej.: mercadería no solicitada" />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton peligro">Reclamar</button>
        </div>
      </form>
    </Modal>
  );
}

function DialogoAcuse({ id, alCerrar, alListo }: { id: string; alCerrar(): void; alListo(): Promise<void> }) {
  const { yo } = useAuth();
  const [recinto, setRecinto] = useState('');
  const [rutFirma, setRutFirma] = useState('');
  const [error, setError] = useState('');
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await api.post(`/compras/${id}/acuse`, { recinto, rutFirma });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
    }
  };
  return (
    <Modal titulo="Acuse de recibo de mercaderías" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">Declara ante el SII que {yo?.empresa.razonSocial} recibió las mercaderías o servicios (Ley 19.983). Con el acuse, la factura puede cederse.</p>
        <Campo etiqueta="Lugar de recepción" valor={recinto} alCambiar={setRecinto} required minLength={2} maxLength={80} placeholder="Ej.: bodega central" />
        <Campo etiqueta="RUT de quien recibe" valor={rutFirma} alCambiar={setRutFirma} required minLength={3} maxLength={12} placeholder="12.345.678-5" />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario">Enviar acuse</button>
        </div>
      </form>
    </Modal>
  );
}
