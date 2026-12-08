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

/** Estación de comanda de las categorías iniciales (restaurante): lo de esas categorías sale impreso allí. */
export const ESTACION_POR_CATEGORIA: Partial<Record<Rubro, Record<string, 'cocina' | 'bar'>>> = {
  restaurante: { Platos: 'cocina', Postres: 'cocina', Bebidas: 'bar' },
};

/** Grupos de modificadores de ejemplo con que nace un restaurante. Se asignan a cada producto desde su ficha. */
export const MODIFICADORES_POR_RUBRO: Partial<Record<Rubro, { nombre: string; obligatorio: boolean; maximo: number; opciones: [string, number][] }[]>> = {
  restaurante: [
    { nombre: 'Punto de la carne', obligatorio: true, maximo: 1, opciones: [['Jugoso', 0], ['A punto', 0], ['Bien cocido', 0]] },
    { nombre: 'Agregados', obligatorio: false, maximo: 3, opciones: [['Extra queso', 800], ['Palta', 1000], ['Tocino', 900]] },
    { nombre: 'Sin', obligatorio: false, maximo: 5, opciones: [['Sin cebolla', 0], ['Sin tomate', 0], ['Sin mayonesa', 0]] },
  ],
};

/** Categorías de gasto con que nace cada empresa (lo que se compra y no es mercadería). */
export const CATEGORIAS_GASTO = [
  'Arriendo', 'Servicios básicos', 'Mantención y reparaciones', 'Transporte y fletes', 'Publicidad',
  'Honorarios', 'Materiales de oficina', 'Comisiones y gastos bancarios', 'Combustible', 'Otros gastos',
];
