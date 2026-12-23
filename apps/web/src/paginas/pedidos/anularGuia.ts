import type { Pregunta } from '../../componentes/Confirmar';
import type { DespachoResumen } from './tipos';

/** Qué va a pasar al anular una guía, según su tipo y si ya tiene folio. */
export function preguntaAnular(d: DespachoResumen): Pregunta {
  const mercaderia = d.tipo === 'venta' ? 'La mercadería vuelve al stock y al pedido como pendiente. ' : 'El traslado sigue en camino. ';
  const sii = !d.documento ? '' : d.documento.folio
    ? 'Al SII no se le informa: la guía queda como anulada en tu libro de guías.'
    : 'Como todavía no tiene folio, no se emitirá.';
  return { titulo: `¿Anular la guía N° ${d.numero}?`, detalle: mercaderia + sii, etiqueta: 'Motivo', accion: 'Anular guía', peligro: true };
}
