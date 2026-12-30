import { inflateSync } from 'node:zlib';
import { BadRequestException, Body, Controller, Delete, Get, Injectable, NotFoundException, Patch, Put, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { tipoDeArchivo } from '../adjuntos/tipos-archivo';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, type Q } from '../comun/db.service';
import { Requiere, type Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { Cuerpo } from '../comun/documentacion';
import { parcial } from '../comun/parcial';
import { imagenSirve } from './pdf/hoja';

const MAX_BYTES = 1024 * 1024;
const MAX_LADO = 3000;

const textoOpcional = (max: number) => z.string().trim().max(max).nullable().transform((v) => v || null);
export const MarcaSchema = parcial(z.object({
  /** Va al final de cada hoja: datos para transferir, horario o condiciones. */
  pie: textoOpcional(500),
  /** Adónde llega lo que contestan los clientes y proveedores. */
  correoRespuesta: z.union([z.string().trim().email('Escribe un correo válido').max(200), z.literal(''), z.null()]).transform((v) => v || null),
  telefono: textoOpcional(40),
  sitio: textoOpcional(200).refine((v) => v === null || /^(https?:\/\/)?[^\s/:]+\.[^\s]+$/i.test(v), 'Escribe la dirección del sitio, como www.tuempresa.cl'),
}));
export const LogoSchema = z.object({
  /** Imagen PNG o JPG en base64, sin el prefijo `data:`. Máximo 1 MB. */
  archivoBase64: z.string().min(1).max(Math.ceil(MAX_BYTES / 3) * 4, 'El logo pesa más de 1 MB'),
});

export interface Marca {
  /** Ruta de la API para pedir el logo; cambia con cada logo nuevo. */
  logo: string | null;
  pie: string | null;
  correoRespuesta: string | null;
  telefono: string | null;
  sitio: string | null;
}

/** La marca de la empresa de la sesión, sin leer la imagen. */
export async function marcaDe(q: Q): Promise<Marca> {
  const [m] = await q<{ logo_version: string | null; pie: string | null; correo_respuesta: string | null; telefono: string | null; sitio: string | null }>(
    `SELECT logo_version, pie, correo_respuesta, telefono, sitio FROM empresa_marca`,
  );
  return {
    logo: m?.logo_version ? `/empresa/marca/logo?v=${m.logo_version}` : null, pie: m?.pie ?? null, correoRespuesta: m?.correo_respuesta ?? null, telefono: m?.telefono ?? null, sitio: m?.sitio ?? null,
  };
}

/** Lo que va bajo el nombre de la empresa en un documento o un correo. */
export const contactoDe = (m: Marca) => [m.telefono, m.correoRespuesta, m.sitio].filter((x): x is string => Boolean(x));

export async function logoDe(q: Q): Promise<Buffer | null> {
  const [m] = await q<{ logo: Uint8Array | null }>(`SELECT logo FROM empresa_marca`);
  return m?.logo ? Buffer.from(m.logo) : null;
}

/** Medidas de un JPG, o null si no se pueden leer. */
function medidasJpg(b: Buffer): { ancho: number; alto: number } | null {
  for (let i = 2; i + 9 < b.length && b[i] === 0xff; ) {
    const marca = b[i + 1];
    if (marca >= 0xc0 && marca <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marca)) return { alto: b.readUInt16BE(i + 5), ancho: b.readUInt16BE(i + 7) };
    i += marca === 0xff ? 1 : 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

/** Medidas de un PNG completo: sus píxeles se descomprimen, con tope, para no guardar uno que después trabe un PDF. */
function medidasPng(b: Buffer): { ancho: number; alto: number } | null {
  if (b.length < 33 || b.toString('latin1', 12, 16) !== 'IHDR') return null;
  const [ancho, alto, bits, color] = [b.readUInt32BE(16), b.readUInt32BE(20), b[24], b[25]];
  const canales = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color];
  if (!canales || ![1, 2, 4, 8, 16].includes(bits)) return null;
  if (!ancho || !alto || ancho > MAX_LADO || alto > MAX_LADO) return { ancho, alto };
  const datos: Buffer[] = [];
  for (let i = 8; i + 12 <= b.length; i += 12 + b.readUInt32BE(i)) {
    if (b.toString('latin1', i + 4, i + 8) === 'IDAT') datos.push(b.subarray(i + 8, i + 8 + b.readUInt32BE(i)));
  }
  const porFila = Math.ceil((ancho * canales * bits) / 8) + 1;
  try {
    // El entrelazado agrega filas: cabe de sobra en el doble. Si trae más que eso, no es una imagen de esas medidas.
    const pixeles = inflateSync(Buffer.concat(datos), { maxOutputLength: porFila * alto * 2 + 1024 });
    return pixeles.length >= porFila * alto ? { ancho, alto } : null;
  } catch {
    return null;
  }
}

/** Revisa un logo por su contenido, nunca por lo que diga quien lo sube. */
export function validarLogo(base64: string): { tipo: string; contenido: Buffer } {
  const contenido = Buffer.from(base64, 'base64');
  if (contenido.toString('base64') !== base64) throw new BadRequestException('El logo llegó dañado: vuelve a subirlo');
  if (contenido.length > MAX_BYTES) throw new BadRequestException('El logo pesa más de 1 MB');
  const tipo = ['png', 'jpg'].map((ext) => tipoDeArchivo(`logo.${ext}`, contenido)).find(Boolean);
  if (!tipo) throw new BadRequestException('El logo debe ser PNG o JPG');
  const medidas = tipo === 'image/png' ? medidasPng(contenido) : medidasJpg(contenido);
  const ilegible = () => new BadRequestException('No pudimos leer esa imagen: prueba con otra PNG o JPG');
  if (!medidas?.ancho || !medidas.alto) throw ilegible();
  if (medidas.ancho > MAX_LADO || medidas.alto > MAX_LADO) throw new BadRequestException(`El logo mide más de ${MAX_LADO.toLocaleString('es-CL')} píxeles por lado: achícalo antes de subirlo`);
  if (!imagenSirve(contenido)) throw ilegible();
  return { tipo, contenido };
}

/** Logo, pie y contacto que llevan los documentos y los correos de la empresa. */
@Injectable()
export class MarcaService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  obtener(s: Sesion) {
    return this.db.tx(s.tenantId, marcaDe);
  }

  actualizar(s: Sesion, d: z.infer<typeof MarcaSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await q(`INSERT INTO empresa_marca (tenant_id) VALUES ($1) ON CONFLICT DO NOTHING`, [s.tenantId]);
      await q(`SELECT 1 FROM empresa_marca FOR UPDATE`);
      const antes = await marcaDe(q);
      const n = { ...antes, ...Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined)) } as Marca;
      await q(`UPDATE empresa_marca SET pie = $1, correo_respuesta = $2, telefono = $3, sitio = $4`, [n.pie, n.correoRespuesta, n.telefono, n.sitio]);
      const cambios = this.auditoria.diferencias({ ...antes }, d);
      if (Object.keys(cambios).length) await this.anotar(q, s, 'editar_marca', cambios);
      return marcaDe(q);
    });
  }

  guardarLogo(s: Sesion, base64: string) {
    const logo = validarLogo(base64);
    return this.db.tx(s.tenantId, async (q) => {
      await q(
        `INSERT INTO empresa_marca (tenant_id, logo, logo_tipo, logo_version) VALUES ($1,$2,$3,gen_random_uuid())
         ON CONFLICT (tenant_id) DO UPDATE SET logo = EXCLUDED.logo, logo_tipo = EXCLUDED.logo_tipo, logo_version = EXCLUDED.logo_version`,
        [s.tenantId, logo.contenido, logo.tipo],
      );
      await this.anotar(q, s, 'cambiar_logo', {});
      return marcaDe(q);
    });
  }

  quitarLogo(s: Sesion) {
    return this.db.tx(s.tenantId, async (q) => {
      const [habia] = await q(`UPDATE empresa_marca SET logo = NULL, logo_tipo = NULL, logo_version = NULL WHERE logo IS NOT NULL RETURNING tenant_id`);
      if (habia) await this.anotar(q, s, 'quitar_logo', {});
      return marcaDe(q);
    });
  }

  async leerLogo(s: Sesion) {
    const [m] = await this.db.tx(s.tenantId, (q) => q<{ logo: Uint8Array | null; logo_tipo: string; logo_version: string }>(`SELECT logo, logo_tipo, logo_version FROM empresa_marca`));
    if (!m?.logo) throw new NotFoundException('La empresa no tiene logo');
    return { tipo: m.logo_tipo, version: m.logo_version, contenido: Buffer.from(m.logo) };
  }

  private anotar(q: Q, s: Sesion, accion: string, cambios: Record<string, unknown>) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'empresa', entidadId: s.tenantId, accion, cambios, ip: s.ip });
  }
}

