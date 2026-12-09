import { createHash } from 'node:crypto';

/**
 * Lectura de cartolas bancarias. El navegador lee el archivo (CSV o Excel) y manda todas las celdas como texto; aquí
 * se detecta la fila de encabezados y el formato por los alias de las columnas, y se leen fechas y montos chilenos.
 * Es puro: no toca la base de datos.
 */

export type FormatoCartola = 'bancoestado' | 'chile' | 'santander' | 'bci' | 'scotiabank' | 'itau' | 'generico';

export interface MovimientoCartola {
  /** Número de fila en el archivo (desde 1). */
  fila: number;
  fecha: string;
  glosa: string;
  documento: string | null;
  /** Positivo = abono, negativo = cargo. */
  monto: number;
  saldo: number | null;
}

export interface ResultadoCartola {
  formato: FormatoCartola;
  movimientos: MovimientoCartola[];
  ignoradas: { fila: number; motivo: string }[];
}

type Columna = 'fecha' | 'glosa' | 'documento' | 'cargo' | 'abono' | 'monto' | 'saldo' | 'canal';

/** Encabezados normalizados (minúsculas, sin tildes ni signos) que corresponden a cada columna. */
const ALIAS: Record<Columna, string[]> = {
  fecha: ['fecha', 'fecha movimiento', 'fecha mov', 'fecha operacion', 'fecha contable', 'fecha transaccion', 'dia'],
  glosa: [
    'descripcion', 'detalle', 'glosa', 'detalle glosa', 'concepto', 'descripcion movimiento', 'movimiento', 'detalle movimiento',
    'descripcion del movimiento', 'transaccion', 'descripcion operacion',
  ],
  documento: [
    'n documento', 'no documento', 'nro documento', 'numero documento', 'n docto', 'no docto', 'nro docto', 'documento', 'docto',
    'n operacion', 'nro operacion', 'numero operacion', 'numero de operacion', 'n de documento', 'numero de documento', 'serie',
  ],
  cargo: ['cargos', 'cargo', 'cargos clp', 'debito', 'debitos', 'giros', 'cargos $', 'monto cargo', 'retiros', 'egresos'],
  abono: ['abonos', 'abono', 'abonos clp', 'credito', 'creditos', 'depositos', 'abonos $', 'monto abono', 'ingresos'],
  monto: ['monto', 'importe', 'monto $', 'monto clp', 'valor'],
  saldo: ['saldo', 'saldo clp', 'saldo diario', 'saldo contable', 'saldo disponible', 'saldo $'],
  canal: ['canal o sucursal', 'sucursal', 'canal', 'oficina'],
};

const NOMBRES_BANCO: [FormatoCartola, RegExp][] = [
  ['bancoestado', /banco\s*estado|bancoestado/],
  ['chile', /banco de chile|bancochile|banco edwards/],
  ['santander', /santander/],
  ['bci', /\bbci\b|banco de credito e inversiones/],
  ['scotiabank', /scotiabank|scotia/],
  ['itau', /\bitau\b/],
];

