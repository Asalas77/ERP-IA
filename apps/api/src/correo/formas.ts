import type { TipoCorreo } from './plantillas';

export interface CorreoEnviado {
  id: string;
  tipo: TipoCorreo;
  documentoId: string | null;
  para: string[];
  cc: string[];
  asunto: string;
  mensaje: string;
  adjuntos: string[];
  estado: 'pendiente' | 'enviado' | 'fallido';
  intentos: number;
  error: string | null;
  /** Lo envió la app sola, sin que nadie lo pidiera. */
  automatico: boolean;
  /** Nombre de quien lo envió. */
  creadoPor: string | null;
  creadoEn: string;
  enviadoEn: string | null;
}

export const CORREO_SQL = `SELECT co.*, co.desde::text AS desde_texto, co.hasta::text AS hasta_texto, u.nombre AS creado_por_nombre FROM correos_enviados co LEFT JOIN usuarios u ON u.id = co.creado_por`;

export const aCorreo = (c: Record<string, any>): CorreoEnviado => ({
  id: c.id, tipo: c.tipo, documentoId: c.documento_id ?? null, para: c.para, cc: c.cc, asunto: c.asunto, mensaje: c.mensaje, adjuntos: c.adjuntos, estado: c.estado, intentos: Number(c.intentos),
  error: c.error ?? null, automatico: c.automatico, creadoPor: c.creado_por_nombre ?? null, creadoEn: new Date(c.creado_en).toISOString(), enviadoEn: c.enviado_en ? new Date(c.enviado_en).toISOString() : null,
});
