import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import type { Producto } from '../../tipos';

const quitarTildes = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/**
 * Catálogo completo de productos activos en memoria, para que buscar y escanear no esperen al servidor.
 * Se recarga cada 5 minutos o al volver a abrir el POS. El stock es el de la sucursal de la caja.
 */
export function useCatalogoPos(sucursalId: string) {
  const consulta = useQuery({
    queryKey: ['pos-catalogo', sucursalId],
    queryFn: async () => {
      const todos: Producto[] = [];
      for (let desde = 0; ; desde += 200) {
        const { data } = await api.get<{ datos: Producto[]; total: number }>('/productos', { params: { limite: 200, desde, sucursalId } });
        todos.push(...data.datos);
        if (todos.length >= data.total || data.datos.length === 0) break;
      }
      return todos;
    },
    staleTime: 5 * 60_000,
  });

  const indice = useMemo(() => {
    const porCodigo = new Map<string, Producto>();
    const porId = new Map<string, Producto>();
    const textos: { producto: Producto; texto: string }[] = [];
    for (const p of consulta.data ?? []) {
      porId.set(p.id, p);
      porCodigo.set(p.sku.toLowerCase(), p);
      p.codigosBarra.forEach((c) => porCodigo.set(c.toLowerCase(), p));
      textos.push({ producto: p, texto: quitarTildes(`${p.nombre} ${p.sku}`) });
    }
    return { porCodigo, porId, textos };
  }, [consulta.data]);

  /** Productos cuyo nombre o SKU contiene todas las palabras buscadas. */
  const buscar = (termino: string, limite = 8): Producto[] => {
    const palabras = quitarTildes(termino).split(/\s+/).filter(Boolean);
    if (!palabras.length) return [];
    const resultado: Producto[] = [];
    for (const { producto, texto } of indice.textos) {
      if (palabras.every((p) => texto.includes(p))) {
        resultado.push(producto);
        if (resultado.length >= limite) break;
      }
    }
    return resultado;
  };

  return { productos: consulta.data ?? [], cargando: consulta.isLoading, error: consulta.error, ...indice, buscar };
}
