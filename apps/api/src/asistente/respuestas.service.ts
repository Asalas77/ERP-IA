import Anthropic from '@anthropic-ai/sdk';
import type { BetaContentBlock, BetaContentBlockParam, BetaMessage, BetaMessageParam, BetaTool, BetaTextBlockParam } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { cargarCampos } from '../campos-propios/en-reportes';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { cargarSesion } from '../comun/sesion';
import { tienePermiso } from '../permisos/catalogo';
import { PanelService } from '../reportes/panel.service';
import { mesActual, situacion } from './asistente.service';
import { ClienteIA, traducirError } from './cliente-ia';
import { herramientasDe, paraLaApi, Parte, usarHerramienta } from './herramientas';
import { contexto, instrucciones } from './instrucciones';
import { Gasto, medirGasto } from './modelos';

const MAX_RONDAS = 8;
/** Incluye el razonamiento, que se cobra como salida. */
const MAX_TOKENS = 16_000;
const MAX_MS_LLAMADA = 5 * 60_000;
/** Cuánto se reserva la conversación en cada ronda: la llamada y sus consultas, de hasta 30 segundos cada una. */
const RESERVA = `interval '10 minutes'`;
/** Para estimar lo escrito en una respuesta cortada, que no informa su salida. El razonamiento no se alcanza a medir. */
const LETRAS_POR_TOKEN = 3;

const APAGADO = 'El asistente está apagado en esta empresa';
const AGOTADO = 'La empresa llegó al tope de gasto del asistente por este mes. Quien administra la configuración puede subirlo.';

export const PreguntaSchema = z.object({ texto: z.string().trim().min(1, 'Escribe tu pregunta').max(4000, 'Usa hasta 4.000 letras') });

export type Emitir = (evento: 'texto' | 'consulta' | 'reporte' | 'propuesta' | 'fin' | 'error', datos: Record<string, unknown>) => void;

/** Termina la respuesta con un motivo que la persona puede leer. */
class Corte extends Error {}

/**
 * Lo que se reenvía de una respuesta guardada: todo, sin cambios. La excepción la fija la API: si a mitad de camino siguió
 * un modelo de respaldo, el razonamiento y las herramientas anteriores al relevo no se devuelven ni se ejecutan.
 */
function reenviable<T extends { type: string }>(bloques: T[]): T[] {
  const relevo = bloques.map((b) => b.type).lastIndexOf('fallback');
  return bloques.filter((b, i) => i >= relevo || !['thinking', 'redacted_thinking', 'connector_text', 'tool_use'].includes(b.type));
}

const textoDe = (bloques: BetaContentBlock[]) => bloques.flatMap((b) => (b.type === 'text' && b.text.trim() ? [b.text.trim()] : [])).join('\n\n');

/**
 * Responde una pregunta (hito M5): llama a la API de Claude, ejecuta las herramientas que pide y repite hasta tener la
 * respuesta. Cada mensaje se guarda completo, así que el historial siempre sirve para continuar.
 */
@Injectable()
export class RespuestasService {
  private readonly log = new Logger('Asistente');

  constructor(
    private readonly db: DbService,
    private readonly ia: ClienteIA,
    private readonly panel: PanelService,
  ) {}

