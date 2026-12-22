/**
 * Documento de instancia XBRL 2.1 de los estados IFRS de una empresa (hito C9.3). Es puro: recibe los valores ya
 * calculados por línea y arma el XML. Valida con el destinatario: la CMF y los bancos pueden exigir su propia extensión.
 */
import { conceptosXbrl, NS_ERPIA, NS_IFRS, TAXONOMIA_IFRS } from './xbrl-conceptos';

export const ADVERTENCIA_XBRL = 'XBRL con la taxonomía IFRS completa: valida con el destinatario; la CMF y los bancos pueden exigir su propia extensión';

/** Escapa texto y atributos XML. */
export const escaparXml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
/** Un comentario XML no puede contener «--» ni terminar en «-». */
const comentario = (s: string) => `<!-- ${s.replace(/-{2,}/g, (m) => m.split('').join(' ')).replace(/-$/, '- ')} -->`;

export interface DatosXbrl {
  rut: string;
  razonSocial: string;
  hasta: string;
  desde: string;
  comparativo: boolean;
  /** Cierre anterior (instante comparativo) y período comparativo de resultados. */
  finAnterior: string;
  desdeAnterior: string;
  hastaAnterior: string;
  /** Valor de cada línea o total (código de xbrl-conceptos), con el signo que pide la taxonomía. */
  valores: Map<string, { actual: number; anterior: number }>;
  advertencias: string[];
}

export function documentoXbrl(d: DatosXbrl): { xml: string; advertencias: string[] } {
  const conceptos = conceptosXbrl();
  const advertencias = [ADVERTENCIA_XBRL, ...d.advertencias];
  const hechos = new Map<string, { concepto: string; tipo: 'instante' | 'duracion'; actual: number; anterior: number }>();
  const extensiones = new Map<string, string>();
  for (const c of conceptos) {
    const v = d.valores.get(c.linea);
    if (!v) continue;
    const h = hechos.get(c.concepto) ?? { concepto: c.concepto, tipo: c.tipo, actual: 0, anterior: 0 };
    h.actual += v.actual;
    h.anterior += v.anterior;
    hechos.set(c.concepto, h);
    if (c.extension) {
      extensiones.set(c.concepto, c.nombre);
      if (v.actual || v.anterior) advertencias.push(`La línea «${c.nombre}» no tiene un concepto IFRS claro: sale como extensión ${c.concepto}`);
    }
  }
  const contextos: { id: string; periodo: string }[] = [
    { id: 'I_actual', periodo: `<xbrli:instant>${d.hasta}</xbrli:instant>` },
    { id: 'D_actual', periodo: `<xbrli:startDate>${d.desde}</xbrli:startDate><xbrli:endDate>${d.hasta}</xbrli:endDate>` },
    ...(d.comparativo
      ? [
          { id: 'I_anterior', periodo: `<xbrli:instant>${d.finAnterior}</xbrli:instant>` },
          { id: 'D_anterior', periodo: `<xbrli:startDate>${d.desdeAnterior}</xbrli:startDate><xbrli:endDate>${d.hastaAnterior}</xbrli:endDate>` },
        ]
      : []),
  ];
  const rut = escaparXml(d.rut);
  const lineas: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    comentario(`Estados financieros IFRS de ${d.razonSocial} (RUT ${d.rut}) al ${d.hasta}. Generado por ERP-IA.`),
    ...advertencias.map((a) => comentario(`Advertencia: ${a}`)),
    ...(extensiones.size
      ? [comentario(`Conceptos de extensión (prefijo erpia, sin esquema publicado): ${[...extensiones].map(([c, n]) => `${c} = ${n}`).join('; ')}`)]
      : []),
    `<xbrli:xbrl xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:link="http://www.xbrl.org/2003/linkbase" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:iso4217="http://www.xbrl.org/2003/iso4217" xmlns:ifrs-full="${NS_IFRS}" xmlns:erpia="${NS_ERPIA}">`,
    `  <link:schemaRef xlink:type="simple" xlink:href="${TAXONOMIA_IFRS}"/>`,
    ...contextos.map(
      (c) =>
        `  <xbrli:context id="${c.id}"><xbrli:entity><xbrli:identifier scheme="http://www.sii.cl/rut">${rut}</xbrli:identifier></xbrli:entity><xbrli:period>${c.periodo}</xbrli:period></xbrli:context>`,
    ),
    '  <xbrli:unit id="CLP"><xbrli:measure>iso4217:CLP</xbrli:measure></xbrli:unit>',
  ];
  for (const h of hechos.values()) {
    const sufijo = h.tipo === 'instante' ? 'I' : 'D';
    const valores: [string, number][] = [[`${sufijo}_actual`, h.actual], ...(d.comparativo ? ([[`${sufijo}_anterior`, h.anterior]] as [string, number][]) : [])];
    for (const [contexto, valor] of valores) {
      lineas.push(`  <${h.concepto} contextRef="${contexto}" unitRef="CLP" decimals="0">${Math.round(valor)}</${h.concepto}>`);
    }
  }
  lineas.push('</xbrli:xbrl>', '');
  return { xml: lineas.join('\n'), advertencias };
}
