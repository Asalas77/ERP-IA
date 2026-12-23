import { tokens } from '../../api';
import type { Alerta, Definicion, Resultado, TipoDato } from '../medida/tipos';

export type Propuesta =
  | { clase: 'reporte'; id: string; nombre: string; descripcion: string | null; definicion: Definicion }
  | ({ clase: 'alerta'; id: string; reporteId: string; definicion: Definicion; medidaNombre: string; medidaTipo: TipoDato } & Pick<Alerta, 'nombre' | 'medida' | 'operador' | 'umbral' | 'frecuencia' | 'hora'>)
  | { clase: 'promocion'; nombre: string; productos: { id: string; nombre: string }[] }
  | { clase: 'traslado'; sucursal: { id: string; nombre: string } };

/** Lo que trae una respuesta, en orden. */
export type Parte =
  | { tipo: 'texto'; texto: string }
  | { tipo: 'aviso'; texto: string }
  | { tipo: 'reporte'; titulo: string; definicion: Definicion; resultado: Resultado }
  | ({ tipo: 'propuesta' } & Propuesta);

export interface Conversacion {
  id: string;
  titulo: string;
  respondiendo: boolean;
  turnos: { id: number; pregunta: string; creadoEn: string; partes: Parte[] }[];
}
export interface ConversacionResumen {
  id: string;
  titulo: string;
  actualizadaEn: string;
}
export interface Estado {
  disponible: boolean;
  activo: boolean;
  puedeUsar: boolean;
  agotado: boolean;
}

/** La API no aceptó la pregunta: no quedó guardada y se puede volver a enviar. */
export class PreguntaRechazada extends Error {}

/**
 * Envía la pregunta y entrega cada evento de la respuesta a medida que llega. Termina con `fin` o `error`; si la conexión
 * se corta antes, lanza un error. Quien la llama ya renovó la sesión con `api`.
 */
export async function preguntar(id: string, texto: string, senal: AbortSignal, alRecibir: (evento: string, datos: any) => void): Promise<void> {
  const res = await fetch(`/api/asistente/conversaciones/${id}/mensajes`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens.acceso}` }, body: JSON.stringify({ texto }), signal: senal,
  });
  if (!res.ok || !res.body) {
    const cuerpo = (await res.json().catch(() => null)) as { mensaje?: string; errores?: Record<string, string[]> } | null;
    throw new PreguntaRechazada(cuerpo?.errores?.texto?.[0] ?? cuerpo?.mensaje ?? 'No se pudo enviar la pregunta. Inténtalo de nuevo.');
  }
  const lector = res.body.getReader();
  const letras = new TextDecoder();
  let pendiente = '';
  for (;;) {
    const { done, value } = await lector.read();
    if (done) throw new Error('La respuesta se cortó');
    pendiente += letras.decode(value, { stream: true });
    const eventos = pendiente.split('\n\n');
    pendiente = eventos.pop()!;
    for (const e of eventos) {
      const [, evento, datos] = /^event: (\w+)\ndata: (.*)$/.exec(e) ?? [];
      if (!evento) continue;
      alRecibir(evento, JSON.parse(datos));
      if (evento === 'fin' || evento === 'error') return;
    }
  }
}
