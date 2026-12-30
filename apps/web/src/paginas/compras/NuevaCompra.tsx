import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { calcularIva, formatearPesos, impuestosAdicionales, tasaEn } from '@erpia/dominio';
import { useImpuestos } from '../../impuestos';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { SelectorProducto } from '../../componentes/SelectorProducto';
import { aPesos, esPesos, fechaDia, formatearMoneda, leerDecimalMoneda, MONEDAS_RESPALDO, type CodigoMoneda } from '../../formato';
import type { Sucursal } from '../../tipos';
import type { ImportacionDetalle } from '../importaciones/tipos';
import { aEntradas, errorLotes, LotesDeLinea, type LoteEscrito } from '../inventario/EditorLotes';
import { CampoTipoCambio } from '../monedas/comun';
import { SelectorClasificacion, useClasesActivo } from './SelectorClasificacion';
import { SelectorProveedor } from './SelectorProveedor';
import { hoy, nombreCompra, TIPO_FACTURA_EXTRANJERA, TIPOS_COMPRA, type CategoriaGasto, type Compra, type DevolucionBreve, type Proveedor, type TipoCompra } from './tipos';

interface Linea {
  descripcion: string;
  producto: { id: string; nombre: string | null; codigoImpuestoAdicional?: number | null } | null;
  categoriaGastoId: string;
  claseActivoId: string;
  cantidad: string;
  costoUnitario: string;
  exento: boolean;
  lotes: LoteEscrito[];
}
const lineaVacia = (): Linea => ({ descripcion: '', producto: null, categoriaGastoId: '', claseActivoId: '', cantidad: '1', costoUnitario: '', exento: false, lotes: [] });

/**
 * Registro a mano de un documento que no llega por el SII: boletas, honorarios, facturas en papel o compras sin
 * documento. Queda por revisar hasta que alguien lo acepta.
 */
