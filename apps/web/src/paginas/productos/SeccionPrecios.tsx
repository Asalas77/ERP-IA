import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos, parsearCantidad, parsearMonto, resumenPromocion } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { cantidad } from '../../formato';
import type { ProductoDetalle } from '../../tipos';
import { cuandoCorre, ESTADOS_PROMOCION, type FichaPrecios } from '../precios/tipos';
import { porcentaje } from '../produccion/tipos';

/** Precios del producto: en cada lista, por cantidad y las promociones que lo incluyen. */
export default function SeccionPrecios({ producto }: { producto: ProductoDetalle }) {
  const { puede } = useAuth();
  const editable = puede('precios.editar');
  // El precio de góndola va en la clave: si se cambia en la ficha, los de las listas también cambian.
  const clave = ['precios', 'producto', producto.id, producto.precio];
  const ficha = useQuery({ queryKey: clave, queryFn: async () => (await api.get<FichaPrecios>(`/precios/productos/${producto.id}`)).data });
  const d = ficha.data;
  if (ficha.error) return <Aviso tipo="error">No pudimos cargar los precios: {mensajeError(ficha.error)}</Aviso>;
  if (!d) return <section className="tarjeta"><p className="tenue">Cargando precios…</p></section>;
  const conMargen = d.margenPct !== undefined;

  return (
    <section className="tarjeta formulario">
      <h2>Precios</h2>
      <div className="tabla-desplazable">
        <table className="tabla compacta">
          <caption className="visualmente-oculto">Precio del producto en cada lista</caption>
          <thead><tr><th scope="col">Lista</th><th scope="col" className="numero">Precio</th>{conMargen && <th scope="col" className="numero">Margen</th>}</tr></thead>
          <tbody>
            <tr><td>Góndola</td><td className="numero"><strong>{formatearPesos(d.precio)}</strong></td>{conMargen && <Margen pct={d.margenPct} />}</tr>
            {d.listas.map((l) => (
              <tr key={l.id}>
                <td>
                  {editable ? <Link to={`/precios/listas/${l.id}`}>{l.nombre}</Link> : l.nombre}
                  {l.precioPropio !== null && <span className="tenue chico"> · precio propio</span>}
                </td>
                <td className="numero"><strong>{formatearPesos(l.precio)}</strong></td>
                {conMargen && <Margen pct={l.margenPct} />}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3>Precio por cantidad</h3>
      <Tramos key={JSON.stringify(d.tramos)} producto={producto} ficha={d} editable={editable} clave={clave} />

      <h3>Promociones</h3>
      {d.promociones.length ? (
        <ul className="lista-simple">
          {d.promociones.map((p) => (
            <li key={p.id}>
              <span>
                {editable ? <Link to={`/precios/promociones/${p.id}`}>{p.nombre}</Link> : <strong>{p.nombre}</strong>} · {resumenPromocion(p)}
                <span className="tenue chico"> · {cuandoCorre(p)}</span>
              </span>
              <span className={`insignia ${ESTADOS_PROMOCION[p.estado].tono}`}>{ESTADOS_PROMOCION[p.estado].texto}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="tenue">Ninguna promoción vigente o programada lo incluye.</p>
      )}
      {editable && (
        <div className="acciones">
          <Link className="boton secundario chico" to={`/precios/promociones/nueva?productos=${producto.id}`}>Crear promoción</Link>
        </div>
      )}
    </section>
  );
}

const Margen = ({ pct }: { pct: number | null | undefined }) => <td className={`numero${(pct ?? 0) < 0 ? ' texto-peligro' : ''}`}>{porcentaje(pct)}</td>;

function Tramos({ producto, ficha, editable, clave }: { producto: ProductoDetalle; ficha: FichaPrecios; editable: boolean; clave: unknown[] }) {
  const qc = useQueryClient();
  const [filas, setFilas] = useState(() => ficha.tramos.map((t) => ({ uid: crypto.randomUUID(), listaId: t.listaId, lista: t.lista, desde: String(t.desde).replace('.', ','), precio: String(t.precio) })));
  const [cambiado, setCambiado] = useState(false);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const conMargen = ficha.margenPct !== undefined;

  if (!editable) {
    if (!ficha.tramos.length) return <p className="tenue">No tiene precios por cantidad.</p>;
    return (
      <ul className="lista-simple">
        {ficha.tramos.map((t) => (
          <li key={`${t.listaId}-${t.desde}`}>
            <span>Desde {cantidad(t.desde, producto.unidad)}{t.lista && <span className="tenue"> · lista {t.lista}</span>}</span>
            <span><strong>{formatearPesos(t.precio)}</strong>{conMargen && <span className="tenue chico"> · margen {porcentaje(t.margenPct)}</span>}</span>
          </li>
        ))}
      </ul>
    );
  }

  const cambiar = (nuevas: typeof filas) => { setFilas(nuevas); setCambiado(true); setError(''); };
  const editar = (uid: string, c: Partial<(typeof filas)[number]>) => cambiar(filas.map((f) => (f.uid === uid ? { ...f, ...c } : f)));
  // Un tramo puede ser de una lista inactiva, que ya no viene entre las listas del producto.
  const listas = new Map([...ficha.listas.map((l) => [l.id, l.nombre] as const), ...filas.flatMap((f) => (f.listaId ? [[f.listaId, f.lista ?? ''] as const] : []))]);

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    const tramos = filas.map((f) => ({ listaId: f.listaId, desde: parsearCantidad(f.desde), precio: parsearMonto(f.precio) }));
    if (tramos.some((t) => !t.desde || t.precio === null)) return setError('Completa la cantidad y el precio de cada fila');
    setOcupado(true);
    setError('');
    try {
      const { data } = await api.put<FichaPrecios>(`/precios/productos/${producto.id}/tramos`, { tramos });
      setCambiado(false);
      qc.setQueryData(clave, data);
      qc.invalidateQueries({ queryKey: ['precios', 'vigentes'] });
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <form className="formulario" onSubmit={guardar}>
      {!filas.length && <p className="tenue">Sirve para cobrar menos a quien lleva más: por ejemplo, desde 6 a {formatearPesos(Math.max(1, Math.round(ficha.precio * 0.9)))} cada uno.</p>}
      {filas.map((f) => (
        <div key={f.uid} className="precios-tramo">
          <label className="campo"><span className="etiqueta">Desde</span><input inputMode="decimal" required value={f.desde} onChange={(e) => editar(f.uid, { desde: e.target.value })} placeholder="6" /></label>
          <label className="campo"><span className="etiqueta">Precio cada uno ($)</span><input inputMode="numeric" required value={f.precio} onChange={(e) => editar(f.uid, { precio: e.target.value })} /></label>
          {listas.size > 0 && (
            <label className="campo">
              <span className="etiqueta">Para</span>
              <select value={f.listaId ?? ''} onChange={(e) => editar(f.uid, { listaId: e.target.value || null, lista: listas.get(e.target.value) ?? null })}>
                <option value="">Todos</option>
                {[...listas].map(([id, nombre]) => <option key={id} value={id}>Lista {nombre}</option>)}
              </select>
            </label>
          )}
          <button type="button" className="boton fantasma chico" aria-label={`Quitar el precio desde ${f.desde || 'esta cantidad'}`} onClick={() => cambiar(filas.filter((x) => x.uid !== f.uid))}>Quitar</button>
        </div>
      ))}
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button type="button" className="boton secundario chico" onClick={() => cambiar([...filas, { uid: crypto.randomUUID(), listaId: null, lista: null, desde: '', precio: '' }])}>Agregar precio por cantidad</button>
        {cambiado && <button className="boton primario chico" disabled={ocupado}>{ocupado ? 'Guardando…' : 'Guardar precios por cantidad'}</button>}
      </div>
    </form>
  );
}
