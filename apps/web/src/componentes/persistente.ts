import { useState } from 'react';

/** Lo último que se abrió desde el buscador, por persona y empresa. Trae nombres de clientes: se borra al cerrar sesión. */
export const RECIENTES = 'erpia.recientes.';
export function olvidarRecientes() {
  try {
    for (const clave of Object.keys(localStorage)) if (clave.startsWith(RECIENTES)) localStorage.removeItem(clave);
  } catch {
    // Sin almacenamiento no hay nada que borrar.
  }
}

function leerLista<T>(clave: string, inicial: T[]): T[] {
  try {
    const guardado: unknown = JSON.parse(localStorage.getItem(clave) ?? 'null');
    return Array.isArray(guardado) ? guardado : inicial;
  } catch {
    return inicial;
  }
}

/** Lista que este navegador recuerda. Sin almacenamiento disponible, dura lo que dure la página. */
export function useListaPersistente<T>(clave: string, inicial: T[]): [T[], (nueva: T[]) => void] {
  const [lista, setLista] = useState(() => leerLista(clave, inicial));
  const guardar = (nueva: T[]) => {
    setLista(nueva);
    try {
      localStorage.setItem(clave, JSON.stringify(nueva));
    } catch {
      // Modo privado o sin espacio: no se recuerda.
    }
  };
  return [lista, guardar];
}
