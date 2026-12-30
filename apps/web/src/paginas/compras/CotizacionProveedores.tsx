import { type FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { parsearCantidad } from '@erpia/dominio';
import { abrirPdfDe, api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { EstadoConsulta } from '../../componentes/Cargando';
import { useConfirmar } from '../../componentes/Confirmar';
import { type AvisoFicha, FichaRecargada, JUNTADA, useGuardarFicha, useRehacer } from '../../componentes/EdicionSimultanea';
import Relacionados from '../../componentes/Relacionados';
import { fechaDia, fechaHora } from '../../formato';
import { useSucursales } from '../../sucursales';
import { BuscadorProducto } from '../pedidos/comun';
import { type CotizacionCompra, ESTADOS_COTIZACION_COMPRA, type PorCotizar, type ProductoCorto } from './abastecimiento';
import Comparacion from './Comparacion';
import { SelectorProveedor } from './SelectorProveedor';

const MAX_PROVEEDORES = 10;

export default function CotizacionProveedores() {
  const { id } = useParams();
  const previo = useLocation().state as PorCotizar | null;
  if (id && id !== 'nueva') return <Existente key={id} id={id} />;
  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/cotizaciones-compra">Cotizaciones a proveedores</Link></p>
        <h1>Nueva cotización</h1>
      </header>
      <Editor previo={previo} />
    </div>
  );
}

function Existente({ id }: { id: string }) {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const consulta = useQuery({ queryKey: ['cotizacion-compra', id], queryFn: async () => (await api.get<CotizacionCompra>(`/cotizaciones-compra/${id}`)).data });
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');
  const [editando, setEditando] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const { vuelta, aviso: recargada, rehacer } = useRehacer();
  const c = consulta.data;
  if (!c) return <div className="pagina"><EstadoConsulta consulta={consulta} /></div>;
  const estado = ESTADOS_COTIZACION_COMPRA[c.estado] ?? { texto: c.estado, tono: 'neutra' as const };
  const edita = puede('compras.editar');
  const abierta = c.estado === 'borrador' || c.estado === 'enviada';

  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['cotizacion-compra', id] });
    await qc.invalidateQueries({ queryKey: ['cotizaciones-compra'] });
  };
  const accion = async (ruta: 'enviar' | 'anular', listo: string) => {
    const pregunta = ruta === 'enviar'
      ? { titulo: '¿Enviar la cotización?', detalle: 'Cada proveedor recibe su propio correo, sin ver a los demás.', accion: 'Enviar por correo' }
      : { titulo: `¿Anular la cotización N° ${c.numero}?`, accion: 'Anular cotización', peligro: true };
    if (!(await confirmar(pregunta))) return;
    setError('');
    setAviso('');
    setOcupado(true);
    try {
      await api.post(`/cotizaciones-compra/${id}/${ruta}`, {});
      setAviso(listo);
      await refrescar();
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };
  const pdf = (proveedorId: string) => {
    setError('');
    abrirPdfDe(`/cotizaciones-compra/${id}/pdf`, { proveedorId }).catch((e) => setError(mensajeError(e, 'No pudimos abrir el PDF')));
  };

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/cotizaciones-compra">Cotizaciones a proveedores</Link></p>
          <h1>Cotización N° {c.numero} <span className={`insignia ${estado.tono}`}>{estado.texto}</span></h1>
          <p className="tenue">{c.sucursal.nombre} · Creada el {fechaHora(c.creadaEn)}{c.limite ? ` · Se reciben ofertas hasta el ${fechaDia(c.limite)}` : ''}</p>
          {c.nota && <p>{c.nota}</p>}
        </div>
        {edita && abierta && (
          <div className="acciones-linea">
            {c.estado === 'borrador' && !editando && <button type="button" className="boton secundario" onClick={() => setEditando(true)}>Editar</button>}
            <button type="button" className="boton primario" disabled={ocupado || editando} onClick={() => void accion('enviar', 'Los correos quedaron en camino.')}>Enviar por correo</button>
            <button type="button" className="boton fantasma" disabled={ocupado} onClick={() => void accion('anular', 'Anulada.')}>Anular</button>
          </div>
        )}
      </header>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {aviso && <Aviso tipo="exito">{aviso}</Aviso>}
      {editando ? (
        <Editor key={vuelta} cotizacion={c} aviso={recargada} alTerminar={() => setEditando(false)} alRehacer={async (por) => { await consulta.refetch(); rehacer(por); }} />
      ) : (
        <>
          <section className="tarjeta">
            <h2>Proveedores invitados</h2>
            <ul className="lista-simple">
              {c.proveedores.map((p) => (
                <li key={p.id}>
                  <span>
                    {p.razonSocial}
                    <small className="tenue linea-dialogo">{p.enviadaEn ? `Enviada el ${fechaHora(p.enviadaEn)}` : p.email ? 'Sin enviar' : 'Sin correo: imprímela'}{p.respondida ? ' · Respondió' : ''}</small>
                  </span>
                  <button type="button" className="boton fantasma chico" aria-label={`PDF para ${p.razonSocial}`} onClick={() => pdf(p.id)}>PDF</button>
                </li>
              ))}
            </ul>
          </section>
          <Comparacion cotizacion={c} edita={edita && abierta} alCambiar={refrescar} />
        </>
      )}
      {(c.ordenes.length > 0 || c.solicitudes.length > 0) && (
        <p>
          {c.solicitudes.map((s) => <Link key={s.id} to={`/solicitudes-compra/${s.id}`}>Solicitud N° {s.numero} </Link>)}
          {c.ordenes.map((o) => <Link key={o.id} to={`/ordenes-compra/${o.id}`}>Orden de compra N° {o.numero} </Link>)}
        </p>
      )}
      <Relacionados tipo="cotizacion_compra" documento={c} />
    </div>
  );
}

