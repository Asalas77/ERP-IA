import type { NextFunction, Request, Response } from 'express';

export const RUTA_WEBHOOKS_ENTRANTES = '/api/integracion/v1/webhooks';
const MAXIMO = 1024 * 1024;

/**
 * Los webhooks entrantes se verifican con la firma del cuerpo exacto que llegó, así que esa ruta no pasa por el
 * parser JSON: deja el cuerpo crudo (Buffer) en req.body, hasta 1 MB. Se registra antes del parser JSON, que ve
 * req._body y no lo vuelve a leer.
 */
export function cuerpoCrudoWebhooks(req: Request, res: Response, siguiente: NextFunction) {
  if (req.method !== 'POST' || req.path.replace(/\/+$/, '') !== RUTA_WEBHOOKS_ENTRANTES) return siguiente();
  const declarado = Number(req.headers['content-length'] ?? 0);
  if (declarado > MAXIMO) {
    res.status(413).json({ estado: 413, mensaje: 'La petición es demasiado grande' });
    req.resume();
    return;
  }
  const partes: Buffer[] = [];
  let total = 0;
  let cortado = false;
  req.on('data', (parte: Buffer) => {
    if (cortado) return;
    total += parte.length;
    if (total > MAXIMO) {
      cortado = true;
      res.status(413).json({ estado: 413, mensaje: 'La petición es demasiado grande' });
      return;
    }
    partes.push(parte);
  });
  req.on('end', () => {
    if (cortado) return;
    (req as any).body = Buffer.concat(partes);
    (req as any)._body = true;
    siguiente();
  });
  req.on('error', (e) => {
    if (!cortado) siguiente(e);
  });
}
