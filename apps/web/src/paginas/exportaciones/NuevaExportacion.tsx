import { FormEvent, useEffect, useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import FormCliente from '../../componentes/FormCliente';
import { IconoMas } from '../../componentes/Iconos';
import { SelectorProducto } from '../../componentes/SelectorProducto';
import { aPesos, formatearMoneda, leerDecimalMoneda } from '../../formato';
import type { Cliente, Sucursal } from '../../tipos';
import { hoy } from '../compras/tipos';
import { CampoTipoCambio } from '../monedas/comun';
import SeriesPedido, { agregarSeries } from '../pedidos/SeriesPedido';
import Modal from '../../componentes/Modal';
import { useTablasAduana, type CondicionExportacion, type ExportacionDetalle, type FilaTabla, type MonedaExportacion } from './tipos';

interface Linea {
  producto: { id: string; nombre: string | null; controlSeries?: boolean } | null;
  descripcion: string;
  cantidad: string;
  precio: string;
  series: string[];
}
const lineaVacia = (): Linea => ({ producto: null, descripcion: '', cantidad: '1', precio: '', series: [] });

/** Datos de Aduana: '' significa «el valor por defecto» (de la tabla o del resto del formulario). */
interface FormAduana {
  modalidad: string;
  clausula: string;
  totalClausula: string;
  via: string;
  puertoEmbarque: string;
  puertoDesembarque: string;
  paisDestino: string;
  formaPago: string;
  flete: string;
  seguro: string;
  totalBultos: string;
  tipoBulto: string;
  pesoBruto: string;
  pesoNeto: string;
  unidadPeso: string;
  nombreTransporte: string;
}
const ADUANA_VACIA: FormAduana = {
  modalidad: '', clausula: '', totalClausula: '', via: '', puertoEmbarque: '', puertoDesembarque: '', paisDestino: '', formaPago: '',
  flete: '', seguro: '', totalBultos: '', tipoBulto: '', pesoBruto: '', pesoNeto: '', unidadPeso: '', nombreTransporte: '',
};

/** Número opcional: null si el campo está vacío. */
const opcional = (t: string) => (t.trim() ? leerDecimalMoneda(t) : null);
const entero = (t: string) => (t ? Number(t) : undefined);

/**
 * Factura de exportación (DTE 110): venta en dólares o euros a un cliente extranjero, exenta de IVA. La mercadería sale
 * del stock de la sucursal elegida y la factura queda por cobrar en Cobranza, en su moneda.
 */
export default function NuevaExportacion() {
  const navegar = useNavigate();
  const qc = useQueryClient();
  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data });
  const tablas = useTablasAduana();
  const t = tablas.data;
  // Un id por formulario: si la red falla y se reintenta, la API no duplica la venta.
  const [idVenta] = useState(() => crypto.randomUUID());
  const [cliente, setCliente] = useState<Cliente | null>(null);
  const [moneda, setMoneda] = useState<MonedaExportacion>('USD');
  const [tipoCambio, setTipoCambio] = useState(NaN);
  const [sucursalId, setSucursalId] = useState('');
  const [lineas, setLineas] = useState<Linea[]>([lineaVacia()]);
  const [seriesDespues, setSeriesDespues] = useState(false);
  const [condicion, setCondicion] = useState<CondicionExportacion>('credito');
  const [vencimiento, setVencimiento] = useState('');
  const [aduana, setAduana] = useState<FormAduana>(ADUANA_VACIA);
  const [verAduana, setVerAduana] = useState(false);
  const [nota, setNota] = useState('');
  const [creando, setCreando] = useState(false);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const sucursal = sucursalId || sucursales.data?.[0]?.id || '';
  const fecha = hoy();

  const cambiar = (i: number, p: Partial<Linea>) => setLineas(lineas.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const cambiarAduana = (p: Partial<FormAduana>) => setAduana({ ...aduana, ...p });
  const totalOrigen = Math.round(lineas.reduce((s, l) => s + (Number(l.cantidad) || 0) * (leerDecimalMoneda(l.precio) || 0), 0) * 10_000) / 10_000;
  const totalPesos = tipoCambio > 0 ? aPesos(totalOrigen, tipoCambio) : null;
  const porDefecto = t?.porDefecto;
  const monedas = t?.monedas ?? [{ codigo: 'USD' as const, nombre: 'DOLAR USA' }, { codigo: 'EUR' as const, nombre: 'EURO' }];

  // Las líneas del formulario, como las espera la entrada de números de serie.
  const lineasSeries = lineas.map((l, i) => ({ linea: i + 1, descripcion: l.producto?.nombre ?? '', pendiente: 1, seriesPorUnidad: l.producto?.controlSeries ? 1 : 0 }));
  const cantidades = Object.fromEntries(lineas.map((l, i) => [i + 1, l.cantidad]));
  const series = { numeros: Object.fromEntries(lineas.map((l, i) => [i + 1, l.series])), despues: seriesDespues };

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (!cliente) return setError('Elige el cliente extranjero');
    if (!(tipoCambio > 0)) return setError('Indica el tipo de cambio');
    if (lineas.some((l) => !l.producto)) return setError('Elige el producto de cada línea');
    if (lineas.some((l) => !(Number(l.cantidad) > 0) || !(leerDecimalMoneda(l.precio) > 0))) return setError('Revisa las cantidades y los precios de las líneas');
    const conSeries = agregarSeries(lineasSeries, cantidades, lineas.map((l, i) => ({ linea: i + 1, cantidad: Number(l.cantidad) })), series);
    if (typeof conSeries === 'string') return setError(conSeries);
    if (!aduana.puertoEmbarque || !aduana.puertoDesembarque) {
      setVerAduana(true);
      return setError('Indica los puertos de embarque y desembarque en «Datos de Aduana»');
    }
    const decimales = [aduana.totalClausula, aduana.flete, aduana.seguro, aduana.pesoBruto, aduana.pesoNeto].filter((x) => x.trim());
    if (decimales.some((x) => Number.isNaN(leerDecimalMoneda(x)))) {
      setVerAduana(true);
      return setError('Revisa los montos y pesos de «Datos de Aduana»: hay un número no válido');
    }
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<ExportacionDetalle>('/exportaciones', {
        id: idVenta,
        clienteId: cliente.id,
        sucursalId: sucursal,
        moneda,
        tipoCambio,
        condicion,
        vencimiento: condicion === 'credito' && vencimiento ? vencimiento : undefined,
        lineas: lineas.map((l) => ({ productoId: l.producto!.id, descripcion: l.descripcion.trim() || undefined, cantidad: Number(l.cantidad), precioUnitario: leerDecimalMoneda(l.precio), series: l.series })),
        seriesDespues,
        aduana: {
          modalidad: entero(aduana.modalidad),
          clausula: entero(aduana.clausula),
          totalClausula: opcional(aduana.totalClausula) ?? undefined,
          via: entero(aduana.via),
          puertoEmbarque: Number(aduana.puertoEmbarque),
          puertoDesembarque: Number(aduana.puertoDesembarque),
          paisDestino: entero(aduana.paisDestino),
          formaPago: entero(aduana.formaPago),
          flete: opcional(aduana.flete),
          seguro: opcional(aduana.seguro),
          totalBultos: aduana.totalBultos ? Number(aduana.totalBultos) : null,
          tipoBulto: aduana.tipoBulto ? Number(aduana.tipoBulto) : null,
          pesoBruto: opcional(aduana.pesoBruto),
          pesoNeto: opcional(aduana.pesoNeto),
          unidadPeso: aduana.unidadPeso ? Number(aduana.unidadPeso) : null,
          nombreTransporte: aduana.nombreTransporte.trim() || null,
        },
        nota: nota.trim() || undefined,
      });
      await qc.invalidateQueries({ queryKey: ['exportaciones'] });
      await qc.invalidateQueries({ queryKey: ['cobranza'] });
      await qc.invalidateQueries({ queryKey: ['documentos'] });
      await qc.invalidateQueries({ queryKey: ['series'] });
      navegar(`/exportaciones/${data.id}`);
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  /** Selector de una tabla de Aduana; con `vacio`, la opción vacía significa «el valor por defecto». */
  const selector = (etiqueta: string, campo: keyof FormAduana, filas: FilaTabla[] | undefined, vacio: string, ayuda?: string) => (
    <label className="campo">
      <span className="etiqueta">{etiqueta}</span>
      <select value={aduana[campo]} onChange={(e) => cambiarAduana({ [campo]: e.target.value })}>
        <option value="">{vacio}</option>
        {filas?.map((f) => <option key={f.codigo} value={f.codigo}>{f.nombre}</option>)}
      </select>
      {ayuda && <small className="campo-ayuda">{ayuda}</small>}
    </label>
  );
  const nombreDe = (filas: FilaTabla[] | undefined, codigo: number | undefined) => filas?.find((f) => f.codigo === codigo)?.nombre ?? '';

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <Link to="/exportaciones" className="tenue chico">← Exportaciones</Link>
        <h1>Nueva factura de exportación</h1>
        <p className="tenue">Exenta de IVA, en dólares o euros. Se emite al SII como factura de exportación electrónica (110).</p>
      </header>
      {tablas.error && <Aviso tipo="error">No se pudieron cargar las tablas de Aduana: {mensajeError(tablas.error)}</Aviso>}
      <form className="formulario" onSubmit={enviar}>
        <section className="tarjeta">
          <div className="rejilla-2">
            <SelectorClienteExtranjero valor={cliente} alCambiar={setCliente} alNuevo={() => setCreando(true)} />
            <label className="campo">
              <span className="etiqueta">Moneda</span>
              <select value={moneda} onChange={(e) => setMoneda(e.target.value as MonedaExportacion)}>
                {monedas.map((m) => <option key={m.codigo} value={m.codigo}>{m.codigo} · {m.nombre}</option>)}
              </select>
            </label>
            <CampoTipoCambio moneda={moneda} fecha={fecha} alCambiar={setTipoCambio} />
            <label className="campo">
              <span className="etiqueta">Sucursal de salida</span>
              <select value={sucursal} onChange={(e) => setSucursalId(e.target.value)} required>
                {sucursales.data?.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
              </select>
              <small className="campo-ayuda">La mercadería sale del stock de esta sucursal.</small>
            </label>
          </div>
          {cliente?.bloqueado && <Aviso tipo="practica">{cliente.razonSocial} está bloqueado para crédito{cliente.motivoBloqueo ? `: ${cliente.motivoBloqueo}` : ''}.</Aviso>}
        </section>

        <section className="tarjeta">
          <h2>Productos</h2>
          {lineas.map((l, i) => {
            const precio = leerDecimalMoneda(l.precio);
            return (
              <div key={i} className="linea-compra">
                <SelectorProducto etiqueta="Producto" valor={l.producto} alCambiar={(producto) => cambiar(i, { producto, series: [] })} tipos={['simple', 'pesable']} />
                <Campo etiqueta="Descripción (opcional)" valor={l.descripcion} alCambiar={(descripcion) => cambiar(i, { descripcion })} maxLength={200} placeholder={l.producto?.nombre ?? ''} />
                <Campo etiqueta="Cantidad" type="number" min={0.001} step="any" valor={l.cantidad} alCambiar={(cantidad) => cambiar(i, { cantidad })} required />
                <Campo
                  etiqueta={`Precio unitario (${moneda})`}
                  inputMode="decimal"
                  valor={l.precio}
                  alCambiar={(p) => cambiar(i, { precio: p })}
                  required
                  error={l.precio && Number.isNaN(precio) ? 'Número no válido' : undefined}
                  ayuda={tipoCambio > 0 && precio > 0 ? `≈ ${formatearPesos(aPesos(precio, tipoCambio))} por unidad` : undefined}
                />
                <span />
                {lineas.length > 1 ? <button type="button" className="boton fantasma chico" onClick={() => setLineas(lineas.filter((_, j) => j !== i))}>Quitar</button> : <span />}
              </div>
            );
          })}
          <button type="button" className="boton secundario chico" onClick={() => setLineas([...lineas, lineaVacia()])}><IconoMas tam={14} /> Agregar línea</button>
          <SeriesPedido
            lineas={lineasSeries} cantidades={cantidades} valor={series} documento="la factura"
            alCambiar={(x) => { setSeriesDespues(x.despues); setLineas(lineas.map((l, i) => ({ ...l, series: x.numeros[i + 1] ?? [] }))); }}
          />
          <dl className="totales">
            <dt><strong>Total (exento)</strong></dt><dd><strong>{formatearMoneda(totalOrigen, moneda)}</strong></dd>
            <dt>Equivalente en pesos</dt><dd>{totalPesos === null ? <span className="tenue">Falta el tipo de cambio</span> : formatearPesos(totalPesos)}</dd>
          </dl>
        </section>

        <section className="tarjeta">
          <h2>Condición de pago</h2>
          <div className="rejilla-2">
            <label className="campo">
              <span className="etiqueta">Condición</span>
              <select value={condicion} onChange={(e) => setCondicion(e.target.value as CondicionExportacion)}>
                <option value="credito">Crédito</option>
                <option value="contado">Contado</option>
              </select>
              <small className="campo-ayuda">En los dos casos el cobro se registra en Cobranza, en {moneda}; al contado vence hoy.</small>
            </label>
            {condicion === 'credito' && (
              <Campo
                etiqueta="Vencimiento (opcional)"
                type="date"
                valor={vencimiento}
                alCambiar={setVencimiento}
                min={fecha}
                ayuda={`Si lo dejas vacío, vence según los días de crédito del cliente${cliente?.diasCredito ? ` (${cliente.diasCredito} días)` : ''}.`}
              />
            )}
          </div>

          <details className="seccion-plegable" open={verAduana} onToggle={(e) => setVerAduana((e.target as HTMLDetailsElement).open)}>
            <summary>Datos de Aduana</summary>
            {tablas.isLoading && <p className="tenue">Cargando las tablas de Aduana…</p>}
            <div className="rejilla-3">
              {selector('Modalidad de venta', 'modalidad', t?.modalidades, `Por defecto: ${nombreDe(t?.modalidades, porDefecto?.modalidad) || 'a firme'}`)}
              {selector('Cláusula de venta', 'clausula', t?.clausulas, `Por defecto: ${nombreDe(t?.clausulas, porDefecto?.clausula) || 'FOB'}`)}
              <Campo
                etiqueta={`Total de la cláusula (${moneda})`}
                inputMode="decimal"
                valor={aduana.totalClausula}
                alCambiar={(totalClausula) => cambiarAduana({ totalClausula })}
                placeholder={totalOrigen ? formatearMoneda(totalOrigen, moneda) : ''}
                ayuda="Si lo dejas vacío, el total de la factura"
              />
              {selector('Vía de transporte', 'via', t?.vias, `Por defecto: ${nombreDe(t?.vias, porDefecto?.via) || 'marítima'}`)}
              {selector('Forma de pago (Aduana)', 'formaPago', t?.formasPago, `Por defecto: ${nombreDe(t?.formasPago, porDefecto?.formaPago) || 'cobranza'}`)}
              {selector('País de destino', 'paisDestino', t?.paises, `Por defecto: ${cliente?.paisNombre ?? 'el país del cliente'}`)}
              <label className="campo">
                <span className="etiqueta">Puerto de embarque</span>
                <select value={aduana.puertoEmbarque} onChange={(e) => cambiarAduana({ puertoEmbarque: e.target.value })} aria-required="true">
                  <option value="">Elige el puerto…</option>
                  {t?.puertos.map((f) => <option key={f.codigo} value={f.codigo}>{f.nombre}</option>)}
                </select>
              </label>
              <label className="campo">
                <span className="etiqueta">Puerto de desembarque</span>
                <select value={aduana.puertoDesembarque} onChange={(e) => cambiarAduana({ puertoDesembarque: e.target.value })} aria-required="true">
                  <option value="">Elige el puerto…</option>
                  {t?.puertos.map((f) => <option key={f.codigo} value={f.codigo}>{f.nombre}</option>)}
                </select>
              </label>
              <Campo etiqueta="Nombre del transporte (opcional)" valor={aduana.nombreTransporte} alCambiar={(nombreTransporte) => cambiarAduana({ nombreTransporte })} maxLength={40} placeholder="Nave o vuelo" />
              <Campo etiqueta={`Flete (${moneda}, opcional)`} inputMode="decimal" valor={aduana.flete} alCambiar={(flete) => cambiarAduana({ flete })} />
              <Campo etiqueta={`Seguro (${moneda}, opcional)`} inputMode="decimal" valor={aduana.seguro} alCambiar={(seguro) => cambiarAduana({ seguro })} />
              <Campo etiqueta="Total de bultos (opcional)" type="number" min={1} step={1} valor={aduana.totalBultos} alCambiar={(totalBultos) => cambiarAduana({ totalBultos })} />
              {selector('Tipo de bulto', 'tipoBulto', t?.tiposBulto, 'Sin indicar')}
              <Campo etiqueta="Peso bruto (opcional)" inputMode="decimal" valor={aduana.pesoBruto} alCambiar={(pesoBruto) => cambiarAduana({ pesoBruto })} />
              <Campo etiqueta="Peso neto (opcional)" inputMode="decimal" valor={aduana.pesoNeto} alCambiar={(pesoNeto) => cambiarAduana({ pesoNeto })} />
              {selector('Unidad de los pesos', 'unidadPeso', t?.unidades, `Por defecto: ${nombreDe(t?.unidades, porDefecto?.unidadPeso) || 'kilogramo'}`)}
            </div>
          </details>
        </section>

        <section className="tarjeta">
          <Campo etiqueta="Nota (opcional)" valor={nota} alCambiar={setNota} maxLength={300} />
          {error && <Aviso tipo="error">{error}</Aviso>}
          <div className="acciones">
            <Link to="/exportaciones" className="boton secundario">Cancelar</Link>
            <button className="boton primario" disabled={enviando}>
              {enviando ? 'Emitiendo…' : `Emitir factura de exportación${totalOrigen ? ` por ${formatearMoneda(totalOrigen, moneda)}` : ''}`}
            </button>
          </div>
        </section>
      </form>
      {/* Fuera del formulario de la venta: el alta del cliente es otro formulario. */}
      {creando && (
        <Modal titulo="Nuevo cliente extranjero" alCerrar={() => setCreando(false)} ancho>
          <FormCliente extranjeroInicial soloExtranjero alGuardar={(c) => { setCreando(false); setCliente(c); }} alCancelar={() => setCreando(false)} />
        </Modal>
      )}
    </div>
  );
}

