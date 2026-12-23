import type { Rubro } from '../../tipos';

const POR_RUBRO: Record<Rubro, [string, string]> = {
  minimarket: ['¿Qué productos dejaron de venderse este mes?', 'reportes.ver'],
  botilleria: ['¿Qué se vendió más el último fin de semana?', 'reportes.ver'],
  ferreteria: ['¿Qué clientes compraron más este año?', 'reportes.ver'],
  restaurante: ['¿A qué hora vendemos más?', 'reportes.ver'],
};
const GENERALES: [string, string][] = [
  ['¿Cómo van las ventas este mes comparadas con el anterior?', 'reportes.ver'],
  ['¿Qué productos dejan menos margen?', 'reportes.ver'],
  ['¿Qué lotes vencen pronto?', 'stock.ajustar'],
  ['¿Quién nos debe y hace cuánto?', 'cobranza.ver'],
  ['¿Qué tenemos que pagar y cuándo vence?', 'compras.ver'],
  ['¿Qué pedidos están por entregar?', 'pedidos.ver'],
  ['¿Cuáles fueron los gastos más altos del mes?', 'contabilidad.ver'],
];

/** Hasta cuatro preguntas que esta persona puede hacer con sus permisos. */
export const sugerenciasPara = (rubro: Rubro, puede: (permiso: string) => boolean) => [POR_RUBRO[rubro], ...GENERALES].filter(([, permiso]) => puede(permiso)).slice(0, 4).map(([texto]) => texto);
