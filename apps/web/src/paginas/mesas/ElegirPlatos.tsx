import { useMemo, useState } from 'react';
import { formatearPesos } from '@erpia/dominio';
import Foto from '../../componentes/Foto';
import ElegirModificadores from '../pos/ElegirModificadores';
import { type Carta, type LineaNueva, nuevoId, type ProductoCarta } from './tipos';

const TONOS = 8;
const sinTildes = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** La carta: categorías, buscador y platos. La usan el comensal en su celular y el mozo al tomar un pedido. */
export default function ElegirPlatos({ carta, lineas, alAgregar, alAgotar }: {
  carta: Carta;
  lineas: LineaNueva[];
  alAgregar(l: LineaNueva): void;
  /** Solo el mozo: marca que algo se acabó por hoy, o que volvió. */
  alAgotar?(p: ProductoCarta): void;
}) {
  const [texto, setTexto] = useState('');
  const [eligiendo, setEligiendo] = useState<ProductoCarta | null>(null);
  const grupos = useMemo(() => carta.grupos.map((g) => ({ ...g, activo: true, opciones: g.opciones.map((o) => ({ ...o, activo: true })) })), [carta.grupos]);
  const visibles = carta.productos.filter((p) => sinTildes(`${p.nombre} ${p.descripcion ?? ''}`).includes(sinTildes(texto.trim())));
  const secciones = [...carta.categorias.map((c, i) => ({ ...c, tono: i % TONOS })), { id: null, nombre: 'Otros', tono: undefined }]
    .map((c) => ({ ...c, productos: visibles.filter((p) => p.categoriaId === c.id) }))
    .filter((c) => c.productos.length);

  return (
    <div className="carta">
      <div className="carta-filtros">
        <input type="search" aria-label="Buscar en la carta" placeholder="Buscar en la carta" value={texto} onChange={(e) => setTexto(e.target.value)} />
        {secciones.length > 1 && (
          <nav aria-label="Categorías">
            {secciones.map((c) => (
              <button key={c.id ?? 'otros'} type="button" data-tono={c.tono} onClick={() => document.getElementById(`carta-${c.id}`)?.scrollIntoView({ behavior: 'smooth' })}>{c.nombre}</button>
            ))}
          </nav>
        )}
      </div>
      {!secciones.length && <p className="vacio tenue">{texto.trim() ? `No hay nada en la carta con «${texto.trim()}».` : 'La carta todavía no tiene platos.'}</p>}
      {secciones.map((c) => (
        <section key={c.id ?? 'otros'} id={`carta-${c.id}`} data-tono={c.tono} className="carta-seccion">
          <h2>{c.nombre}</h2>
          <ul>
            {c.productos.map((p) => {
              const pedidos = lineas.filter((l) => l.productoId === p.id).reduce((t, l) => t + l.cantidad, 0);
              return (
                <li key={p.id}>
                  <button type="button" className="carta-plato" disabled={p.agotado} onClick={() => setEligiendo(p)}>
                    <Foto id={p.foto} clase="carta-foto" />
                    <span className="carta-nombre">{p.nombre}{pedidos > 0 && <span className="carta-pedidos" aria-label={`${pedidos} en tu pedido`}>{pedidos}</span>}</span>
                    {p.descripcion && <span className="chico tenue">{p.descripcion}</span>}
                    {p.esAlcohol && <span className="chico tenue">Con alcohol: solo para mayores de 18</span>}
                    <strong>{p.agotado ? 'Se acabó por hoy' : formatearPesos(p.precio)}</strong>
                  </button>
                  {alAgotar && <button type="button" className="boton fantasma chico" onClick={() => alAgotar(p)}>{p.agotado ? 'Volvió' : 'Se acabó'}</button>}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {eligiendo && (
        <ElegirModificadores
          producto={{ nombre: eligiendo.nombre, gruposModificadores: eligiendo.grupos }}
          precio={eligiendo.precio}
          grupos={grupos}
          cantidad={1}
          alAceptar={({ opciones, nota, cantidad }) => {
            alAgregar({ uid: nuevoId(), productoId: eligiendo.id, nombre: eligiendo.nombre, cantidad, modificadores: opciones, nota, precio: eligiendo.precio + opciones.reduce((t, o) => t + o.precioExtra, 0) });
            setEligiendo(null);
          }}
          alCerrar={() => setEligiendo(null)}
        />
      )}
    </div>
  );
}

/** Lo elegido hasta ahora, con botones para cambiar la cantidad o quitarlo. */
export function LineasNuevas({ lineas, alCambiar }: { lineas: LineaNueva[]; alCambiar(l: LineaNueva[]): void }) {
  const cambiar = (uid: string, n: number) => alCambiar(n < 1 ? lineas.filter((l) => l.uid !== uid) : lineas.map((l) => (l.uid === uid ? { ...l, cantidad: Math.min(50, n) } : l)));
  return (
    <ul className="pedido-lineas">
      {lineas.map((l) => (
        <li key={l.uid}>
          <div>
            <strong>{l.nombre}</strong>
            {l.modificadores.length > 0 && <div className="chico tenue">{l.modificadores.map((m) => m.nombre).join(' · ')}</div>}
            {l.nota && <div className="chico tenue">» {l.nota}</div>}
            <div className="chico">{formatearPesos(l.precio * l.cantidad)}</div>
          </div>
          <div className="pedido-cantidad">
            <button type="button" className="boton secundario" aria-label={l.cantidad === 1 ? `Quitar ${l.nombre}` : `Un ${l.nombre} menos`} onClick={() => cambiar(l.uid, l.cantidad - 1)}>−</button>
            <span>{l.cantidad}</span>
            <button type="button" className="boton secundario" aria-label={`Un ${l.nombre} más`} onClick={() => cambiar(l.uid, l.cantidad + 1)}>+</button>
          </div>
        </li>
      ))}
    </ul>
  );
}
