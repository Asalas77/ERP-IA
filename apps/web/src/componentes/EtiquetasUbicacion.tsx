import { useState } from 'react';
import { createPortal } from 'react-dom';
import { api, mensajeError } from '../api';
import type { EtiquetaUbicacion } from '../paginas/inventario/ubicaciones-tipos';
import Qr from './Qr';

/** Imprime etiquetas con el código y su QR. Se piden en tandas para no armar direcciones demasiado largas. */
export function useImprimirEtiquetas() {
  const [etiquetas, setEtiquetas] = useState<EtiquetaUbicacion[] | null>(null);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const imprimir = async (ids: string[]) => {
    setError('');
    setOcupado(true);
    try {
      const todas: EtiquetaUbicacion[] = [];
      for (let i = 0; i < ids.length; i += 100) {
        const { data } = await api.get<EtiquetaUbicacion[] | { datos: EtiquetaUbicacion[] }>('/ubicaciones/etiquetas', { params: { ids: ids.slice(i, i + 100).join(',') } });
        todas.push(...(Array.isArray(data) ? data : data.datos));
      }
      setEtiquetas(todas);
      setTimeout(() => { window.print(); setEtiquetas(null); }, 80);
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };
  const hoja = etiquetas
    ? createPortal(
        <div className="etiquetas-ubicacion imprimible" aria-hidden="true">
          {etiquetas.map((e) => (
            <div key={e.id}>
              <Qr texto={e.qr ?? e.codigo} />
              <strong>{e.codigo}</strong>
              <span>{[e.zona, e.descripcion].filter(Boolean).join(' · ')}</span>
            </div>
          ))}
        </div>,
        document.body,
      )
    : null;
  return { imprimir, hoja, error, ocupado };
}
