import PDFDocument from 'pdfkit';

/** Una celda: su texto y, debajo, una aclaración más chica. */
export type Celda = string | { texto: string; detalle?: string | null };
export interface Columna {
  titulo: string;
  /** Parte del ancho de la hoja que ocupa, en proporción a las demás. */
  ancho: number;
  derecha?: boolean;
}
export type Seccion =
  | { tipo: 'tabla'; titulo?: string; columnas: Columna[]; filas: Celda[][]; vacia?: string }
  /** Alineados a la derecha, como los totales de una factura. `fuerte`: el que importa. */
  | { tipo: 'totales'; filas: { etiqueta: string; valor: string; fuerte?: boolean }[] }
  | { tipo: 'texto'; texto: string; tenue?: boolean };

export interface Hoja {
  /** En el recuadro de arriba: «COTIZACIÓN». */
  titulo: string;
  subtitulo: string;
  empresa: { nombre: string; lineas: string[] };
  logo: Buffer | null;
  /** Bloques de datos bajo el encabezado: a quién va dirigida, fechas. */
  bloques: { titulo: string; lineas: { texto: string; fuerte?: boolean }[] }[];
  secciones: Seccion[];
  /** Lo que la empresa escribe al final de cada hoja. */
  pie: string | null;
}

type Documento = InstanceType<typeof PDFDocument>;

const [ANCHO, ALTO, MARGEN] = [612, 792, 40];
const UTIL = ANCHO - MARGEN * 2;
const TINTA = '#18181b', TENUE = '#5f5f68', LINEA = '#d4d4d8', FONDO = '#f4f4f5';
/** Una fila no crece más que esto: lo que sobra se corta con puntos suspensivos. */
const FILA_MAXIMA = 260;

/** Lo que tienen las letras de un PDF además del latín básico y occidental (Windows-1252). */
const EXTRAS = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
const EQUIVALENTES: Record<string, string> = { '−': '-', '‐': '-', '‑': '-', '⁄': '/' };

/** Deja solo lo que se puede escribir: tildes, ñ, $ y €. Lo demás se cambia por su letra base o por nada. */
export function escribible(texto: string): string {
  let r = '';
  for (const c of texto.replace(/\r\n?/g, '\n').replace(/[\t\p{Zs}]/gu, ' ').normalize('NFC')) {
    const codigo = c.codePointAt(0)!;
    if (c === '\n' || (codigo >= 0x20 && codigo <= 0x7e) || (codigo >= 0xa1 && codigo <= 0xff) || EXTRAS.includes(c)) r += c;
    else if (EQUIVALENTES[c]) r += EQUIVALENTES[c];
    else r += c.normalize('NFKD').replace(/[^\x20-\x7e]/g, '');
  }
  return r;
}

/** ¿El generador puede poner esta imagen? Se prueba al subirla, para que un logo raro no deje a la empresa sin documentos. */
export function imagenSirve(imagen: Buffer): boolean {
  try {
    const doc = new PDFDocument({ size: 'LETTER' });
    // Se descarta: solo importa que no falle.
    doc.on('data', () => undefined);
    doc.image(imagen, 0, 0, { fit: [100, 100] });
    doc.end();
    return true;
  } catch {
    return false;
  }
}

/**
 * Hoja carta en PDF: encabezado con el logo, datos, tablas que siguen en las páginas que hagan falta repitiendo su encabezado,
 * totales, pie y número de página. Usa las letras que trae todo lector de PDF: no lee archivos ni pide nada a internet.
 */
export function generarHoja(h: Hoja): Promise<Buffer> {
  // Sin margen inferior: las páginas nuevas las decide `espacio`, nunca un texto que se pasó.
  const doc = new PDFDocument({
    size: 'LETTER', margins: { top: MARGEN, left: MARGEN, right: MARGEN, bottom: 0 }, bufferPages: true, info: { Title: escribible(`${h.titulo} ${h.subtitulo}`), Author: escribible(h.empresa.nombre) },
  });
  const listo = new Promise<Buffer>((ok, mal) => {
    const partes: Buffer[] = [];
    doc.on('data', (p: Buffer) => partes.push(Buffer.from(p)));
    doc.on('end', () => ok(Buffer.concat(partes)));
    doc.on('error', mal);
  });
  new Pintor(doc, h).pintar();
  doc.end();
  return listo;
}

class Pintor {
  private y = MARGEN;
  private readonly altoPie: number;
  private readonly limite: number;

