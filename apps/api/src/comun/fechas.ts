/** Fecha de hoy en Chile como AAAA-MM-DD (el servidor puede estar en otra zona horaria). */
export const hoyEnChile = (momento: Date = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(momento);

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

/** Minutos que Chile está adelantado respecto de UTC en ese instante (negativo: -180 o -240). */
function desfaseChile(instante: Date): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Santiago', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    })
      .formatToParts(instante)
      .map((x) => [x.type, Number(x.value)]),
  );
  const local = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((local - Math.floor(instante.getTime() / 1000) * 1000) / 60_000);
}

/** Próximo instante (posterior a `desde`) en que en Chile son las `hora`:00. */
export function proximaHoraEnChile(hora: number, desde: Date = new Date()): Date {
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(desde);
  for (const fecha of [hoy, sumarDias(hoy, 1), sumarDias(hoy, 2)]) {
    const comoUtc = Date.parse(`${fecha}T${String(hora).padStart(2, '0')}:00:00Z`);
    // El desfase se calcula en el propio instante buscado, por si entre medio cambia el horario de verano.
    const instante = new Date(comoUtc - desfaseChile(new Date(comoUtc)) * 60_000);
    if (instante.getTime() > desde.getTime()) return instante;
  }
  return new Date(desde.getTime() + 86_400_000);
}

/** Instante en que en Chile son las `hora`:00 del día `fecha` (AAAA-MM-DD). */
export function instanteEnChile(fecha: string, hora: number): Date {
  const comoUtc = Date.parse(`${fecha}T${String(hora).padStart(2, '0')}:00:00Z`);
  return new Date(comoUtc - desfaseChile(new Date(comoUtc)) * 60_000);
}