@ApiTags('Empresas')
@Controller('empresa/marca')
export class MarcaController {
  constructor(private readonly marca: MarcaService) {}

  @SoloSesion()
  @Get()
  obtener(@SesionActual() s: Sesion) {
    return this.marca.obtener(s);
  }

  @Requiere('configuracion.editar')
  @Patch()
  @Cuerpo(MarcaSchema)
  actualizar(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.marca.actualizar(s, MarcaSchema.parse(cuerpo));
  }

  @Requiere('configuracion.editar')
  @Put('logo')
  @Cuerpo(LogoSchema)
  guardarLogo(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.marca.guardarLogo(s, LogoSchema.parse(cuerpo).archivoBase64);
  }

  @Requiere('configuracion.editar')
  @Delete('logo')
  quitarLogo(@SesionActual() s: Sesion) {
    return this.marca.quitarLogo(s);
  }

  /** La imagen del logo. Con la versión que entrega `GET /empresa/marca`, el navegador la guarda y no la vuelve a pedir. */
  @SoloSesion()
  @Get('logo')
  @ApiQuery({ name: 'v', required: false, schema: { type: 'string' } })
  async leerLogo(@SesionActual() s: Sesion, @Res({ passthrough: true }) res: Response, @Query('v') version?: string) {
    const l = await this.marca.leerLogo(s);
    res.setHeader('Cache-Control', version === l.version ? 'private, max-age=31536000, immutable' : 'private, no-cache');
    return new StreamableFile(l.contenido, { type: l.tipo, disposition: 'inline', length: l.contenido.length });
  }
}
