import { ReactNode, useEffect, useRef } from 'react';

/** Diálogo modal accesible: Escape cierra, el foco entra al abrir y vuelve al cerrar. */
export default function Modal({ titulo, alCerrar, children, ancho }: { titulo: string; alCerrar(): void; children: ReactNode; ancho?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const anterior = document.activeElement as HTMLElement | null;
    const primero = ref.current?.querySelector<HTMLElement>('input, button.primario, button, select');
    primero?.focus();
    const tecla = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        alCerrar();
      }
    };
    window.addEventListener('keydown', tecla, true);
    return () => {
      window.removeEventListener('keydown', tecla, true);
      anterior?.focus();
    };
  }, [alCerrar]);
  return (
    <div className="modal-fondo" onMouseDown={(e) => e.target === e.currentTarget && alCerrar()}>
      <div className={`modal${ancho ? ' ancho' : ''}`} role="dialog" aria-modal="true" aria-label={titulo} ref={ref}>
        <h2>{titulo}</h2>
        {children}
      </div>
    </div>
  );
}