  constructor(
    private readonly doc: Documento,
    private readonly h: Hoja,
  ) {
    this.altoPie = h.pie ? Math.min(this.alto(h.pie, UTIL, 8), 90) : 0;
    this.limite = ALTO - MARGEN - 12 - (this.altoPie ? this.altoPie + 10 : 0);
  }

  pintar() {
    this.encabezado();
    this.bloques();
    for (const s of this.h.secciones) {
      if (s.tipo === 'tabla') this.tabla(s);
      else if (s.tipo === 'totales') this.totales(s.filas);
      else this.parrafo(s.texto, s.tenue);
    }
    this.pies();
  }

  private letra(tamano: number, fuerte = false, color = TINTA) {
    return this.doc.font(fuerte ? 'Helvetica-Bold' : 'Helvetica').fontSize(tamano).fillColor(color);
  }

  private alto(texto: string, ancho: number, tamano: number, fuerte = false): number {
    return texto ? this.letra(tamano, fuerte).heightOfString(escribible(texto), { width: ancho }) : 0;
  }

  private escribir(texto: string, x: number, y: number, ancho: number, o: { tamano: number; fuerte?: boolean; color?: string; alinear?: 'left' | 'right' | 'center'; alto?: number }) {
    this.letra(o.tamano, o.fuerte, o.color).text(escribible(texto), x, y, { width: ancho, align: o.alinear ?? 'left', ...(o.alto ? { height: o.alto, ellipsis: true } : {}) });
  }

  /** Pasa a otra página si lo que viene no cabe. Devuelve true si cambió. */
  private espacio(alto: number): boolean {
    if (this.y + alto <= this.limite || this.y <= MARGEN) return false;
    this.doc.addPage();
    this.y = MARGEN;
    return true;
  }

  private encabezado() {
    const recuadro = 190;
    const ancho = UTIL - recuadro - 20;
    let y = MARGEN;
    if (this.h.logo) {
      try {
        this.doc.image(this.h.logo, MARGEN, y, { fit: [180, 60] });
        y += 68;
      } catch {
        // Un logo que no se puede leer no deja a nadie sin su documento: la hoja sale sin él.
      }
    }
    const linea = (texto: string, tamano: number, fuerte: boolean) => {
      const alto = Math.min(this.alto(texto, ancho, tamano, fuerte), 60);
      this.escribir(texto, MARGEN, y, ancho, { tamano, fuerte, color: fuerte ? TINTA : TENUE, alto });
      y += alto + 1;
    };
    linea(this.h.empresa.nombre, 13, true);
    for (const l of this.h.empresa.lineas) linea(l, 9, false);

    const x = ANCHO - MARGEN - recuadro;
    const [altoTitulo, altoSub] = [this.alto(this.h.titulo, recuadro - 20, 13, true), this.alto(this.h.subtitulo, recuadro - 20, 11)];
    this.doc.rect(x, MARGEN, recuadro, altoTitulo + altoSub + 24).lineWidth(1).strokeColor(TINTA).stroke();
    this.escribir(this.h.titulo, x + 10, MARGEN + 10, recuadro - 20, { tamano: 13, fuerte: true, alinear: 'center' });
    this.escribir(this.h.subtitulo, x + 10, MARGEN + 14 + altoTitulo, recuadro - 20, { tamano: 11, alinear: 'center' });
    this.y = Math.max(y, MARGEN + altoTitulo + altoSub + 24) + 14;
  }

  private bloques() {
    if (!this.h.bloques.length) return;
    const separacion = 20;
    const ancho = (UTIL - separacion * (this.h.bloques.length - 1)) / this.h.bloques.length;
    this.raya(this.y);
    const inicio = this.y + 8;
    let fin = inicio;
    this.h.bloques.forEach((b, i) => {
      const x = MARGEN + i * (ancho + separacion);
      let y = inicio;
      this.escribir(b.titulo, x, y, ancho, { tamano: 8, color: TENUE });
      y += 12;
      for (const l of b.lineas) {
        const alto = Math.min(this.alto(l.texto, ancho, 9.5, l.fuerte), 48);
        this.escribir(l.texto, x, y, ancho, { tamano: 9.5, fuerte: l.fuerte, alto });
        y += alto + 1;
      }
      fin = Math.max(fin, y);
    });
    this.y = fin + 10;
  }

  private raya(y: number) {
    this.doc.moveTo(MARGEN, y).lineTo(ANCHO - MARGEN, y).lineWidth(0.7).strokeColor(LINEA).stroke();
  }

