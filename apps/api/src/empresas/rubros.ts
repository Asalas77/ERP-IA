export const RUBROS = ['minimarket', 'botilleria', 'ferreteria', 'restaurante'] as const;
export type Rubro = (typeof RUBROS)[number];

export const MODOS_POS = ['rapido', 'meson', 'restaurante'] as const;
export type ModoPos = (typeof MODOS_POS)[number];

/** Modo de venta con que se crea la primera caja según el rubro. Después cada caja puede cambiarlo. */
export const MODO_POS_POR_RUBRO: Record<Rubro, ModoPos> = {
  minimarket: 'rapido',
  botilleria: 'rapido',
  ferreteria: 'meson',
  restaurante: 'restaurante',
};
