import { FormEvent, useEffect, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { formatearPesos, type LineaContrato } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { SelectorProducto } from '../../componentes/SelectorProducto';
import { fechaDia, fechaHora } from '../../formato';
import { useSucursales } from '../../sucursales';
import { useUsaAprobaciones } from '../aprobaciones/consultas';
import { DetallePresupuestoOrden, textoControlOrden } from '../presupuestos/ControlOrden';
import type { RespuestaEvaluarOrden } from '../presupuestos/tipos';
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
            <thead><tr><th scope="col">Orden</th><th scope="col">Proveedor</th><th scope="col" className="numero">Neto</th><th scope="col">Estado</th></tr></thead>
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
                    <td>
                      <span className={`insignia ${e.tono}`}>{e.texto}</span>
                      {o.excedePresupuesto && <div className="texto-peligro chico">Excede el presupuesto</div>}
                    </td>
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
  const { yo, puede } = useAuth();
  const limite = yo?.empresa.compraSinAprobacion ?? 0;
  const usaAprobaciones = useUsaAprobaciones();
  const sucursales = useSucursales();
  const [proveedor, setProveedor] = useState<Proveedor | null>(null);
  const [sucursalId, setSucursalId] = useState('');
  const [fechaEntrega, setFechaEntrega] = useState('');
  const [nota, setNota] = useState('');
  const [lineas, setLineas] = useState<LineaOrden[]>([{ producto: null, cantidad: '1', costoUnitario: '' }]);
  const [error, setError] = useState('');
  const sucursal = sucursalId || sucursales.data?.[0]?.id || '';
  // Lo pactado con este proveedor: se propone en el costo y se avisa si se cambia.
  const contratos = useQuery({
    queryKey: ['contratos', 'vigentes', proveedor?.id, sucursal],
    queryFn: async () => (await api.get<Record<string, LineaContrato>>('/contratos/vigentes', { params: { tipo: 'compra', proveedorId: proveedor!.id, sucursalId: sucursal } })).data,
    enabled: !!proveedor && !!sucursal,
  });
  useEffect(() => {
    const v = contratos.data;
    if (v) setLineas((ls) => ls.map((l) => (l.producto && !l.costoUnitario && v[l.producto.id] ? { ...l, costoUnitario: String(v[l.producto.id].precio) } : l)));
  }, [contratos.data, lineas.map((l) => l.producto?.id).join()]);
  const cambiar = (i: number, p: Partial<LineaOrden>) => setLineas(lineas.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const neto = lineas.reduce((t, l) => t + Math.round((Number(l.cantidad) || 0) * (Number(l.costoUnitario) || 0)), 0);
  const control = useControlPresupuesto(sucursal, fechaEntrega, lineas);
  // Si excede, el primer envío solo muestra el aviso; el segundo crea la orden igual.
  const [avisado, setAvisado] = useState(false);
  const excede = !!control?.excede;
  useEffect(() => setAvisado(false), [excede]);

  const crear = async (e: FormEvent) => {
    e.preventDefault();
    if (!proveedor) return setError('Elige el proveedor');
    if (lineas.some((l) => !l.producto)) return setError('Elige el producto de cada línea');
    if (excede && !avisado) {
      setError('');
      return setAvisado(true);
    }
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
            {(() => {
              const c = l.producto && contratos.data?.[l.producto.id];
              if (!c) return null;
              const distinto = l.costoUnitario !== '' && Number(l.costoUnitario) !== c.precio;
              return <p className={`chico ${distinto ? 'texto-peligro' : 'tenue'}`} role="status">Contrato N° {c.numero}: {formatearPesos(c.precio)}{distinto ? '. Cambiaste el precio pactado.' : ''}</p>;
            })()}
            {lineas.length > 1 && <button type="button" className="boton fantasma chico" onClick={() => setLineas(lineas.filter((_, j) => j !== i))}>Quitar</button>}
          </div>
        ))}
        <button type="button" className="boton secundario chico" onClick={() => setLineas([...lineas, { producto: null, cantidad: '1', costoUnitario: '' }])}><IconoMas tam={14} /> Agregar producto</button>
        <Campo etiqueta="Nota para el proveedor (opcional)" valor={nota} alCambiar={setNota} maxLength={500} />
        {control && (
          <div className="control-presupuesto">
            <p className="chico"><strong>{textoControlOrden(control)}</strong></p>
            <DetallePresupuestoOrden presupuesto={control} />
          </div>
        )}
        <p>
          <strong>Neto: {formatearPesos(neto)}</strong>{' '}
          <span className="tenue chico">
            {control?.excede && control.control === 'bloquear'
              ? 'Excede el presupuesto: quedará por aprobar hasta que la autorice quien puede aprobar excesos.'
              : puede('compras.aprobar') ? 'Queda aprobada al crearla.'
                : limite ? `Queda aprobada si lo que pides hoy no pasa de ${formatearPesos(limite)} netos; si pasa, espera la aprobación de quien autoriza compras.`
                  : 'Queda esperando la aprobación de quien autoriza compras.'}
            {usaAprobaciones && ' Si calza con una regla de aprobación, espera sus etapas.'}
          </span>
        </p>
        {avisado && excede && (
          <Aviso tipo="practica">
            La orden excede el presupuesto disponible{control?.control === 'bloquear' ? ' y quedará por aprobar' : ''}. Revisa el detalle de arriba; si igual quieres crearla, presiona «Crear igual».
          </Aviso>
        )}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCancelar}>Cancelar</button>
          <button className="boton primario">{avisado && excede ? 'Crear igual' : 'Crear orden'}</button>
        </div>
      </form>
    </section>
  );
}

/**
 * Control del presupuesto mientras se arma la orden (C8.1): pide a la API cómo quedaría (POST /presupuestos/evaluar-orden)
 * cuando cambian las líneas, la sucursal o la entrega, con una pausa para no consultar en cada tecla. Devuelve null sin
 * presupuesto vigente, con control «ninguno» o si la consulta falla: entonces el formulario queda como siempre.
 */
function useControlPresupuesto(sucursalId: string, fechaEntrega: string, lineas: LineaOrden[]) {
  const validas = lineas
    .filter((l) => l.producto && Number(l.cantidad) > 0 && Number(l.costoUnitario) >= 0 && l.costoUnitario !== '')
    .map((l) => ({ productoId: l.producto!.id, cantidad: Number(l.cantidad), costoUnitario: Number(l.costoUnitario) }));
  const cuerpo = sucursalId && validas.length ? JSON.stringify({ sucursalId, fechaEntrega: fechaEntrega || undefined, lineas: validas }) : '';
  const [pausado, setPausado] = useState(cuerpo);
  useEffect(() => {
    const t = setTimeout(() => setPausado(cuerpo), 400);
    return () => clearTimeout(t);
  }, [cuerpo]);
  const consulta = useQuery({
    queryKey: ['presupuestos', 'evaluar-orden', pausado],
    queryFn: async () => (await api.post<RespuestaEvaluarOrden>('/presupuestos/evaluar-orden', JSON.parse(pausado))).data,
    enabled: !!pausado,
    retry: false,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });
  return pausado && !consulta.error ? consulta.data?.presupuesto ?? null : null;
}
