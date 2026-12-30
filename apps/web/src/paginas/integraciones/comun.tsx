import { useEffect, useRef, useState } from 'react';
import type { EstadoEnvio } from './tipos';

export const ESTADOS_ENVIO: Record<EstadoEnvio, { texto: string; clase: string }> = {
  pendiente: { texto: 'Por enviar', clase: 'neutra' },
  entregado: { texto: 'Entregado', clase: 'exito' },
  fallido: { texto: 'Sin entregar hace más de 24 h', clase: 'peligro' },
  muerto: { texto: 'Sin entregar: reintentos agotados', clase: 'peligro' },
  descartado: { texto: 'Descartado', clase: 'neutra' },
};

/** Copia un texto y lo confirma en el mismo botón. Si el navegador no deja, lo dice. */
export function BotonCopiar({ valor, texto = 'Copiar', clase = 'secundario' }: { valor: string; texto?: string; clase?: string }) {
  const [estado, setEstado] = useState<'' | 'copiado' | 'falla'>('');
  useEffect(() => {
    if (estado !== 'copiado') return;
    const espera = setTimeout(() => setEstado(''), 3000);
    return () => clearTimeout(espera);
  }, [estado]);
  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(valor);
      setEstado('copiado');
    } catch {
      setEstado('falla');
    }
  };
  return (
    <>
      <button type="button" className={`boton ${clase} chico`} onClick={() => void copiar()}>{estado === 'copiado' ? 'Copiado' : texto}</button>
      <span role="status" className={estado === 'falla' ? 'chico' : 'visualmente-oculto'}>{estado === 'copiado' ? 'Copiado' : estado === 'falla' ? 'No se pudo copiar: selecciónalo y cópialo a mano.' : ''}</span>
    </>
  );
}

/** Un secreto o una llave recién creados: se muestran una sola vez, así que reciben el foco. */
export function SecretoUnaVez({ titulo, valor, alCerrar }: { titulo: string; valor: string; alCerrar(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), [valor]);
  return (
    <div ref={ref} tabIndex={-1} role="group" aria-label={titulo} className="aviso aviso-exito">
      <strong>{titulo}</strong>
      <div className="secreto-unico">
        <code>{valor}</code>
        <BotonCopiar valor={valor} />
      </div>
      <div>Guárdalo ahora: no se vuelve a mostrar.</div>
      <button type="button" className="boton fantasma chico" onClick={alCerrar}>Ya lo guardé</button>
    </div>
  );
}
