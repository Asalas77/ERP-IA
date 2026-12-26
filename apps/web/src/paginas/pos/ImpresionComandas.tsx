import { createPortal } from 'react-dom';
import { fechaHora, textoPedido } from '../../formato';

export interface ComandaImprimible {
  estacion: 'cocina' | 'bar';
  pedido: number;
  pedidoSerie?: string | null;
  mesa?: string | null;
  creadaEn: string;
  lineas: { descripcion: string; cantidad: number; modificadores: string[]; nota: string | null }[];
}

const NOMBRE_ESTACION = { cocina: 'COCINA', bar: 'BAR' } as const;

/** Comandas de 80 mm, una por estación y cada una en su página, con letra grande para leer de lejos. */
export default function ImpresionComandas({ comandas }: { comandas: ComandaImprimible[] }) {
  return createPortal(
    <div className="comprobante-impresion" aria-hidden="true">
      {comandas.map((c, i) => (
        <div key={i} className="comprobante comanda">
          <strong className="centro">{NOMBRE_ESTACION[c.estacion]}</strong>
          <div className="centro pedido">Pedido {textoPedido(c.pedido, c.pedidoSerie)}</div>
          {c.mesa && <div className="centro pedido">Mesa {c.mesa}</div>}
          <div className="centro">{fechaHora(c.creadaEn)}</div>
          <hr />
          {c.lineas.map((l, j) => (
            <div key={j} className="comanda-linea">
              <strong>{l.cantidad.toLocaleString('es-CL')} × {l.descripcion}</strong>
              {l.modificadores.map((m) => <div key={m}>  · {m}</div>)}
              {l.nota && <div>  » {l.nota}</div>}
            </div>
          ))}
        </div>
      ))}
    </div>,
    document.body,
  );
}
