import {
  aPesos as aPesosDominio,
  esMoneda,
  formatearMonedaDominio,
  formatearPesos,
  formatearRut,
  MONEDAS,
  parsearRut,
  type DatosMoneda,
  type Moneda,
} from '@erpia/dominio';
import type { ModoPos, Rubro } from './tipos';

/** El número que se llama en el mostrador; con la letra de la caja si se tomó sin conexión («A12»). */
export const textoPedido = (pedido: number, serie?: string | null) => `${serie ?? ''}${pedido}`;

export const RUBROS: { valor: Rubro; nombre: string; descripcion: string }[] = [
  { valor: 'minimarket', nombre: 'Minimarket', descripcion: 'Venta rápida con lector de códigos y productos por peso' },
  { valor: 'botilleria', nombre: 'Botillería', descripcion: 'Packs, envases retornables y aviso de mayoría de edad' },
  { valor: 'ferreteria', nombre: 'Ferretería', descripcion: 'Venta en mesón, cotizaciones y facturas' },
  { valor: 'restaurante', nombre: 'Restaurante', descripcion: 'Atención en mostrador y comandas a cocina' },
];

export const MODOS_POS: { valor: ModoPos; nombre: string; descripcion: string }[] = [
  { valor: 'rapido', nombre: 'Rápido', descripcion: 'Lector de códigos primero' },
  { valor: 'meson', nombre: 'Mesón', descripcion: 'Búsqueda, cliente y cotización' },
  { valor: 'restaurante', nombre: 'Restaurante', descripcion: 'Grilla táctil y comandas' },
];

export const nombreRubro = (r: Rubro) => RUBROS.find((x) => x.valor === r)?.nombre ?? r;
export const nombreModo = (m: ModoPos) => MODOS_POS.find((x) => x.valor === m)?.nombre ?? m;

/** "76086428-5" -> "76.086.428-5". */
export function rutVisible(rut: string | null | undefined): string {
  if (!rut) return '';
  const r = parsearRut(rut);
  return r ? formatearRut(r) : rut;
}

export function fechaHora(iso: string): string {
  return new Date(iso).toLocaleString('es-CL', { dateStyle: 'medium', timeStyle: 'short' });
}

export function fecha(iso: string): string {
  return new Date(iso).toLocaleDateString('es-CL', { dateStyle: 'medium' });
}

/** Una fecha sin hora (AAAA-MM-DD), sin correrla por la zona horaria. */
export function fechaDia(aaaammdd: string): string {
  const [a, m, d] = aaaammdd.split('-').map(Number);
  return new Date(a, m - 1, d).toLocaleDateString('es-CL', { dateStyle: 'medium' });
}

export const primerNombre = (nombre: string) => nombre.trim().split(/\s+/)[0] ?? nombre;

export const plural = (n: number, singular: string, pluralTexto = `${singular}s`) => `${n} ${n === 1 ? singular : pluralTexto}`;

const ABREVIATURAS: Record<string, [string, string]> = { UN: ['unidad', 'unidades'], KG: ['kg', 'kg'], MT: ['m', 'm'], LT: ['L', 'L'] };

/** 2.5, "KG" -> "2,5 kg"; 3, "UN" -> "3 unidades". */
export function cantidad(n: number, unidad: string): string {
  const [uno, varios] = ABREVIATURAS[unidad] ?? [unidad, unidad];
  return `${n.toLocaleString('es-CL', { maximumFractionDigits: 3 })} ${n === 1 ? uno : varios}`;
}

export const NOMBRES_DTE: Record<number, string> = {
  33: 'Factura', 34: 'Factura exenta', 39: 'Boleta', 41: 'Boleta exenta', 52: 'Guía de despacho', 56: 'Nota de débito', 61: 'Nota de crédito', 110: 'Factura de exportación',
};

/** "Boleta N° 123" o "Boleta (sin folio)". */
export const nombreDocumento = (tipoDte: number, folio: number | null) => `${NOMBRES_DTE[tipoDte] ?? `DTE ${tipoDte}`} ${folio ? `N° ${folio}` : '(sin folio)'}`;

export const ESTADOS_DOCUMENTO: Record<string, { texto: string; tono: 'exito' | 'neutra' | 'practica' | 'peligro' }> = {
  por_emitir: { texto: 'Por emitir', tono: 'practica' },
  emitido: { texto: 'Emitido', tono: 'neutra' },
  encolado: { texto: 'En cola', tono: 'neutra' },
  enviado: { texto: 'Enviado al SII', tono: 'neutra' },
  aceptado: { texto: 'Aceptado', tono: 'exito' },
  aceptado_con_reparos: { texto: 'Aceptado con reparos', tono: 'practica' },
  rechazado: { texto: 'Rechazado', tono: 'peligro' },
  anulado: { texto: 'Anulado', tono: 'neutra' },
};

/* ------------------------------------------------------------------ monedas (C7.1) */

/** Código de moneda del dominio: CLP, USD, EUR o CLF (la UF). */
export type CodigoMoneda = Moneda;

/** Catálogo de monedas del paquete de dominio (el mismo que usa la API). */
export const MONEDAS_RESPALDO: DatosMoneda[] = [...MONEDAS];

export const esPesos = (moneda: string | null | undefined) => !moneda || moneda === 'CLP';

/** "USD" -> "USD"; "CLF" -> "UF": la moneda en etiquetas cortas. */
export const siglaMoneda = (moneda: string | null | undefined) => (moneda === 'CLF' ? 'UF' : moneda || 'CLP');

/** 1234.56, "USD" -> "US$ 1.234,56"; 1234.5678, "CLF" -> "UF 1.234,5678". En pesos, igual que formatearPesos. */
export function formatearMoneda(monto: number, moneda: string | null | undefined): string {
  if (esPesos(moneda)) return formatearPesos(monto);
  if (!Number.isFinite(monto)) return '—';
  return esMoneda(moneda!) ? formatearMonedaDominio(monto, moneda) : `${moneda} ${monto.toLocaleString('es-CL')}`;
}

/** Tipo de cambio en pesos por unidad: 950.25 -> "$950,25". */
export const textoTipoCambio = (valor: number) => `$${valor.toLocaleString('es-CL', { maximumFractionDigits: 6 })}`;

/** Monto en moneda de origen desde lo que escribe la persona: "1.234,56", "1234.56" o "1,5". NaN si no es un número. */
export function leerDecimalMoneda(texto: string): number {
  const t = texto.trim().replace(/[$\s]/g, '').replace(/^(US\$|UF|€)/i, '');
  if (!t) return NaN;
  const normal = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : /^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '') : t;
  return /^-?\d+(\.\d+)?$/.test(normal) ? Number(normal) : NaN;
}

/** Pesos de un monto en moneda de origen, con el redondeo del dominio (al peso, medio hacia arriba). 0 si falta el tipo de cambio. */
export const aPesos = (montoOrigen: number, tipoCambio: number) =>
  tipoCambio > 0 && Number.isFinite(montoOrigen) ? aPesosDominio(montoOrigen, tipoCambio) : 0;

/** "12,5" -> 12.5; vacío o inválido -> NaN. */
export const leerDecimal = (t: string) => (t.trim() ? Number(t.trim().replace(/\./g, '').replace(',', '.')) : NaN);