  /** Revisa que se pueda responder, reserva la conversación (o la crea) y guarda la pregunta. */
  iniciar(s: Sesion, id: string, texto: string): Promise<void> {
    if (!this.ia.cliente) throw new ConflictException({ message: 'El servidor no tiene configurado el asistente', codigo: 'no_disponible' });
    return this.db.tx(s.tenantId, async (q) => {
      const { activo, agotado } = await situacion(q);
      if (!activo) throw new ConflictException({ message: APAGADO, codigo: 'apagado' });
      if (agotado) throw new ConflictException({ message: AGOTADO, codigo: 'tope_alcanzado' });
      const titulo = texto.replace(/\s+/g, ' ');
      await q('INSERT INTO asistente_conversaciones (id, tenant_id, usuario_id, titulo) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING', [
        id, s.tenantId, s.usuarioId, titulo.length > 80 ? `${titulo.slice(0, 79).trimEnd()}…` : titulo,
      ]);
      const [propia] = await q<{ ocupada: boolean }>('SELECT COALESCE(ocupada_hasta > now(), false) AS ocupada FROM asistente_conversaciones WHERE id = $1 AND usuario_id = $2 FOR UPDATE', [id, s.usuarioId]);
      if (!propia) throw new NotFoundException('La conversación no existe');
      if (propia.ocupada) throw new ConflictException({ message: 'Todavía estoy respondiendo la pregunta anterior', codigo: 'ocupada' });
      await q(`UPDATE asistente_conversaciones SET ocupada_hasta = now() + ${RESERVA}, actualizada_en = now() WHERE id = $1`, [id]);
      const [e] = await q<{ empresa: string; rubro: string; persona: string }>(
        'SELECT COALESCE(t.nombre_fantasia, t.razon_social) AS empresa, t.rubro, u.nombre AS persona FROM tenants t, usuarios u WHERE t.id = $1 AND u.id = $2',
        [s.tenantId, s.usuarioId],
      );
      const sucursales = await q<{ id: string; nombre: string }>('SELECT id, nombre FROM sucursales WHERE activa ORDER BY nombre LIMIT 50');
      await this.guardar(q, s, id, 'user', [{ type: 'text', text: contexto({ ...e, sucursales }) }, { type: 'text', text: texto }], { texto });
    });
  }

  /** Responde la pregunta ya guardada. No lanza errores: los cuenta por `emitir` y los deja en la conversación. */
  async responder(s: Sesion, id: string, emitir: Emitir, cancelar: AbortSignal): Promise<void> {
    /** Texto de la respuesta en curso, que todavía no se guarda. */
    const enCurso = { texto: '' };
    let motivo: string | null = null;
    try {
      await this.conversar(s, id, emitir, cancelar, enCurso);
    } catch (e) {
      motivo = cancelar.aborted ? 'La respuesta se detuvo antes de terminar.' : e instanceof Corte ? e.message : traducirError(e);
      if (!cancelar.aborted && !(e instanceof Corte)) this.anotarFalla(e);
      motivo ??= 'No pude responder por un problema del sistema. Inténtalo de nuevo.';
    }
    await this.db
      .tx(s.tenantId, async (q) => {
        const vigente = await q('UPDATE asistente_conversaciones SET ocupada_hasta = NULL, actualizada_en = now() WHERE id = $1 RETURNING id', [id]);
        if (!motivo || !vigente.length) return;
        // Cierra el turno con lo que se alcanzó a decir: la próxima pregunta sigue desde aquí.
        await this.guardar(q, s, id, 'assistant', [{ type: 'text', text: [enCurso.texto, `(${motivo})`].filter(Boolean).join('\n\n') }], {
          texto: enCurso.texto || null, partes: [{ tipo: 'aviso', texto: motivo }],
        });
      })
      .catch((e: Error) => this.log.error(`No se pudo cerrar la respuesta: ${e.message}`, e.stack));
    if (motivo) emitir('error', { mensaje: motivo });
    else emitir('fin', {});
  }

