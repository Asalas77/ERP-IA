import { FormEvent, useState } from 'react';
import { formatearPesos } from '@erpia/dominio';
import type { GrupoModificadores, Producto } from '../../tipos';
import Modal from '../../componentes/Modal';
import type { OpcionElegida } from './tipos';

/**
 * Restaurante: elige las opciones de cada grupo de modificadores del producto ("a punto", "con palta") y una nota
 * para la cocina. Respeta los grupos obligatorios y el máximo de cada uno, igual que la API.
 */
export default function ElegirModificadores({
  producto,
  precio: precioProducto,
  grupos,
  cantidad,
  alAceptar,
  alCerrar,
}: {
  producto: Pick<Producto, 'nombre' | 'gruposModificadores'>;
  /** El de la lista de precios que corresponde, sin extras. */
  precio: number;
  grupos: GrupoModificadores[];
  cantidad: number;
  alAceptar(r: { opciones: OpcionElegida[]; nota: string; cantidad: number }): void;
  alCerrar(): void;
}) {
  const delProducto = producto.gruposModificadores.map((id) => grupos.find((g) => g.id === id)).filter((g): g is GrupoModificadores => !!g && g.activo);
  const [elegidas, setElegidas] = useState<string[]>([]);
  const [nota, setNota] = useState('');
  const [unidades, setUnidades] = useState(Math.max(1, Math.round(cantidad)));
  const [error, setError] = useState('');

  const alternar = (g: GrupoModificadores, id: string) => {
    setError('');
    setElegidas((actuales) => {
      if (actuales.includes(id)) return actuales.filter((x) => x !== id);
      const delGrupo = actuales.filter((x) => g.opciones.some((o) => o.id === x));
      // En un grupo de una sola opción, elegir otra reemplaza la anterior.
      if (g.maximo === 1) return [...actuales.filter((x) => !delGrupo.includes(x)), id];
      if (delGrupo.length >= g.maximo) return actuales;
      return [...actuales, id];
    });
  };

  const opciones = delProducto.flatMap((g) => g.opciones.filter((o) => elegidas.includes(o.id)));
  const precio = precioProducto + opciones.reduce((t, o) => t + o.precioExtra, 0);

  const aceptar = (e: FormEvent) => {
    e.preventDefault();
    const faltante = delProducto.find((g) => g.obligatorio && !g.opciones.some((o) => elegidas.includes(o.id)));
    if (faltante) return setError(`Elige ${faltante.nombre.toLowerCase()}`);
    alAceptar({ opciones: opciones.map((o) => ({ id: o.id, nombre: o.nombre, precioExtra: o.precioExtra })), nota: nota.trim(), cantidad: unidades });
  };

  return (
    <Modal titulo={producto.nombre} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={aceptar}>
        {delProducto.map((g) => (
          <fieldset key={g.id} className="grupo-modificadores">
            <legend>
              {g.nombre}{' '}
              <span className="tenue chico">{g.obligatorio ? 'obligatorio' : 'opcional'}{g.maximo > 1 ? ` · hasta ${g.maximo}` : ''}</span>
            </legend>
            <div className="opciones-modificadores">
              {g.opciones.filter((o) => o.activo).map((o) => (
                <button
                  key={o.id}
                  type="button"
                  role={g.maximo === 1 ? 'radio' : 'checkbox'}
                  aria-checked={elegidas.includes(o.id)}
                  className={elegidas.includes(o.id) ? 'activo' : ''}
                  onClick={() => alternar(g, o.id)}
                >
                  <span>{o.nombre}</span>
                  {o.precioExtra > 0 && <span className="chico">+{formatearPesos(o.precioExtra)}</span>}
                </button>
              ))}
            </div>
          </fieldset>
        ))}
        <div className="campo">
          <label htmlFor="nota-cocina">Nota para la cocina</label>
          <input id="nota-cocina" maxLength={140} value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Por ejemplo: sin pepinillos" />
        </div>
        <div className="fila-entrada">
          <div className="campo">
            <span className="etiqueta">Cantidad</span>
            <div className="contador">
              <button type="button" className="boton secundario" onClick={() => setUnidades((n) => Math.max(1, n - 1))} aria-label="Una menos">−</button>
              <strong>{unidades}</strong>
              <button type="button" className="boton secundario" onClick={() => setUnidades((n) => Math.min(99, n + 1))} aria-label="Una más">+</button>
            </div>
          </div>
          <div className="cobro-total">
            <strong>{formatearPesos(precio * unidades)}</strong>
          </div>
        </div>
        {error && <div className="aviso aviso-error" role="alert">{error}</div>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario grande">Agregar</button>
        </div>
      </form>
    </Modal>
  );
}
