import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { SelectorProducto } from '../../componentes/SelectorProducto';
import type { Sucursal } from '../../tipos';
import { SelectorClasificacion, useClasesActivo } from './SelectorClasificacion';
import { SelectorProveedor } from './SelectorProveedor';
import { hoy, TIPOS_COMPRA, type CategoriaGasto, type Compra, type Proveedor, type TipoCompra } from './tipos';

interface Linea {
  descripcion: string;
  producto: { id: string; nombre: string | null } | null;
  categoriaGastoId: string;
  claseActivoId: string;
  cantidad: string;
  costoUnitario: string;
  exento: boolean;
}
const lineaVacia = (): Linea => ({ descripcion: '', producto: null, categoriaGastoId: '', claseActivoId: '', cantidad: '1', costoUnitario: '', exento: false });

/** Tasa de retención de honorarios por año (la API calcula la definitiva). */
const RETENCION: Record<number, number> = { 2024: 13.75, 2025: 14.5, 2026: 15.25, 2027: 16, 2028: 17 };

/**
 * Registro a mano de un documento que no llega por el SII: boletas, honorarios, facturas en papel o compras sin
 * documento. Queda por revisar hasta que alguien lo acepta.
 */
export default function NuevaCompra() {
  const navegar = useNavigate();
  const qc = useQueryClient();
  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data });
  const categorias = useQuery({ queryKey: ['categorias-gasto'], queryFn: async () => (await api.get<CategoriaGasto[]>('/categorias-gasto')).data });
  const clases = useClasesActivo();
  const [proveedor, setProveedor] = useState<Proveedor | null>(null);
  const [tipo, setTipo] = useState<TipoCompra>('boleta');
  const [folio, setFolio] = useState('');
  const [fechaEmision, setFechaEmision] = useState(hoy());
  const [sucursalId, setSucursalId] = useState('');
  const [nota, setNota] = useState('');
  const [lineas, setLineas] = useState<Linea[]>([lineaVacia()]);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const sucursal = sucursalId || sucursales.data?.[0]?.id || '';

  const cambiar = (i: number, p: Partial<Linea>) => setLineas(lineas.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const subtotal = lineas.reduce((t, l) => t + Math.round((Number(l.cantidad) || 0) * (Number(l.costoUnitario) || 0)), 0);
  const afecto = lineas.filter((l) => !l.exento).reduce((t, l) => t + Math.round((Number(l.cantidad) || 0) * (Number(l.costoUnitario) || 0)), 0);
  const conIva = ['factura', 'factura_compra', 'nota_debito', 'nota_credito'].includes(tipo);
  const total = conIva ? subtotal + Math.round(afecto * 0.19) : subtotal;
  const retencion = tipo === 'boleta_honorarios' ? Math.round((subtotal * (RETENCION[Number(fechaEmision.slice(0, 4))] ?? 17)) / 100) : 0;
  const ayudaPrecio = TIPOS_COMPRA.find((t) => t.valor === tipo)?.ayuda;

  const elegirProveedor = (p: Proveedor | null) => {
    setProveedor(p);
    // La categoría habitual del proveedor se propone para las líneas que aún no la tienen.
    if (p?.categoriaGastoId) setLineas(lineas.map((l) => (l.producto || l.categoriaGastoId || l.claseActivoId ? l : { ...l, categoriaGastoId: p.categoriaGastoId! })));
  };

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (!proveedor) return setError('Elige el proveedor');
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<Compra>('/compras', {
        proveedorId: proveedor.id, tipo, folio: folio ? Number(folio) : undefined, fechaEmision, sucursalId: sucursal, nota: nota.trim() || undefined,
        lineas: lineas.map((l) => ({
          descripcion: l.descripcion.trim() || l.producto?.nombre || 'Sin descripción', productoId: l.producto?.id ?? null,
          categoriaGastoId: l.producto ? null : l.categoriaGastoId || null, claseActivoId: l.producto ? null : l.claseActivoId || null, cantidad: Number(l.cantidad), costoUnitario: Number(l.costoUnitario), exento: l.exento,
        })),
      });
      await qc.invalidateQueries({ queryKey: ['compras'] });
      navegar(`/compras/${data.id}`);
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <Link to="/compras" className="tenue chico">← Compras</Link>
        <h1>Registrar documento de proveedor</h1>
        <p className="tenue">Las facturas electrónicas llegan solas desde el SII: regístralas a mano solo si no aparecen.</p>
      </header>
      <form className="formulario" onSubmit={enviar}>
        <section className="tarjeta">
          <div className="rejilla-2">
            <SelectorProveedor valor={proveedor} alCambiar={elegirProveedor} />
            <label className="campo">
              <span className="etiqueta">Tipo de documento</span>
              <select value={tipo} onChange={(e) => setTipo(e.target.value as TipoCompra)}>
                {TIPOS_COMPRA.map((t) => <option key={t.valor} value={t.valor}>{t.texto}</option>)}
              </select>
              <small className="campo-ayuda">{ayudaPrecio}</small>
            </label>
            {tipo !== 'sin_documento' && <Campo etiqueta="Folio" type="number" min={1} valor={folio} alCambiar={setFolio} required />}
            <Campo etiqueta="Fecha de emisión" type="date" valor={fechaEmision} alCambiar={setFechaEmision} required max={hoy()} />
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
                <SelectorProducto etiqueta="Producto (si es mercadería)" valor={l.producto} alCambiar={(producto) => cambiar(i, { producto, categoriaGastoId: '', claseActivoId: '' })} tipos={['simple', 'pesable']} />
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
              <Campo etiqueta="Precio unitario" type="number" min={0} step="any" valor={l.costoUnitario} alCambiar={(costoUnitario) => cambiar(i, { costoUnitario })} required />
              {conIva && (
                <label className="casilla"><input type="checkbox" checked={l.exento} onChange={(e) => cambiar(i, { exento: e.target.checked })} /> <span>Exento</span></label>
              )}
              {lineas.length > 1 && <button type="button" className="boton fantasma chico" onClick={() => setLineas(lineas.filter((_, j) => j !== i))}>Quitar</button>}
            </div>
          ))}
          <button type="button" className="boton secundario chico" onClick={() => setLineas([...lineas, lineaVacia()])}><IconoMas tam={14} /> Agregar línea</button>
          <dl className="totales">
            {conIva && <><dt>Neto</dt><dd>{formatearPesos(subtotal)}</dd><dt>IVA</dt><dd>{formatearPesos(total - subtotal)}</dd></>}
            <dt><strong>Total</strong></dt><dd><strong>{formatearPesos(total)}</strong></dd>
            {retencion > 0 && <><dt>Retención</dt><dd>−{formatearPesos(retencion)}</dd><dt>Líquido a pagar</dt><dd>{formatearPesos(total - retencion)}</dd></>}
          </dl>
        </section>

        <section className="tarjeta">
          <Campo etiqueta="Nota (opcional)" valor={nota} alCambiar={setNota} maxLength={500} />
          {error && <Aviso tipo="error">{error}</Aviso>}
          <div className="acciones">
            <Link to="/compras" className="boton secundario">Cancelar</Link>
            <button className="boton primario" disabled={enviando}>{enviando ? 'Registrando…' : 'Registrar'}</button>
          </div>
        </section>
      </form>
    </div>
  );
}
