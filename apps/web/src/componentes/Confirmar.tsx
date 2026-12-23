import { createContext, type FormEvent, type ReactNode, useContext, useMemo, useState } from 'react';
import Modal from '../paginas/pos/Modal';

export interface Confirmacion {
  /** La pregunta: «¿Anular el cobro N° 12?». */
  titulo: string;
  /** Qué pasa si sigue. */
  detalle?: ReactNode;
  /** Texto del botón: la acción («Anular cobro»), nunca «Aceptar». */
  accion: string;
  /** Anula, elimina o no se puede deshacer. */
  peligro?: boolean;
}

export interface Pregunta extends Confirmacion {
  /** Qué se escribe: «Motivo», «Nombre». */
  etiqueta: string;
  ejemplo?: string;
  valor?: string;
}

interface Dialogos {
  confirmar(c: Confirmacion): Promise<boolean>;
  /** Pide un texto. Entrega null si la persona cancela. */
  preguntar(p: Pregunta): Promise<string | null>;
}

const Contexto = createContext<Dialogos>(null!);

/** Diálogos propios en lugar de los del navegador: dicen qué va a pasar y el botón nombra la acción. */
export function ProveedorConfirmar({ children }: { children: ReactNode }) {
  const [actual, setActual] = useState<{ datos: Confirmacion & Partial<Pregunta>; resolver(texto: string | null): void } | null>(null);
  const dialogos = useMemo<Dialogos>(() => {
    const abrir = (datos: Confirmacion & Partial<Pregunta>) => new Promise<string | null>((resolver) => setActual({ datos, resolver }));
    return { confirmar: async (c) => (await abrir(c)) !== null, preguntar: abrir };
  }, []);
  const responder = (texto: string | null) => {
    actual?.resolver(texto);
    setActual(null);
  };
  const enviar = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // El evento de un portal o de un diálogo dentro de otro formulario no debe enviar el de afuera.
    e.stopPropagation();
    responder(String(new FormData(e.currentTarget).get('texto') ?? '').trim());
  };

  return (
    <Contexto.Provider value={dialogos}>
      {children}
      {actual && (
        <Modal titulo={actual.datos.titulo} alCerrar={() => responder(null)}>
          {actual.datos.detalle && <p className="tenue">{actual.datos.detalle}</p>}
          <form className="formulario" onSubmit={enviar}>
            {actual.datos.etiqueta && (
              <label className="campo">
                <span>{actual.datos.etiqueta}</span>
                <input name="texto" required pattern=".*\S.*" title="Escribe un texto" defaultValue={actual.datos.valor} placeholder={actual.datos.ejemplo} maxLength={200} />
              </label>
            )}
            {/* «Cancelar» va primero: el foco parte ahí, y un Enter apurado no anula nada. */}
            <div className="acciones">
              <button type="button" className="boton secundario" onClick={() => responder(null)}>Cancelar</button>
              <button type="submit" className={`boton ${actual.datos.peligro ? 'peligro-solido' : 'primario'}`}>{actual.datos.accion}</button>
            </div>
          </form>
        </Modal>
      )}
    </Contexto.Provider>
  );
}

export const useConfirmar = () => useContext(Contexto);
