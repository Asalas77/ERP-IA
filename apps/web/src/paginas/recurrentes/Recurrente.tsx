import { type FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { formatearPesos, type Frecuencia, momentoEnChile, parsearCantidad } from '@erpia/dominio';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { EstadoConsulta } from '../../componentes/Cargando';
import { useConfirmar } from '../../componentes/Confirmar';
import { type AvisoFicha, FichaRecargada, JUNTADA, useGuardarFicha, useRehacer } from '../../componentes/EdicionSimultanea';
import LineasProducto from '../../componentes/LineasProducto';
import Relacionados from '../../componentes/Relacionados';
import SelectorContraparte, { type Contraparte } from '../../componentes/SelectorContraparte';
import { cantidad, fechaDia } from '../../formato';
import { useSucursales } from '../../sucursales';
import { DIAS_SEMANA, proximasFechas, TEXTOS_FRECUENCIA } from './fechas';
import { type Genera, GENERA, type Recurrente as TRecurrente } from './tipos';

const RUTAS_DOCUMENTO: Record<string, [string, string]> = { pedido: ['/pedidos', 'Pedido'], orden_compra: ['/ordenes-compra', 'Orden de compra'], orden_servicio: ['/servicio', 'Orden de servicio'], venta: ['', 'Factura'] };

export default function Recurrente() {
  const { id } = useParams();
  if (id && id !== 'nueva') return <Existente key={id} id={id} />;
  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/recurrentes">Recurrentes</Link></p>
        <h1>Nueva recurrencia</h1>
      </header>
      <Editor />
    </div>
  );
}

