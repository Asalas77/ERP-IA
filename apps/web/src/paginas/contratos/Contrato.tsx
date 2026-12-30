import { type FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { formatearPesos, parsearCantidad } from '@erpia/dominio';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import Adjuntos from '../../componentes/Adjuntos';
import CamposPropios from '../../componentes/CamposPropios';
import { Aviso, Campo } from '../../componentes/Campos';
import { EstadoConsulta } from '../../componentes/Cargando';
import { useConfirmar } from '../../componentes/Confirmar';
import { type AvisoFicha, FichaRecargada, JUNTADA, useGuardarFicha, useRehacer } from '../../componentes/EdicionSimultanea';
import LineasProducto from '../../componentes/LineasProducto';
import Relacionados from '../../componentes/Relacionados';
import SelectorContraparte, { type Contraparte } from '../../componentes/SelectorContraparte';
import { cantidad, fechaDia } from '../../formato';
import { useSucursales } from '../../sucursales';
import { type Contrato as TContrato, ESTADOS_CONTRATO, type TipoContrato } from './tipos';

const RUTA_DOCUMENTO: Record<string, [ruta: string, nombre: string]> = { pedido: ['/pedidos', 'Pedido'], orden_compra: ['/ordenes-compra', 'Orden de compra'], venta: ['', 'Venta'], recepcion: ['', 'Recepción'], compra: ['/compras', 'Compra'] };

export default function Contrato() {
  const { id } = useParams();
  const tipo: TipoContrato = useSearchParams()[0].get('tipo') === 'compra' ? 'compra' : 'venta';
  if (id && id !== 'nuevo') return <Existente key={id} id={id} />;
  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <p className="miga"><Link to={`/contratos/lista/${tipo}`}>Contratos de {tipo}</Link></p>
        <h1>Nuevo contrato de {tipo}</h1>
      </header>
      <Editor key={tipo} tipo={tipo} />
    </div>
  );
}