  private async conversar(inicial: Sesion, id: string, emitir: Emitir, cancelar: AbortSignal, enCurso: { texto: string }): Promise<void> {
    const system = instrucciones(inicial, await this.db.tx(inicial.tenantId, (q) => cargarCampos(q)));
    const tools = herramientasDe(inicial).map(paraLaApi);
    const mensajes = await this.historial(inicial, id);
    for (let ronda = 1; ronda <= MAX_RONDAS; ronda++) {
      const s = await this.revisar(inicial, id);
      cancelar.throwIfAborted();
      const m = await this.llamar(s, { system, tools, messages: mensajes }, ronda === 1, cancelar, (trozo) => {
        enCurso.texto += trozo;
        emitir('texto', { texto: trozo });
      });
      const pedidas = reenviable(m.content).filter((b) => b.type === 'tool_use');
      if (m.stop_reason !== 'tool_use' || !pedidas.length) return this.terminar(s, id, m, enCurso);

      const resultados: BetaContentBlockParam[] = [];
      const partes: Parte[] = [];
      for (const p of pedidas) {
        cancelar.throwIfAborted();
        const r = await usarHerramienta({ db: this.db, panel: this.panel }, s, p.name, p.input, (texto) => emitir('consulta', { texto }));
        resultados.push({ type: 'tool_result', tool_use_id: p.id, content: r.contenido, ...(r.error ? { is_error: true } : {}) });
        if (!r.parte) continue;
        partes.push(r.parte);
        const { tipo, ...datos } = r.parte;
        emitir(tipo as 'reporte' | 'propuesta', datos);
      }
      if (ronda === MAX_RONDAS - 1) resultados.push({ type: 'text', text: 'Ya no puedes hacer más consultas para esta pregunta: responde con lo que tienes y di qué faltó.' });
      // La petición y sus resultados se guardan juntos: una sin los otros deja un historial que la API rechaza.
      await this.db.tx(s.tenantId, async (q) => {
        await this.guardar(q, s, id, 'assistant', m.content, { texto: textoDe(m.content) || null, modelo: m.model });
        await this.guardar(q, s, id, 'user', resultados, { partes });
      });
      enCurso.texto = '';
      mensajes.push({ role: 'assistant', content: reenviable(m.content) as BetaContentBlockParam[] }, { role: 'user', content: resultados });
    }
    throw new Corte('Necesité demasiadas consultas para esta pregunta. Prueba con una más acotada.');
  }

  /** Guarda la respuesta final, o la corta si no terminó bien. */
  private async terminar(s: Sesion, id: string, m: BetaMessage, enCurso: { texto: string }): Promise<void> {
    if (m.stop_reason === 'refusal') {
      // Lo que alcanzó a escribir antes del rechazo no se muestra ni se guarda.
      enCurso.texto = '';
      throw new Corte('No puedo ayudar con esa pregunta. Prueba planteándola de otra forma.');
    }
    if (m.stop_reason === 'max_tokens') throw new Corte('La respuesta quedó cortada porque era muy larga. Pide una parte o un resumen.');
    if (m.stop_reason === 'model_context_window_exceeded') throw new Corte('Esta conversación ya es demasiado larga. Empieza una nueva.');
    const texto = textoDe(m.content);
    if (m.stop_reason !== 'end_turn' || !texto) throw new Corte('No logré armar la respuesta. Pregunta de nuevo.');
    await this.db.tx(s.tenantId, (q) => this.guardar(q, s, id, 'assistant', m.content, { texto, modelo: m.model }));
  }

  /** Antes de cada llamada: permisos vigentes, asistente activo y gasto bajo el tope. Además renueva la reserva. */
  private async revisar(s: Sesion, id: string): Promise<Sesion> {
    const vigente = await cargarSesion(this.db, s.usuarioId, s.tenantId);
    if (!vigente || !tienePermiso(vigente, 'asistente.usar')) throw new Corte('Ya no tienes permiso para usar el asistente.');
    await this.db.tx(s.tenantId, async (q) => {
      const { activo, agotado } = await situacion(q);
      if (!activo) throw new Corte(`${APAGADO}.`);
      if (agotado) throw new Corte(AGOTADO);
      await q(`UPDATE asistente_conversaciones SET ocupada_hasta = now() + ${RESERVA} WHERE id = $1`, [id]);
    });
    return { ...vigente, ip: s.ip };
  }

