import { randomUUID } from 'node:crypto';
import { BadRequestException, HttpException, Logger } from '@nestjs/common';
import type { BetaTool } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { z, ZodError, type ZodTypeAny } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { DbService } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { tienePermiso } from '../permisos/catalogo';
import { EditarAlertaSchema } from '../reportes-medida/alertas.service';
import { CATALOGO, type TipoDato } from '../reportes-medida/catalogo';
import { CONJUNTOS, type Definicion, DefinicionSchema } from '../reportes-medida/definicion';
import { buscarOpciones, ejecutarReporte, prepararReporte, puedeVerConjunto, rangoDe, type ResultadoReporte } from '../reportes-medida/motor';
import type { PanelService } from '../reportes/panel.service';

/** Filas que recibe el modelo y que se guardan con la respuesta. */
const MAX_FILAS = 200;

/** `id` y `reporteId` son los que usará el navegador al guardar: pulsar el botón dos veces no crea dos. */
export type Propuesta =
  | { clase: 'reporte'; id: string; nombre: string; descripcion: string | null; definicion: Definicion }
  | ({ clase: 'alerta'; id: string; reporteId: string; definicion: Definicion; medidaNombre: string; medidaTipo: TipoDato } & z.infer<typeof EditarAlertaSchema>)
  | { clase: 'promocion'; nombre: string; productos: { id: string; nombre: string }[] }
  | { clase: 'traslado'; sucursal: { id: string; nombre: string } };

/** Lo que ve la persona en una respuesta, en orden. */
export type Parte =
  | { tipo: 'texto'; texto: string }
  | { tipo: 'aviso'; texto: string }
  | { tipo: 'reporte'; titulo: string; definicion: Definicion; resultado: ResultadoReporte }
  | ({ tipo: 'propuesta' } & Propuesta);

export interface Servicios {
  db: DbService;
  panel: PanelService;
}
interface Herramienta<T = any> {
  nombre: string;
  descripcion: string;
  esquema: ZodTypeAny;
  /** Qué se está buscando, en palabras. Las propuestas no lo anuncian. */
  anuncio?(entrada: T): string;
  ejecutar(x: Servicios, s: Sesion, entrada: T): Promise<{ datos: unknown; parte?: Parte }>;
}

/* ------------------------------------------------------------------ en palabras */

