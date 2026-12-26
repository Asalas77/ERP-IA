import { FormEvent, useState } from 'react';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import type { Producto } from '../../tipos';
import Modal from '../../componentes/Modal';

/** El cliente trae envases y se lleva su garantía en efectivo. No hace falta buscar la venta. */
export default function DevolverEnvases({ cajaId, envases, alCerrar, alTerminar }: { cajaId: string; envases: Producto[]; alCerrar(): void; alTerminar(): void }) {
  // Si el envío no contesta y se reintenta, la API no devuelve dos veces.
  const [id] = useState(() => crypto.randomUUID());
  const [cantidades, setCantidades] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [entregado, setEntregado] = useState<number | null>(null);
  const lineas = envases.map((e) => ({ productoId: e.id, precio: e.precio, cantidad: Number(cantidades[e.id] || 0) })).filter((l) => l.cantidad > 0);
  const total = lineas.reduce((t, l) => t + l.cantidad * l.precio, 0);

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<{ efectivoDevuelto: number }>('/envases/devoluciones', { id, cajaId, lineas: lineas.map(({ productoId, cantidad }) => ({ productoId, cantidad })) });
      setEntregado(data.efectivoDevuelto);
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setEnviando(false);
    }
  };

  if (entregado !== null) {
    return (
      <Modal titulo="Envases recibidos" alCerrar={alTerminar}>
        <div className="formulario">
          <div className="cobro-vuelto"><span>Entrega en efectivo</span><strong>{formatearPesos(entregado)}</strong></div>
          <div className="acciones"><button className="boton primario" autoFocus onClick={alTerminar}>Listo</button></div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal titulo="Recibir envases" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">Cuenta los envases que trae el cliente. Vuelven al stock y se le entrega su garantía.</p>
        {envases.length === 0 && <p className="tenue">No hay envases en el catálogo: márcalos en su ficha de producto.</p>}
        {envases.map((e, i) => (
          <div key={e.id} className="elegido-linea">
            <label htmlFor={`envase-${e.id}`}>{e.nombre} <span className="tenue chico">{formatearPesos(e.precio)} c/u</span></label>
            <input
              id={`envase-${e.id}`} className="entrada-corta" inputMode="numeric" autoFocus={i === 0} placeholder="0" maxLength={4} value={cantidades[e.id] ?? ''}
              onChange={(x) => setCantidades({ ...cantidades, [e.id]: x.target.value.replace(/\D/g, '') })}
            />
          </div>
        ))}
        <div className="pos-total"><span>Por devolver</span><strong>{formatearPesos(total)}</strong></div>
        {error && <div className="aviso aviso-error" role="alert">{error}</div>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando || !lineas.length}>{enviando ? 'Registrando…' : 'Devolver garantía'}</button>
        </div>
      </form>
    </Modal>
  );
}
