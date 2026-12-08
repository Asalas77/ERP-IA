import { FormEvent, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { SelectorProducto } from '../../componentes/SelectorProducto';
import { fechaDia, fechaHora } from '../../formato';
import type { Sucursal } from '../../tipos';
import { SelectorProveedor } from './SelectorProveedor';
import { ESTADOS_ORDEN, hoy, type Orden, type OrdenDetalle, type Proveedor } from './tipos';

export default function Ordenes() {
  const { puede } = useAuth();
  const navegar = useNavigate();
  const [estado, setEstado] = useState('abiertas');
  const [nueva, setNueva] = useState(false);
  const lista = useQuery({
    queryKey: ['ordenes-compra', estado],
    queryFn: async () => (await api.get<Orden[]>('/ordenes-compra', { params: { estado: estado || undefined, limite: 100 } })).data,
    placeholderData: keepPreviousData,
  });

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Órdenes de compra</h1>
          <p className="tenue">Lo que se pide a los proveedores. Bodega recibe contra la orden y la factura se cruza con lo recibido.</p>
        </div>
        {puede('compras.editar') && !nueva && <button className="boton primario" onClick={() => setNueva(true)}><IconoMas tam={16} /> Nueva orden</button>}
      </header>
      {nueva && <FormOrden alCancelar={() => setNueva(false)} alCrear={(o) => navegar(`/ordenes-compra/${o.id}`)} />}
      <section className="tarjeta filtros">
        <select aria-label="Estado" value={estado} onChange={(e) => setEstado(e.target.value)}>
          <option value="abiertas">Abiertas</option>
          <option value="">Todas</option>
          {Object.entries(ESTADOS_ORDEN).map(([k, v]) => <option key={k} value={k}>{v.texto}</option>)}
        </select>
      </section>
      {lista.error && <Aviso tipo="error">{mensajeError(lista.error)}</Aviso>}
      <section className="tarjeta sin-relleno">
        {lista.data && lista.data.length === 0 ? (
          <p className="vacio tenue">No hay órdenes{estado === 'abiertas' ? ' abiertas' : ''}.</p>
        ) : (
          <table className="tabla">
            <thead><tr><th>Orden</th><th>Proveedor</th><th className="numero">Neto</th><th>Estado</th></tr></thead>
            <tbody>
              {lista.data?.map((o) => {
                const e = ESTADOS_ORDEN[o.estado] ?? { texto: o.estado, tono: 'neutra' };
                return (
                  <tr key={o.id} className="fila-enlace" onClick={() => navegar(`/ordenes-compra/${o.id}`)}>
                    <td>
                      <Link to={`/ordenes-compra/${o.id}`} onClick={(ev) => ev.stopPropagation()}><strong>OC N° {o.numero}</strong></Link>
                      <div className="tenue chico">{fechaHora(o.creadaEn)} · {o.creadaPor}{o.fechaEntrega ? ` · entrega ${fechaDia(o.fechaEntrega)}` : ''}</div>
                    </td>
                    <td>{o.proveedor.razonSocial}<div className="tenue chico">{o.sucursal.nombre}</div></td>
                    <td className="numero">{formatearPesos(o.neto)}</td>
                    <td><span className={`insignia ${e.tono}`}>{e.texto}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

interface LineaOrden {
  producto: { id: string; nombre: string | null } | null;
  cantidad: string;
  costoUnitario: string;
}

function FormOrden({ alCancelar, alCrear }: { alCancelar(): void; alCrear(o: OrdenDetalle): void }) {
  const qc = useQueryClient();
  const { puede } = useAuth();
  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data });
  const [proveedor, setProveedor] = useState<Proveedor | null>(null);
  const [sucursalId, setSucursalId] = useState('');
  const [fechaEntrega, setFechaEntrega] = useState('');
  const [nota, setNota] = useState('');
  const [lineas, setLineas] = useState<LineaOrden[]>([{ producto: null, cantidad: '1', costoUnitario: '' }]);
  const [error, setError] = useState('');
  const sucursal = sucursalId || sucursales.data?.[0]?.id || '';
  const cambiar = (i: number, p: Partial<LineaOrden>) => setLineas(lineas.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const neto = lineas.reduce((t, l) => t + Math.round((Number(l.cantidad) || 0) * (Number(l.costoUnitario) || 0)), 0);

  const crear = async (e: FormEvent) => {
    e.preventDefault();
    if (!proveedor) return setError('Elige el proveedor');
    if (lineas.some((l) => !l.producto)) return setError('Elige el producto de cada línea');
    setError('');
    try {
      const { data } = await api.post<OrdenDetalle>('/ordenes-compra', {
        proveedorId: proveedor.id, sucursalId: sucursal, fechaEntrega: fechaEntrega || undefined, nota: nota.trim() || undefined,
        lineas: lineas.map((l) => ({ productoId: l.producto!.id, cantidad: Number(l.cantidad), costoUnitario: Number(l.costoUnitario) })),
      });
      await qc.invalidateQueries({ queryKey: ['ordenes-compra'] });
      alCrear(data);
    } catch (err) {
      setError(mensajeError(err));
    }
  };

  return (
    <section className="tarjeta">
      <h2>Nueva orden de compra</h2>
      <form className="formulario" onSubmit={crear}>
        <div className="rejilla-2">
          <SelectorProveedor valor={proveedor} alCambiar={setProveedor} />
          <Campo etiqueta="Entrega esperada (opcional)" type="date" min={hoy()} valor={fechaEntrega} alCambiar={setFechaEntrega} />
          {(sucursales.data?.length ?? 0) > 1 && (
            <label className="campo">
              <span className="etiqueta">Se recibe en</span>
              <select value={sucursal} onChange={(e) => setSucursalId(e.target.value)}>
                {sucursales.data?.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
              </select>
            </label>
          )}
        </div>
        {lineas.map((l, i) => (
          <div key={i} className="linea-compra">
            <SelectorProducto etiqueta="Producto" valor={l.producto} alCambiar={(producto) => cambiar(i, { producto })} tipos={['simple', 'pesable']} />
            <Campo etiqueta="Cantidad" type="number" min={0.001} step="any" valor={l.cantidad} alCambiar={(cantidad) => cambiar(i, { cantidad })} required />
            <Campo etiqueta="Costo neto unitario" type="number" min={0} step="any" valor={l.costoUnitario} alCambiar={(costoUnitario) => cambiar(i, { costoUnitario })} required />
            {lineas.length > 1 && <button type="button" className="boton fantasma chico" onClick={() => setLineas(lineas.filter((_, j) => j !== i))}>Quitar</button>}
          </div>
        ))}
        <button type="button" className="boton secundario chico" onClick={() => setLineas([...lineas, { producto: null, cantidad: '1', costoUnitario: '' }])}><IconoMas tam={14} /> Agregar producto</button>
        <Campo etiqueta="Nota para el proveedor (opcional)" valor={nota} alCambiar={setNota} maxLength={500} />
        <p><strong>Neto: {formatearPesos(neto)}</strong> <span className="tenue chico">{puede('compras.aprobar') ? 'Queda aprobada al crearla.' : 'Queda esperando la aprobación de quien autoriza compras.'}</span></p>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCancelar}>Cancelar</button>
          <button className="boton primario">Crear orden</button>
        </div>
      </form>
    </section>
  );
}