const FECHA = new Intl.DateTimeFormat('es-CL', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
const MES = new Intl.DateTimeFormat('es-CL', { timeZone: 'UTC', month: 'long' });

function enPalabras(p: Definicion['periodo']): string {
  const fijos: Partial<Record<typeof p.tipo, string>> = { hoy: 'de hoy', ayer: 'de ayer', esta_semana: 'de esta semana', este_mes: 'de este mes', este_anio: 'de este año', ultimos_dias: `de los últimos ${p.dias} días` };
  if (fijos[p.tipo]) return fijos[p.tipo]!;
  const hoy = hoyEnChile();
  const { desde, hasta } = rangoDe(p, hoy);
  const [a, b] = [new Date(`${desde}T00:00:00Z`), new Date(`${hasta}T00:00:00Z`)];
  const mesCompleto = desde.endsWith('-01') && desde.slice(0, 7) === hasta.slice(0, 7) && new Date(b.getTime() + 86_400_000).getUTCDate() === 1;
  if (mesCompleto) return `de ${MES.format(a)}${desde.slice(0, 4) === hoy.slice(0, 4) ? '' : ` de ${desde.slice(0, 4)}`}`;
  return desde === hasta ? `del ${FECHA.format(a)}` : `del ${FECHA.format(a)} al ${FECHA.format(b)}`;
}

/** «ventas de noviembre por producto». */
function describir(d: Definicion): string {
  const c = CATALOGO[d.conjunto];
  const dims = d.dimensiones.flatMap((k) => c.dimensiones[k]?.nombre?.toLowerCase() ?? []);
  return [c.nombre.toLowerCase(), ...(c.foto ? [] : [enPalabras(d.periodo)]), ...(dims.length ? [`por ${dims.join(' y ')}`] : [])].join(' ');
}
const mayuscula = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/* ------------------------------------------------------------------ las herramientas */

/** Las filas como listas, en el orden de las columnas: mucho más corto que repetir las claves en cada una. */
function paraElModelo(d: Definicion, r: ResultadoReporte) {
  const columnas = r.columnas.flatMap((c) => [{ clave: c.clave, nombre: c.nombre, tipo: c.tipo as string }, ...(r.filas.some((f) => f[`${c.clave}_id`]) ? [{ clave: `${c.clave}_id`, nombre: 'Id para filtrar', tipo: 'id' }] : [])]);
  return {
    datos: CATALOGO[d.conjunto].descripcion, periodo: r.periodo, ...(r.anterior ? { anterior: r.anterior } : {}), columnas,
    filas: r.filas.map((f) => columnas.map((c) => f[c.clave] ?? null)), totales: r.totales,
    ...(r.truncado ? { truncado: `Solo se muestran las primeras ${r.filas.length} filas; hay más. Los totales sí incluyen todo.` } : {}),
  };
}

const CONSULTAR: Herramienta<Definicion> = {
  nombre: 'consultar_datos',
  descripcion:
    'Consulta los datos del negocio: elige un conjunto del catálogo, qué medir, por qué agrupar, con qué filtros y de qué período. Entrega filas ordenadas y el total, y la persona ve el resultado como tabla y gráfico. Úsala para toda pregunta con cifras. Para saber si algo subió o bajó usa "comparar" en vez de dos consultas; para un ranking agrupa y usa "orden" y "limite"; sin agrupar entrega solo el total. Los campos con nombre se filtran por id (ver buscar).',
  esquema: DefinicionSchema,
  anuncio: (d) => `Consultando ${describir(d)}`,
  async ejecutar({ db }, s, d) {
    const resultado = await db.tx(s.tenantId, (q) => ejecutarReporte(q, s, d, { limite: Math.min(d.limite, MAX_FILAS) }));
    return { datos: paraElModelo(d, resultado), parte: { tipo: 'reporte', titulo: mayuscula(describir(d)), definicion: d, resultado } };
  },
};

const TIPOS = { producto: 'productos', cliente: 'clientes', proveedor: 'proveedores', categoria: 'categorías', sucursal: 'sucursales', vendedor: 'vendedores' };
type TipoBuscable = keyof typeof TIPOS;
/** Un conjunto que la persona puede ver y que agrupa por ese tipo: quien no ve compras tampoco busca proveedores. */
const conjuntoCon = (s: Sesion, tipo: TipoBuscable) => CONJUNTOS.find((c) => puedeVerConjunto(s, c) && CATALOGO[c].dimensiones[tipo]?.entidad);

const buscar = (tipos: [TipoBuscable, ...TipoBuscable[]]): Herramienta<{ tipo: TipoBuscable; texto: string }> => ({
  nombre: 'buscar',
  descripcion: 'Encuentra el id de un producto, cliente u otra cosa por una parte de su nombre (hasta 50 resultados). Úsala antes de filtrar o proponer algo sobre ella. Si no aparece, prueba con una sola palabra del nombre.',
  esquema: z.object({ tipo: z.enum(tipos), texto: z.string().trim().max(60).describe('Una parte del nombre; vacío para ver los primeros') }).strict(),
  anuncio: (e) => `Buscando ${TIPOS[e.tipo]}${e.texto ? `: ${e.texto}` : ''}`,
  async ejecutar({ db }, s, e) {
    const conjunto = conjuntoCon(s, e.tipo);
    if (!conjunto) throw new BadRequestException(`Esta persona no tiene permiso para ver ${TIPOS[e.tipo]}`);
    const encontrados = await db.tx(s.tenantId, (q) => buscarOpciones(q, s, conjunto, e.tipo, { buscar: e.texto }));
    return { datos: encontrados.map(({ id, nombre }) => ({ id, nombre })) };
  },
});

const ALERTAS: Herramienta = {
  nombre: 'alertas_del_negocio',
  descripcion: 'Lo que hoy requiere atención según el panel del dueño: documentos rechazados, facturas vencidas, stock bajo, caja negativa, gastos inusuales y otros. Úsala si preguntan qué hay pendiente o cómo está el negocio en general.',
  esquema: z.object({}).strict(),
  anuncio: () => 'Revisando las alertas del negocio',
  async ejecutar({ panel }, s) {
    const { alertas } = await panel.panel(s);
    if (!Array.isArray(alertas)) throw new BadRequestException(alertas.error);
    return { datos: alertas.map(({ gravedad, texto }) => ({ gravedad, texto })) };
  },
};

const validar = (db: DbService, s: Sesion, d: Definicion) => db.tx(s.tenantId, (q) => prepararReporte(q, s, d));
const PROPUESTO = { propuesto: true, nota: 'La persona ve un botón para revisarlo. Todavía no se ha guardado nada.' };
const Nombre = EditarAlertaSchema.shape.nombre;

const REPORTE: Herramienta<{ nombre: string; descripcion: string | null; definicion: Definicion }> = {
  nombre: 'proponer_reporte',
  descripcion: 'Propone guardar un reporte para abrirlo cuando se quiera. La persona lo guarda con un botón. Usa un período relativo, como este_mes, para que siga sirviendo.',
  esquema: z.object({ nombre: Nombre, descripcion: z.string().trim().max(300).nullable().default(null), definicion: DefinicionSchema }).strict(),
  async ejecutar({ db }, s, e) {
    await validar(db, s, e.definicion);
    return { datos: PROPUESTO, parte: { tipo: 'propuesta', clase: 'reporte', id: randomUUID(), ...e } };
  },
};

const ALERTA: Herramienta<z.infer<typeof EditarAlertaSchema> & { definicion: Definicion }> = {
  nombre: 'proponer_alerta',
  descripcion: 'Propone avisar a la persona cuando una medida pase un límite: si el reporte agrupa, avisa cuando alguna fila lo cumple; si no, cuando lo cumple el total. La persona la crea con un botón, que guarda también el reporte.',
  esquema: EditarAlertaSchema.extend({
    definicion: DefinicionSchema, medida: EditarAlertaSchema.shape.medida.describe('Una de las medidas de la definición'),
    frecuencia: EditarAlertaSchema.shape.frecuencia.describe('Cada cuánto se revisa; semana es los lunes'),
  }).strict(),
  async ejecutar({ db }, s, e) {
    if (!e.definicion.medidas.includes(e.medida)) throw new BadRequestException('La medida de la alerta debe ser una de las medidas de la definición');
    await validar(db, s, e.definicion);
    const { nombre, tipo } = CATALOGO[e.definicion.conjunto].medidas[e.medida];
    return { datos: PROPUESTO, parte: { tipo: 'propuesta', clase: 'alerta', id: randomUUID(), reporteId: randomUUID(), ...e, medidaNombre: nombre, medidaTipo: tipo } };
  },
};

const PROMOCION: Herramienta<{ nombre: string; productoIds: string[] }> = {
  nombre: 'proponer_promocion',
  descripcion: 'Propone una promoción para ciertos productos. Abre el formulario con el nombre y los productos; el descuento y las fechas los elige la persona.',
  esquema: z.object({ nombre: Nombre, productoIds: z.array(z.string().uuid('Usa los ids que entrega buscar o una consulta')).min(1).max(30) }).strict(),
  async ejecutar({ db }, s, e) {
    const productos = await db.tx(s.tenantId, (q) => q<{ id: string; nombre: string }>('SELECT id, nombre FROM productos WHERE id = ANY($1::uuid[]) AND activo ORDER BY nombre', [e.productoIds]));
    if (productos.length < new Set(e.productoIds).size) throw new BadRequestException('Alguno de esos productos no existe o está inactivo: revisa los ids con buscar');
    return { datos: PROPUESTO, parte: { tipo: 'propuesta', clase: 'promocion', nombre: e.nombre, productos } };
  },
};

const TRASLADO: Herramienta<{ sucursalId: string }> = {
  nombre: 'proponer_traslado',
  descripcion: 'Propone traer mercadería a una sucursal desde las otras. Abre la página que calcula qué conviene traer; las cantidades las confirma la persona.',
  esquema: z.object({ sucursalId: z.string().uuid('Usa el id de la sucursal que viene en el contexto').describe('La que recibe') }).strict(),
  async ejecutar({ db }, s, e) {
    const activas = await db.tx(s.tenantId, (q) => q<{ id: string; nombre: string }>('SELECT id, nombre FROM sucursales WHERE activa'));
    const sucursal = activas.find((x) => x.id === e.sucursalId);
    if (!sucursal) throw new BadRequestException('Esa sucursal no existe o está inactiva');
    if (activas.length < 2) throw new BadRequestException('Hay una sola sucursal activa: no hay desde dónde traer');
    return { datos: PROPUESTO, parte: { tipo: 'propuesta', clase: 'traslado', sucursal } };
  },
};

/** Las que puede usar esta persona, siempre en el mismo orden para aprovechar la caché. */
export function herramientasDe(s: Sesion): Herramienta[] {
  const tipos = (Object.keys(TIPOS) as TipoBuscable[]).filter((t) => conjuntoCon(s, t));
  return [
    ...(CONJUNTOS.some((c) => puedeVerConjunto(s, c)) ? [CONSULTAR] : []),
    ...(tipos.length ? [buscar(tipos as [TipoBuscable, ...TipoBuscable[]])] : []),
    ...(tienePermiso(s, 'reportes.ver') ? [ALERTAS] : []),
    ...(tienePermiso(s, 'reportes.disenar') ? [REPORTE, ALERTA] : []),
    ...(tienePermiso(s, 'precios.editar') ? [PROMOCION] : []),
    ...(tienePermiso(s, 'stock.trasladar') ? [TRASLADO] : []),
  ];
}

// Sin tipos genéricos: con esquemas grandes la inferencia de TypeScript no termina.
const aJsonSchema = zodToJsonSchema as unknown as (esquema: unknown, opciones: Record<string, unknown>) => Record<string, unknown>;

export function paraLaApi(h: Herramienta): BetaTool {
  const { $schema: _, ...esquema } = aJsonSchema(h.esquema, { $refStrategy: 'none', effectStrategy: 'input' });
  return { name: h.nombre, description: h.descripcion, input_schema: esquema as BetaTool['input_schema'] };
}

const log = new Logger('Asistente');

/** Ejecuta una herramienta. Un error vuelve como texto que el modelo puede usar para corregir la llamada. */
export async function usarHerramienta(x: Servicios, s: Sesion, nombre: string, entrada: unknown, anunciar: (texto: string) => void): Promise<{ contenido: string; error: boolean; parte?: Parte }> {
  try {
    // Con los permisos de este momento: pudieron cambiar desde que empezó la pregunta.
    const h = herramientasDe(s).find((y) => y.nombre === nombre);
    if (!h) throw new BadRequestException('Esa herramienta no está disponible para esta persona');
    const e = h.esquema.parse(entrada);
    if (h.anuncio) anunciar(h.anuncio(e));
    const { datos, parte } = await h.ejecutar(x, s, e);
    return { contenido: JSON.stringify(datos), error: false, parte };
  } catch (e) {
    if (e instanceof ZodError) return { contenido: `La entrada no es válida. ${e.issues.map((i) => `${i.path.join('.') || 'entrada'}: ${i.message}`).join('. ')}`, error: true };
    if (e instanceof HttpException) return { contenido: e.message, error: true };
    log.error(`La herramienta ${nombre} falló: ${(e as Error).message}`, (e as Error).stack);
    return { contenido: 'No se pudo obtener ese dato por un problema del sistema.', error: true };
  }
}
