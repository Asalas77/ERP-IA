import { Injectable } from '@nestjs/common';
import { createTransport } from 'nodemailer';

export interface Correo {
  para: string;
  asunto: string;
  texto: string;
}

/** Dirección pública de la web para los enlaces de los correos. Nunca sale de la petición: quien la hace podría falsearla. */
export const urlWeb = (entorno: NodeJS.ProcessEnv = process.env) =>
  (entorno.WEB_URL || (entorno.CORS_ORIGIN ?? '').split(',')[0]).trim().replace(/\/+$/, '');

/**
 * Envío de correos por SMTP, con el proveedor que elija quien instala (SMTP_URL y CORREO_REMITENTE). Sin configurar, la
 * app funciona igual y no ofrece lo que depende del correo.
 */
@Injectable()
export class CorreoService {
  get disponible(): boolean {
    return Boolean(process.env.SMTP_URL && process.env.CORREO_REMITENTE && urlWeb());
  }

  async enviar(c: Correo): Promise<void> {
    const transporte = createTransport({ url: process.env.SMTP_URL, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 });
    try {
      await transporte.sendMail({ from: process.env.CORREO_REMITENTE, to: { name: '', address: c.para }, subject: c.asunto, text: c.texto });
    } finally {
      transporte.close();
    }
  }
}
