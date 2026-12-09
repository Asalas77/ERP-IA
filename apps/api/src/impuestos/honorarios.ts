import { normalizarRut, parsearRut } from '@erpia/dominio';
import { normalizarEncabezado, parsearFecha, parsearMonto } from '../tesoreria/cartola';

/**
 * Lectura del informe «Boletas de honorarios electrónicas recibidas» del sitio del SII (Excel o CSV). El navegador
 * manda las celdas como texto; aquí se detecta el encabezado por los alias de las columnas. Es puro.
 */

export interface BoletaHonorarios {
  fila: number;
  folio: number;
  estado: 'vigente' | 'anulada';
  fecha: string | null;
  rut: string;
  nombre: string;
  sociedadProfesional: boolean;
  bruto: number;
  retenido: number;
  pagado: number;
}

export interface ResultadoHonorarios {
  boletas: BoletaHonorarios[];
  ignoradas: { fila: number; motivo: string }[];
  faltantes: string[];
}

type Columna = 'folio' | 'estado' | 'fecha' | 'rut' | 'nombre' | 'sociedad' | 'bruto' | 'retenido' | 'pagado';

const ALIAS: Record<Columna, string[]> = {
  folio: ['n boleta', 'nro boleta', 'no boleta', 'numero boleta', 'n de boleta', 'nro', 'n', 'folio'],
  estado: ['estado'],
  fecha: ['fecha', 'fecha boleta', 'fecha emision'],
  rut: ['rut emisor', 'rut'],
  nombre: ['nombre emisor', 'razon social', 'nombre', 'nombre o razon social', 'razon social emisor'],
  sociedad: ['soc prof', 'sociedad profesional', 'soc profesional'],
  bruto: ['brutos', 'honorario bruto', 'honorarios brutos', 'bruto', 'monto bruto', 'total honorarios'],
  retenido: ['retenido', 'retencion', 'monto retenido', 'impuesto retenido'],
  pagado: ['pagado', 'liquido', 'monto liquido', 'liquido a pagar', 'pagado liquido'],
};

const NOMBRES: Record<Columna, string> = {
  folio: 'N° Boleta', estado: 'Estado', fecha: 'Fecha', rut: 'Rut Emisor', nombre: 'Nombre Emisor', sociedad: 'Soc. Prof.', bruto: 'Brutos',
  retenido: 'Retenido', pagado: 'Pagado',
};

function columnasDe(fila: string[]): Partial<Record<Columna, number>> {
  const col: Partial<Record<Columna, number>> = {};
  const normalizados = fila.map((c) => normalizarEncabezado(String(c ?? '')));
  for (const [c, alias] of Object.entries(ALIAS) as [Columna, string[]][]) {
    for (const a of alias) {
      const i = normalizados.findIndex((h, j) => h === a && !Object.values(col).includes(j));
      if (i >= 0) {
        col[c] = i;
        break;
      }
    }
  }
  return col;
}

const esEncabezado = (c: Partial<Record<Columna, number>>) => c.folio !== undefined && c.rut !== undefined && c.bruto !== undefined;

/** Lee el informe. `anio` se usa en las fechas sin año. */
export function parsearHonorarios(filas: string[][], opciones: { anio: number }): ResultadoHonorarios {
  const indice = filas.findIndex((f) => esEncabezado(columnasDe(f ?? [])));
  if (indice < 0) {
    throw new Error('No se encontró la fila de encabezados: el informe debe tener las columnas N° Boleta, Rut Emisor y Brutos');
  }
  const c = columnasDe(filas[indice]);
  const faltantes = (Object.keys(NOMBRES) as Columna[]).filter((k) => c[k] === undefined).map((k) => NOMBRES[k]);
  const celda = (f: string[], col: number | undefined) => (col === undefined ? '' : String(f[col] ?? '').trim());
  const boletas: BoletaHonorarios[] = [];
  const ignoradas: { fila: number; motivo: string }[] = [];

  for (let i = indice + 1; i < filas.length; i++) {
    const f = filas[i] ?? [];
    const numero = i + 1;
    if (f.every((x) => !String(x ?? '').trim())) continue;
    const textoFolio = celda(f, c.folio).replace(/\./g, '');
    if (!/^\d{1,12}$/.test(textoFolio) || Number(textoFolio) <= 0) {
      ignoradas.push({ fila: numero, motivo: textoFolio ? `El número de boleta "${textoFolio.slice(0, 20)}" no es válido` : 'Sin número de boleta' });
      continue;
    }
    const textoRut = celda(f, c.rut);
    const rut = parsearRut(textoRut);
    if (!rut) {
      ignoradas.push({ fila: numero, motivo: textoRut ? `El RUT "${textoRut.slice(0, 20)}" no es válido` : 'Sin RUT del emisor' });
      continue;
    }
    const bruto = parsearMonto(celda(f, c.bruto));
    const retenido = parsearMonto(celda(f, c.retenido));
    const pagado = parsearMonto(celda(f, c.pagado));
    if (bruto === null || bruto <= 0 || retenido === null || pagado === null) {
      ignoradas.push({ fila: numero, motivo: 'Los montos no son válidos' });
      continue;
    }
    const textoFecha = celda(f, c.fecha);
    const fecha = parsearFecha(textoFecha, opciones.anio);
    const estado = /anul/i.test(celda(f, c.estado)) ? 'anulada' : 'vigente';
    if (!fecha && estado === 'vigente') {
      ignoradas.push({ fila: numero, motivo: textoFecha ? `La fecha "${textoFecha.slice(0, 30)}" no es válida` : 'Sin fecha' });
      continue;
    }
    const sociedad = normalizarEncabezado(celda(f, c.sociedad));
    boletas.push({
      fila: numero, folio: Number(textoFolio), estado, fecha, rut: normalizarRut(rut), nombre: celda(f, c.nombre).replace(/\s+/g, ' ').slice(0, 100),
      sociedadProfesional: ['si', 's', 'x', '1', 'true'].includes(sociedad), bruto, retenido: Math.abs(retenido), pagado: Math.abs(pagado),
    });
  }
  return { boletas, ignoradas, faltantes };
}
