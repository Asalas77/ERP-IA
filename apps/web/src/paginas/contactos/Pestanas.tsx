import { type ReactNode, useState } from 'react';
import { ListaContactos, ListaDirecciones } from './Listas';

/**
 * Pestañas de la ficha de un cliente o proveedor. Los datos quedan montados al cambiar de pestaña, para no perder lo
 * escrito.
 */
export default function PestanasFicha({ de, id, soloLectura, children }: { de: 'clientes' | 'proveedores'; id: string; soloLectura: boolean; children: ReactNode }) {
  const [activa, setActiva] = useState('datos');
  const pestanas = [['datos', 'Datos'], ['contactos', 'Contactos'], ...(de === 'clientes' ? [['direcciones', 'Direcciones']] : [])];
  return (
    <>
      <div className="segmentos pestanas" role="tablist" aria-label="Partes de la ficha">
        {pestanas.map(([clave, texto]) => (
          <button key={clave} type="button" role="tab" aria-selected={activa === clave} className={activa === clave ? 'activo' : ''} onClick={() => setActiva(clave)}>{texto}</button>
        ))}
      </div>
      <div role="tabpanel" hidden={activa !== 'datos'}>{children}</div>
      {activa === 'contactos' && <div role="tabpanel"><ListaContactos de={de} id={id} soloLectura={soloLectura} /></div>}
      {activa === 'direcciones' && <div role="tabpanel"><ListaDirecciones clienteId={id} soloLectura={soloLectura} /></div>}
    </>
  );
}