/** Busca un cliente extranjero por nombre; si no existe, deja crearlo ahí mismo. */
function SelectorClienteExtranjero({ valor, alCambiar, alNuevo }: { valor: Cliente | null; alCambiar(c: Cliente | null): void; alNuevo(): void }) {
  const { puede } = useAuth();
  const id = useId();
  const [texto, setTexto] = useState('');
  const [buscar, setBuscar] = useState('');
  useEffect(() => {
    const espera = setTimeout(() => setBuscar(texto.trim()), 250);
    return () => clearTimeout(espera);
  }, [texto]);
  const resultados = useQuery({
    queryKey: ['clientes', 'extranjeros', buscar],
    queryFn: async () => (await api.get<Cliente[]>('/clientes', { params: { buscar } })).data.filter((c) => c.extranjero).slice(0, 8),
    enabled: buscar.length >= 2,
  });

  if (valor) {
    return (
      <div className="campo">
        <span className="etiqueta">Cliente</span>
        <div className="elegido-linea">
          <strong>{valor.razonSocial}</strong>{' '}
          <span className="tenue chico">{[valor.paisNombre, valor.identificadorFiscal].filter(Boolean).join(' · ')}</span>
          <button type="button" className="boton fantasma chico" onClick={() => alCambiar(null)}>Cambiar</button>
        </div>
      </div>
    );
  }
  return (
    <div className="campo selector-producto">
      <label htmlFor={id}>Cliente extranjero</label>
      <input id={id} type="search" placeholder="Nombre del cliente…" value={texto} onChange={(e) => setTexto(e.target.value)} autoComplete="off" />
      {buscar.length >= 2 && (
        <ul className="resultados" role="listbox">
          {resultados.data?.length ? (
            resultados.data.map((c) => (
              <li key={c.id}>
                <button type="button" onClick={() => { alCambiar(c); setTexto(''); }}>
                  {c.razonSocial} <span className="tenue chico">{c.paisNombre ?? ''}</span>
                </button>
              </li>
            ))
          ) : (
            <li className="tenue chico">{resultados.isFetching ? 'Buscando…' : 'Ningún cliente extranjero coincide'}</li>
          )}
        </ul>
      )}
      {puede('clientes.editar') && (
        <button type="button" className="boton fantasma chico" onClick={alNuevo}><IconoMas tam={14} /> Nuevo cliente extranjero</button>
      )}
    </div>
  );
}
