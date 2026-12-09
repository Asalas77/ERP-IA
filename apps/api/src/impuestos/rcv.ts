import { normalizarRut, parsearRut } from '@erpia/dominio';
import { normalizarEncabezado, parsearFecha, parsearMonto } from '../tesoreria/cartola';

/**
 * Registro de Compras y Ventas (RCV) del SII: lectura del CSV que entrega el sitio del SII y cuadratura documento por
 * documento contra ERP-IA. Es puro: no toca la base de datos. El navegador lee el archivo y manda las celdas como texto.
 */

export type TipoRcv = 'compras' | 'ventas';
export const ESTADOS_RCV = ['registro', 'pendiente', 'reclamado', 'no_incluir'] as const;
export type EstadoRcv = (typeof ESTADOS_RCV)[number];

export interface RcvDoc {
  /** Fila del archivo (desde 1). */
  fila: number | null;
  tipoDte: number;
  rut: string | null;
  razonSocial: string | null;
  /** NULL en los resúmenes de boletas. */
  folio: number | null;
  /** Documentos que representa la fila: 1, o los de un resumen de boletas. */
  cantidad: number;
  fecha: string | null;
  exento: number;
  neto: number;
  /** Compras: IVA recuperable. Ventas: IVA. */
  iva: number;
  ivaNoRecuperable: number;
  total: number;
  estadoSii: EstadoRcv;
  mensaje?: string;
}

export interface ResultadoLecturaRcv {
  documentos: RcvDoc[];
  ignoradas: { fila: number; motivo: string }[];
  /** Columnas esperadas que el archivo no trae. */
  faltantes: string[];
}

type Columna = 'tipoDte' | 'rut' | 'razonSocial' | 'folio' | 'fecha' | 'exento' | 'neto' | 'iva' | 'ivaNoRecuperable' | 'total' | 'cantidad' | 'estado';

/** Encabezados normalizados (ver normalizarEncabezado) de cada columna. */
const ALIAS: Record<Columna, string[]> = {
  tipoDte: ['tipo doc', 'tipo documento', 'tipo dte', 'tipo docto', 'cod tipo doc', 'codigo tipo documento'],
  rut: ['rut proveedor', 'rut cliente', 'rut emisor', 'rut receptor', 'rut contraparte', 'rut'],
  razonSocial: ['razon social', 'razon social proveedor', 'razon social cliente', 'nombre', 'nombre o razon social'],
  folio: ['folio', 'folio documento', 'n documento', 'nro documento', 'numero documento', 'no documento'],
  fecha: ['fecha docto', 'fecha documento', 'fecha emision', 'fecha doc', 'fecha'],
  exento: ['monto exento', 'exento', 'mnt exento'],
  neto: ['monto neto', 'neto', 'mnt neto'],
  iva: ['monto iva recuperable', 'monto iva', 'iva recuperable', 'iva', 'mnt iva'],
  ivaNoRecuperable: ['monto iva no recuperable', 'iva no recuperable', 'monto iva no rec'],
  total: ['monto total', 'total', 'mnt total'],
  cantidad: ['total documentos', 'cantidad documentos', 'cantidad', 'nro documentos', 'n documentos', 'total docs'],
  estado: ['estado', 'estado sii', 'estado documento'],
};

/** Columnas que el SII entrega en cada RCV (para avisar las que falten). */
const ESPERADAS: Record<TipoRcv, [Columna, string][]> = {
  compras: [
    ['tipoDte', 'Tipo Doc'], ['rut', 'RUT Proveedor'], ['razonSocial', 'Razon Social'], ['folio', 'Folio'], ['fecha', 'Fecha Docto'],
    ['exento', 'Monto Exento'], ['neto', 'Monto Neto'], ['iva', 'Monto IVA Recuperable'], ['ivaNoRecuperable', 'Monto Iva No Recuperable'], ['total', 'Monto Total'],
  ],
  ventas: [
    ['tipoDte', 'Tipo Doc'], ['rut', 'Rut cliente'], ['razonSocial', 'Razon Social'], ['folio', 'Folio'], ['fecha', 'Fecha Docto'],
    ['exento', 'Monto Exento'], ['neto', 'Monto Neto'], ['iva', 'Monto IVA'], ['total', 'Monto total'],
  ],
};