export default function NuevaCompra() {
  const navegar = useNavigate();
  const { yo } = useAuth();
  const impuestos = useImpuestos();
  const qc = useQueryClient();
  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data });
  const categorias = useQuery({ queryKey: ['categorias-gasto'], queryFn: async () => (await api.get<CategoriaGasto[]>('/categorias-gasto')).data });
  const clases = useClasesActivo();
  // Desde una importación (C7.2) se llega con ?importacionId=: el documento queda vinculado a ella al crearlo.
  const [parametros] = useSearchParams();
  const importacionId = parametros.get('importacionId');
  const importacion = useQuery({
    queryKey: ['importacion', importacionId],
    queryFn: async () => (await api.get<ImportacionDetalle>(`/importaciones/${importacionId}`)).data,
    enabled: !!importacionId,
  });
  const imp = importacion.data;
  const [proveedor, setProveedor] = useState<Proveedor | null>(null);
  const [tipo, setTipo] = useState<TipoCompra>('boleta');
  const [folio, setFolio] = useState('');
  const [fechaEmision, setFechaEmision] = useState(hoy());
  const [sucursalId, setSucursalId] = useState('');
  const [nota, setNota] = useState('');
  const [lineas, setLineas] = useState<Linea[]>([lineaVacia()]);
  // Moneda extranjera (C7.1): solo para proveedores extranjeros; con CLP el formulario es el de siempre.
  const [moneda, setMoneda] = useState<CodigoMoneda>('CLP');
  const [tipoCambio, setTipoCambio] = useState(NaN);
  /** Impuestos adicionales escritos a mano; null: los calculados con el impuesto de cada producto. */
  const [costoEscrito, setCostoEscrito] = useState<string | null>(null);
  const [anticipoEscrito, setAnticipoEscrito] = useState<string | null>(null);
  // Una nota de crédito dice qué factura corrige y, si es por mercadería devuelta, qué devolución acredita.
  const [referenciaId, setReferenciaId] = useState('');
  const [devolucionId, setDevolucionId] = useState('');
  const esNota = tipo === 'nota_credito' && !!proveedor;
  const facturas = useQuery({
    queryKey: ['compras', 'corregibles', proveedor?.id],
    queryFn: async () => (await api.get<Compra[]>('/compras', { params: { proveedorId: proveedor!.id, estado: 'aceptada', limite: 200 } })).data.filter((c) => ['factura', 'factura_exenta', 'factura_compra', 'nota_debito'].includes(c.tipo)),
    enabled: esNota,
  });
  const devoluciones = useQuery({
    queryKey: ['devoluciones-proveedor', 'por-acreditar', proveedor?.id],
    queryFn: async () => (await api.get<{ datos: DevolucionBreve[] }>('/devoluciones-proveedor', { params: { proveedorId: proveedor!.id, estado: 'emitida', limite: 200 } })).data.datos,
    enabled: esNota,
  });
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const sucursal = sucursalId || sucursales.data?.[0]?.id || '';

  const cambiar = (i: number, p: Partial<Linea>) => setLineas(lineas.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const subtotal = lineas.reduce((t, l) => t + Math.round((Number(l.cantidad) || 0) * (Number(l.costoUnitario) || 0)), 0);
  const afecto = lineas.filter((l) => !l.exento).reduce((t, l) => t + Math.round((Number(l.cantidad) || 0) * (Number(l.costoUnitario) || 0)), 0);
  const conIva = ['factura', 'factura_compra', 'nota_debito', 'nota_credito'].includes(tipo);
  const iva = conIva ? calcularIva(afecto, tasaEn(impuestos.iva, fechaEmision)) : 0;
  // Los impuestos adicionales van aparte en facturas y notas: se proponen según los productos y se ajustan a los del papel.
  const admiteAdicionales = ['factura', 'nota_debito', 'nota_credito'].includes(tipo);
  const calculados = admiteAdicionales
    ? impuestosAdicionales(
        impuestos, lineas.filter((l) => !l.exento).map((l) => ({ neto: Math.round((Number(l.cantidad) || 0) * (Number(l.costoUnitario) || 0)), codigo: l.producto?.codigoImpuestoAdicional })), fechaEmision,
      )
    : { costo: 0, anticipo: 0 };
  // Un pack puede no tener su propio impuesto: fuera de la ferretería los campos están siempre que haya mercadería.
  const conMercaderia = admiteAdicionales && yo?.empresa.rubro !== 'ferreteria' && lineas.some((l) => l.producto);
  const pideCosto = calculados.costo > 0 || conMercaderia;
  const pideAnticipo = calculados.anticipo > 0 || conMercaderia;
  const monto = (pide: boolean, escrito: string | null, calculado: number) => (pide ? (escrito === null ? calculado : Math.round(Number(escrito)) || 0) : 0);
  const impuestoCosto = monto(pideCosto, costoEscrito, calculados.costo);
  const ivaAnticipado = monto(pideAnticipo, anticipoEscrito, calculados.anticipo);
  const ayudaImpuesto = (calculado: number, destino: string) =>
    `${calculado > 0 ? `Según los productos son ${formatearPesos(calculado)}. Ajústalo si` : 'Déjalo en 0 si la factura no lo trae, o cámbialo si'} la factura dice otro monto. ${destino}`;
  const total = subtotal + iva + impuestoCosto + ivaAnticipado;
  const retencion = tipo === 'boleta_honorarios' ? Math.round((subtotal * tasaEn(impuestos.retencionHonorarios, fechaEmision)) / 100) : 0;
  const extranjero = !!proveedor?.extranjero;
  const tipos = extranjero ? [TIPO_FACTURA_EXTRANJERA, ...TIPOS_COMPRA.filter((t) => t.valor === 'sin_documento')] : TIPOS_COMPRA;
  const ayudaPrecio = tipos.find((t) => t.valor === tipo)?.ayuda;
  const enOrigen = !esPesos(moneda);
  // En moneda extranjera los montos van con decimales; el total en pesos sale del total en origen por el tipo de cambio.
  const totalOrigen = enOrigen ? Math.round(lineas.reduce((t, l) => t + (Number(l.cantidad) || 0) * (leerDecimalMoneda(l.costoUnitario) || 0), 0) * 10_000) / 10_000 : 0;
  const totalPesos = enOrigen && tipoCambio > 0 ? aPesos(totalOrigen, tipoCambio) : null;

  const elegirProveedor = (p: Proveedor | null) => {
    setProveedor(p);
    setReferenciaId('');
    setDevolucionId('');
    if (p?.extranjero) {
      setTipo(TIPO_FACTURA_EXTRANJERA.valor);
      setMoneda(imp && imp.proveedor.id === p.id ? imp.moneda : p.moneda ?? 'USD');
    } else {
      if (tipo === TIPO_FACTURA_EXTRANJERA.valor) setTipo('boleta');
      setMoneda('CLP');
    }
    // La categoría habitual del proveedor se propone para las líneas que aún no la tienen.
    if (p?.categoriaGastoId) setLineas(lineas.map((l) => (l.producto || l.categoriaGastoId || l.claseActivoId ? l : { ...l, categoriaGastoId: p.categoriaGastoId! })));
  };

  // Lo de una importación entra al costearla: sus lotes se indican ahí. Una nota de crédito no trae mercadería.
  const conLotes = !importacionId && tipo !== 'nota_credito';

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (conLotes && lineas.some((l) => l.lotes.length > 0 && errorLotes(l.lotes, Number(l.cantidad)))) return setError('Corrige los lotes marcados');
    if (!proveedor) return setError('Elige el proveedor');
    if (enOrigen && !(tipoCambio > 0)) return setError('Indica el tipo de cambio');
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<Compra>('/compras', {
        proveedorId: proveedor.id, tipo, folio: folio ? Number(folio) : undefined, fechaEmision, sucursalId: sucursal, nota: nota.trim() || undefined,
        // En moneda extranjera el precio unitario va en la moneda del documento; la API calcula los pesos con el tipo de cambio.
        ...(enOrigen ? { moneda, tipoCambio } : {}),
        ...(importacionId ? { importacionId } : {}),
        ...(tipo === 'nota_credito' ? { referenciaId: referenciaId || undefined, devolucionProveedorId: devolucionId || undefined } : {}),
        ...(impuestoCosto > 0 ? { impuestoCosto } : {}),
        ...(ivaAnticipado > 0 ? { ivaAnticipado } : {}),
        lineas: lineas.map((l) => ({
          descripcion: l.descripcion.trim() || l.producto?.nombre || 'Sin descripción', productoId: l.producto?.id ?? null,
          categoriaGastoId: l.producto ? null : l.categoriaGastoId || null, claseActivoId: l.producto ? null : l.claseActivoId || null, cantidad: Number(l.cantidad),
          costoUnitario: enOrigen ? leerDecimalMoneda(l.costoUnitario) : Number(l.costoUnitario), exento: enOrigen ? true : l.exento,
          ...(conLotes && l.producto && l.lotes.length ? { lotes: aEntradas(l.lotes) } : {}),
        })),
      });
      await qc.invalidateQueries({ queryKey: ['compras'] });
      if (importacionId) {
        await qc.invalidateQueries({ queryKey: ['importacion', importacionId] });
        await qc.invalidateQueries({ queryKey: ['importaciones'] });
      }
      navegar(`/compras/${data.id}`);
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        {importacionId ? (
          <Link to={`/importaciones/${importacionId}`} className="tenue chico">← {imp ? `Importación N° ${imp.numero}` : 'Importación'}</Link>
        ) : (
          <Link to="/compras" className="tenue chico">← Compras</Link>
        )}
        <h1>Registrar documento de proveedor</h1>
        <p className="tenue">Las facturas electrónicas llegan solas desde el SII: regístralas a mano solo si no aparecen.</p>
      </header>
      {importacionId && importacion.error && <Aviso tipo="error">{mensajeError(importacion.error)}</Aviso>}
      {imp && (
        <Aviso tipo="info">
          Queda vinculado a la <Link to={`/importaciones/${imp.id}`}>importación N° {imp.numero}</Link> ({imp.referencia}): la factura de {imp.proveedor.razonSocial} en{' '}
          {imp.moneda === 'CLF' ? 'UF' : imp.moneda} es la mercadería; un documento chileno en pesos es un gasto de internación y su neto va al costo de la importación.
          Al aceptarlo no mueve stock: la mercadería entra al costear la importación.
        </Aviso>
      )}
      <form className="formulario" onSubmit={enviar}>
        <section className="tarjeta">
          <div className="rejilla-2">
            <SelectorProveedor valor={proveedor} alCambiar={elegirProveedor} />
            <label className="campo">
              <span className="etiqueta">Tipo de documento</span>
              <select value={tipo} onChange={(e) => setTipo(e.target.value as TipoCompra)}>
                {tipos.map((t) => <option key={t.valor} value={t.valor}>{t.texto}</option>)}
              </select>
              <small className="campo-ayuda">{ayudaPrecio}</small>
            </label>
            {tipo !== 'sin_documento' && tipo !== TIPO_FACTURA_EXTRANJERA.valor && <Campo etiqueta="Folio" type="number" min={1} valor={folio} alCambiar={setFolio} required />}
            {tipo === TIPO_FACTURA_EXTRANJERA.valor && <Campo etiqueta="N° de factura (opcional)" type="number" min={1} valor={folio} alCambiar={setFolio} />}
            {esNota && (
              <label className="campo">
                <span className="etiqueta">Factura que corrige</span>
                <select value={referenciaId} onChange={(e) => setReferenciaId(e.target.value)} required>
                  <option value="" disabled>{facturas.data?.length === 0 ? 'No hay facturas aceptadas de este proveedor' : 'Elige la factura…'}</option>
                  {facturas.data?.map((c) => <option key={c.id} value={c.id}>{nombreCompra(c.tipo, c.folio)} · {fechaDia(c.fechaEmision)} · {formatearPesos(c.total)}</option>)}
                </select>
              </label>
            )}
            {esNota && !!devoluciones.data?.length && (
              <label className="campo">
                <span className="etiqueta">Devolución que acredita (opcional)</span>
                <select value={devolucionId} onChange={(e) => setDevolucionId(e.target.value)}>
                  <option value="">Ninguna: es por otra cosa</option>
                  {devoluciones.data.map((d) => <option key={d.id} value={d.id}>N° {d.numero} · {fechaDia(d.fecha)} · {formatearPesos(d.pendiente)} por acreditar</option>)}
                </select>
                <small className="campo-ayuda">Si devolviste mercadería, elígela: al aceptar la nota queda acreditada.</small>
              </label>
            )}
            <Campo etiqueta="Fecha de emisión" type="date" valor={fechaEmision} alCambiar={setFechaEmision} required max={hoy()} />
            {extranjero && (
              <label className="campo">
                <span className="etiqueta">Moneda del documento</span>
                <select value={moneda} onChange={(e) => setMoneda(e.target.value as CodigoMoneda)}>
                  {MONEDAS_RESPALDO.map((m) => <option key={m.codigo} value={m.codigo}>{m.nombre}</option>)}
                </select>
              </label>
            )}
            {enOrigen && <CampoTipoCambio moneda={moneda} fecha={fechaEmision} alCambiar={setTipoCambio} />}
            {(sucursales.data?.length ?? 0) > 1 && (
              <label className="campo">
                <span className="etiqueta">Sucursal</span>
                <select value={sucursal} onChange={(e) => setSucursalId(e.target.value)}>
                  {sucursales.data?.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
                </select>
              </label>
            )}
          </div>
        </section>

        <section className="tarjeta">
          <h2>Líneas</h2>
          {lineas.map((l, i) => (
            <div key={i} className="linea-compra">
              <Campo etiqueta="Descripción" valor={l.descripcion} alCambiar={(descripcion) => cambiar(i, { descripcion })} maxLength={200} placeholder={l.producto?.nombre ?? ''} />
              <div>
                <SelectorProducto etiqueta="Producto (si es mercadería)" valor={l.producto} alCambiar={(producto) => cambiar(i, { producto, categoriaGastoId: '', claseActivoId: '', lotes: [] })} tipos={['simple', 'pesable']} />
                {!l.producto && (
                  <SelectorClasificacion
                    valor={{ categoriaGastoId: l.categoriaGastoId, claseActivoId: l.claseActivoId }}
                    alCambiar={(x) => cambiar(i, x)}
                    categorias={categorias.data}
                    clases={clases.data}
                    vacio="…o elige la categoría de gasto o la clase de activo"
                    requerido
                  />
                )}
              </div>
              <Campo etiqueta="Cantidad" type="number" min={0.001} step="any" valor={l.cantidad} alCambiar={(cantidad) => cambiar(i, { cantidad })} required />
              {enOrigen ? (
                <Campo etiqueta={`Precio unitario (${moneda === 'CLF' ? 'UF' : moneda})`} inputMode="decimal" valor={l.costoUnitario} alCambiar={(costoUnitario) => cambiar(i, { costoUnitario })} required
                  error={l.costoUnitario && Number.isNaN(leerDecimalMoneda(l.costoUnitario)) ? 'Número no válido' : undefined}
                  ayuda={tipoCambio > 0 && leerDecimalMoneda(l.costoUnitario) > 0 ? `≈ ${formatearPesos(aPesos(leerDecimalMoneda(l.costoUnitario), tipoCambio))} por unidad` : undefined} />
              ) : (
                <Campo etiqueta="Precio unitario" type="number" min={0} step="any" valor={l.costoUnitario} alCambiar={(costoUnitario) => cambiar(i, { costoUnitario })} required />
              )}
              {conIva && (
                <label className="casilla"><input type="checkbox" checked={l.exento} onChange={(e) => cambiar(i, { exento: e.target.checked })} /> <span>Exento</span></label>
              )}
              {conLotes && l.producto && (
                <LotesDeLinea productoId={l.producto.id} lotes={l.lotes} alCambiar={(lotes) => cambiar(i, { lotes })} total={Number(l.cantidad) || 0} de={l.producto.nombre ?? 'la línea'} />
              )}
              {lineas.length > 1 && <button type="button" className="boton fantasma chico" onClick={() => setLineas(lineas.filter((_, j) => j !== i))}>Quitar</button>}
            </div>
          ))}
          <button type="button" className="boton secundario chico" onClick={() => setLineas([...lineas, lineaVacia()])}><IconoMas tam={14} /> Agregar línea</button>
          {(pideCosto || pideAnticipo) && (
            <div className="rejilla-2">
              {pideCosto && (
                <Campo etiqueta="Impuesto adicional (bebidas y otros)" type="number" min={0} step={1} valor={costoEscrito ?? String(calculados.costo)} alCambiar={setCostoEscrito} required
                  ayuda={ayudaImpuesto(calculados.costo, 'Se suma al costo de los productos.')} />
              )}
              {pideAnticipo && (
                <Campo etiqueta="IVA anticipado (harina, carne)" type="number" min={0} step={1} valor={anticipoEscrito ?? String(calculados.anticipo)} alCambiar={setAnticipoEscrito} required
                  ayuda={ayudaImpuesto(calculados.anticipo, 'Se descuenta del IVA en el F29.')} />
              )}
            </div>
          )}
          {enOrigen ? (
            <dl className="totales">
              <dt><strong>Total</strong></dt><dd><strong>{formatearMoneda(totalOrigen, moneda)}</strong></dd>
              <dt>Equivalente en pesos</dt><dd>{totalPesos === null ? <span className="tenue">Falta el tipo de cambio</span> : formatearPesos(totalPesos)}</dd>
            </dl>
          ) : (
          <dl className="totales">
            {conIva && <><dt>Neto</dt><dd>{formatearPesos(subtotal)}</dd><dt>IVA</dt><dd>{formatearPesos(iva)}</dd></>}
            {impuestoCosto > 0 && <><dt>Impuesto adicional</dt><dd>{formatearPesos(impuestoCosto)}</dd></>}
            {ivaAnticipado > 0 && <><dt>IVA anticipado</dt><dd>{formatearPesos(ivaAnticipado)}</dd></>}
            <dt><strong>Total</strong></dt><dd><strong>{formatearPesos(total)}</strong></dd>
            {retencion > 0 && <><dt>Retención</dt><dd>−{formatearPesos(retencion)}</dd><dt>Líquido a pagar</dt><dd>{formatearPesos(total - retencion)}</dd></>}
          </dl>
          )}
        </section>

        <section className="tarjeta">
          <Campo etiqueta="Nota (opcional)" valor={nota} alCambiar={setNota} maxLength={500} />
          {error && <Aviso tipo="error">{error}</Aviso>}
          <div className="acciones">
            <Link to={importacionId ? `/importaciones/${importacionId}` : '/compras'} className="boton secundario">Cancelar</Link>
            <button className="boton primario" disabled={enviando}>{enviando ? 'Registrando…' : 'Registrar'}</button>
          </div>
        </section>
      </form>
    </div>
  );
}