  private tabla(s: Extract<Seccion, { tipo: 'tabla' }>) {
    const total = s.columnas.reduce((t, c) => t + c.ancho, 0);
    const anchos = s.columnas.map((c) => (c.ancho / total) * UTIL);
    const xs = anchos.map((_, i) => MARGEN + anchos.slice(0, i).reduce((t, a) => t + a, 0));
    const interior = (i: number) => anchos[i] - 10;
    const altoTitulo = s.titulo ? 22 : 0;
    const altoEncabezado = Math.max(...s.columnas.map((c, i) => this.alto(c.titulo, interior(i), 8.5, true))) + 10;
    const encabezado = () => {
      this.doc.rect(MARGEN, this.y, UTIL, altoEncabezado).fillColor(FONDO).fill();
      s.columnas.forEach((c, i) => this.escribir(c.titulo, xs[i] + 5, this.y + 5, interior(i), { tamano: 8.5, fuerte: true, alinear: c.derecha ? 'right' : 'left' }));
      this.y += altoEncabezado;
    };
    const medir = (f: Celda[]) =>
      Math.min(FILA_MAXIMA, Math.max(...f.map((c, i) => (typeof c === 'string' ? this.alto(c, interior(i), 9) : this.alto(c.texto, interior(i), 9) + this.alto(c.detalle ?? '', interior(i), 7.5)))) + 9);

    // El título y el encabezado nunca quedan solos al final de una página.
    this.espacio(altoTitulo + altoEncabezado + (s.filas.length ? medir(s.filas[0]) : 20));
    if (s.titulo) {
      this.escribir(s.titulo, MARGEN, this.y + 4, UTIL, { tamano: 11, fuerte: true });
      this.y += altoTitulo;
    }
    if (!s.filas.length) {
      this.escribir(s.vacia ?? 'Sin datos', MARGEN, this.y + 2, UTIL, { tamano: 9, color: TENUE });
      this.y += 22;
      return;
    }
    encabezado();
    for (const f of s.filas) {
      const alto = medir(f);
      if (this.espacio(alto)) encabezado();
      f.forEach((c, i) => {
        const alinear = s.columnas[i].derecha ? ('right' as const) : ('left' as const);
        const [texto, detalle] = typeof c === 'string' ? [c, null] : [c.texto, c.detalle];
        const disponible = alto - 9;
        const altoTexto = Math.min(this.alto(texto, interior(i), 9), disponible);
        if (texto) this.escribir(texto, xs[i] + 5, this.y + 4, interior(i), { tamano: 9, alinear, alto: altoTexto });
        if (detalle && disponible - altoTexto > 6) this.escribir(detalle, xs[i] + 5, this.y + 4 + altoTexto, interior(i), { tamano: 7.5, color: TENUE, alinear, alto: disponible - altoTexto });
      });
      this.y += alto;
      this.raya(this.y);
    }
    this.y += 10;
  }

  private totales(filas: Extract<Seccion, { tipo: 'totales' }>['filas']) {
    const ancho = 240;
    const x = ANCHO - MARGEN - ancho;
    this.espacio(filas.reduce((t, f) => t + (f.fuerte ? 20 : 15), 0));
    for (const f of filas) {
      const tamano = f.fuerte ? 11.5 : 9.5;
      this.escribir(f.etiqueta, x, this.y, ancho / 2, { tamano, fuerte: f.fuerte });
      this.escribir(f.valor, x + ancho / 2, this.y, ancho / 2 - 5, { tamano, fuerte: f.fuerte, alinear: 'right' });
      this.y += f.fuerte ? 20 : 15;
    }
    this.y += 6;
  }

  private parrafo(texto: string, tenue = false) {
    const tamano = tenue ? 8 : 9.5;
    const alto = Math.min(this.alto(texto, UTIL, tamano), this.limite - MARGEN);
    if (!alto) return;
    this.espacio(alto);
    this.escribir(texto, MARGEN, this.y, UTIL, { tamano, color: tenue ? TENUE : TINTA, alto });
    this.y += alto + 8;
  }

  /** Al final, cuando ya se sabe cuántas páginas son. */
  private pies() {
    const { start, count } = this.doc.bufferedPageRange();
    for (let i = 0; i < count; i++) {
      this.doc.switchToPage(start + i);
      const y = ALTO - MARGEN;
      if (this.h.pie) {
        this.raya(y - this.altoPie - 6);
        this.escribir(this.h.pie, MARGEN, y - this.altoPie, UTIL, { tamano: 8, color: TENUE, alinear: 'center', alto: this.altoPie });
      }
      this.escribir(`Página ${i + 1} de ${count}`, MARGEN, y + 8, UTIL, { tamano: 8, color: TENUE, alinear: 'right' });
    }
  }
}
