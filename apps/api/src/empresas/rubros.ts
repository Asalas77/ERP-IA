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

/** Categorías con que nace el catálogo de cada rubro. Se pueden renombrar, desactivar o agregar otras. */
export const CATEGORIAS_POR_RUBRO: Record<Rubro, string[]> = {
  minimarket: ['Abarrotes', 'Bebidas', 'Lácteos', 'Fiambrería', 'Panadería', 'Snacks y golosinas', 'Aseo', 'Congelados'],
  botilleria: ['Cervezas', 'Vinos', 'Destilados', 'Bebidas', 'Hielo', 'Snacks', 'Cigarrillos'],
  ferreteria: ['Herramientas', 'Fijaciones', 'Electricidad', 'Gasfitería', 'Pinturas', 'Construcción', 'Jardín'],
  restaurante: ['Platos', 'Bebidas', 'Postres', 'Insumos'],
};
