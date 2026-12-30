import { contextoDe } from '../comun/contexto-tx';
import type { Q } from '../comun/db.service';
import type { NombreEvento } from './eventos';
import type { SistemaLlave } from './permisos';

/**
 * Avisar a otros sistemas de lo que pasa. Quien registra un hecho lo anota aquí, dentro de su transacción; al terminar la
 * operación se arma cada aviso con los datos ya definitivos y se deja en el outbox, en la misma transacción. Si nadie espera el
 * evento no se hace nada, ni siquiera una consulta. Este archivo no importa a los demás de la carpeta: lo usan módulos que
 * ellos también usan.
 */

export interface EventoAnotado {
  evento: NombreEvento;
  recursoId: string;
  /** A este sistema no se le avisa: es el que originó el cambio (evita los bucles). */
  excepto?: SistemaLlave;
}
export interface StockAnotado {
  sucursalId: string;
  /** Tipo del primer movimiento de la operación. */
  motivo: string;
  productos: Set<string>;
}
export interface Anotados {
  eventos: Map<string, EventoAnotado>;
  stock: Map<string, StockAnotado>;
}

const anotados = new WeakMap<Q, Anotados>();
let escribir: ((q: Q, tenantId: string, a: Anotados) => Promise<void>) | null = null;

/** Lo registra outbox.service.ts al cargarse. */
export function alEscribirEventos(fn: typeof escribir): void {
  escribir = fn;
}

function pendientes(q: Q, evento: NombreEvento): Anotados | null {
  const c = contextoDe(q);
  if (!c?.eventos.has(evento)) return null;
  let a = anotados.get(q);
  if (!a) {
    a = { eventos: new Map(), stock: new Map() };
    anotados.set(q, a);
    c.alTerminar.set('eventos', async () => {
      const estos = anotados.get(q)!;
      anotados.delete(q);
      await escribir!(q, c.tenantId, estos);
    });
  }
  return a;
}

/** Anota un evento sobre un registro. Dos veces el mismo en una operación es un solo aviso. */
export function anotarEvento(q: Q, evento: NombreEvento, recursoId: string, o: { excepto?: SistemaLlave } = {}): void {
  pendientes(q, evento)?.eventos.set(`${evento}|${recursoId}`, { evento, recursoId, ...o });
}

/** Anota que cambió la existencia de un producto en una sucursal: por cada operación y sucursal sale un solo aviso. */
export function anotarStock(q: Q, sucursalId: string, productoIds: Iterable<string>, motivo: string): void {
  const a = pendientes(q, 'stock.cambiado');
  if (!a) return;
  const s = a.stock.get(sucursalId) ?? { sucursalId, motivo, productos: new Set<string>() };
  for (const id of productoIds) s.productos.add(id);
  a.stock.set(sucursalId, s);
}

/** Marca lo pendiente de la transacción. Quien deshace hasta un savepoint llama a lo que devuelve para descartar también lo anotado después. */
export function marcarPendientes(q: Q): () => void {
  const c = contextoDe(q);
  const a = anotados.get(q);
  const copia = a && { eventos: new Map(a.eventos), stock: new Map([...a.stock].map(([k, v]) => [k, { ...v, productos: new Set(v.productos) }])) };
  const alTerminar = new Map(c?.alTerminar);
  const alConfirmar = new Map(c?.alConfirmar);
  return () => {
    if (copia) anotados.set(q, copia);
    else anotados.delete(q);
    if (!c) return;
    c.alTerminar = alTerminar;
    c.alConfirmar = alConfirmar;
  };
}