function Existente({ id }: { id: string }) {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const consulta = useQuery({ queryKey: ['contrato', id], queryFn: async () => (await api.get<TContrato>(`/contratos/${id}`)).data });
  const [editando, setEditando] = useState(false);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const { vuelta, aviso, rehacer } = useRehacer();
  const c = consulta.data;
  if (!c) return <div className="pagina"><EstadoConsulta consulta={consulta} /></div>;
  const gestiona = puede('contratos.gestionar');
  const estado = ESTADOS_CONTRATO[c.estado] ?? { texto: c.estado, tono: 'neutra' as const };
  const editable = gestiona && (c.estado === 'borrador' || c.estado === 'vigente');

  const accion = async (ruta: 'activar' | 'terminar' | 'anular') => {
    const titulo = { activar: `¿Activar el contrato N° ${c.numero}?`, terminar: `¿Terminar el contrato N° ${c.numero}?`, anular: `¿Anular el contrato N° ${c.numero}?` }[ruta];
    const pregunta = {
      activar: { detalle: 'Desde ahora sus precios rigen en las ventas o compras.', accion: 'Activar contrato', peligro: false },
      terminar: { detalle: 'Deja de regir. Lo que ya está reservado se puede seguir facturando o recibiendo.', accion: 'Terminar contrato', peligro: true },
      anular: { detalle: 'Solo se anula si no se ha usado.', accion: 'Anular contrato', peligro: true },
    }[ruta];
    if (!(await confirmar({ titulo, ...pregunta }))) return;
    setError('');
    setOcupado(true);
    try {
      await api.post(`/contratos/${id}/${ruta}`);
      await qc.invalidateQueries({ queryKey: ['contrato', id] });
      await qc.invalidateQueries({ queryKey: ['contratos'] });
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to={`/contratos/lista/${c.tipo}`}>Contratos de {c.tipo}</Link></p>
          <h1>Contrato N° {c.numero} <span className={`insignia ${estado.tono}`}>{estado.texto}</span></h1>
          <p>{c.nombre} · {(c.cliente ?? c.proveedor)?.razonSocial}</p>
          <p className="tenue chico">
            Del {fechaDia(c.desde)} al {fechaDia(c.hasta)} · {c.sucursales.length ? c.sucursales.map((s) => s.nombre).join(', ') : 'Todas las sucursales'} · Al agotarse: {c.alAgotar === 'bloquear' ? 'se bloquea' : 'precio normal'}
          </p>
        </div>
        {gestiona && (
          <div className="acciones-linea">
            {editable && !editando && <button type="button" className="boton secundario" onClick={() => setEditando(true)}>Editar</button>}
            {c.estado === 'borrador' && <button type="button" className="boton primario" disabled={ocupado || editando} onClick={() => void accion('activar')}>Activar</button>}
            {c.estado === 'vigente' && <button type="button" className="boton secundario" disabled={ocupado} onClick={() => void accion('terminar')}>Terminar</button>}
            {editable && <button type="button" className="boton fantasma" disabled={ocupado} onClick={() => void accion('anular')}>Anular</button>}
          </div>
        )}
      </header>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {c.condiciones && <p className="tenue">Condiciones: {c.condiciones}</p>}
      {editando && editable ? (
        <Editor
          key={vuelta} tipo={c.tipo} contrato={c} aviso={aviso} alTerminar={() => setEditando(false)}
          alRehacer={async (por) => { await consulta.refetch(); rehacer(por); }}
        />
      ) : (
        <section className="tarjeta sin-relleno">
          <div className="tabla-desplazable">
            <table className="tabla">
              <thead><tr><th scope="col">Producto</th><th scope="col" className="numero">Comprometido</th><th scope="col" className="numero">Precio {c.tipo === 'venta' ? 'con IVA' : 'neto'}</th><th scope="col" className="numero">Reservado</th><th scope="col" className="numero">Consumido</th><th scope="col" className="numero">Disponible</th></tr></thead>
              <tbody>
                {c.lineas.map((l) => (
                  <tr key={l.id}>
                    <td>{l.producto.nombre}<div className="tenue chico">{l.producto.sku}</div></td>
                    <td className="numero">{l.cantidad === null ? 'Sin tope' : cantidad(l.cantidad, l.producto.unidad)}</td>
                    <td className="numero">{formatearPesos(l.precio)}</td>
                    <td className="numero">{cantidad(l.reservado, l.producto.unidad)}</td>
                    <td className="numero">{cantidad(l.consumido, l.producto.unidad)}</td>
                    <td className="numero">{l.disponible === null ? '—' : cantidad(l.disponible, l.producto.unidad)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {!!c.documentos?.length && (
        <section className="tarjeta">
          <h2>Documentos que lo usaron</h2>
          <ul className="lista-simple">
            {c.documentos.map((d) => {
              const [ruta, nombre] = RUTA_DOCUMENTO[d.tipo] ?? ['', d.tipo];
              const producto = c.lineas.find((l) => l.producto.id === d.productoId)?.producto;
              return (
                <li key={`${d.id}-${d.productoId}`}>
                  <span>{ruta ? <Link to={`${ruta}/${d.id}`}>{nombre} N° {d.numero}</Link> : `${nombre} N° ${d.numero}`} <span className="tenue chico">{fechaDia(d.fecha)}</span></span>
                  <span>{cantidad(d.cantidad, producto?.unidad ?? 'UN')} · {producto?.nombre}</span>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <CamposPropios entidad="contrato" id={c.id} />
      <Relacionados tipo="contrato" documento={c} />
      <Adjuntos entidad="contrato" id={c.id} />
    </div>
  );
}

interface Fila {
  producto: { id: string; sku: string; nombre: string; unidad: string };
  cantidad: string;
  precio: string;
  /** La línea que ya estaba: en un contrato vigente no se quita ni cambia de precio. */
  previa?: number | null;
}

function Editor({ tipo, contrato, aviso, alTerminar, alRehacer }: {
  tipo: TipoContrato;
  contrato?: TContrato;
  aviso?: AvisoFicha | null;
  alTerminar?(): void;
  alRehacer?(por: AvisoFicha): Promise<void>;
}) {
  const navegar = useNavigate();
  const qc = useQueryClient();
  const guardarFicha = useGuardarFicha();
  const vigente = contrato?.estado === 'vigente';
  const sucursales = useSucursales();
  const [contraparte, setContraparte] = useState<Contraparte | null>(contrato?.cliente ?? contrato?.proveedor ?? null);
  const [f, setF] = useState({
    nombre: contrato?.nombre ?? '', desde: contrato?.desde ?? '', hasta: contrato?.hasta ?? '', alAgotar: contrato?.alAgotar ?? 'precio_normal',
    condiciones: contrato?.condiciones ?? '', sucursalIds: contrato?.sucursales.map((s) => s.id) ?? [],
  });
  const [filas, setFilas] = useState<Fila[]>(
    () => contrato?.lineas.map((l) => ({ producto: l.producto, cantidad: l.cantidad === null ? '' : String(l.cantidad).replace('.', ','), precio: String(l.precio), previa: l.cantidad })) ?? [],
  );
  const [error, setError] = useState('');
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [ocupado, setOcupado] = useState(false);
  const cambiar = (c: Partial<typeof f>) => setF((x) => ({ ...x, ...c }));

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    if (!contraparte) return setError(tipo === 'venta' ? 'Elige el cliente' : 'Elige el proveedor');
    if (!filas.length) return setError('Agrega al menos un producto');
    if (f.hasta < f.desde) return setError('La fecha final no puede ser antes de la inicial');
    const lineas = filas.map((x) => ({ productoId: x.producto.id, cantidad: x.cantidad.trim() ? parsearCantidad(x.cantidad) : null, precio: Number(x.precio), x }));
    const mala = lineas.find((l) => !Number.isFinite(l.precio) || l.x.precio.trim() === '' || l.precio < 0 || (l.x.cantidad.trim() && !(l.cantidad! > 0)));
    if (mala) return setError(`Revisa la cantidad y el precio de ${mala.x.producto.nombre}`);
    if (vigente) {
      const baja = lineas.find((l) => l.x.previa !== undefined && l.cantidad !== null && (l.x.previa === null || l.cantidad < l.x.previa));
      if (baja) return setError(`En un contrato vigente las cantidades solo aumentan (${baja.x.producto.nombre})`);
      if (f.hasta < contrato!.hasta) return setError('En un contrato vigente la fecha final solo se extiende');
    }
    const cuerpo = {
      tipo, nombre: f.nombre.trim(), desde: f.desde, hasta: f.hasta, alAgotar: f.alAgotar, condiciones: f.condiciones.trim() || null, sucursalIds: f.sucursalIds,
      ...(tipo === 'venta' ? { clienteId: contraparte.id } : { proveedorId: contraparte.id }),
      lineas: lineas.map(({ x: _, ...l }) => l),
    };
    setError('');
    setErrores({});
    setOcupado(true);
    try {
      if (!contrato) {
        const { data } = await api.post<TContrato>('/contratos', cuerpo);
        await qc.invalidateQueries({ queryKey: ['contratos'] });
        return navegar(`/contratos/${data.id}`, { replace: true });
      }
      const texto = (ls: { productoId: string; cantidad: number | null; precio: number }[]) => ls.map((l) => `${l.productoId}:${l.cantidad}:${l.precio}`);
      const r = await guardarFicha<TContrato>({
        que: 'este contrato', metodo: 'put', ruta: `/contratos/${contrato.id}`, cuerpo, abierta: contrato,
        campos: [
          { dato: 'Nombre', en: (c) => c.nombre, mio: f.nombre, claves: ['nombre'] },
          { dato: 'Cliente o proveedor', en: (c) => (c.cliente ?? c.proveedor)?.id, mio: contraparte.id, claves: [tipo === 'venta' ? 'clienteId' : 'proveedorId'] },
          { dato: 'Desde', en: (c) => c.desde, mio: f.desde, claves: ['desde'] },
          { dato: 'Hasta', en: (c) => c.hasta, mio: f.hasta, claves: ['hasta'] },
          { dato: 'Al agotarse', en: (c) => c.alAgotar, mio: f.alAgotar, claves: ['alAgotar'] },
          { dato: 'Condiciones', en: (c) => c.condiciones, mio: f.condiciones, claves: ['condiciones'] },
          { dato: 'Sucursales', en: (c) => c.sucursales.map((s) => s.id), mio: f.sucursalIds, claves: ['sucursalIds'] },
          { dato: 'Productos', en: (c) => texto(c.lineas.map((l) => ({ productoId: l.producto.id, cantidad: l.cantidad, precio: l.precio }))), mio: texto(cuerpo.lineas), claves: ['lineas'] },
        ],
      });
      if (r.fin === 'pendiente') return;
      await qc.invalidateQueries({ queryKey: ['contratos'] });
      if (r.fin === 'descartada') return await alRehacer?.(r.aviso);
      if (r.encima) return await alRehacer?.(JUNTADA);
      qc.setQueryData(['contrato', contrato.id], r.datos);
      alTerminar?.();
    } catch (err) {
      setError(mensajeError(err));
      setErrores(erroresDeCampos(err));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <form className="formulario" onSubmit={guardar}>
      {aviso && <FichaRecargada aviso={aviso} />}
      {vigente && <Aviso>El contrato está vigente: puedes aumentar cantidades, extender la fecha final, agregar productos o cambiar el nombre y las condiciones.</Aviso>}
      <section className="tarjeta">
        <div className="rejilla-2">
          <SelectorContraparte de={tipo === 'venta' ? 'cliente' : 'proveedor'} valor={contraparte} alCambiar={setContraparte} fijo={vigente} />
          <Campo etiqueta="Nombre" required maxLength={80} valor={f.nombre} alCambiar={(nombre) => cambiar({ nombre })} error={errores.nombre} />
          <Campo etiqueta="Desde" type="date" required valor={f.desde} alCambiar={(desde) => cambiar({ desde })} error={errores.desde} disabled={vigente} />
          <Campo etiqueta="Hasta" type="date" required min={f.desde} valor={f.hasta} alCambiar={(hasta) => cambiar({ hasta })} error={errores.hasta} />
          <label className="campo">
            <span className="etiqueta">Al agotarse la cantidad</span>
            <select value={f.alAgotar} disabled={vigente} onChange={(e) => cambiar({ alAgotar: e.target.value as TContrato['alAgotar'] })}>
              <option value="precio_normal">Lo que pase del tope va a precio normal</option>
              <option value="bloquear">No dejar vender ni comprar más</option>
            </select>
          </label>
          <label className="campo">
            <span className="etiqueta">Condiciones (opcional)</span>
            <textarea rows={3} maxLength={2000} value={f.condiciones} onChange={(e) => cambiar({ condiciones: e.target.value })} />
          </label>
        </div>
        <fieldset className="grupo-permisos" disabled={vigente}>
          <legend>Sucursales (ninguna marcada: todas)</legend>
          {sucursales.data?.filter((s) => s.activa || f.sucursalIds.includes(s.id)).map((s) => (
            <label key={s.id} className="casilla">
              <input type="checkbox" checked={f.sucursalIds.includes(s.id)} onChange={(e) => cambiar({ sucursalIds: e.target.checked ? [...f.sucursalIds, s.id] : f.sucursalIds.filter((x) => x !== s.id) })} /> <span>{s.nombre}</span>
            </label>
          ))}
        </fieldset>
      </section>
      <section className="tarjeta">
        <h2>Productos</h2>
        <p className="tenue chico">Precio {tipo === 'venta' ? 'con IVA, como en la ficha' : 'neto'}. Sin cantidad, no hay tope.</p>
        <LineasProducto<Fila>
          filas={filas} alCambiar={setFilas} sucursalId="" fija={(x) => vigente && x.previa !== undefined}
          nueva={(p) => ({ producto: p, cantidad: '', precio: tipo === 'venta' ? String(p.precio) : '' })}
          columnas={[
            { titulo: 'Cantidad', celda: (x, c) => <input className="corto" inputMode="decimal" placeholder="Sin tope" aria-label={`Cantidad comprometida de ${x.producto.nombre}`} value={x.cantidad} onChange={(e) => c({ cantidad: e.target.value })} /> },
            { titulo: 'Precio', celda: (x, c) => <input className="corto" type="number" min={0} step="any" required aria-label={`Precio de ${x.producto.nombre}`} value={x.precio} disabled={vigente && x.previa !== undefined} onChange={(e) => c({ precio: e.target.value })} /> },
          ]}
        />
      </section>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        {alTerminar && <button type="button" className="boton secundario" onClick={alTerminar}>Cancelar</button>}
        <button className="boton primario" disabled={ocupado}>{ocupado ? 'Guardando…' : contrato ? 'Guardar' : 'Guardar borrador'}</button>
      </div>
    </form>
  );
}
