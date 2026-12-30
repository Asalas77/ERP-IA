import type { Permiso } from '../permisos/catalogo';

export const TIPOS_CORREO = ['documento', 'cotizacion', 'orden_compra', 'estado_cuenta', 'aviso_cobranza', 'alerta', 'solicitud_cotizacion'] as const;
export type TipoCorreo = (typeof TIPOS_CORREO)[number];

/** Los que una persona envía desde un documento. Los avisos salen de la cobranza y las alertas, de quien las creó. */
export const TIPOS_DOCUMENTO = ['documento', 'cotizacion', 'orden_compra', 'estado_cuenta'] as const;
export type TipoDocumento = (typeof TIPOS_DOCUMENTO)[number];

/** Los que tienen un texto que la empresa puede cambiar. La solicitud de cotización se envía desde su cotización, a cada proveedor. */
export const TIPOS_PLANTILLA = [...TIPOS_DOCUMENTO, 'solicitud_cotizacion'] as const;
export type TipoPlantilla = (typeof TIPOS_PLANTILLA)[number];

/** Quien ve el documento puede enviarlo y ver sus envíos. Las alertas propias no son un documento: las ve quien revisa la auditoría. */
export const PERMISO_CORREO: Record<TipoCorreo, Permiso> = {
  documento: 'documentos.leer', cotizacion: 'ventas.crear', orden_compra: 'compras.ver', estado_cuenta: 'cobranza.ver', aviso_cobranza: 'cobranza.ver', alerta: 'auditoria.ver', solicitud_cotizacion: 'compras.editar',
};

export interface TextoCorreo {
  asunto: string;
  mensaje: string;
}

/** Textos con que parte cada empresa. Lo que va entre llaves se completa al preparar el correo. */
export const PLANTILLAS: Record<TipoPlantilla, TextoCorreo & { nombre: string; variables: string[] }> = {
  documento: {
    nombre: 'Documentos tributarios',
    variables: ['cliente', 'empresa', 'numero', 'total', 'vence', 'saldo'],
    asunto: 'Documento N° {numero} de {empresa}',
    mensaje: 'Hola, {cliente}:\n\nTe enviamos adjunto el documento tributario N° {numero}, por {total}.\n\nSi tienes alguna duda, responde este correo.\n\nSaludos,\n{empresa}',
  },
  cotizacion: {
    nombre: 'Cotizaciones',
    variables: ['cliente', 'empresa', 'numero', 'total', 'vence'],
    asunto: 'Cotización N° {numero} de {empresa}',
    mensaje: 'Hola, {cliente}:\n\nTe enviamos adjunta la cotización N° {numero}, por {total}. Los precios valen hasta el {vence}.\n\nPara confirmar o resolver dudas, responde este correo.\n\nSaludos,\n{empresa}',
  },
  orden_compra: {
    nombre: 'Órdenes de compra',
    variables: ['cliente', 'empresa', 'numero', 'total', 'vence'],
    asunto: 'Orden de compra N° {numero} de {empresa}',
    mensaje: 'Hola, {cliente}:\n\nTe enviamos adjunta la orden de compra N° {numero}, por {total} netos.\n\nPor favor confirma que la recibiste y cuándo la despachas. Indica el número de la orden en tu factura.\n\nSaludos,\n{empresa}',
  },
  estado_cuenta: {
    nombre: 'Estados de cuenta',
    variables: ['cliente', 'empresa', 'saldo', 'vence'],
    asunto: 'Tu estado de cuenta con {empresa}',
    mensaje: 'Hola, {cliente}:\n\nTe enviamos adjunto tu estado de cuenta. El saldo por pagar es {saldo}.\n\nSi ya pagaste algo que aparece pendiente, envíanos el comprobante respondiendo este correo.\n\nSaludos,\n{empresa}',
  },
  solicitud_cotizacion: {
    nombre: 'Solicitudes de cotización',
    variables: ['cliente', 'empresa', 'numero', 'vence'],
    asunto: 'Solicitud de cotización N° {numero} de {empresa}',
    mensaje: 'Hola, {cliente}:\n\nTe pedimos cotizar lo que va en el archivo adjunto (N° {numero}). Necesitamos tu respuesta antes del: {vence}.\n\nIndica precio neto, cantidad que puedes entregar, plazo de entrega y hasta cuándo vale tu oferta. Responde este correo.\n\nSaludos,\n{empresa}',
  },
};

const VARIABLE = /\{([^{}]*)\}/g;

/** Lo que está entre llaves y no se puede usar en ese texto. */
export const variablesDesconocidas = (texto: string, variables: readonly string[]): string[] => [...new Set([...texto.matchAll(VARIABLE)].map((m) => m[1]).filter((v) => !variables.includes(v)))];

/** Por qué un texto no se puede guardar, o null si sirve. */
export function errorPlantilla(t: TextoCorreo, variables: readonly string[]): string | null {
  const malas = variablesDesconocidas(`${t.asunto}\n${t.mensaje}`, variables);
  if (!malas.length) return null;
  return `No existe ${malas.map((v) => `{${v}}`).join(', ')}. Puedes usar ${variables.map((v) => `{${v}}`).join(', ')}`;
}

/** Cambia cada variable por lo que diga `valor` y pasa lo demás por `texto`. Lo que se escribe en su lugar no se vuelve a revisar. */
export function completar(plantilla: string, valor: (variable: string) => string | undefined, texto: (t: string) => string = (t) => t): string {
  let desde = 0;
  let r = '';
  for (const m of plantilla.matchAll(VARIABLE)) {
    r += texto(plantilla.slice(desde, m.index)) + (valor(m[1]) ?? texto(m[0]));
    desde = m.index + m[0].length;
  }
  return r + texto(plantilla.slice(desde));
}

/** En una sola línea: un asunto con saltos podría agregar cabeceras al correo. */
export const enUnaLinea = (texto: string) => texto.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/ {2,}/g, ' ').trim();