/** Minúsculas, sin tildes, sin signos ni "(CLP)" entre paréntesis convertidos a palabra. */
export function normalizarEncabezado(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/n[°º]/g, 'n ')
    .replace(/[()/.:#\-_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function columnasDe(fila: string[]): Partial<Record<Columna, number>> {
  const col: Partial<Record<Columna, number>> = {};
  fila.forEach((celda, i) => {
    const h = normalizarEncabezado(celda ?? '');
    if (!h) return;
    for (const [nombre, alias] of Object.entries(ALIAS) as [Columna, string[]][]) {
      if (col[nombre] === undefined && alias.includes(h)) {
        col[nombre] = i;
        return;
      }
    }
  });
  return col;
}

const esEncabezado = (c: Partial<Record<Columna, number>>) =>
  c.fecha !== undefined && (c.monto !== undefined || (c.cargo !== undefined && c.abono !== undefined));

function detectarFormato(filasPrevias: string[][], encabezado: string[], c: Partial<Record<Columna, number>>): FormatoCartola {
  const textoPrevio = normalizarEncabezado(filasPrevias.flat().join(' '));
  for (const [formato, patron] of NOMBRES_BANCO) if (patron.test(textoPrevio)) return formato;
  const hs = encabezado.map((h) => normalizarEncabezado(h ?? ''));
  if (c.canal !== undefined && hs.some((h) => h.endsWith('clp'))) return 'chile';
  if (hs.some((h) => h === 'detalle glosa' || h === 'n docto' || h === 'no docto') || (c.monto !== undefined && hs.includes('detalle'))) return 'santander';
  if (hs.includes('n documento') && c.cargo !== undefined && c.abono !== undefined && hs.includes('descripcion')) return 'bancoestado';
  if (hs.includes('fecha contable')) return 'bci';
  if (hs.includes('numero de operacion')) return 'itau';
  return 'generico';
}

/**
 * Monto en formato chileno: "$ 1.234.567", "-1.234", "(1.234)", "1.234,50" o el número que entrega Excel ("1234.5").
 * Devuelve null si la celda no es un monto; '' o '-' cuentan como 0.
 */
export function parsearMonto(texto: string | null | undefined): number | null {
  let t = String(texto ?? '').trim();
  if (!t || t === '-' || t === '$') return 0;
  let negativo = false;
  if (/^\(.*\)$/.test(t)) {
    negativo = true;
    t = t.slice(1, -1);
  }
  t = t.replace(/\$|clp|\s/gi, '');
  if (t.startsWith('-')) {
    negativo = !negativo;
    t = t.slice(1);
  } else if (t.endsWith('-')) {
    negativo = !negativo;
    t = t.slice(0, -1);
  } else if (t.startsWith('+')) {
    t = t.slice(1);
  }
  if (!t) return 0;
  let valor: number;
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) valor = Number(t.replace(/\./g, '').replace(',', '.'));
  else if (/^\d+,\d+$/.test(t)) valor = Number(t.replace(',', '.'));
  else if (/^\d+(\.\d+)?$/.test(t)) valor = Number(t);
  else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) valor = Number(t.replace(/,/g, ''));
  else return null;
  if (!Number.isFinite(valor)) return null;
  const r = Math.round(valor);
  return negativo ? -r : r;
}

const dosDigitos = (n: number) => String(n).padStart(2, '0');

function fechaValida(anio: number, mes: number, dia: number): string | null {
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31 || anio < 1990 || anio > 2100) return null;
  const d = new Date(Date.UTC(anio, mes - 1, dia));
  if (d.getUTCMonth() !== mes - 1) return null;
  return `${anio}-${dosDigitos(mes)}-${dosDigitos(dia)}`;
}

/**
 * Fecha en los formatos de las cartolas: dd/mm/aaaa, dd-mm-aaaa, dd/mm/aa, aaaa-mm-dd, dd/mm (con el año indicado) o
 * número serial de Excel. Devuelve AAAA-MM-DD o null.
 */
export function parsearFecha(texto: string | null | undefined, anio: number): string | null {
  const t = String(texto ?? '').trim();
  if (!t) return null;
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/.exec(t);
  if (m) return fechaValida(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?:\s.*)?$/.exec(t);
  if (m) {
    const a = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return fechaValida(a, Number(m[2]), Number(m[1]));
  }
  m = /^(\d{1,2})[-/.](\d{1,2})$/.exec(t);
  if (m) return fechaValida(anio, Number(m[2]), Number(m[1]));
  if (/^\d{5}(\.\d+)?$/.test(t)) {
    const serial = Math.floor(Number(t));
    if (serial < 20000 || serial > 80000) return null;
    // Excel cuenta los días desde el 30-12-1899 (con su 29-02-1900 inexistente ya compensado en esa base).
    return new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000).toISOString().slice(0, 10);
  }
  return null;
}

