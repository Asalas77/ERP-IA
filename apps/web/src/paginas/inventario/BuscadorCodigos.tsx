import { useId, useRef, useState } from 'react';
import { api, mensajeError } from '../../api';
import { cantidad } from '../../formato';
import type { Producto, ProductoDetalle } from '../../tipos';
import type { ProductoCorto } from './tipos';

export interface ProductoElegido extends ProductoCorto {
  /** En la sucursal consultada. */
  stock: number;
}

/**
 * Campo para armar o recibir un traslado con el lector: cada lectura suma una unidad (un pack suma las suyas al producto
 * base). También busca por nombre. `alElegir` puede devolver un mensaje si el producto no corresponde.
 */
export default function BuscadorCodigos({ etiqueta, sucursalId, alElegir }: { etiqueta: string; sucursalId: string; alElegir(p: ProductoElegido, n: number): string | null }) {
  const id = useId();
  const [texto, setTexto] = useState('');
  const [opciones, setOpciones] = useState<Producto[]>([]);
  const [aviso, setAviso] = useState<{ error: boolean; texto: string } | null>(null);
  // El lector puede leer más rápido que la red: las lecturas se atienden de a una y en orden.
  const cola = useRef<Promise<void>>(Promise.resolve());
  const encolar = (tarea: () => Promise<void>) => {
    cola.current = cola.current.then(tarea).catch((e) => setAviso({ error: true, texto: mensajeError(e) }));
  };

  const elegir = async (p: Producto) => {
    setOpciones([]);
    if (p.tipo === 'servicio') return setAviso({ error: true, texto: `${p.nombre} es un servicio: no se traslada` });
    let elegido: ProductoElegido = { id: p.id, nombre: p.nombre, sku: p.sku, unidad: p.unidad, stock: p.stock ?? 0 };
    let n = 1;
    if (p.tipo === 'pack' && p.packDe) {
      const { data: base } = await api.get<ProductoDetalle>(`/productos/${p.packDe}`);
      elegido = { id: base.id, nombre: base.nombre, sku: base.sku, unidad: base.unidad, stock: base.stockPorSucursal.find((s) => s.sucursal.id === sucursalId)?.cantidad ?? 0 };
      n = p.packCantidad ?? 1;
    }
    const problema = alElegir(elegido, n);
    setAviso(problema ? { error: true, texto: problema } : { error: false, texto: `Se sumó ${cantidad(n, elegido.unidad)} de ${elegido.nombre}` });
  };
  const buscar = () => {
    const codigo = texto.trim();
    if (!codigo) return;
    setTexto('');
    setOpciones([]);
    encolar(async () => {
      const { datos } = (await api.get<{ datos: Producto[] }>('/productos', { params: { buscar: codigo, limite: 8, sucursalId: sucursalId || undefined } })).data;
      const exacto = datos.find((p) => p.codigosBarra.includes(codigo) || p.sku.toLowerCase() === codigo.toLowerCase());
      if (exacto) return elegir(exacto);
      setOpciones(datos);
      setAviso(datos.length ? null : { error: true, texto: `No encontramos «${codigo}»` });
    });
  };

  return (
    <div className="campo selector-producto">
      <label htmlFor={id}>{etiqueta}</label>
      <div className="fila-entrada">
        <input
          id={id}
          type="search"
          autoComplete="off"
          placeholder="Escanea un código, o escribe un nombre y presiona Enter"
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            buscar();
          }}
        />
        <button type="button" className="boton secundario" onClick={buscar}>Buscar</button>
      </div>
      {opciones.length > 0 && (
        <ul className="resultados" aria-label="Productos encontrados">
          {opciones.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => encolar(() => elegir(p))}>{p.nombre} <span className="tenue chico">{p.sku}</span></button>
            </li>
          ))}
        </ul>
      )}
      <small role="status" className={aviso?.error ? 'campo-error' : 'campo-ayuda'}>{aviso?.texto ?? 'Cada lectura suma una unidad.'}</small>
    </div>
  );
}
