import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';

const ENFOCABLES = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Diálogo modal accesible: Escape cierra, el foco entra al abrir, Tab y Shift+Tab ciclan dentro del diálogo y el foco
 * vuelve al elemento anterior al cerrar.
 */
export default function Modal({ titulo, alCerrar, children, ancho, descripcion }: {
  titulo: string;
  alCerrar(): void;
  children: ReactNode;
  ancho?: boolean;
  /** Id del texto que un lector de pantalla lee después del título. */
  descripcion?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Se anota al crear el diálogo: después, un campo con autoFocus ya se quedó con el foco.
  const [anterior] = useState(() => document.activeElement as HTMLElement | null);
  const inicial = useRef<HTMLElement | null>(null);
  // Los padres suelen pasar una función nueva en cada render: se guarda en una ref para que el efecto de montaje
  // no se re-ejecute (re-enfocaría el primer campo y devolvería el foco afuera a cada tecla).
  const alCerrarRef = useRef(alCerrar);
  useLayoutEffect(() => {
    alCerrarRef.current = alCerrar;
  });

  // Se respeta el campo con autoFocus: en el cobro, Enter debe confirmar la venta. Se anota antes de los demás efectos,
  // porque un diálogo que se cierra en este mismo cambio devuelve el foco afuera.
  useLayoutEffect(() => {
    if (ref.current?.contains(document.activeElement)) inicial.current = document.activeElement as HTMLElement;
  }, []);

  useEffect(() => {
    (inicial.current ?? ref.current?.querySelector<HTMLElement>('input, button.primario, button, select'))?.focus();
    /** Con varios diálogos abiertos, solo el de más arriba responde al teclado. */
    const esSuperior = () => {
      const abiertos = document.querySelectorAll('[role="dialog"][aria-modal="true"]');
      return !!ref.current && abiertos[abiertos.length - 1] === ref.current;
    };
    const tecla = (e: KeyboardEvent) => {
      if (!esSuperior()) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        alCerrarRef.current();
        return;
      }
      if (e.key === 'Tab') atraparTab(e);
    };
    /** Mantiene el foco dentro del diálogo. */
    const atraparTab = (e: KeyboardEvent) => {
      const dialogo = ref.current;
      if (!dialogo) return;
      const enfocables = Array.from(dialogo.querySelectorAll<HTMLElement>(ENFOCABLES)).filter((el) => el.getClientRects().length > 0);
      if (!enfocables.length) {
        e.preventDefault();
        return;
      }
      const inicio = enfocables[0];
      const fin = enfocables[enfocables.length - 1];
      const activo = document.activeElement;
      if (!dialogo.contains(activo)) {
        e.preventDefault();
        (e.shiftKey ? fin : inicio).focus();
      } else if (e.shiftKey && activo === inicio) {
        e.preventDefault();
        fin.focus();
      } else if (!e.shiftKey && activo === fin) {
        e.preventDefault();
        inicio.focus();
      }
    };
    window.addEventListener('keydown', tecla, true);
    return () => {
      window.removeEventListener('keydown', tecla, true);
      anterior?.focus();
    };
  }, [anterior]);

  return (
    <div className="modal-fondo" onMouseDown={(e) => e.target === e.currentTarget && alCerrar()}>
      <div className={`modal${ancho ? ' ancho' : ''}`} role="dialog" aria-modal="true" aria-label={titulo} aria-describedby={descripcion} ref={ref}>
        <h2>{titulo}</h2>
        {children}
      </div>
    </div>
  );
}
