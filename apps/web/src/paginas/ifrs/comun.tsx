import type { ReactNode } from 'react';
import { formatearPesos } from '@erpia/dominio';
import { Aviso } from '../../componentes/Campos';
import { formatearMoneda } from '../../formato';
import type { ArrendamientoResumen, InversionResumen, MonedaArriendo, RevisionActivo, TrabajadorIndemnizacion } from './tipos';

/** Monto en pesos con signo: los negativos entre paréntesis, como en los estados. */
export const monto = (n: number | null | undefined) => {
  if (n === null || n === undefined) return '—';
  return n < 0 ? `(${formatearPesos(-n)})` : formatearPesos(n);
};

/** Monto en la moneda de un arriendo: UF con 4 decimales, US$ con 2, pesos enteros. */
export const montoMoneda = (n: number | null | undefined, moneda: MonedaArriendo) => {
  if (n === null || n === undefined) return '—';
  return formatearMoneda(n, moneda === 'UF' ? 'CLF' : moneda);
};

export const porcentaje = (n: number | null | undefined, decimales = 2) =>
  n === null || n === undefined ? '—' : `${n.toLocaleString('es-CL', { maximumFractionDigits: decimales })} %`;

/** "12,5" o "12.5" -> 12.5; con separador de miles "1.234,5" -> 1234.5; vacío o inválido -> NaN. */
export function leerDecimal(t: string): number {
  const s = t.trim().replace(/\s/g, '');
  if (!s) return NaN;
  const normal = s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s;
  return /^-?\d+(\.\d+)?$/.test(normal) ? Number(normal) : NaN;
}

export const textoDecimal = (n: number | null | undefined) => (n === null || n === undefined ? '' : n.toLocaleString('es-CL', { maximumFractionDigits: 4, useGrouping: false }));

/** Último día del mes de un AAAA-MM. */
export function finDeMes(aaaamm: string): string {
  const [a, m] = aaaamm.split('-').map(Number);
  const dia = new Date(a, m, 0).getDate();
  return `${aaaamm}-${String(dia).padStart(2, '0')}`;
}

/** El aviso fijo «por validar con el contador» y las advertencias del cálculo, destacadas. */
export function AdvertenciasIfrs({ advertencias = [], nota }: { advertencias?: string[]; nota?: ReactNode }) {
  return (
    <>
      <Aviso tipo="practica">
        <strong>Por validar con el contador.</strong>{' '}
        {nota ?? 'Estas reglas IFRS son una propuesta simplificada: revísalas con tu contador antes de emitir los estados.'}
      </Aviso>
      {advertencias.length > 0 && (
        <Aviso tipo="practica">
          <strong>{advertencias.length === 1 ? 'Advertencia' : `${advertencias.length} advertencias`}</strong>
          <ul className="lista-advertencias">
            {advertencias.map((a, i) => <li key={i}>{a}</li>)}
          </ul>
        </Aviso>
      )}
    </>
  );
}

type Tono = 'exito' | 'neutra' | 'practica' | 'peligro';

export const TIPOS_ARRIENDO: { valor: ArrendamientoResumen['tipo']; texto: string }[] = [
  { valor: 'local', texto: 'Local comercial' },
  { valor: 'bodega', texto: 'Bodega' },
  { valor: 'vehiculo', texto: 'Vehículo' },
  { valor: 'equipo', texto: 'Equipo' },
  { valor: 'otro', texto: 'Otro' },
];
export const nombreTipoArriendo = (t: string) => TIPOS_ARRIENDO.find((x) => x.valor === t)?.texto ?? t;

export const TRATAMIENTOS: Record<string, { texto: string; ayuda: string }> = {
  derecho_uso: { texto: 'Derecho de uso', ayuda: 'Activo por derecho de uso y pasivo por arrendamiento (NIIF 16).' },
  gasto: { texto: 'Gasto lineal', ayuda: 'La cuota queda como gasto del mes; el contrato solo se registra para la nota.' },
};

export const ESTADOS_ARRIENDO: Record<ArrendamientoResumen['estado'], { texto: string; tono: Tono }> = {
  vigente: { texto: 'Vigente', tono: 'exito' },
  terminado: { texto: 'Terminado', tono: 'neutra' },
};

export const TIPOS_INDEMNIZACION: { valor: TrabajadorIndemnizacion['tipo']; texto: string; ayuda: string }[] = [
  { valor: 'todo_evento', texto: 'Pactada a todo evento', ayuda: 'Se paga siempre que termine la relación laboral (probabilidad 100 %).' },
  { valor: 'legal', texto: 'Legal (por desvinculación)', ayuda: 'Solo si la empresa pone término al contrato: se pondera por la probabilidad.' },
];
export const nombreTipoIndemnizacion = (t: string) => TIPOS_INDEMNIZACION.find((x) => x.valor === t)?.texto ?? t;

export const TIPOS_INVERSION: { valor: InversionResumen['tipo']; texto: string }[] = [
  { valor: 'acciones', texto: 'Acciones' },
  { valor: 'fondo_mutuo', texto: 'Fondo mutuo' },
  { valor: 'deposito', texto: 'Depósito a plazo' },
  { valor: 'bono', texto: 'Bono' },
  { valor: 'otro', texto: 'Otro' },
];
export const nombreTipoInversion = (t: string) => TIPOS_INVERSION.find((x) => x.valor === t)?.texto ?? t;

export const NIVELES_VALOR_RAZONABLE: { valor: 1 | 2 | 3; texto: string; ayuda: string }[] = [
  { valor: 1, texto: 'Nivel 1', ayuda: 'Precio cotizado en un mercado activo para el mismo activo (acciones en bolsa, valor cuota publicado).' },
  { valor: 2, texto: 'Nivel 2', ayuda: 'Datos observables distintos del precio cotizado (activos similares, tasas de mercado).' },
  { valor: 3, texto: 'Nivel 3', ayuda: 'Datos no observables: supuestos propios (flujos descontados, tasación interna).' },
];

export const TIPOS_REVISION: Record<RevisionActivo['tipo'], { texto: string; tono: Tono }> = {
  deterioro: { texto: 'Deterioro', tono: 'peligro' },
  reversion: { texto: 'Reversión de deterioro', tono: 'exito' },
  revaluacion: { texto: 'Revaluación', tono: 'neutra' },
  vida_util: { texto: 'Vida útil y residual', tono: 'neutra' },
};

/** Valor presente de los flujos a la tasa anual (%): Σ monto / (1 + tasa)^año. */
export function valorPresente(flujos: { anio: number; monto: number }[], tasaPct: number): number {
  const t = tasaPct / 100;
  return Math.round(flujos.reduce((s, f) => s + f.monto / Math.pow(1 + t, f.anio), 0));
}