interface Fila {
  clave: string;
  producto: ProductoCorto | null;
  descripcion: string;
  cantidad: string;
  solicitudId?: string;
}

function Editor({ previo, cotizacion: c, aviso, alTerminar, alRehacer }: {
  previo?: PorCotizar | null;
  cotizacion?: CotizacionCompra;
  aviso?: AvisoFicha | null;
  alTerminar?(): void;
  alRehacer?(por: AvisoFicha): Promise<void>;
}) {
  const navegar = useNavigate();
  const qc = useQueryClient();
  const guardarFicha = useGuardarFicha();
  const sucursales = useSucursales();
  const activas = sucursales.data?.filter((s) => s.activa) ?? [];
  const [sucursal, setSucursal] = useState(c?.sucursal.id ?? previo?.sucursalId ?? '');
  const [limite, setLimite] = useState(c?.limite ?? '');
  const [nota, setNota] = useState(c?.nota ?? '');
  const [proveedores, setProveedores] = useState<{ id: string; razonSocial: string }[]>(c?.proveedores ?? []);
  const [filas, setFilas] = useState<Fila[]>(
    () => (c?.lineas ?? previo?.lineas ?? []).map((l) => ({ clave: crypto.randomUUID(), producto: l.producto, descripcion: l.descripcion, cantidad: String(l.cantidad).replace('.', ','), solicitudId: l.solicitudId ?? undefined })),
  );
  const [libre, setLibre] = useState('');
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const sucursalId = sucursal || activas[0]?.id || '';
  const agregar = (producto: ProductoCorto | null, descripcion: string, n = 1) => setFilas((f) => [...f, { clave: crypto.randomUUID(), producto, descripcion, cantidad: String(n).replace('.', ',') }]);

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    if (!filas.length) return setError('Agrega al menos un producto');
    if (!proveedores.length) return setError('Elige al menos un proveedor');
    const lineas = filas.map((f) => ({ ...(f.producto ? { productoId: f.producto.id } : { descripcion: f.descripcion }), cantidad: parsearCantidad(f.cantidad), ...(f.solicitudId ? { solicitudId: f.solicitudId } : {}) }));
    if (lineas.some((l) => !(l.cantidad! > 0))) return setError('Revisa las cantidades');
    const cuerpo = { sucursalId, limite: limite || null, nota: nota.trim() || null, proveedorIds: proveedores.map((p) => p.id), lineas };
    setError('');
    setOcupado(true);
    try {
      if (!c) {
        const { data } = await api.post<CotizacionCompra>('/cotizaciones-compra', cuerpo);
        await qc.invalidateQueries({ queryKey: ['cotizaciones-compra'] });
        await qc.invalidateQueries({ queryKey: ['solicitudes-compra'] });
        return navegar(`/cotizaciones-compra/${data.id}`, { replace: true });
      }
      const texto = (ls: { productoId?: string; descripcion?: string; cantidad: number | null }[]) => ls.map((l) => `${l.productoId ?? l.descripcion}:${l.cantidad}`);
      const r = await guardarFicha<CotizacionCompra>({
        que: 'esta cotización', metodo: 'put', ruta: `/cotizaciones-compra/${c.id}`, cuerpo, abierta: c,
        campos: [
          { dato: 'Sucursal', en: (x) => x.sucursal.id, mio: sucursalId, claves: ['sucursalId'] },
          { dato: 'Fecha límite', en: (x) => x.limite, mio: limite, claves: ['limite'] },
          { dato: 'Nota', en: (x) => x.nota, mio: nota, claves: ['nota'] },
          { dato: 'Proveedores', en: (x) => x.proveedores.map((p) => p.id), mio: cuerpo.proveedorIds, claves: ['proveedorIds'] },
          { dato: 'Productos', en: (x) => texto(x.lineas.map((l) => ({ productoId: l.producto?.id, descripcion: l.descripcion, cantidad: l.cantidad }))), mio: texto(lineas), claves: ['lineas'] },
        ],
      });
      if (r.fin === 'pendiente') return;
      await qc.invalidateQueries({ queryKey: ['cotizaciones-compra'] });
      if (r.fin === 'descartada') return await alRehacer?.(r.aviso);
      if (r.encima) return await alRehacer?.(JUNTADA);
      qc.setQueryData(['cotizacion-compra', c.id], r.datos);
      alTerminar?.();
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <form className="formulario" onSubmit={guardar}>
      {aviso && <FichaRecargada aviso={aviso} />}
      <section className="tarjeta">
        <div className="rejilla-2">
          <label className="campo">
            <span className="etiqueta">Sucursal que recibe</span>
            <select value={sucursalId} onChange={(e) => setSucursal(e.target.value)}>
              {activas.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
            </select>
          </label>
          <Campo etiqueta="Fecha límite (opcional)" type="date" valor={limite} alCambiar={setLimite} />
        </div>
        <Campo etiqueta="Nota para los proveedores (opcional)" maxLength={500} valor={nota} alCambiar={setNota} />
      </section>
      <section className="tarjeta">
        <h2>Qué se cotiza</h2>
        <BuscadorProducto sucursalId={sucursalId} alElegir={(p, n) => { agregar(p, p.nombre, n); return `Se agregó ${p.nombre}`; }} />
        <Campo etiqueta="Algo fuera del catálogo" maxLength={200} valor={libre} alCambiar={setLibre} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (libre.trim()) { agregar(null, libre.trim()); setLibre(''); } } }} />
        <button type="button" className="boton secundario chico" disabled={!libre.trim()} onClick={() => { agregar(null, libre.trim()); setLibre(''); }}>Agregar lo escrito</button>
        <ul className="lista-simple">
          {filas.map((f) => (
            <li key={f.clave}>
              <span>{f.descripcion}</span>
              <span className="acciones-linea">
                <input className="corto" inputMode="decimal" aria-label={`Cantidad de ${f.descripcion}`} value={f.cantidad} onChange={(e) => setFilas((x) => x.map((y) => (y.clave === f.clave ? { ...y, cantidad: e.target.value } : y)))} />
                <button type="button" className="boton fantasma chico" aria-label={`Quitar ${f.descripcion}`} onClick={() => setFilas((x) => x.filter((y) => y.clave !== f.clave))}>Quitar</button>
              </span>
            </li>
          ))}
        </ul>
      </section>
      <section className="tarjeta">
        <h2>Proveedores ({proveedores.length} de {MAX_PROVEEDORES})</h2>
        <ul className="lista-simple">
          {proveedores.map((p) => (
            <li key={p.id}>
              <span>{p.razonSocial}</span>
              <button type="button" className="boton fantasma chico" aria-label={`Quitar ${p.razonSocial}`} onClick={() => setProveedores((x) => x.filter((y) => y.id !== p.id))}>Quitar</button>
            </li>
          ))}
        </ul>
        {proveedores.length < MAX_PROVEEDORES && <SelectorProveedor valor={null} alCambiar={(p) => p && setProveedores((x) => (x.some((y) => y.id === p.id) ? x : [...x, p]))} />}
      </section>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        {alTerminar && <button type="button" className="boton secundario" onClick={alTerminar}>Cancelar</button>}
        <button className="boton primario" disabled={ocupado}>{ocupado ? 'Guardando…' : 'Guardar'}</button>
      </div>
    </form>
  );
}
