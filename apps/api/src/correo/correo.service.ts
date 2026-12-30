import { Injectable } from '@nestjs/common';
import { createTransport } from 'nodemailer';

export interface Correo {
  para: string;
  asunto: string;
  texto: string;
}

export interface Adjunto {
  nombre: string;
  tipo: string;
  contenido: Buffer;
}

/** Un correo de una empresa: sale de la dirección de la instalación, con el nombre de la empresa. */
export interface CorreoEmpresa {
  /** Identifica el mensaje: si llegara dos veces, los programas de correo lo muestran una. */
  id: string;
  empresa: string;
  responderA: string | null;
  para: string[];
  cc: string[];
  asunto: string;
  texto: string;
  html: string;
  adjuntos: Adjunto[];
  /** Nadie lo pidió: se marca para que no le contesten las respuestas automáticas. */
  automatico: boolean;
}

/** Por qué no salió un correo, dicho para quien lo envió, y qué se puede hacer. */
export class ErrorEntrega extends Error {
  constructor(
    mensaje: string,
    /** definitivo: no sirve reintentar. dudoso: quizás salió, así que no se reintenta solo. */
    readonly tipo: 'temporal' | 'definitivo' | 'dudoso',
    /** Para el registro del servidor: sin direcciones de personas. */
    readonly codigo: string,
  ) {
    super(mensaje);
  }
}

export const ENVIO_DUDOSO = 'El envío se cortó a la mitad y no sabemos si llegó: pregúntale a quien debía recibirlo antes de volver a intentarlo';

/** Dirección pública de la web para los enlaces de los correos. Nunca sale de la petición: quien la hace podría falsearla. */
export const urlWeb = (entorno: NodeJS.ProcessEnv = process.env) =>
  (entorno.WEB_URL || (entorno.CORS_ORIGIN ?? '').split(',')[0]).trim().replace(/\/+$/, '');

export const correoDisponible = (): boolean => Boolean(process.env.SMTP_URL && process.env.CORREO_REMITENTE && urlWeb());

/** Solo la dirección de CORREO_REMITENTE, que puede venir como «ERP-IA <no-responder@ejemplo.cl>». */
export const direccionRemitente = (): string => {
  const valor = (process.env.CORREO_REMITENTE ?? '').trim();
  return /<([^<>]+)>\s*$/.exec(valor)?.[1].trim() ?? valor;
};

/** Fallas anteriores a entregar el mensaje: es seguro que no salió. */
const ANTES_DE_ENTREGAR = ['EDNS', 'EAUTH', 'ETLS', 'ENOAUTH', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'CONNECT_TIMEOUT', 'GREETING_TIMEOUT'];

/** Traduce un error de SMTP. `entregando`: ocurrió después de conectarse, mientras se pasaba el mensaje. */
export function traducirErrorSmtp(e: unknown, entregando: boolean): ErrorEntrega {
  const { code = '', originalCode = '', responseCode, response } = (e ?? {}) as { code?: string; originalCode?: string; responseCode?: number; response?: string };
  const codigo = [code || 'error', originalCode, responseCode].filter(Boolean).join(' ');
  // El texto del servidor ayuda a entender el rechazo («mailbox full»); va recortado y sin su código.
  const dijo = typeof response === 'string' ? response.replace(/^\d{3}[ -](\d\.\d+\.\d+ )?/, '').replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  if (code === 'EAUTH' || code === 'ENOAUTH') {
    return new ErrorEntrega('El servidor de correo no aceptó la clave de la instalación: avísale a quien administra ERP-IA', responseCode && responseCode >= 500 ? 'definitivo' : 'temporal', codigo);
  }
  if (responseCode && responseCode >= 500) return new ErrorEntrega(`El servidor de correo lo rechazó (${responseCode})${dijo ? `: ${dijo}` : ''}`, 'definitivo', codigo);
  if (responseCode) return new ErrorEntrega(`El servidor de correo no lo recibió por ahora (${responseCode})${dijo ? `: ${dijo}` : ''}`, 'temporal', codigo);
  if (code === 'EMESSAGE') return new ErrorEntrega('El correo con sus archivos pesa más de lo que acepta el servidor', 'definitivo', codigo);
  if (code === 'EENVELOPE') return new ErrorEntrega('Alguna de las direcciones no es válida', 'definitivo', codigo);
  if (!entregando || ANTES_DE_ENTREGAR.includes(code) || ANTES_DE_ENTREGAR.includes(originalCode)) return new ErrorEntrega('No se pudo conectar con el servidor de correo', 'temporal', codigo);
  return new ErrorEntrega(ENVIO_DUDOSO, 'dudoso', codigo);
}

/**
 * Envío de correos por SMTP, con el proveedor que elija quien instala (SMTP_URL y CORREO_REMITENTE). Sin configurar, la
 * app funciona igual y no ofrece lo que depende del correo.
 */
@Injectable()
export class CorreoService {
  get disponible(): boolean {
    return correoDisponible();
  }

  async enviar(c: Correo): Promise<void> {
    const transporte = this.transporte();
    try {
      await transporte.sendMail({ from: process.env.CORREO_REMITENTE, to: { name: '', address: c.para }, subject: c.asunto, text: c.texto });
    } finally {
      transporte.close();
    }
  }

  /**
   * Entrega un correo de una empresa. Primero prueba la conexión y la clave: si algo falla ahí, es seguro que el mensaje no
   * salió. Devuelve las direcciones que el servidor no quiso recibir, si aceptó las demás.
   */
  async entregar(c: CorreoEmpresa): Promise<{ rechazados: string[] }> {
    const transporte = this.transporte();
    const direccion = (address: string) => ({ name: '', address });
    const remitente = direccionRemitente();
    try {
      await transporte.verify().catch((e: unknown) => {
        throw traducirErrorSmtp(e, false);
      });
      const r = await transporte
        .sendMail({
          from: { name: c.empresa, address: remitente },
          ...(c.responderA ? { replyTo: direccion(c.responderA) } : {}),
          to: c.para.map(direccion),
          cc: c.cc.map(direccion),
          subject: c.asunto,
          text: c.texto,
          html: c.html,
          messageId: `<${c.id}@${remitente.split('@')[1] ?? 'erp-ia'}>`,
          attachments: c.adjuntos.map((a) => ({ filename: a.nombre, contentType: a.tipo, content: a.contenido })),
          ...(c.automatico ? { headers: { 'Auto-Submitted': 'auto-generated' } } : {}),
          // Todo va en memoria: el mensaje no puede pedir un archivo del servidor ni una dirección de internet.
          disableFileAccess: true,
          disableUrlAccess: true,
        })
        .catch((e: unknown) => {
          throw traducirErrorSmtp(e, true);
        });
      return { rechazados: r.rejected ?? [] };
    } finally {
      transporte.close();
    }
  }

  private transporte() {
    return createTransport({ url: process.env.SMTP_URL, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 });
  }
}
