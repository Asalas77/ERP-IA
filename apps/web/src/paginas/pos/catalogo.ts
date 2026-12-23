import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { ContextoPrecios } from '@erpia/dominio';
import { api } from '../../api';
import type { Producto } from '../../tipos';
import { conCopia } from '../../sin-conexion/red';
import { desfaseReloj, momentoCorregido } from './precios';

const CINCO_MINUTOS = 5 * 60_000;

const quitarTildes = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/**
 * Catálogo completo de productos activos en memoria, para que buscar y escanear no esperen al servidor.
 * Se recarga cada 5 minutos o al volver a abrir el POS. El stock es el de la sucursal de la caja.
 */
export function useCatalogoPos(sucursalId: string) {
  const consulta = useQuery({
    queryKey: ['pos-catalogo', sucursalId],
    queryFn: () =>
      conCopia(`catalogo:${sucursalId}`, async (timeout) => {
        const todos: Producto[] = [];
        for (let desde = 0; ; desde += 200) {
          const { data } = await api.get<{ datos: Producto[]; total: number }>('/productos', { params: { limite: 200, desde, sucursalId }, timeout });
          // El punto de venta no usa el costo: así tampoco queda en la copia del equipo.
          todos.push(...data.datos.map(({ costoPromedio: _costo, ...p }) => p));
          if (todos.length >= data.total || data.datos.length === 0) break;
        }
        return todos;
      }, 20_000),
    networkMode: 'always',
    staleTime: CINCO_MINUTOS,
    refetchInterval: CINCO_MINUTOS,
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

  // Si falla una recarga se sigue vendiendo con lo que ya estaba en memoria: el servidor revisa el total al cobrar.
  return { productos: consulta.data ?? [], cargando: consulta.isLoading, error: consulta.data ? null : consulta.error, ...indice, buscar };
}

/**
 * Lista de precios, precios por cantidad y promociones que corren en la sucursal para el cliente elegido, con la hora del
 * servidor. La hora se revisa cada 30 segundos: una promoción puede empezar o terminar con la venta a medio armar.
 */
export function usePreciosPos(sucursalId: string, clienteId: string | null) {
  const consulta = useQuery({
    queryKey: ['precios', 'vigentes', sucursalId, clienteId],
    queryFn: () =>
      conCopia(`precios:${sucursalId}:${clienteId ?? ''}`, async (timeout) => {
        const { data } = await api.get<{ contexto: ContextoPrecios; ahora: string }>('/precios/vigentes', { params: { sucursalId, ...(clienteId ? { clienteId } : {}) }, timeout });
        return { contexto: data.contexto, desfase: desfaseReloj(data.ahora, Date.now()) };
      }),
    networkMode: 'always',
    staleTime: CINCO_MINUTOS,
    refetchInterval: CINCO_MINUTOS,
    placeholderData: keepPreviousData,
  });
  const [reloj, setReloj] = useState(Date.now);
  useEffect(() => {
    const cada = setInterval(() => setReloj(Date.now()), 30_000);
    return () => clearInterval(cada);
  }, []);

  const { data, dataUpdatedAt } = consulta;
  // Al llegar precios nuevos se usa la hora en que llegaron, sin esperar los 30 segundos.
  const { fecha, hora } = momentoCorregido(data?.desfase ?? 0, Math.max(reloj, dataUpdatedAt));
  const contexto = useMemo(() => data && { ...data.contexto, momento: { fecha, hora } }, [data, fecha, hora]);
  return {
    contexto,
    /** La hora del servidor, aunque ahora no conteste. */
    ahora: () => new Date(Date.now() + (data?.desfase ?? 0)),
    /** Los precios son los de este cliente. Mientras cargan se ven los del anterior, y con esos no se cobra. */
    listos: !!data && !consulta.isPlaceholderData,
    error: data ? null : consulta.error,
    reintentar: consulta.refetch,
  };
}
