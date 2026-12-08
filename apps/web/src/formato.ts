import { formatearRut, parsearRut } from '@erpia/dominio';
import type { ModoPos, Rubro } from './tipos';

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
export function rutVisible(rut: string): string {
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
  33: 'Factura', 34: 'Factura exenta', 39: 'Boleta', 41: 'Boleta exenta', 56: 'Nota de débito', 61: 'Nota de crédito',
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
