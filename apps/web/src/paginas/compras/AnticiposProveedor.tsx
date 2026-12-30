import { type FormEvent, useState } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { DevolverDinero, HistorialUsos, porDocumento, UsarSaldo, usosDe } from '../../componentes/Anticipos';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import Modal from '../../componentes/Modal';
import { esPesos, fechaDia } from '../../formato';
import { type Aprobacion, porAprobarDe } from '../aprobaciones/tipos';
import { aEntero, SelectorCuentaTesoreria } from '../tesoreria/comun';
import { SelectorProveedor } from './SelectorProveedor';
import { ESTADOS_ORDEN, hoy, MEDIOS_PAGO, nombreCompra, type AnticiposProveedores, type Compra, type Orden, type Pago, type Proveedor, type ProveedorCorto, type UsoAnticipoProveedor } from './tipos';

/** Lo que cambia al pagar, anticipar o usar un anticipo. */
export async function refrescarPagos(qc: QueryClient) {
  await Promise.all(['cuentas-por-pagar', 'pagos-proveedores', 'compras', 'compra', 'orden-compra', 'tesoreria', 'aprobaciones'].map((clave) => qc.invalidateQueries({ queryKey: [clave] })));
}

/** Paga a un proveedor antes de tener su documento. Queda a favor de la empresa hasta usarlo en una factura. */
export function DialogoAnticipo({ proveedor: fijo, orden, alCerrar, alListo }: {
  /** Sin él, se elige. */
  proveedor?: ProveedorCorto;
  /** La orden de compra por la que se paga. */
  orden?: { id: string; numero: number };
  alCerrar(): void;
  /** Con una solicitud, el anticipo todavía no se registra: espera aprobación. */
  alListo(porAprobar: Aprobacion | null): Promise<void>;
}) {
  const [elegido, setElegido] = useState<Proveedor | null>(null);
  const proveedor: ProveedorCorto | null = fijo ?? elegido;
  const [monto, setMonto] = useState('');
  const [medio, setMedio] = useState('transferencia');
  const [cuentaId, setCuentaId] = useState('');
  const [fecha, setFecha] = useState(hoy());
  const [referencia, setReferencia] = useState('');
  const [ordenId, setOrdenId] = useState(orden?.id ?? '');
  const [nota, setNota] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const valor = aEntero(monto);
  const ordenes = useQuery({
    queryKey: ['ordenes-compra', 'de-proveedor', proveedor?.id],
    queryFn: async () => (await api.get<Orden[]>('/ordenes-compra', { params: { proveedorId: proveedor!.id } })).data.filter((o) => o.estado !== 'anulada'),
    enabled: !!proveedor && !orden,
  });

  const pagar = async (e: FormEvent) => {
    e.preventDefault();
    if (!proveedor) return setError('Elige el proveedor');
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post('/pagos-proveedores', {
        proveedorId: proveedor.id, fecha, medio, anticipo: valor, ordenCompraId: ordenId || undefined, referencia: referencia.trim() || undefined, nota: nota.trim() || undefined,
        cuentaTesoreriaId: (medio !== 'efectivo' && cuentaId) || undefined,
      });
      await alListo(porAprobarDe(data));
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={orden ? `Pagar anticipo de la orden N° ${orden.numero}` : 'Registrar anticipo a un proveedor'} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={pagar}>
        <p className="tenue">Es dinero que pagas antes de recibir la factura. Queda a tu favor y lo usas cuando llegue el documento.</p>
        <div className="rejilla-2">
          {fijo ? (
            <div className="campo"><span className="etiqueta">Proveedor</span><strong className="valor-fijo">{fijo.razonSocial}</strong></div>
          ) : (
            <SelectorProveedor valor={elegido} alCambiar={(p) => { setElegido(p); setOrdenId(''); }} />
          )}
          <Campo etiqueta="Monto" inputMode="numeric" valor={monto} alCambiar={setMonto} required ayuda="En pesos" />
          <label className="campo">
            <span className="etiqueta">Medio de pago</span>
            <select value={medio} onChange={(e) => setMedio(e.target.value)}>
              {Object.entries(MEDIOS_PAGO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          {medio !== 'efectivo' && <SelectorCuentaTesoreria etiqueta="Sale desde" valor={cuentaId} alCambiar={setCuentaId} opcional="La cuenta bancaria principal" />}
          <Campo etiqueta="Fecha" type="date" valor={fecha} alCambiar={setFecha} required max={hoy()} />
          <Campo etiqueta={medio === 'cheque' ? 'N° de cheque' : 'Referencia (opcional)'} valor={referencia} alCambiar={setReferencia} maxLength={60} required={medio === 'cheque'} />
          {!orden && ordenes.data && ordenes.data.length > 0 && (
            <label className="campo">
              <span className="etiqueta">Orden de compra (opcional)</span>
              <select value={ordenId} onChange={(e) => setOrdenId(e.target.value)}>
                <option value="">Ninguna</option>
                {ordenes.data.map((o) => <option key={o.id} value={o.id}>N° {o.numero} · {formatearPesos(o.neto)} neto · {ESTADOS_ORDEN[o.estado]?.texto ?? o.estado}</option>)}
              </select>
            </label>
          )}
          <Campo etiqueta="Nota (opcional)" valor={nota} alCambiar={setNota} maxLength={300} />
        </div>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando || valor <= 0}>{enviando ? 'Guardando…' : `Registrar anticipo de ${formatearPesos(valor)}`}</button>
        </div>
      </form>
    </Modal>
  );
}

/** El saldo a favor con un proveedor: de qué pagos viene, en qué se usó y las acciones. */
export function SaldoConProveedor({ proveedor: p, alCerrar }: { proveedor: ProveedorCorto; alCerrar(): void }) {
  const { puede } = useAuth();
  const { preguntar } = useConfirmar();
  const qc = useQueryClient();
  const pagar = puede('pagos.crear');
  const [vista, setVista] = useState<'resumen' | 'usar' | 'devolver'>('resumen');
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const anticipos = useQuery({
    queryKey: ['pagos-proveedores', 'anticipos', p.id],
    queryFn: async () => (await api.get<AnticiposProveedores>('/pagos-proveedores/anticipos', { params: { proveedorId: p.id } })).data,
  });
  const pagos = useQuery({
    queryKey: ['pagos-proveedores', 'de-proveedor', p.id],
    queryFn: async () => (await api.get<Pago[]>('/pagos-proveedores', { params: { proveedorId: p.id, limite: 200 } })).data,
  });
  const documentos = useQuery({
    queryKey: ['cuentas-por-pagar', p.id],
    queryFn: async () => (await api.get<Compra[]>(`/cuentas-por-pagar/${p.id}`)).data.filter((c) => (c.saldo ?? 0) > 0),
  });
  const suyo = anticipos.data?.proveedores.find((x) => x.proveedor.id === p.id);
  const disponible = suyo?.disponible ?? 0;
  const usos = usosDe(pagos.data ?? []);
  // El anticipo es en pesos: solo paga documentos en pesos.
  const pendientes = documentos.data?.filter((c) => esPesos(c.moneda));
  const fallo = anticipos.error ?? pagos.error;

  const listo = async () => {
    setVista('resumen');
    await refrescarPagos(qc);
  };
  const anular = async (u: UsoAnticipoProveedor) => {
    const motivo = await preguntar({
      titulo: `¿Anular el uso N° ${u.numero}?`, etiqueta: 'Motivo', accion: 'Anular uso', peligro: true,
      detalle: `${formatearPesos(u.monto)} vuelven a quedar a tu favor${u.tipo === 'aplicacion' ? ' y los documentos que pagó quedan otra vez pendientes' : ''}. Se reversa su asiento.`,
    });
    if (!motivo) return;
    setError('');
    setOcupado(true);
    try {
      await api.post(`/pagos-proveedores/anticipos/usos/${u.id}/anular`, { motivo });
      await refrescarPagos(qc);
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };

  if (vista === 'usar') {
    return (
      <UsarSaldo
        titulo={`Usar el anticipo de ${p.razonSocial}`} disponible={disponible} error={documentos.error} vacio="No hay documentos pendientes en pesos de este proveedor." alCerrar={() => setVista('resumen')} alListo={listo}
        documentos={pendientes?.map((c) => ({ id: c.id, texto: nombreCompra(c.tipo, c.folio), vence: c.fechaVencimiento ?? c.fechaEmision, saldo: c.saldo ?? 0 }))}
        enviar={(d) => api.post('/pagos-proveedores/anticipos/aplicar', { proveedorId: p.id, fecha: d.fecha, aplicaciones: d.aplicaciones.map((a) => ({ compraId: a.id, monto: a.monto })) })}
      />
    );
  }
  if (vista === 'devolver') {
    return (
      <DevolverDinero
        titulo={`${p.razonSocial} devolvió dinero`} explicacion="Registra el dinero que el proveedor te devolvió de lo que le pagaste por adelantado." etiquetaCuenta="Cuenta donde llegó" accion="Registrar"
        disponible={disponible} alCerrar={() => setVista('resumen')} alListo={listo}
        enviar={(d) => api.post('/pagos-proveedores/anticipos/devolver', { proveedorId: p.id, ...d })}
      />
    );
  }
  return (
    <Modal titulo={`Saldo a favor con ${p.razonSocial}`} alCerrar={alCerrar} ancho>
      <div className="formulario">
        {(error || fallo) && <Aviso tipo="error">{error || mensajeError(fallo)}</Aviso>}
        {!anticipos.data && !anticipos.error ? <p className="tenue">Cargando…</p> : anticipos.data && (
          <>
            <p>Tienes <strong>{formatearPesos(disponible)}</strong> a favor{disponible > 0 ? '.' : ': los anticipos ya se usaron.'}</p>
            {suyo && (
              <ul className="lista-simple">
                {suyo.pagos.map((x) => (
                  <li key={x.pagoId}>
                    <span>
                      Pago N° {x.numero} <span className="tenue chico">{fechaDia(x.fecha)} · {MEDIOS_PAGO[x.medio] ?? x.medio}</span>
                      {x.ordenCompra && <> · <Link to={`/ordenes-compra/${x.ordenCompra.id}`}>Orden N° {x.ordenCompra.numero}</Link></>}
                    </span>
                    <span className="existencia">{formatearPesos(x.disponible)}{x.disponible < x.anticipo && <small className="tenue linea-dialogo">de {formatearPesos(x.anticipo)}</small>}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {usos.length > 0 && (
          <>
            <h3 className="subtitulo">En qué se ha usado</h3>
            <HistorialUsos
              usos={usos} devolucion="El proveedor devolvió el dinero" ocupado={ocupado} alAnular={pagar ? anular : undefined}
              detalle={(u) => (
                <>
                  {porDocumento(u.lineas, (l) => l.compraId).map((l) => <div key={l.compraId}><Link to={`/compras/${l.compraId}`}>{nombreCompra(l.tipo ?? '', l.folio) || 'Documento'}</Link>: {formatearPesos(l.monto)}</div>)}
                  <div className="tenue">Del {[...new Set(u.lineas.map((l) => l.pagoNumero))].map((n) => `pago N° ${n}`).join(', ')}</div>
                </>
              )}
            />
          </>
        )}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cerrar</button>
          {pagar && disponible > 0 && <button type="button" className="boton secundario" onClick={() => setVista('devolver')}>Registrar devolución del dinero</button>}
          {pagar && disponible > 0 && <button type="button" className="boton primario" disabled={!pendientes?.length} title={pendientes?.length === 0 ? 'No hay documentos pendientes en pesos' : undefined} onClick={() => setVista('usar')}>Usar en documentos</button>}
        </div>
      </div>
    </Modal>
  );
}
