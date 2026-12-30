import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Cifrado de la API key de API_SII de cada empresa con AES-256-GCM (mismo esquema que CRMV).
 * La clave maestra es FACTURACION_MASTER_KEY (32 bytes en base64). El texto cifrado queda atado a la empresa con
 * datos autenticados (AAD): copiado a otra empresa, no se puede descifrar. Formato: v1:<iv>:<tag>:<cifrado>.
 */
const VERSION = 'v1';

export function claveMaestra(valor: string | undefined = process.env.FACTURACION_MASTER_KEY): Buffer {
  if (!valor) throw new Error('Falta FACTURACION_MASTER_KEY en el servidor (32 bytes en base64)');
  const clave = Buffer.from(valor.trim(), 'base64');
  if (clave.length !== 32) throw new Error('FACTURACION_MASTER_KEY debe tener exactamente 32 bytes en base64');
  return clave;
}

export function cifrar(texto: string, tenantId: string, clave: Buffer = claveMaestra()): string {
  const iv = randomBytes(12);
  const cifrador = createCipheriv('aes-256-gcm', clave, iv);
  cifrador.setAAD(Buffer.from(tenantId, 'utf8'));
  const cifrado = Buffer.concat([cifrador.update(texto, 'utf8'), cifrador.final()]);
  return [VERSION, iv.toString('base64'), cifrador.getAuthTag().toString('base64'), cifrado.toString('base64')].join(':');
}

export function descifrar(valor: string, tenantId: string, clave: Buffer = claveMaestra(), que = 'la API key de facturación'): string {
  const [version, iv, tag, cifrado] = valor.split(':');
  if (version !== VERSION || !iv || !tag || cifrado === undefined) throw new Error('Secreto cifrado con formato desconocido');
  const descifrador = createDecipheriv('aes-256-gcm', clave, Buffer.from(iv, 'base64'));
  descifrador.setAAD(Buffer.from(tenantId, 'utf8'));
  descifrador.setAuthTag(Buffer.from(tag, 'base64'));
  try {
    return Buffer.concat([descifrador.update(Buffer.from(cifrado, 'base64')), descifrador.final()]).toString('utf8');
  } catch {
    throw new Error(`No se pudo descifrar ${que} (¿cambió FACTURACION_MASTER_KEY?)`);
  }
}