export const BOLETAS = [39, 41];

function columnasDe(fila: string[]): Partial<Record<Columna, number>> {
  const col: Partial<Record<Columna, number>> = {};
  const usadas = new Set<number>();
  // Primero los alias más específicos de cada columna, para que "Monto IVA Recuperable" no lo tome "iva".
  const pares = (Object.entries(ALIAS) as [Columna, string[]][]).flatMap(([c, alias]) => alias.map((a) => ({ c, a })));
  const normalizados = fila.map((celda) => normalizarEncabezado(String(celda ?? '')));
  for (const { c, a } of pares.sort((x, y) => y.a.length - x.a.length)) {
    if (col[c] !== undefined) continue;
    const i = normalizados.findIndex((h, j) => h === a && !usadas.has(j));
    if (i >= 0) {
      col[c] = i;
      usadas.add(i);
    }
  }
  return col;
}

const esEncabezado = (c: Partial<Record<Columna, number>>) => c.tipoDte !== undefined && c.total !== undefined && (c.folio !== undefined || c.cantidad !== undefined);

function estadoDe(texto: string): EstadoRcv | null {
  const t = normalizarEncabezado(texto).replace(/\s+/g, '_');
  if (!t) return null;
  if (t.startsWith('registro') || t === 'registrado') return 'registro';
  if (t.startsWith('pendiente')) return 'pendiente';
  if (t.startsWith('reclamado') || t.startsWith('reclamo')) return 'reclamado';
  if (t.startsWith('no_incluir')) return 'no_incluir';
  return null;
}

/**
 * Lee el CSV del RCV. `periodo` (AAAA-MM) da el año de las fechas sin año; `estado` es el estado del RCV del archivo
 * (el SII entrega un archivo por estado) cuando no trae una columna de estado.
 */
export function parsearRcv(tipo: TipoRcv, filas: string[][], opciones: { periodo: string; estado?: EstadoRcv }): ResultadoLecturaRcv {
  const indice = filas.findIndex((f) => esEncabezado(columnasDe(f ?? [])));
  if (indice < 0) {
    throw new Error('No se encontró la fila de encabezados del RCV: el archivo debe tener las columnas Tipo Doc, Folio y Monto Total');
  }
  const c = columnasDe(filas[indice]);
  const faltantes = ESPERADAS[tipo].filter(([col]) => c[col] === undefined).map(([, nombre]) => nombre);
  const anio = Number(opciones.periodo.slice(0, 4));
  const celda = (f: string[], col: number | undefined) => (col === undefined ? '' : String(f[col] ?? '').trim());
  const monto = (f: string[], col: number | undefined) => Math.abs(parsearMonto(celda(f, col)) ?? 0);
  const documentos: RcvDoc[] = [];
  const ignoradas: { fila: number; motivo: string }[] = [];

  for (let i = indice + 1; i < filas.length; i++) {
    const f = filas[i] ?? [];
    const numero = i + 1;
    if (f.every((x) => !String(x ?? '').trim())) continue;
    const textoTipo = celda(f, c.tipoDte);
    const tipoDte = /^\d{1,3}$/.test(textoTipo) ? Number(textoTipo) : NaN;
    if (!Number.isInteger(tipoDte) || tipoDte <= 0) {
      ignoradas.push({ fila: numero, motivo: textoTipo ? `El tipo de documento "${textoTipo.slice(0, 30)}" no es válido` : 'Sin tipo de documento' });
      continue;
    }
    const textoFolio = celda(f, c.folio).replace(/\./g, '');
    const folio = /^\d{1,12}$/.test(textoFolio) && Number(textoFolio) > 0 ? Number(textoFolio) : null;
    const boleta = tipo === 'ventas' && BOLETAS.includes(tipoDte);
    if (folio === null && !boleta) {
      ignoradas.push({ fila: numero, motivo: 'Sin folio' });
      continue;
    }
    const textoRut = celda(f, c.rut);
    const rut = textoRut ? parsearRut(textoRut) : null;
    if (!boleta && !rut) {
      ignoradas.push({ fila: numero, motivo: textoRut ? `El RUT "${textoRut.slice(0, 20)}" no es válido` : 'Sin RUT' });
      continue;
    }
    const textoCantidad = celda(f, c.cantidad).replace(/\./g, '');
    const cantidad = boleta && folio === null ? (/^\d+$/.test(textoCantidad) ? Number(textoCantidad) : 1) : 1;
    const textoFecha = celda(f, c.fecha);
    const fecha = textoFecha ? parsearFecha(textoFecha, anio) : null;
    if (textoFecha && !fecha) {
      ignoradas.push({ fila: numero, motivo: `La fecha "${textoFecha.slice(0, 30)}" no es válida` });
      continue;
    }
    documentos.push({
      fila: numero, tipoDte, rut: rut ? normalizarRut(rut) : null, razonSocial: celda(f, c.razonSocial).replace(/\s+/g, ' ').slice(0, 200) || null,
      folio, cantidad, fecha,
      exento: monto(f, c.exento), neto: monto(f, c.neto), iva: monto(f, c.iva), ivaNoRecuperable: monto(f, c.ivaNoRecuperable), total: monto(f, c.total),
      estadoSii: estadoDe(celda(f, c.estado)) ?? opciones.estado ?? 'registro',
    });
  }
  return { documentos, ignoradas, faltantes };
}

