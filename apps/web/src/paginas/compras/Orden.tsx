import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { calcularIva, formatearPesos } from '@erpia/dominio';
import { useTasaIva } from '../../impuestos';
import { abrirPdfDe, api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import Adjuntos from '../../componentes/Adjuntos';
import CamposPropios from '../../componentes/CamposPropios';
import { Aviso, Campo } from '../../componentes/Campos';
import { BotonCorreo, NotaCorreo } from '../../componentes/Correos';
import { ContactoHoja, LogoHoja, PieHoja } from '../../componentes/Marca';
import Relacionados from '../../componentes/Relacionados';
import { useConfirmar, type Confirmacion } from '../../componentes/Confirmar';
import { cantidad as textoCantidad, fechaDia, fechaHora, rutVisible } from '../../formato';
import { AprobacionDeFicha, AvisoPorAprobar } from '../aprobaciones/piezas';
import type { Aprobacion } from '../aprobaciones/tipos';
import { aEntradas, EditorLotes, errorLotes, type LoteEscrito } from '../inventario/EditorLotes';
import SelectorUbicacion from '../../componentes/SelectorUbicacion';
import Modal from '../../componentes/Modal';
import { DetallePresupuestoOrden, textoControlOrden } from '../presupuestos/ControlOrden';
import { DialogoAnticipo, refrescarPagos } from './AnticiposProveedor';
import { ESTADOS_COMPRA, ESTADOS_ORDEN, identificacionProveedor, nombreCompra, type OrdenDetalle } from './tipos';

/** Cierra la frase con punto sin repetirlo cuando la hora ya termina en «a. m.» o «p. m.». */
const conPunto = (t: string) => (t.endsWith('.') ? t : `${t}.`);

/** Una orden de compra: aprobarla, recibirla en bodega (completa o por partes) y ver sus facturas. */
export default function Orden() {
  const { id } = useParams();
  const { puede, yo } = useAuth();
  const tasaIva = useTasaIva();
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const consulta = useQuery({ queryKey: ['orden-compra', id], queryFn: async () => (await api.get<OrdenDetalle>(`/ordenes-compra/${id}`)).data });
  const [error, setError] = useState('');
  const [recibiendo, setRecibiendo] = useState(false);
  const [aprobandoExceso, setAprobandoExceso] = useState(false);
  const [anticipando, setAnticipando] = useState(false);
  const [anticipoPorAprobar, setAnticipoPorAprobar] = useState<Aprobacion | null>(null);
  const o = consulta.data;

  if (consulta.error) return <div className="pagina"><Aviso tipo="error">{mensajeError(consulta.error)}</Aviso></div>;
  if (!o) return <div className="pagina tenue">Cargando…</div>;
  const estado = ESTADOS_ORDEN[o.estado] ?? { texto: o.estado, tono: 'neutra' as const };
  const abierta = ['aprobada', 'recibida_parcial'].includes(o.estado);
  // Con el control «bloquear» y la orden sobre el presupuesto, aprobarla pasa por un diálogo con motivo (C8.1).
  const bloqueadaPorPresupuesto = o.estado === 'por_aprobar' && o.presupuesto?.control === 'bloquear' && o.presupuesto.excede;

  // Con una regla de aprobación mandan sus etapas, también para quien puede aprobar compras.
  const porEtapas = !!o.aprobacion && o.aprobacion.estado !== 'aprobada';

  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['orden-compra', id] });
    await qc.invalidateQueries({ queryKey: ['ordenes-compra'] });
  };
  const accion = async (ruta: string, pregunta?: Confirmacion) => {
    if (pregunta && !(await confirmar(pregunta))) return;
    setError('');
    try {
      await api.post(`/ordenes-compra/${o.id}/${ruta}`);
      await refrescar();
    } catch (e) {
      setError(mensajeError(e));
      // Una orden por aprobar recalcula su presupuesto: si la API la rechazó por exceso, se muestra el detalle al día.
      if (ruta === 'aprobar') void refrescar();
    }
  };

  const abrirPdf = async () => {
    setError('');
    try {
      await abrirPdfDe(`/ordenes-compra/${o.id}/pdf`);
    } catch (e) {
      setError(mensajeError(e, 'No pudimos abrir el PDF'));
    }
  };

  return (
    <div className="pagina imprimible">
      {yo && (
        <div className="solo-impresion encabezado-impresion">
          <LogoHoja />
          <strong className="hoja-empresa">{yo.empresa.razonSocial}</strong>
          <div>RUT {rutVisible(yo.empresa.rut)}{yo.empresa.giro && ` · ${yo.empresa.giro}`}</div>
          <ContactoHoja />
        </div>
      )}
      <header className="pagina-encabezado con-accion">
        <div>
          <Link to="/ordenes-compra" className="tenue chico">← Órdenes de compra</Link>
          <h1>Orden de compra N° {o.numero} <span className={`insignia ${estado.tono}`}>{estado.texto}</span></h1>
          <p className="tenue">
            {o.proveedor.razonSocial} · {identificacionProveedor(o.proveedor)} · Se recibe en {o.sucursal.nombre}
            {o.fechaEntrega ? ` · Entrega esperada el ${fechaDia(o.fechaEntrega)}` : ''}
          </p>
          <p className="tenue chico">
            Creada por {o.creadaPor} el {fechaHora(o.creadaEn)}{o.aprobadaPor && o.aprobadaEn ? ` · Aprobada por ${o.aprobadaPor} el ${fechaHora(o.aprobadaEn)}` : o.aprobadaPorRegla ? ' · Aprobada por la regla de monto de la empresa' : ''}
          </p>
          <NotaCorreo que="las órdenes de compra" />
        </div>
        <div className="acciones-linea">
          {o.estado === 'por_aprobar' && !porEtapas && puede('compras.aprobar') && (
            <button className="boton primario" onClick={() => (bloqueadaPorPresupuesto ? setAprobandoExceso(true) : accion('aprobar'))}>Aprobar</button>
          )}
          {['por_aprobar', 'aprobada'].includes(o.estado) && !o.recepciones.length && puede('compras.editar') && (
            <button className="boton secundario" onClick={() => accion('anular', { titulo: `¿Anular la orden N° ${o.numero}?`, accion: 'Anular orden', peligro: true })}>Anular</button>
          )}
          {o.estado === 'recibida_parcial' && puede('compras.editar') && (
            <button className="boton secundario" onClick={() => accion('cerrar', { titulo: `¿Cerrar la orden N° ${o.numero}?`, detalle: 'Lo que falta por recibir ya no llegará.', accion: 'Cerrar orden' })}>Cerrar con lo recibido</button>
          )}
          {abierta && puede('stock.ajustar') && !recibiendo && <button className="boton primario" onClick={() => setRecibiendo(true)}>Recibir mercadería</button>}
          {/* Lo que no está aprobado todavía no es un pedido: no se le envía al proveedor. */}
          {!['por_aprobar', 'anulada'].includes(o.estado) && <BotonCorreo tipo="orden_compra" id={o.id} nombre={`Orden de compra N° ${o.numero}`} />}
          <button className="boton fantasma" onClick={() => void abrirPdf()}>PDF</button>
          <button className="boton fantasma" onClick={() => window.print()}>Imprimir</button>
        </div>
      </header>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {anticipoPorAprobar && <AvisoPorAprobar aprobacion={anticipoPorAprobar} />}
      {o.aprobacion && <AprobacionDeFicha aprobacion={o.aprobacion} />}
      {o.estado === 'por_aprobar' && !porEtapas && <Aviso tipo="practica">Espera aprobación{o.motivoPorAprobar ? ` (${o.motivoPorAprobar.toLowerCase()})` : ''}: no se puede recibir mercadería contra ella hasta que se apruebe.</Aviso>}
      {o.presupuesto?.excede && (
        <section className="tarjeta no-imprimir">
          <h2>Excede el presupuesto</h2>
          <p className="tenue chico">
            {textoControlOrden(o.presupuesto)}.{' '}
            {o.estado === 'por_aprobar' ? 'Se recalcula cada vez que se abre la orden.' : conPunto(`Calculado el ${fechaHora(o.presupuesto.calculadoEn)}`)}
          </p>
          <DetallePresupuestoOrden presupuesto={o.presupuesto} />
          {o.excesoAprobado && (
            <p className="chico">Exceso aprobado por {o.excesoAprobado.por} el {conPunto(fechaHora(o.excesoAprobado.en))} Motivo: {o.excesoAprobado.motivo}</p>
          )}
        </section>
      )}
      {!o.presupuesto?.excede && o.excesoAprobado && (
        <Aviso tipo="info">Exceso de presupuesto aprobado por {o.excesoAprobado.por} el {conPunto(fechaHora(o.excesoAprobado.en))} Motivo: {o.excesoAprobado.motivo}</Aviso>
      )}
      {aprobandoExceso && o.presupuesto && (
        <DialogoAprobarExceso
          orden={o}
          alCerrar={() => setAprobandoExceso(false)}
          alListo={async () => { setAprobandoExceso(false); await refrescar(); }}
        />
      )}

      {recibiendo && <FormRecepcion orden={o} alCancelar={() => setRecibiendo(false)} alListo={async () => { setRecibiendo(false); await refrescar(); }} />}

      <section className="tarjeta sin-relleno">
        <table className="tabla">
          <thead><tr><th scope="col">Producto</th><th scope="col" className="numero">Pedido</th><th scope="col" className="numero">Recibido</th><th scope="col" className="numero">Costo neto</th><th scope="col" className="numero">Total</th></tr></thead>
          <tbody>
            {o.lineas.map((l) => (
              <tr key={l.linea}>
                <td>
                  <strong>{l.descripcion}</strong><div className="tenue chico">{l.sku}</div>
                  {l.contrato && <div className={`chico ${l.precioDistinto ? 'texto-peligro' : 'tenue'}`}><Link to={`/contratos/${l.contrato.id}`}>Contrato N° {l.contrato.numero}</Link>{l.precioDistinto ? ` · pactado ${formatearPesos(l.contrato.precio)}` : ''}</div>}
                </td>
                <td className="numero">{textoCantidad(l.cantidad, l.unidad)}</td>
                <td className="numero">{l.recibida >= l.cantidad ? <span className="insignia exito">{l.recibida}</span> : l.recibida || '—'}</td>
                <td className="numero">{formatearPesos(l.costoUnitario)}</td>
                <td className="numero">{formatearPesos(Math.round(l.cantidad * l.costoUnitario))}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="totales"><dt><strong>Neto</strong></dt><dd><strong>{formatearPesos(o.neto)}</strong></dd><dt>IVA</dt><dd>{formatearPesos(calcularIva(o.neto, tasaIva))}</dd>
          {o.impuestoCosto > 0 && <><dt>Impuesto adicional</dt><dd>{formatearPesos(o.impuestoCosto)}</dd></>}
          {o.ivaAnticipado > 0 && <><dt>IVA anticipado</dt><dd>{formatearPesos(o.ivaAnticipado)}</dd></>}
        </dl>
      </section>
      {o.nota && <p className="tenue">Nota: {o.nota}</p>}
      <AnticiposOrden orden={o} alAnticipar={puede('pagos.crear') && o.estado !== 'anulada' ? () => { setAnticipoPorAprobar(null); setAnticipando(true); } : undefined} />
      {anticipando && (
        <DialogoAnticipo proveedor={o.proveedor} orden={{ id: o.id, numero: o.numero }} alCerrar={() => setAnticipando(false)} alListo={async (porAprobar) => { setAnticipando(false); setAnticipoPorAprobar(porAprobar); await refrescarPagos(qc); }} />
      )}
      <CamposPropios entidad="orden_compra" id={o.id} />
      <Relacionados tipo="orden_compra" documento={o} />
      <Adjuntos entidad="orden_compra" id={o.id} />

      {(o.recepciones.length > 0 || o.documentos.length > 0) && (
        <section className="tarjeta">
          <h2>Recepciones y documentos</h2>
          <ul className="lista-simple">
            {o.recepciones.map((r) => (
              <li key={r.id}>Recepción N° {r.numero} · {fechaHora(r.recibidaEn)} · {r.recibidaPor}{r.documento ? ` · ${r.documento}` : ''}</li>
            ))}
            {o.documentos.map((d) => (
              <li key={d.id}><Link to={`/compras/${d.id}`}>{nombreCompra(d.tipo, d.folio)}</Link> · {formatearPesos(d.total)} · {ESTADOS_COMPRA[d.estado ?? '']?.texto ?? d.estado}</li>
            ))}
          </ul>
        </section>
      )}
      <div className="solo-impresion"><PieHoja /></div>
    </div>
  );
}

/** Lo que ya se le pagó al proveedor por adelantado por esta orden. */
function AnticiposOrden({ orden: o, alAnticipar }: { orden: OrdenDetalle; alAnticipar?(): void }) {
  const anticipos = o.anticipos ?? [];
  if (!anticipos.length && !alAnticipar) return null;
  const disponible = anticipos.reduce((t, a) => t + a.disponible, 0);
  return (
    <section className={`tarjeta${anticipos.length ? '' : ' no-imprimir'}`}>
      <div className="tarjeta-encabezado saldo-favor-encabezado">
        <h2>Anticipos pagados</h2>
        {alAnticipar && <button type="button" className="boton secundario chico no-imprimir" onClick={alAnticipar}>Pagar anticipo</button>}
      </div>
      {anticipos.length === 0 ? (
        <p className="tenue">Todavía no le has pagado nada por adelantado de esta orden.</p>
      ) : (
        <ul className="lista-simple">
          {anticipos.map((a) => (
            <li key={a.pagoId}>
              <span>Pago N° {a.numero} <span className="tenue chico">{fechaDia(a.fecha)}</span></span>
              <span className="existencia">
                {formatearPesos(a.anticipo)}
                {a.disponible < a.anticipo && <small className="tenue linea-dialogo">{a.disponible > 0 ? `quedan ${formatearPesos(a.disponible)}` : 'ya usado'}</small>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {disponible > 0 && <p className="tenue chico no-imprimir">{o.estado === 'anulada' ? 'La orden se anuló: usa' : 'Cuando llegue la factura, usa'} el anticipo desde <Link to="/cuentas-por-pagar">Cuentas por pagar</Link>.</p>}
    </section>
  );
}

function FormRecepcion({ orden, alCancelar, alListo }: { orden: OrdenDetalle; alCancelar(): void; alListo(): Promise<void> }) {
  const pendientes = orden.lineas.filter((l) => l.recibida < l.cantidad);
  const [cantidades, setCantidades] = useState<Record<string, string>>(Object.fromEntries(pendientes.map((l) => [l.productoId, String(l.cantidad - l.recibida)])));
  const [lotes, setLotes] = useState<Record<string, LoteEscrito[]>>({});
  const [ubicaciones, setUbicaciones] = useState<Record<string, string>>({});
  const [documento, setDocumento] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const llego = (l: (typeof pendientes)[number]) => Number(cantidades[l.productoId]) || 0;
  /** Lo que llegó en unidades del producto que lleva el stock: así van los lotes. */
  const enUnidades = (l: (typeof pendientes)[number]) => Math.round(llego(l) * (l.packCantidad ?? 1) * 1000) / 1000;

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const lineas = pendientes
      .map((l) => ({ productoId: l.productoId, cantidad: llego(l), ...(ubicaciones[l.productoId] ? { ubicacionId: ubicaciones[l.productoId] } : {}), ...(lotes[l.productoId]?.length ? { lotes: aEntradas(lotes[l.productoId]) } : {}) }))
      .filter((l) => l.cantidad > 0);
    if (!lineas.length) return setError('Indica al menos una cantidad recibida');
    const mala = pendientes.find((l) => llego(l) > 0 && lotes[l.productoId]?.length && errorLotes(lotes[l.productoId], enUnidades(l)));
    if (mala) return setError(`Corrige los lotes de ${mala.descripcion}`);
    setError('');
    setEnviando(true);
    try {
      await api.post(`/ordenes-compra/${orden.id}/recepciones`, { documento: documento.trim() || undefined, lineas });
      await alListo();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <section className="tarjeta no-imprimir">
      <h2>Recibir mercadería</h2>
      <p className="tenue">Cuenta lo que llegó. Entra al stock ahora, al costo de la orden{orden.impuestoCosto > 0 ? ' más el impuesto adicional' : ''}; si después la factura trae otro costo, el cruce lo muestra.</p>
      <form className="formulario" onSubmit={enviar}>
        <table className="tabla">
          <thead><tr><th scope="col">Producto</th><th scope="col" className="numero">Falta</th><th scope="col" className="numero">Llegó</th></tr></thead>
          <tbody>
            {pendientes.map((l) => (
              <tr key={l.productoId}>
                <td>
                  {l.descripcion}
                  {llego(l) > 0 && <SelectorUbicacion compacto sucursalId={orden.sucursal.id} valor={ubicaciones[l.productoId] ?? ''} alCambiar={(u) => setUbicaciones({ ...ubicaciones, [l.productoId]: u })} etiqueta={`Ubicación de ${l.descripcion}`} />}
                  {l.controlLotes && llego(l) > 0 && (
                    <EditorLotes lotes={lotes[l.productoId] ?? []} alCambiar={(x) => setLotes({ ...lotes, [l.productoId]: x })} total={enUnidades(l)} unidad={l.packCantidad ? 'UN' : l.unidad} de={l.descripcion} />
                  )}
                </td>
                <td className="numero">{l.cantidad - l.recibida}</td>
                <td className="numero">
                  <input type="number" min={0} step="any" className="corto" aria-label={`Cantidad recibida de ${l.descripcion}`} value={cantidades[l.productoId] ?? ''} onChange={(e) => setCantidades({ ...cantidades, [l.productoId]: e.target.value })} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <Campo etiqueta="Guía de despacho u otro documento (opcional)" valor={documento} alCambiar={setDocumento} maxLength={60} />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCancelar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>Registrar recepción</button>
        </div>
      </form>
    </section>
  );
}

/**
 * Aprobar una orden que excede el presupuesto con control «bloquear»: muestra el exceso y, si el usuario tiene
 * presupuestos.aprobar_exceso, pide un motivo (queda en la auditoría) y la confirmación. Sin el permiso, explica quién
 * puede aprobarla.
 */
function DialogoAprobarExceso({ orden, alCerrar, alListo }: { orden: OrdenDetalle; alCerrar(): void; alListo(): Promise<void> }) {
  const { puede } = useAuth();
  const autorizado = puede('presupuestos.aprobar_exceso');
  const [motivo, setMotivo] = useState('');
  const [confirmado, setConfirmado] = useState(false);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const p = orden.presupuesto!;
  const exceso = p.detalle.reduce((t, d) => t + (d.excede ? d.exceso : 0), 0);

  const aprobar = async (e: FormEvent) => {
    e.preventDefault();
    const texto = motivo.trim();
    if (texto.length < 3) return setError('Escribe el motivo de la aprobación (al menos 3 caracteres)');
    if (!confirmado) return setError('Confirma que apruebas la orden aunque exceda el presupuesto');
    setError('');
    setEnviando(true);
    try {
      await api.post(`/ordenes-compra/${orden.id}/aprobar`, { confirmarExceso: true, motivo: texto });
      await alListo();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={`Aprobar la orden N° ${orden.numero}`} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={aprobar}>
        <Aviso tipo="practica">La orden excede el presupuesto por {formatearPesos(exceso)}. {textoControlOrden(p)}.</Aviso>
        <DetallePresupuestoOrden presupuesto={p} soloExcesos />
        {autorizado ? (
          <>
            <label className="campo">
              <span className="etiqueta">Motivo de la aprobación</span>
              <textarea rows={3} value={motivo} onChange={(e) => setMotivo(e.target.value)} maxLength={300} required placeholder="Por ejemplo: compra adelantada por la temporada; se compensa en julio." />
              <small className="campo-ayuda">Queda registrado en la auditoría junto con tu nombre.</small>
            </label>
            <label className="casilla">
              <input type="checkbox" checked={confirmado} onChange={(e) => setConfirmado(e.target.checked)} />
              <span>Apruebo la orden aunque exceda el presupuesto</span>
            </label>
          </>
        ) : (
          <p>Solo quien tiene el permiso «Aprobar órdenes que exceden el presupuesto» (por defecto, el dueño) puede aprobarla. Pídeselo, o ajusta la orden para que quepa en lo disponible.</p>
        )}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>{autorizado ? 'Cancelar' : 'Cerrar'}</button>
          {autorizado && <button className="boton primario" disabled={enviando}>{enviando ? 'Aprobando…' : 'Aprobar con exceso'}</button>}
        </div>
      </form>
    </Modal>
  );
}
