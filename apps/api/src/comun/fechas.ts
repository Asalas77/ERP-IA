/** Fecha de hoy en Chile como AAAA-MM-DD (el servidor puede estar en otra zona horaria). */
export const hoyEnChile = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());

/** AAAA-MM-DD de una columna date o timestamptz (PGlite entrega las date como medianoche UTC). */
export const fechaIso = (f: Date | string | null): string | null =>
  f === null ? null : f instanceof Date ? f.toISOString().slice(0, 10) : String(f).slice(0, 10);

/** Suma días a una fecha AAAA-MM-DD, sin pasar por la zona horaria. */
export function sumarDias(fecha: string, dias: number): string {
  const d = new Date(`${fecha}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

/** Días entre dos fechas AAAA-MM-DD (positivo si `hasta` es posterior). */
export function diasEntre(desde: string, hasta: string): number {
  return Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86_400_000);
}
