import { netoDesdeBruto, type Parametros, tasaEn, TasaDesde, calcularDv } from '@erpia/dominio';

/**
 * Calce automático de un movimiento del banco con lo registrado en ERP-IA. Es una función pura: recibe el movimiento y
 * los candidatos ya leídos de la base, y propone una conciliación. Las reglas van en orden y gana la primera que calza:
 * exacta, Transbank, RUT en la glosa y regla aprendida.
 */

export interface MovimientoCalce {
  id: string;
  fecha: string;
  glosa: string;
  documento: string | null;
  /** Positivo = abono, negativo = cargo. */
  monto: number;
}

export const TIPOS_DOCUMENTO_CALCE = [
  'pago_proveedor', 'cobro', 'deposito_cheque', 'cheque_girado', 'movimiento_caja', 'reembolso_anticipo', 'propina',
  'pago_f29', 'pago_sueldos',
  // Dinero de un anticipo que se devuelve: un cargo si es a un cliente, un abono si lo devuelve un proveedor.
  'anticipo_cliente_devuelto', 'anticipo_proveedor_devuelto',
] as const;
export type TipoDocumentoCalce = (typeof TIPOS_DOCUMENTO_CALCE)[number];

/** Algo registrado que mueve el banco, con el signo con que debería aparecer en la cartola. */
export interface DocumentoCalce {
  tipo: TipoDocumentoCalce;
  id: string;
  fecha: string;
  /** Con signo: un pago es negativo, un cobro o depósito positivo. */
  monto: number;
  texto: string;
  /** Números de documento, cheque o RUT que pueden venir en la glosa del banco. */
  claves: string[];
}

/** Ventas con tarjeta de un día (pagos del POS de turnos cerrados). */
export interface VentasTarjetaDia {
  fecha: string;
  debito: number;
  credito: number;
}

export interface DeudorCalce {
  clienteId: string;
  rut: number;
  nombre: string;
  /** Facturas con saldo, de la más antigua a la más nueva. */
  ventas: { ventaId: string; saldo: number }[];
}

export interface ReglaCalce {
  id: string;
  patron: string;
  cuentaId: string;
  veces: number;
}

export interface CandidatosCalce {
  documentos: DocumentoCalce[];
  tarjetas: VentasTarjetaDia[];
  deudores: DeudorCalce[];
  reglas: ReglaCalce[];
  /** Tasas de IVA de la empresa: separan el IVA de la comisión de las tarjetas. */
  iva: TasaDesde[];
  /** Plazos y comisión que acepta la empresa. */
  limites: Pick<Parametros, 'bancoDiasDespues' | 'chequeDiasCobro' | 'tarjetaDiasAbono' | 'tarjetaComisionMaxima'>;
}

export type Propuesta =
  | { regla: 'exacta'; confianza: number; referencia: { tipo: TipoDocumentoCalce; id: string } }
  | {
      regla: 'transbank';
      confianza: number;
      detalle: { fechaVentas: string; debito: number; credito: number; comision: number; comisionNeta: number; iva: number };
    }
  | { regla: 'rut_en_glosa'; confianza: number; detalle: { clienteId: string; aplicaciones: { ventaId: string; monto: number }[] } }
  | { regla: 'regla'; confianza: number; detalle: { reglaId: string; cuentaId: string } };

const DIA = 86_400_000;
const dias = (desde: string, hasta: string) => Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / DIA);

/** Días hábiles (lunes a viernes) desde `desde` (excluido) hasta `hasta` (incluido). */
export function diasHabiles(desde: string, hasta: string): number {
  const total = dias(desde, hasta);
  if (total <= 0) return total;
  let n = 0;
  for (let i = 1; i <= total; i++) {
    const d = new Date(Date.parse(`${desde}T00:00:00Z`) + i * DIA).getUTCDay();
    if (d !== 0 && d !== 6) n++;
  }
  return n;
}

const soloDigitos = (s: string) => s.replace(/\D/g, '');