/** Año que aparece en las filas previas al encabezado (por ejemplo, "Período: 01/12/2026 al 31/12/2026"). */
function anioDelArchivo(previas: string[][], porDefecto: number): number {
  const m = /\b(20\d{2})\b/.exec(previas.flat().join(' '));
  return m ? Number(m[1]) : porDefecto;
}

/** Lee la cartola. `anio` se usa en las fechas sin año si el archivo no indica otro. */
export function parsearCartola(filas: string[][], opciones: { anio: number }): ResultadoCartola {
  const indice = filas.findIndex((f) => esEncabezado(columnasDe(f ?? [])));
  if (indice < 0) {
    throw new Error('No se encontró la fila de encabezados: la cartola debe tener una columna de fecha y una de monto, o de cargos y abonos');
  }
  const encabezado = filas[indice];
  const c = columnasDe(encabezado);
  const previas = filas.slice(0, indice);
  const formato = detectarFormato(previas, encabezado, c);
  const anio = anioDelArchivo(previas, opciones.anio);
  const movimientos: MovimientoCartola[] = [];
  const ignoradas: { fila: number; motivo: string }[] = [];
  const celda = (f: string[], col: number | undefined) => (col === undefined ? '' : String(f[col] ?? '').trim());

  for (let i = indice + 1; i < filas.length; i++) {
    const f = filas[i] ?? [];
    const numeroFila = i + 1;
    if (f.every((x) => !String(x ?? '').trim())) continue;
    const textoFecha = celda(f, c.fecha);
    const fecha = parsearFecha(textoFecha, anio);
    if (!fecha) {
      ignoradas.push({ fila: numeroFila, motivo: textoFecha ? `La fecha "${textoFecha.slice(0, 30)}" no es válida` : 'Sin fecha' });
      continue;
    }
    let monto: number | null;
    if (c.monto !== undefined) {
      monto = parsearMonto(celda(f, c.monto));
    } else {
      const cargo = parsearMonto(celda(f, c.cargo));
      const abono = parsearMonto(celda(f, c.abono));
      monto = cargo === null || abono === null ? null : Math.abs(abono) - Math.abs(cargo);
    }
    if (monto === null) {
      ignoradas.push({ fila: numeroFila, motivo: 'El monto no es válido' });
      continue;
    }
    if (monto === 0) {
      ignoradas.push({ fila: numeroFila, motivo: 'Sin monto' });
      continue;
    }
    const textoSaldo = celda(f, c.saldo);
    const saldo = textoSaldo ? parsearMonto(textoSaldo) : null;
    const glosa = celda(f, c.glosa).replace(/\s+/g, ' ').slice(0, 300);
    const documento = celda(f, c.documento).slice(0, 60) || null;
    movimientos.push({ fila: numeroFila, fecha, glosa, documento, monto, saldo });
  }
  return { formato, movimientos, ignoradas };
}

/** Glosa para la huella: minúsculas, sin tildes y con los espacios colapsados. */
const glosaHuella = (glosa: string) => normalizarEncabezado(glosa);

/**
 * Huella de cada movimiento: sha256(cuenta|fecha|monto|glosa|documento|n), donde n es el ordinal entre filas
 * idénticas del mismo archivo. Así dos movimientos iguales del mismo día no se fusionan y reimportar no duplica.
 */
export function huellas(cuentaId: string, movimientos: Pick<MovimientoCartola, 'fecha' | 'monto' | 'glosa' | 'documento'>[]): string[] {
  const vistos = new Map<string, number>();
  return movimientos.map((m) => {
    const base = [cuentaId, m.fecha, m.monto, glosaHuella(m.glosa), m.documento ?? ''].join('|');
    const n = (vistos.get(base) ?? 0) + 1;
    vistos.set(base, n);
    return createHash('sha256').update(`${base}|${n}`).digest('hex');
  });
}