/* ------------------------------------------------------------------------------------------------ cuadratura */

/** Documento del lado de ERP-IA: una compra (con su estado) o un documento emitido. */
export interface DocErp {
  id: string;
  tipoDte: number;
  rut: string | null;
  razonSocial: string | null;
  folio: number | null;
  fecha: string | null;
  exento: number;
  neto: number;
  /** IVA total (recuperable y no recuperable). */
  iva: number;
  total: number;
  estado: string;
  enlace: string | null;
  mensaje?: string;
}

/** Boleta emitida en ERP-IA (una por documento) para comparar con los resúmenes del RCV. */
export interface BoletaErp {
  tipoDte: number;
  fecha: string;
  iva: number;
  total: number;
}

export interface Diferencia {
  campo: string;
  sii: number | string | null;
  erp: number | string | null;
}

export interface ResultadoCuadratura {
  resumen: {
    sii: { cantidad: number; iva: number; total: number };
    erp: { cantidad: number; iva: number; total: number };
    coinciden: number;
    soloSii: number;
    soloErp: number;
    distintos: number;
  };
  soloSii: RcvDoc[];
  soloErp: DocErp[];
  distintos: { sii: RcvDoc; erp: DocErp; diferencias: Diferencia[]; mensaje?: string }[];
  boletas: { tipoDte: number; dia: string | null; sii: { cantidad: number; total: number }; erp: { cantidad: number; total: number } }[];
}

const MENSAJES = {
  compras: {
    soloSiiFactura: 'Factura que el SII tiene y tú no registraste: revísala en Compras (puede faltar sincronizar o hay que reclamarla)',
    soloSii: 'Documento que el SII tiene y tú no registraste: revísalo en Compras (puede faltar sincronizar o hay que reclamarlo)',
    soloErp: 'Está en ERP-IA y no en el RCV del SII: revisa que el proveedor lo haya enviado al SII o que el folio y el RUT estén bien',
    porRevisar: 'Acéptala o recházala antes de 8 días desde su recepción',
    distinto: 'Los montos no coinciden con los del SII: revisa el documento',
  },
  ventas: {
    soloSii: 'Documento que el SII registra y no está en ERP-IA: revisa si se emitió fuera del sistema',
    soloErp: 'Emitido en ERP-IA y no aparece en el RCV: revisa su envío al SII',
    distinto: 'Los montos no coinciden con los del SII: revisa el documento',
  },
};

const clave = (tipoDte: number, rut: string | null, folio: number | null) => `${tipoDte}|${rut ?? ''}|${folio ?? ''}`;
const signo = (tipoDte: number) => (tipoDte === 61 ? -1 : 1);

/**
 * Cuadra el RCV contra ERP-IA documento por documento, por (tipo DTE, RUT de la contraparte, folio). Las boletas se
 * comparan por totales del período, o por día si el archivo trae el día. En compras, una compra por revisar que el SII
 * ya registró se informa como distinta (diferencia de estado), con el aviso del plazo para aceptarla o reclamarla.
 */
