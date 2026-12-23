import { z } from 'zod';

/**
 * Definición de un reporte a medida (hito M4): de qué datos, qué se mide, agrupado por qué, con qué filtros y de qué
 * período. Es lo único que envía la persona (o el asistente): claves que se buscan en el catálogo y valores que viajan
 * como parámetros. Nunca SQL.
 */

export const CONJUNTOS = ['ventas', 'medios_pago', 'compras', 'stock', 'movimientos', 'lotes', 'por_cobrar', 'por_pagar', 'contabilidad', 'pedidos', 'guias'] as const;
export type ClaveConjunto = (typeof CONJUNTOS)[number];

export const OPERADORES = ['igual', 'distinto', 'en', 'contiene', 'mayor', 'mayor_igual', 'menor', 'menor_igual', 'entre', 'vacio', 'no_vacio'] as const;
export type Operador = (typeof OPERADORES)[number];

export const PERIODOS = ['hoy', 'ayer', 'esta_semana', 'este_mes', 'mes_pasado', 'este_anio', 'ultimos_dias', 'rango'] as const;

/** Cinco años, con sus bisiestos. */
export const MAX_DIAS = 1827;

/** Una fecha que existe, y que Postgres también acepta. */
export function esFecha(f: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || f < '1900-01-01' || f > '2200-12-31') return false;
  const d = new Date(`${f}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(f);
}

const Clave = z.string().regex(/^[a-z][a-z0-9_]{0,49}$/, 'Usa una clave del catálogo');
const Fecha = z.string().refine(esFecha, 'La fecha no es válida: usa AAAA-MM-DD');
const sinRepetir = (xs: string[]) => new Set(xs).size === xs.length;

/** Un campo que no existe se explica; lo demás usa el mensaje general. */
const claveAjena = (mensaje: string) => (e: { code?: string }) => (e.code === 'unrecognized_keys' ? mensaje : undefined);

const Valor = z.union([z.string().max(200), z.number().finite(), z.boolean(), z.array(z.union([z.string().max(200), z.number().finite()])).min(1).max(50)], {
  error: () => 'El valor debe ser un texto, un número, sí o no, o una lista de hasta 50 textos o números',
});

export const FiltroSchema = z
  .strictObject({
    campo: Clave.describe('Una dimensión, un campo de filtro o una medida del conjunto'),
    operador: z.enum(OPERADORES, { error: () => `El operador debe ser uno de: ${OPERADORES.join(', ')}` }),
    valor: Valor.optional().describe('Una lista en "en" y en "entre" (los dos extremos); sin valor en "vacio" y "no_vacio"'),
  }, { error: claveAjena('El filtro solo lleva campo, operador y valor') });
export type Filtro = z.infer<typeof FiltroSchema>;

export const PeriodoSchema = z
  .strictObject({
    tipo: z.enum(PERIODOS, { error: () => `El período debe ser uno de: ${PERIODOS.join(', ')}` }),
    dias: z.number().int().min(1).max(MAX_DIAS, 'El período puede tener hasta 5 años').optional().describe('Solo en ultimos_dias: cuántos, contando hoy'),
    desde: Fecha.optional().describe('Solo en rango'),
    hasta: Fecha.optional().describe('Solo en rango'),
  }, { error: claveAjena('El período solo lleva tipo, dias, desde y hasta') })
  .superRefine((p, ctx) => {
    if (p.tipo === 'ultimos_dias' && !p.dias) ctx.addIssue({ code: 'custom', path: ['dias'], message: 'Indica cuántos días' });
    if (p.tipo !== 'rango') return;
    if (!p.desde) ctx.addIssue({ code: 'custom', path: ['desde'], message: 'Indica desde qué fecha' });
    if (!p.hasta) ctx.addIssue({ code: 'custom', path: ['hasta'], message: 'Indica hasta qué fecha' });
    if (p.desde && p.hasta && p.desde > p.hasta) ctx.addIssue({ code: 'custom', path: ['hasta'], message: 'La fecha final debe ser igual o posterior a la inicial' });
  });
export type Periodo = z.infer<typeof PeriodoSchema>;

export const OrdenSchema = z
  .strictObject({ campo: Clave.describe('Una dimensión elegida o cualquier medida del conjunto'), direccion: z.enum(['asc', 'desc']).default('desc') }, { error: claveAjena('El orden solo lleva campo y direccion') });

export const DefinicionSchema = z
  .strictObject({
    conjunto: z.enum(CONJUNTOS, { error: () => `El conjunto debe ser uno de: ${CONJUNTOS.join(', ')}` }),
    medidas: z.array(Clave).min(1, 'Elige al menos una cosa que medir').max(6, 'Elige hasta 6 medidas').refine(sinRepetir, 'Hay una medida repetida'),
    dimensiones: z.array(Clave).max(3, 'Agrupa por hasta 3 cosas').refine(sinRepetir, 'Hay una agrupación repetida').default([]),
    filtros: z.array(FiltroSchema).max(12, 'Usa hasta 12 filtros').default([]),
    periodo: PeriodoSchema.default({ tipo: 'este_mes' }),
    comparar: z.enum(['periodo_anterior', 'anio_anterior']).optional(),
    orden: OrdenSchema.optional(),
    limite: z.number().int().min(1).max(500, 'Muestra hasta 500 filas').default(50),
    grafico: z.enum(['barras', 'lineas', 'ninguno']).optional(),
  }, { error: claveAjena('La definición tiene un campo que no existe') });
export type Definicion = z.infer<typeof DefinicionSchema>;
