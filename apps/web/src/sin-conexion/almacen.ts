/**
 * Lo que este equipo guarda para vender sin internet (IndexedDB): copias de lo que se lee del servidor y las ventas que
 * todavía no suben. Ver docs/diseno-caja-sin-conexion.md.
 */
const ACTIVO = 'erpia.sinConexion';
type Tabla = 'copias' | 'ventas';

/** Este equipo tiene una caja que puede vender sin conexión: guarda copias y abre sin internet. */
export const equipoPreparado = () => localStorage.getItem(ACTIVO) === '1';

let base: Promise<IDBDatabase> | null = null;
function abrir(): Promise<IDBDatabase> {
  base ??= new Promise<IDBDatabase>((ok, mal) => {
    const pedido = indexedDB.open('erpia', 1);
    pedido.onupgradeneeded = () => {
      pedido.result.createObjectStore('copias');
      pedido.result.createObjectStore('ventas', { keyPath: 'id' });
    };
    pedido.onsuccess = () => {
      // Si otra pestaña actualiza o borra la base, esta conexión no debe trabarla.
      pedido.result.onversionchange = () => pedido.result.close();
      pedido.result.onclose = () => (base = null);
      ok(pedido.result);
    };
    pedido.onerror = () => mal(pedido.error);
  }).catch((e) => {
    base = null;
    throw e;
  });
  return base;
}

/** Corre una operación y espera a que quede escrita en el disco, no solo aceptada. */
async function operar<T>(tabla: Tabla, modo: IDBTransactionMode, hacer: (t: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await abrir();
  return new Promise<T>((ok, mal) => {
    const tx = db.transaction(tabla, modo, { durability: 'strict' });
    const pedido = hacer(tx.objectStore(tabla));
    tx.oncomplete = () => ok(pedido.result);
    tx.onabort = tx.onerror = () => mal(tx.error ?? pedido.error);
  });
}

export const guardarCopia = (clave: string, valor: unknown) => operar('copias', 'readwrite', (t) => t.put(valor, clave)).then(() => undefined);
export const leerCopia = <T>(clave: string) => operar<T | undefined>('copias', 'readonly', (t) => t.get(clave)).catch(() => undefined);

export const guardarVenta = (venta: object) => operar('ventas', 'readwrite', (t) => t.put(venta)).then(() => undefined);
/** Cambia una venta guardada, si sigue ahí: leer y escribir van juntos, para que otra pestaña no la reviva después de subirla. */
export async function cambiarVenta<T>(id: string, cambio: (venta: T) => T) {
  const db = await abrir();
  await new Promise<void>((ok, mal) => {
    const tx = db.transaction('ventas', 'readwrite', { durability: 'strict' });
    const tabla = tx.objectStore('ventas');
    const pedido = tabla.get(id);
    pedido.onsuccess = () => pedido.result && tabla.put(cambio(pedido.result));
    tx.oncomplete = () => ok();
    tx.onabort = tx.onerror = () => mal(tx.error);
  });
}
export const borrarVenta = (id: string) => operar('ventas', 'readwrite', (t) => t.delete(id));
export const leerVentas = <T>() => operar<T[]>('ventas', 'readonly', (t) => t.getAll());

/** Deja el equipo listo para abrir y vender sin internet. */
export async function prepararEquipo() {
  localStorage.setItem(ACTIVO, '1');
  // Sin esto el navegador puede borrar los datos si le falta espacio en el disco.
  await navigator.storage?.persist?.().catch(() => false);
  if (import.meta.env.PROD) await navigator.serviceWorker?.register('/sw.js').catch(() => undefined);
}

/** Borra las copias y deja de abrir sin internet. Las ventas por subir se quedan. */
export async function olvidarCopias() {
  if (!equipoPreparado()) return;
  localStorage.removeItem(ACTIVO);
  await operar('copias', 'readwrite', (t) => t.clear()).catch(() => undefined);
  const registro = await navigator.serviceWorker?.getRegistration().catch(() => undefined);
  await registro?.unregister();
}