export function cuadrarRcv(tipo: TipoRcv, sii: RcvDoc[], erp: DocErp[], boletasErp: BoletaErp[] = []): ResultadoCuadratura {
  const m = MENSAJES[tipo];
  const siiDocs = sii.filter((d) => !(tipo === 'ventas' && BOLETAS.includes(d.tipoDte)));
  const siiBoletas = sii.filter((d) => tipo === 'ventas' && BOLETAS.includes(d.tipoDte));
  const erpPorClave = new Map<string, DocErp>();
  for (const d of erp) erpPorClave.set(clave(d.tipoDte, d.rut, d.folio), d);

  const soloSii: RcvDoc[] = [];
  const distintos: ResultadoCuadratura['distintos'] = [];
  const vistos = new Set<string>();
  let coinciden = 0;
  for (const s of siiDocs) {
    const k = clave(s.tipoDte, s.rut, s.folio);
    const e = erpPorClave.get(k);
    if (!e || vistos.has(k)) {
      const facturas = [33, 34, 46].includes(s.tipoDte);
      soloSii.push({ ...s, mensaje: tipo === 'compras' ? (facturas ? MENSAJES.compras.soloSiiFactura : MENSAJES.compras.soloSii) : m.soloSii });
      continue;
    }
    vistos.add(k);
    const diferencias: Diferencia[] = [];
    const ivaSii = s.iva + s.ivaNoRecuperable;
    for (const [campo, a, b] of [['exento', s.exento, e.exento], ['neto', s.neto, e.neto], ['iva', ivaSii, e.iva], ['total', s.total, e.total]] as const) {
      if (a !== b) diferencias.push({ campo, sii: a, erp: b });
    }
    const porRevisar = tipo === 'compras' && e.estado === 'por_revisar';
    if (porRevisar) diferencias.push({ campo: 'estado', sii: s.estadoSii, erp: e.estado });
    if (diferencias.length) {
      distintos.push({ sii: s, erp: e, diferencias, mensaje: porRevisar ? MENSAJES.compras.porRevisar : m.distinto });
    } else {
      coinciden++;
    }
  }
  const soloErp = erp.filter((d) => !vistos.has(clave(d.tipoDte, d.rut, d.folio))).map((d) => ({ ...d, mensaje: m.soloErp }));

  // Boletas: por día si el archivo lo trae, si no por el total del período.
  const porDia = siiBoletas.some((b) => b.fecha);
  const grupos = new Map<string, ResultadoCuadratura['boletas'][number]>();
  const grupo = (tipoDte: number, dia: string | null) => {
    const k = `${tipoDte}|${dia ?? ''}`;
    let g = grupos.get(k);
    if (!g) {
      g = { tipoDte, dia, sii: { cantidad: 0, total: 0 }, erp: { cantidad: 0, total: 0 } };
      grupos.set(k, g);
    }
    return g;
  };
  for (const b of siiBoletas) {
    const g = grupo(b.tipoDte, porDia ? b.fecha : null);
    g.sii.cantidad += b.cantidad;
    g.sii.total += b.total;
  }
  for (const b of boletasErp) {
    const g = grupo(b.tipoDte, porDia ? b.fecha : null);
    g.erp.cantidad += 1;
    g.erp.total += b.total;
  }
  const boletas = [...grupos.values()].sort((a, b) => a.tipoDte - b.tipoDte || String(a.dia ?? '').localeCompare(String(b.dia ?? '')));

  const resumenSii = {
    cantidad: sii.reduce((a, d) => a + d.cantidad, 0),
    iva: sii.reduce((a, d) => a + signo(d.tipoDte) * (d.iva + d.ivaNoRecuperable), 0),
    total: sii.reduce((a, d) => a + signo(d.tipoDte) * d.total, 0),
  };
  const resumenErp = {
    cantidad: erp.length + boletasErp.length,
    iva: erp.reduce((a, d) => a + signo(d.tipoDte) * d.iva, 0) + boletasErp.reduce((a, b) => a + b.iva, 0),
    total: erp.reduce((a, d) => a + signo(d.tipoDte) * d.total, 0) + boletasErp.reduce((a, b) => a + b.total, 0),
  };
  return {
    resumen: { sii: resumenSii, erp: resumenErp, coinciden, soloSii: soloSii.length, soloErp: soloErp.length, distintos: distintos.length },
    soloSii,
    soloErp,
    distintos,
    boletas,
  };
}
