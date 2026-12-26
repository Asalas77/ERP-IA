import { FormEvent, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { esPesos, fechaDia, formatearMoneda, siglaMoneda } from '../../formato';
import { ESTADOS_COMPRA, hoy, nombreCompra, type Compra } from '../compras/tipos';
import Modal from '../../componentes/Modal';
import { SelectorCuentaTesoreria } from '../tesoreria/comun';
import { nombreImportacion, type ImportacionDetalle } from './tipos';
import { claveLinea } from './ImportacionPiezas';

/* ------------------------------------------------------------------ diálogos */

/** Elige un documento sin importación: facturas del mismo proveedor en la moneda de la importación, o gastos chilenos en pesos. */
export function DialogoVincular({ importacion: d, alCerrar, alVincular }: { importacion: ImportacionDetalle; alCerrar(): void; alVincular(compraId: string): Promise<boolean> }) {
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
        <thead><tr><th scope="col">Documento</th><th scope="col">Proveedor</th><th scope="col" className="numero">Total</th><th /></tr></thead>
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

export function DialogoPagoDin({ importacion: d, alCerrar, alListo }: { importacion: ImportacionDetalle; alCerrar(): void; alListo(x: ImportacionDetalle): Promise<void> }) {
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

export function DialogoCostear({ importacion: d, alCerrar, alListo }: { importacion: ImportacionDetalle; alCerrar(): void; alListo(x: ImportacionDetalle): Promise<void> }) {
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

export function DialogoAnular({ importacion: d, alCerrar, alListo }: { importacion: ImportacionDetalle; alCerrar(): void; alListo(x: ImportacionDetalle): Promise<void> }) {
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