/** Glosa normalizada para las reglas aprendidas: minúsculas, sin tildes, sin fechas ni números de documento. */
export function normalizarGlosa(glosa: string): string {
  return glosa
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\b\d{1,4}[-/.]\d{1,2}([-/.]\d{2,4})?\b/g, ' ')
    .replace(/[0-9]+[0-9kK]?/g, ' ')
    .replace(/[^a-zñ ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** RUTs reconocibles en una glosa, con o sin puntos ni guion, con su dígito verificador correcto. */
export function rutsEnGlosa(glosa: string): number[] {
  const ruts = new Set<number>();
  const patron = /(?<![\d.])(\d{1,2}\.?\d{3}\.?\d{3})\s*-?\s*([\dkK])(?![\d])/g;
  for (const m of glosa.matchAll(patron)) {
    const cuerpo = Number(m[1].replace(/\./g, ''));
    if (cuerpo >= 1_000_000 && calcularDv(cuerpo) === m[2].toUpperCase()) ruts.add(cuerpo);
  }
  return [...ruts];
}

function contieneClave(glosa: string, documento: string | null, claves: string[]): boolean {
  const texto = soloDigitos(`${glosa} ${documento ?? ''}`);
  const crudo = `${glosa} ${documento ?? ''}`.toLowerCase();
  return claves.some((c) => {
    const d = soloDigitos(c);
    if (d.length >= 3 && texto.includes(d)) return true;
    return c.length >= 3 && crudo.includes(c.toLowerCase());
  });
}

/** Ventana de fechas (días del movimiento menos el documento) de cada tipo. */
const ventana = (tipo: TipoDocumentoCalce, l: CandidatosCalce['limites']): [number, number] => [
  // Lo que se registra después de hacerlo puede llevar una fecha algo posterior a la del banco; un retiro de caja, no.
  tipo === 'movimiento_caja' ? 0 : -3,
  tipo === 'cheque_girado' ? l.chequeDiasCobro : l.bancoDiasDespues,
];

function exacta(m: MovimientoCalce, documentos: DocumentoCalce[], limites: CandidatosCalce['limites']): Propuesta | null {
  const calzan = documentos.filter((d) => {
    if (d.monto !== m.monto) return false;
    const dif = dias(d.fecha, m.fecha);
    const [min, max] = ventana(d.tipo, limites);
    return dif >= min && dif <= max;
  });
  if (!calzan.length) return null;
  const ordenados = [...calzan].sort((a, b) => Math.abs(dias(a.fecha, m.fecha)) - Math.abs(dias(b.fecha, m.fecha)) || a.id.localeCompare(b.id));
  // Si alguno trae en la glosa su número de documento o RUT, ese gana.
  const conClave = ordenados.find((d) => contieneClave(m.glosa, m.documento, d.claves));
  const elegido = conClave ?? ordenados[0];
  let confianza = conClave ? 0.99 : 0.95;
  if (calzan.length > 1 && !conClave) confianza = 0.7;
  return { regla: 'exacta', confianza, referencia: { tipo: elegido.tipo, id: elegido.id } };
}

const ES_TRANSBANK = /transbank|\btbk\b|redcompra|webpay/i;

function transbank(m: MovimientoCalce, tarjetas: VentasTarjetaDia[], iva: TasaDesde[], limites: CandidatosCalce['limites']): Propuesta | null {
  if (m.monto <= 0 || !ES_TRANSBANK.test(m.glosa)) return null;
  const posibles = tarjetas
    .map((t) => ({ ...t, habiles: diasHabiles(t.fecha, m.fecha), bruto: t.debito + t.credito }))
    .filter((t) => t.habiles >= 1 && t.habiles <= limites.tarjetaDiasAbono && t.bruto > 0)
    .filter((t) => {
      const comision = t.bruto - m.monto;
      return comision >= 0 && comision * 100 <= t.bruto * limites.tarjetaComisionMaxima;
    })
    .sort((a, b) => a.habiles - b.habiles || a.bruto - m.monto - (b.bruto - m.monto));
  const t = posibles[0];
  if (!t) return null;
  const comision = t.bruto - m.monto;
  const comisionNeta = netoDesdeBruto(comision, tasaEn(iva, m.fecha));
  return {
    regla: 'transbank',
    confianza: 0.9,
    detalle: { fechaVentas: t.fecha, debito: t.debito, credito: t.credito, comision, comisionNeta, iva: comision - comisionNeta },
  };
}

function rutEnGlosa(m: MovimientoCalce, deudores: DeudorCalce[]): Propuesta | null {
  if (m.monto <= 0) return null;
  for (const rut of rutsEnGlosa(`${m.glosa} ${m.documento ?? ''}`)) {
    const d = deudores.find((x) => x.rut === rut);
    if (!d) continue;
    const deuda = d.ventas.reduce((t, v) => t + v.saldo, 0);
    if (deuda <= 0 || m.monto > deuda) continue;
    let resto = m.monto;
    const aplicaciones: { ventaId: string; monto: number }[] = [];
    for (const v of d.ventas) {
      if (resto <= 0) break;
      const monto = Math.min(resto, v.saldo);
      if (monto > 0) aplicaciones.push({ ventaId: v.ventaId, monto });
      resto -= monto;
    }
    return { regla: 'rut_en_glosa', confianza: m.monto === deuda ? 0.8 : 0.6, detalle: { clienteId: d.clienteId, aplicaciones } };
  }
  return null;
}

function reglaAprendida(m: MovimientoCalce, reglas: ReglaCalce[]): Propuesta | null {
  const glosa = normalizarGlosa(m.glosa);
  if (!glosa) return null;
  const r = reglas
    .filter((x) => x.patron === glosa || (x.patron.length >= 4 && glosa.includes(x.patron)))
    .sort((a, b) => b.patron.length - a.patron.length || b.veces - a.veces)[0];
  if (!r) return null;
  return { regla: 'regla', confianza: Math.min(0.5 + 0.1 * r.veces, 0.9), detalle: { reglaId: r.id, cuentaId: r.cuentaId } };
}

/** Propone la conciliación de un movimiento, o null si nada calza (queda pendiente). */
export function proponer(m: MovimientoCalce, c: CandidatosCalce): Propuesta | null {
  return exacta(m, c.documentos, c.limites) ?? transbank(m, c.tarjetas, c.iva, c.limites) ?? rutEnGlosa(m, c.deudores) ?? reglaAprendida(m, c.reglas);
}

/** Confianza redondeada a 3 decimales, como se guarda. */
export const redondearConfianza = (n: number) => Math.round(n * 1000) / 1000;