function Existente({ id }: { id: string }) {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const consulta = useQuery({ queryKey: ['recurrente', id], queryFn: async () => (await api.get<TRecurrente>(`/recurrentes/${id}`)).data });
  const [editando, setEditando] = useState(false);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const { vuelta, aviso, rehacer } = useRehacer();
  const r = consulta.data;
  if (!r) return <div className="pagina"><EstadoConsulta consulta={consulta} /></div>;
  const gestiona = puede('recurrentes.gestionar');
  const terminada = r.estado === 'terminada';
  const pausada = r.estado === 'pausada';
  const fechas = terminada ? [] : proximasFechas(r, r.proxima ?? momentoEnChile().fecha);

  const accion = async (ruta: 'pausar' | 'reanudar' | 'generar-ahora' | 'terminar') => {
    if (ruta === 'generar-ahora' && !(await confirmar({ titulo: '¿Generar ahora?', detalle: `Se crea ${GENERA[r.genera].toLowerCase()} con los datos de esta recurrencia.`, accion: 'Generar ahora' }))) return;
    if (ruta === 'terminar' && !(await confirmar({ titulo: `¿Terminar «${r.nombre}»?`, detalle: 'No generará nada más.', accion: 'Terminar recurrencia', peligro: true }))) return;
    setError('');
    setOcupado(true);
    try {
      await api.post(`/recurrentes/${id}/${ruta}`);
      await qc.invalidateQueries({ queryKey: ['recurrente', id] });
      await qc.invalidateQueries({ queryKey: ['recurrentes'] });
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
          <p className="miga"><Link to="/recurrentes">Recurrentes</Link></p>
          <h1>{r.nombre} {pausada && <span className="insignia practica">Pausada</span>}{terminada && <span className="insignia neutra">Terminada</span>}</h1>
          <p className="tenue">{GENERA[r.genera]} · {(r.cliente ?? r.proveedor)?.razonSocial} · {r.sucursal.nombre} · {r.modo === 'automatico' ? 'Automática' : 'Queda en borrador'}</p>
        </div>
        {gestiona && !terminada && (
          <div className="acciones-linea">
            {!editando && <button type="button" className="boton secundario" onClick={() => setEditando(true)}>Editar</button>}
            <button type="button" className="boton secundario" disabled={ocupado} onClick={() => void accion(pausada ? 'reanudar' : 'pausar')}>{pausada ? 'Reanudar' : 'Pausar'}</button>
            <button type="button" className="boton secundario" disabled={ocupado} onClick={() => void accion('generar-ahora')}>Generar ahora</button>
            <button type="button" className="boton fantasma" disabled={ocupado} onClick={() => void accion('terminar')}>Terminar</button>
          </div>
        )}
      </header>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {editando ? (
        <Editor key={vuelta} recurrente={r} aviso={aviso} alTerminar={() => setEditando(false)} alRehacer={async (por) => { await consulta.refetch(); rehacer(por); }} />
      ) : (
        <>
          <section className="tarjeta sin-relleno">
            <div className="tabla-desplazable">
              <table className="tabla">
                <thead><tr><th scope="col">Producto</th><th scope="col" className="numero">Cantidad</th><th scope="col" className="numero">Precio</th></tr></thead>
                <tbody>
                  {r.lineas.map((l) => (
                    <tr key={l.producto.id}>
                      <td>{l.producto.nombre}</td>
                      <td className="numero">{cantidad(l.cantidad, l.producto.unidad)}</td>
                      <td className="numero">{l.precio === null ? 'El que rija ese día' : formatearPesos(l.precio)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          {fechas.length > 0 && <Fechas fechas={fechas} />}
        </>
      )}
      <section className="tarjeta">
        <h2>Historial</h2>
        {!r.historial?.length ? <p className="tenue">Todavía no ha generado nada.</p> : (
          <ul className="lista-simple">
            {r.historial.map((h, i) => {
              const [ruta, nombre] = RUTAS_DOCUMENTO[h.documento?.tipo ?? ''] ?? ['', 'Documento'];
              return (
                <li key={i}>
                  <span>{fechaDia(h.fecha)}</span>
                  <span>
                    {h.documento && (ruta ? <Link to={`${ruta}/${h.documento.id}`}>{nombre} N° {h.documento.numero ?? ''}</Link> : `${nombre} N° ${h.documento.numero ?? ''}`)}
                    {h.motivo && <small className="tenue linea-dialogo">{h.motivo}</small>}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <Relacionados tipo="recurrente" documento={r} />
    </div>
  );
}

function Fechas({ fechas }: { fechas: string[] }) {
  return (
    <section className="tarjeta" aria-live="polite">
      <h2>Próximas fechas</h2>
      <ul className="etiquetas">{fechas.map((f) => <li key={f}>{fechaDia(f)}</li>)}</ul>
    </section>
  );
}

interface Fila {
  producto: { id: string; sku: string; nombre: string; unidad: string };
  cantidad: string;
  /** Vacío: el que rija ese día. */
  precio: string;
}

function Editor({ recurrente: r, aviso, alTerminar, alRehacer }: { recurrente?: TRecurrente; aviso?: AvisoFicha | null; alTerminar?(): void; alRehacer?(por: AvisoFicha): Promise<void> }) {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const navegar = useNavigate();
  const guardarFicha = useGuardarFicha();
  const sucursales = useSucursales();
  const [contraparte, setContraparte] = useState<Contraparte | null>(r?.cliente ?? r?.proveedor ?? null);
  const [f, setF] = useState({
    nombre: r?.nombre ?? '', genera: (r?.genera ?? 'pedido') as Genera, sucursalId: r?.sucursal.id ?? '', frecuencia: (r?.frecuencia ?? 'mensual') as Frecuencia, cada: String(r?.cada ?? 1),
    dia: String(r?.dia ?? 1), desde: r?.desde ?? momentoEnChile().fecha, fin: r?.veces ? 'veces' : r?.hasta ? 'hasta' : 'nunca', hasta: r?.hasta ?? '', veces: String(r?.veces ?? 12), modo: r?.modo ?? 'borrador',
    condicion: r?.condicion ?? 'credito', nota: r?.nota ?? '', equipo: r?.equipo ?? '', problema: r?.problema ?? '',
  });
  const [filas, setFilas] = useState<Fila[]>(() => r?.lineas.map((l) => ({ producto: l.producto, cantidad: String(l.cantidad).replace('.', ','), precio: l.precio === null ? '' : String(l.precio) })) ?? []);
  const [error, setError] = useState('');
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [ocupado, setOcupado] = useState(false);
  const cambiar = (c: Partial<typeof f>) => setF((x) => ({ ...x, ...c }));
  const activas = sucursales.data?.filter((s) => s.activa || s.id === f.sucursalId) ?? [];
  const sucursalId = f.sucursalId || activas[0]?.id || '';
  const de = f.genera === 'orden_compra' ? 'proveedor' : 'cliente';
  const semanal = f.frecuencia === 'semanal';
  const calendario = {
    frecuencia: f.frecuencia, cada: Number(f.cada), dia: Number(f.dia), desde: f.desde,
    hasta: f.fin === 'hasta' ? f.hasta || null : null, veces: f.fin === 'veces' ? Number(f.veces) : null,
  };
  // Facturar sola necesita además el permiso de facturar: se emite a nombre de quien la activa.
  const sinFacturar = f.genera === 'factura' && !puede('pedidos.facturar');

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    if (!contraparte) return setError(de === 'cliente' ? 'Elige el cliente' : 'Elige el proveedor');
    if (!filas.length && f.genera !== 'orden_servicio') return setError('Agrega al menos un producto');
    const lineas = filas.map((x) => ({ productoId: x.producto.id, cantidad: parsearCantidad(x.cantidad), precio: x.precio.trim() ? Number(x.precio) : null }));
    if (lineas.some((l) => !(l.cantidad! > 0) || (l.precio !== null && !(l.precio >= 0)))) return setError('Revisa las cantidades y los precios');
    const cuerpo = {
      nombre: f.nombre.trim(), genera: f.genera, sucursalId, modo: f.modo, ...calendario, nota: f.nota.trim() || null,
      ...(f.genera === 'pedido' || f.genera === 'factura' ? { condicion: f.condicion } : {}),
      ...(f.genera === 'orden_servicio' ? { equipo: f.equipo.trim() || null, problema: f.problema.trim() || null } : {}),
      ...(de === 'cliente' ? { clienteId: contraparte.id } : { proveedorId: contraparte.id }), lineas,
    };
    setError('');
    setErrores({});
    setOcupado(true);
    try {
      if (!r) {
        const { data } = await api.post<TRecurrente>('/recurrentes', cuerpo);
        await qc.invalidateQueries({ queryKey: ['recurrentes'] });
        return navegar(`/recurrentes/${data.id}`, { replace: true });
      }
      const texto = (ls: { productoId: string; cantidad: number | null; precio: number | null }[]) => ls.map((l) => `${l.productoId}:${l.cantidad}:${l.precio}`);
      const res = await guardarFicha<TRecurrente>({
        que: 'esta recurrencia', metodo: 'put', ruta: `/recurrentes/${r.id}`, cuerpo, abierta: r,
        campos: [
          { dato: 'Nombre', en: (x) => x.nombre, mio: f.nombre, claves: ['nombre'] },
          { dato: 'Genera', en: (x) => x.genera, mio: f.genera, claves: ['genera'] },
          { dato: 'Cliente o proveedor', en: (x) => (x.cliente ?? x.proveedor)?.id, mio: contraparte.id, claves: [de === 'cliente' ? 'clienteId' : 'proveedorId'] },
          { dato: 'Sucursal', en: (x) => x.sucursal.id, mio: sucursalId, claves: ['sucursalId'] },
          { dato: 'Frecuencia', en: (x) => x.frecuencia, mio: f.frecuencia, claves: ['frecuencia'] },
          { dato: 'Cada', en: (x) => x.cada, mio: calendario.cada, claves: ['cada'] },
          { dato: 'Día', en: (x) => x.dia, mio: calendario.dia, claves: ['dia'] },
          { dato: 'Desde', en: (x) => x.desde, mio: f.desde, claves: ['desde'] },
          { dato: 'Hasta', en: (x) => x.hasta, mio: calendario.hasta, claves: ['hasta'] },
          { dato: 'Número de veces', en: (x) => x.veces, mio: calendario.veces, claves: ['veces'] },
          { dato: 'Modo', en: (x) => x.modo, mio: f.modo, claves: ['modo'] },
          { dato: 'Forma de pago', en: (x) => x.condicion, mio: f.condicion, claves: ['condicion'] },
          { dato: 'Nota', en: (x) => x.nota, mio: f.nota, claves: ['nota'] },
          { dato: 'Equipo', en: (x) => x.equipo, mio: f.equipo, claves: ['equipo'] },
          { dato: 'Problema', en: (x) => x.problema, mio: f.problema, claves: ['problema'] },
          { dato: 'Productos', en: (x) => texto(x.lineas.map((l) => ({ productoId: l.producto.id, cantidad: l.cantidad, precio: l.precio }))), mio: texto(lineas), claves: ['lineas'] },
        ],
      });
      if (res.fin === 'pendiente') return;
      await qc.invalidateQueries({ queryKey: ['recurrentes'] });
      if (res.fin === 'descartada') return await alRehacer?.(res.aviso);
      if (res.encima) return await alRehacer?.(JUNTADA);
      await qc.invalidateQueries({ queryKey: ['recurrente', r.id] });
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
      <section className="tarjeta">
        <div className="rejilla-2">
          <Campo etiqueta="Nombre" required maxLength={100} minLength={2} placeholder="Arriendo de bidones, Municipalidad" valor={f.nombre} alCambiar={(nombre) => cambiar({ nombre })} error={errores.nombre} />
          <label className="campo">
            <span className="etiqueta">Qué genera</span>
            <select value={f.genera} onChange={(e) => { cambiar({ genera: e.target.value as Genera }); if ((e.target.value === 'orden_compra') !== (f.genera === 'orden_compra')) setContraparte(null); }}>
              {Object.entries(GENERA).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <SelectorContraparte key={de} de={de} valor={contraparte} alCambiar={setContraparte} />
          <label className="campo">
            <span className="etiqueta">Sucursal</span>
            <select value={sucursalId} onChange={(e) => cambiar({ sucursalId: e.target.value })}>
              {activas.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
            </select>
          </label>
          {(f.genera === 'pedido' || f.genera === 'factura') && (
            <label className="campo">
              <span className="etiqueta">Forma de pago</span>
              <select value={f.condicion} onChange={(e) => cambiar({ condicion: e.target.value as 'contado' | 'credito' })}>
                <option value="credito">Crédito</option>
                <option value="contado">Contado</option>
              </select>
            </label>
          )}
          {f.genera === 'orden_servicio' && (
            <>
              <Campo etiqueta="Equipo" required maxLength={200} valor={f.equipo} alCambiar={(equipo) => cambiar({ equipo })} />
              <Campo etiqueta="Qué hay que hacer" required maxLength={1000} valor={f.problema} alCambiar={(problema) => cambiar({ problema })} />
            </>
          )}
          <Campo etiqueta="Nota (opcional)" maxLength={500} valor={f.nota} alCambiar={(nota) => cambiar({ nota })} />
        </div>
      </section>
      <section className="tarjeta">
        <h2>Cuándo</h2>
        <div className="rejilla-3">
          <label className="campo">
            <span className="etiqueta">Frecuencia</span>
            <select value={f.frecuencia} onChange={(e) => cambiar({ frecuencia: e.target.value as Frecuencia, dia: '1' })}>
              {Object.entries(TEXTOS_FRECUENCIA).map(([k, v]) => <option key={k} value={k}>{v.texto}</option>)}
            </select>
          </label>
          <Campo etiqueta={`Cada cuántos (${TEXTOS_FRECUENCIA[f.frecuencia].unidad})`} type="number" min={1} max={24} required valor={f.cada} alCambiar={(cada) => cambiar({ cada })} />
          {semanal ? (
            <label className="campo">
              <span className="etiqueta">Día</span>
              <select value={f.dia} onChange={(e) => cambiar({ dia: e.target.value })}>
                {DIAS_SEMANA.map((d, i) => <option key={d} value={i + 1}>{d}</option>)}
              </select>
            </label>
          ) : (
            <Campo etiqueta="Día del mes" type="number" min={1} max={31} required valor={f.dia} alCambiar={(dia) => cambiar({ dia })} ayuda="En los meses más cortos cae el último día." />
          )}
          <Campo etiqueta="Desde" type="date" required valor={f.desde} alCambiar={(desde) => cambiar({ desde })} error={errores.desde} />
          <label className="campo">
            <span className="etiqueta">Termina</span>
            <select value={f.fin} onChange={(e) => cambiar({ fin: e.target.value })}>
              <option value="nunca">No termina</option>
              <option value="hasta">En una fecha</option>
              <option value="veces">Después de varias veces</option>
            </select>
          </label>
          {f.fin === 'hasta' && <Campo etiqueta="Hasta" type="date" required min={f.desde} valor={f.hasta} alCambiar={(hasta) => cambiar({ hasta })} />}
          {f.fin === 'veces' && <Campo etiqueta="Veces" type="number" min={1} max={999} required valor={f.veces} alCambiar={(veces) => cambiar({ veces })} />}
        </div>
        <label className="campo">
          <span className="etiqueta">Cuando llegue la fecha</span>
          <select value={f.modo} onChange={(e) => cambiar({ modo: e.target.value as 'borrador' | 'automatico' })}>
            <option value="borrador">Dejarlo listo para que lo revise</option>
            <option value="automatico" disabled={sinFacturar}>Hacerlo solo (automático)</option>
          </select>
          <small className="campo-ayuda">{sinFacturar ? 'Para facturar solo necesitas el permiso de facturar.' : 'Si algo impide hacerlo solo, queda un borrador y te avisamos.'}</small>
        </label>
      </section>
      <section className="tarjeta">
        <h2>Productos</h2>
        <p className="tenue chico">Sin precio, se usa el que rija ese día.</p>
        <LineasProducto<Fila>
          filas={filas} alCambiar={setFilas} sucursalId={sucursalId}
          nueva={(p, n) => ({ producto: p, cantidad: String(n).replace('.', ','), precio: '' })}
          columnas={[
            { titulo: 'Cantidad', celda: (x, c) => <input className="corto" inputMode="decimal" aria-label={`Cantidad de ${x.producto.nombre}`} value={x.cantidad} onChange={(e) => c({ cantidad: e.target.value })} /> },
            { titulo: 'Precio', celda: (x, c) => <input className="corto" type="number" min={0} step="any" placeholder="Del día" aria-label={`Precio fijo de ${x.producto.nombre}, opcional`} value={x.precio} onChange={(e) => c({ precio: e.target.value })} /> },
          ]}
        />
      </section>
      <Fechas fechas={proximasFechas(calendario, momentoEnChile().fecha > calendario.desde ? momentoEnChile().fecha : calendario.desde)} />
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        {alTerminar && <button type="button" className="boton secundario" onClick={alTerminar}>Cancelar</button>}
        <button className="boton primario" disabled={ocupado}>{ocupado ? 'Guardando…' : 'Guardar'}</button>
      </div>
    </form>
  );
}
