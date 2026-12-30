import { AsyncLocalStorage } from 'node:async_hooks';
import type { Q } from './db.service';

/** Lo que una transacción lleva consigo, además de sus consultas. */
export interface ContextoTx {
  tenantId: string;
  /** Eventos con alguien a quien avisar. Se leen en la misma consulta que fija la empresa: si nadie espera un evento, no cuesta nada. */
  eventos: ReadonlySet<string>;
  /** La llave de integración que escribe, si es una: la auditoría la anota junto a la persona responsable. */
  llave?: { nombre: string; sistema: string };
  /** Al terminar cada operación, una vez por clave. */
  alTerminar: Map<string, (q: Q) => Promise<void>>;
  /**
   * Justo antes de confirmar, en orden de clave. Aquí va lo que toma filas que todos comparten (la cola de trabajos): al ser lo
   * último, y siempre en el mismo orden, dos transacciones nunca se esperan una a la otra por ellas.
   */
  alConfirmar: Map<string, (q: Q) => Promise<void>>;
}

const contextos = new WeakMap<Q, ContextoTx>();

export const contextoDe = (q: Q): ContextoTx | undefined => contextos.get(q);

export function abrirContexto(q: Q, tenantId: string, eventos: readonly string[] | null | undefined): void {
  contextos.set(q, { tenantId, eventos: new Set(eventos ?? []), alTerminar: new Map(), alConfirmar: new Map() });
}

async function vaciar(q: Q, pendientes: Map<string, (q: Q) => Promise<void>>, enOrden = false): Promise<void> {
  // Lo que se corre puede dejar algo más por correr.
  while (pendientes.size) {
    const tanda = [...pendientes];
    pendientes.clear();
    if (enOrden) tanda.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    for (const [, fn] of tanda) await fn(q);
  }
}

/** Cierra una operación dentro de una transacción que lleva varias: escribe lo que dejó pendiente. */
export async function terminarOperacion(q: Q): Promise<void> {
  const c = contextos.get(q);
  if (c) await vaciar(q, c.alTerminar);
}

/** Lo último antes de confirmar la transacción. */
export async function antesDeConfirmar(q: Q): Promise<void> {
  await terminarOperacion(q);
  const c = contextos.get(q);
  if (c) await vaciar(q, c.alConfirmar, true);
}

/** Una transacción compartida: lo que se haga con la misma empresa mientras está abierta va dentro de ella. */
interface Compartida {
  tenantId: string;
  q: Q;
  abierta: boolean;
}

const compartidas = new AsyncLocalStorage<Compartida>();

export function transaccionCompartida(tenantId: string): Q | null {
  const c = compartidas.getStore();
  if (!c?.abierta) return null;
  // Mezclar empresas en una transacción sería un error de programación: la RLS mostraría los datos de otra.
  if (c.tenantId !== tenantId) throw new Error('Hay una transacción abierta de otra empresa');
  return c.q;
}

export async function compartir<T>(tenantId: string, q: Q, fn: () => Promise<T>): Promise<T> {
  const c: Compartida = { tenantId, q, abierta: true };
  try {
    return await compartidas.run(c, fn);
  } finally {
    // Algo que quedó corriendo por su cuenta ya no puede usar esta transacción: abre la suya.
    c.abierta = false;
  }
}
