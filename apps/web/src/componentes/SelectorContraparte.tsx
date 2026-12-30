import { BuscadorCliente } from '../paginas/pedidos/comun';
import { SelectorProveedor } from '../paginas/compras/SelectorProveedor';
import type { Proveedor } from '../paginas/compras/tipos';

export interface Contraparte {
  id: string;
  razonSocial: string;
}

/** Elige el cliente o el proveedor de un contrato o una recurrencia. */
export default function SelectorContraparte({ de, valor, alCambiar, fijo }: { de: 'cliente' | 'proveedor'; valor: Contraparte | null; alCambiar(c: Contraparte | null): void; fijo?: boolean }) {
  if (valor) {
    return (
      <div className="campo">
        <span className="etiqueta">{de === 'cliente' ? 'Cliente' : 'Proveedor'}</span>
        <div className="elegido-linea">
          <strong>{valor.razonSocial}</strong>
          {!fijo && <button type="button" className="boton fantasma chico" onClick={() => alCambiar(null)}>Cambiar</button>}
        </div>
      </div>
    );
  }
  return de === 'cliente' ? <BuscadorCliente alElegir={alCambiar} /> : <SelectorProveedor valor={null} alCambiar={(p: Proveedor | null) => alCambiar(p)} />;
}