  private async llamar(
    s: Sesion,
    pedido: { system: BetaTextBlockParam[]; tools: BetaTool[]; messages: BetaMessageParam[] },
    primera: boolean,
    cancelar: AbortSignal,
    alRecibir: (trozo: string) => void,
  ): Promise<BetaMessage> {
    const stream = this.ia.cliente!.beta.messages.stream(
      {
        ...pedido,
        model: this.ia.modelo,
        max_tokens: MAX_TOKENS,
        output_config: { effort: 'medium' },
        // Si cambian los permisos o el catálogo, el razonamiento anterior ya no calza: se descarta en vez de fallar.
        thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } },
        // El historial también queda en caché, además de las instrucciones.
        cache_control: { type: 'ephemeral' },
        fallbacks: 'default',
        betas: ['server-side-fallback-2026-07-01', 'thinking-binding-controls-2026-08-01'],
      },
      { signal: AbortSignal.any([cancelar, AbortSignal.timeout(MAX_MS_LLAMADA)]) },
    );
    let recibido: BetaMessage | undefined;
    let letras = 0;
    let completa = false;
    stream.on('text', alRecibir);
    stream.on('streamEvent', (e, foto) => {
      recibido = foto;
      if (e.type === 'message_delta') completa = true;
      if (e.type !== 'content_block_delta') return;
      if (e.delta.type === 'text_delta') letras += e.delta.text.length;
      else if (e.delta.type === 'input_json_delta') letras += e.delta.partial_json.length;
    });
    try {
      return await stream.finalMessage();
    } finally {
      // También si se cortó: lo recibido hasta ahí se cobra.
      if (recibido) await this.registrarGasto(s, medirGasto(recibido.model, recibido.usage, completa ? 0 : letras / LETRAS_POR_TOKEN), primera);
    }
  }

  /** Suma en una sola sentencia: dos respuestas simultáneas no se pisan. `primera`: cuenta una pregunta más. */
  private registrarGasto(s: Sesion, g: Gasto, primera: boolean) {
    return this.db.tx(s.tenantId, (q) =>
      q(
        `INSERT INTO asistente_uso AS u (tenant_id, mes, consultas, tokens_entrada, tokens_salida, tokens_cache_lectura, tokens_cache_escritura, usd)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (tenant_id, mes) DO UPDATE SET consultas = u.consultas + EXCLUDED.consultas, tokens_entrada = u.tokens_entrada + EXCLUDED.tokens_entrada,
           tokens_salida = u.tokens_salida + EXCLUDED.tokens_salida, tokens_cache_lectura = u.tokens_cache_lectura + EXCLUDED.tokens_cache_lectura,
           tokens_cache_escritura = u.tokens_cache_escritura + EXCLUDED.tokens_cache_escritura, usd = u.usd + EXCLUDED.usd`,
        [s.tenantId, mesActual(), primera ? 1 : 0, g.entrada, g.salida, g.cacheLectura, g.cacheEscritura, g.usd.toFixed(6)],
      ),
    );
  }

  private async historial(s: Sesion, id: string): Promise<BetaMessageParam[]> {
    const filas = await this.db.tx(s.tenantId, (q) => q<{ rol: 'user' | 'assistant'; contenido: BetaContentBlockParam[] }>('SELECT rol, contenido FROM asistente_mensajes WHERE conversacion_id = $1 ORDER BY id', [id]));
    return filas.map((m) => ({ role: m.rol, content: m.rol === 'assistant' ? reenviable(m.contenido) : m.contenido }));
  }

  private guardar(q: Q, s: Sesion, id: string, rol: 'user' | 'assistant', contenido: unknown[], x: { texto?: string | null; partes?: Parte[]; modelo?: string }) {
    return q('INSERT INTO asistente_mensajes (tenant_id, conversacion_id, rol, contenido, texto, adjuntos, modelo) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
      s.tenantId, id, rol, JSON.stringify(contenido), x.texto ?? null, x.partes?.length ? JSON.stringify(x.partes) : null, x.modelo ?? null,
    ]);
  }

  /** De un error de la API de Claude se anota solo qué fue: su mensaje puede traer parte de lo enviado. */
  private anotarFalla(e: unknown) {
    if (e instanceof Anthropic.APIError) this.log.warn(`La API de Claude falló: ${e.constructor.name} ${e.status ?? ''} ${e.type ?? ''} ${e.requestID ?? ''}`.trimEnd());
    else if (e instanceof Anthropic.AnthropicError) this.log.warn(`El cliente de Claude falló: ${e.constructor.name}`);
    else this.log.error(`La respuesta falló: ${(e as Error).message}`, (e as Error).stack);
  }
}
