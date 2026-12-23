import Anthropic from '@anthropic-ai/sdk';
import { Injectable, Logger } from '@nestjs/common';
import { ELEGIBLES, MODELO } from './modelos';

const DIRECCION = 'https://api.anthropic.com';

/**
 * El cliente de la API de Claude, o null si el servidor no tiene credencial. La clave y la dirección van explícitas: en
 * un computador de desarrollo, las variables ANTHROPIC_* pueden ser de otra herramienta.
 */
@Injectable()
export class ClienteIA {
  private readonly log = new Logger('Asistente');
  readonly modelo: string;
  cliente: Anthropic | null;

  constructor() {
    // El SDK las lee aunque se le pasen la clave y la dirección. La API no las usa para nada más.
    for (const ajena of ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS']) delete process.env[ajena];
    const pedido = process.env.ASISTENTE_MODELO?.trim() || MODELO;
    if (!ELEGIBLES.includes(pedido)) this.log.warn(`ASISTENTE_MODELO no es uno de ${ELEGIBLES.join(', ')}: se usa ${MODELO}`);
    this.modelo = ELEGIBLES.includes(pedido) ? pedido : MODELO;
    this.cliente = this.crear();
  }

  private crear(): Anthropic | null {
    // Sin logs del SDK: en modo detallado escribiría los datos consultados.
    const opciones = { baseURL: DIRECCION, timeout: 60_000, logLevel: 'off' as const };
    const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
    try {
      if (process.env.ASISTENTE_CREDENCIAL === 'perfil' && process.env.NODE_ENV !== 'production') return new Anthropic({ ...opciones, apiKey: null, authToken: null });
      return apiKey ? new Anthropic({ ...opciones, apiKey, authToken: null }) : null;
    } catch {
      this.log.warn('No se pudo preparar la credencial del asistente: queda apagado');
      return null;
    }
  }
}

/** Qué decirle a la persona cuando falla la API de Claude, sin detalles internos. Null si el error no es de la API. */
export function traducirError(e: unknown): string | null {
  if (e instanceof Anthropic.APIUserAbortError || e instanceof Anthropic.APIConnectionTimeoutError) return 'La respuesta demoró demasiado. Prueba con una pregunta más acotada.';
  if (e instanceof Anthropic.APIConnectionError) return 'No hay conexión con el servicio de inteligencia artificial. Inténtalo en unos minutos.';
  if (e instanceof Anthropic.CredentialsError) return 'La credencial del asistente no es válida. Avisa a quien administra el servidor.';
  if (!(e instanceof Anthropic.APIError)) return e instanceof Anthropic.AnthropicError ? 'La respuesta llegó incompleta. Pregunta de nuevo.' : null;
  // Un error a mitad de la respuesta trae tipo, pero no estado.
  if (e.status === 401 || e.status === 403 || e.type === 'authentication_error' || e.type === 'permission_error') return 'La credencial del asistente no es válida. Avisa a quien administra el servidor.';
  if (e.status === 402 || e.type === 'billing_error') return 'La cuenta de inteligencia artificial del servidor no tiene saldo. Avisa a quien administra el servidor.';
  if (e.status === 429 || e.type === 'rate_limit_error') return 'El asistente está recibiendo demasiadas preguntas. Espera un minuto y prueba de nuevo.';
  if (e.status === 529 || e.type === 'overloaded_error') return 'El servicio de inteligencia artificial está saturado. Inténtalo en unos minutos.';
  if (e.status === 400 || e.status === 413 || e.type === 'invalid_request_error') return 'No pude continuar esta conversación. Empieza una nueva.';
  return 'El servicio de inteligencia artificial falló. Inténtalo en unos minutos.';
}
