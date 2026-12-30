import { Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { Body, ConflictException, Controller, Get, Injectable, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { CODIGOS_MONEDA, normalizarRut, parsearRut } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { RutSchema } from '../empresas/empresas.esquemas';
import { parcial } from '../comun/parcial';
import { ConVersion, exigirVersion, resumenDe, VersionLeida } from '../comun/version';

const CategoriaGastoSchema = z.object({ nombre: z.string().trim().min(2).max(60) });

const textoOpcional = (max: number) => z.string().trim().max(max).nullish().transform((v) => (v ? v : null));

const CamposProveedor = z.object({
  /** Obligatorio salvo en los proveedores extranjeros, que no tienen RUT (hito C7.1). */
  rut: RutSchema.optional(),
  extranjero: z.boolean().default(false),
  /** País del proveedor extranjero (ISO-2, por ejemplo US o CN). */
  pais: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, 'Usa el código de país de dos letras (ISO-2)')
    .nullish()
    .transform((v) => v ?? null),
  identificadorFiscal: textoOpcional(40),
  /** Moneda habitual de sus documentos. */
  moneda: z.enum(CODIGOS_MONEDA).default('CLP'),
  razonSocial: z.string().trim().min(2).max(100),
  giro: textoOpcional(80),
  direccion: textoOpcional(70),
  comuna: textoOpcional(40),
  email: z.string().trim().email().max(80).nullish().transform((v) => v || null),
  telefono: textoOpcional(20),
  contacto: textoOpcional(80),
  diasCredito: z.number().int().min(0).max(365).default(30),
  /** Lo que demora en entregar, si el producto no dice otra cosa. */
  plazoDias: z.number().int().min(0).max(365).nullish().transform((v) => v ?? null),
  banco: textoOpcional(40),
  tipoCuenta: z.enum(['corriente', 'vista', 'ahorro']).nullish().transform((v) => v ?? null),
  numeroCuenta: textoOpcional(30),
  emailPagos: z.string().trim().email().max(80).nullish().transform((v) => v || null),
  categoriaGastoId: z.string().uuid().nullish().transform((v) => v ?? null),
});
export const ProveedorSchema = CamposProveedor.superRefine((d, ctx) => {
  if (d.extranjero) {
    if (d.rut) ctx.addIssue({ code: 'custom', path: ['rut'], message: 'Un proveedor extranjero no lleva RUT: indica su país y su identificador fiscal' });
    if (!d.pais) ctx.addIssue({ code: 'custom', path: ['pais'], message: 'Indica el país del proveedor extranjero' });
  } else if (!d.rut) {
    ctx.addIssue({ code: 'custom', path: ['rut'], message: 'Indica el RUT del proveedor' });
  }
});
export const ActualizarProveedorSchema = parcial(CamposProveedor.omit({ rut: true, extranjero: true })).extend({ activo: z.boolean().optional(), moneda: z.enum(CODIGOS_MONEDA).optional() });

/** RUT de un proveedor para mostrar ("76086428-5"), o null si es extranjero. */
export const rutProveedor = (rut: number | string | null | undefined, dv: string | null | undefined): string | null =>
  rut === null || rut === undefined || !dv ? null : normalizarRut({ cuerpo: Number(rut), dv });

export const aProveedor = (p: Record<string, any>) => ({
  id: p.id as string,
  rut: rutProveedor(p.rut, p.dv),
  extranjero: Boolean(p.extranjero),
  pais: (p.pais ?? null) as string | null,
  identificadorFiscal: (p.identificador_fiscal ?? null) as string | null,
  moneda: (p.moneda ?? 'CLP') as string,
  razonSocial: p.razon_social as string,
  giro: p.giro as string | null,
  direccion: p.direccion as string | null,
  comuna: p.comuna as string | null,
  email: p.email as string | null,
  telefono: p.telefono as string | null,
  contacto: p.contacto as string | null,
  diasCredito: Number(p.dias_credito),
  plazoDias: (p.plazo_dias ?? null) as number | null,
  banco: p.banco as string | null,
  tipoCuenta: p.tipo_cuenta as string | null,
  numeroCuenta: p.numero_cuenta as string | null,
  emailPagos: (p.email_pagos ?? null) as string | null,
  categoriaGastoId: p.categoria_gasto_id as string | null,
  activo: p.activo as boolean,
  version: resumenDe(Object.values(COLUMNAS).map((c) => (c === 'dias_credito' ? Number(p[c]) : (p[c] ?? null)))),
});

/**
 * Busca un proveedor por RUT y, si no existe, lo crea con lo que trae el documento. Así una factura que llega desde
 * el SII de un proveedor nuevo no queda esperando a que alguien lo registre.
 */
export async function proveedorPorRut(q: Q, tenantId: string, rut: { cuerpo: number; dv: string }, razonSocial: string): Promise<Record<string, any>> {
  const [existe] = await q(`SELECT * FROM proveedores WHERE rut = $1`, [rut.cuerpo]);
  if (existe) return existe;
  const [p] = await q(
    `INSERT INTO proveedores (tenant_id, rut, dv, razon_social) VALUES ($1,$2,$3,$4)
     ON CONFLICT (tenant_id, rut) DO UPDATE SET actualizado_en = proveedores.actualizado_en RETURNING *`,
    [tenantId, rut.cuerpo, rut.dv, (razonSocial || 'Proveedor sin nombre').slice(0, 100).padEnd(2, '.')],
  );
  return p;
}

const COLUMNAS: Record<string, string> = {
  razonSocial: 'razon_social', giro: 'giro', direccion: 'direccion', comuna: 'comuna', email: 'email', telefono: 'telefono',
  contacto: 'contacto', diasCredito: 'dias_credito', banco: 'banco', tipoCuenta: 'tipo_cuenta', numeroCuenta: 'numero_cuenta',
  categoriaGastoId: 'categoria_gasto_id', activo: 'activo', emailPagos: 'email_pagos', pais: 'pais', identificadorFiscal: 'identificador_fiscal', moneda: 'moneda',
  plazoDias: 'plazo_dias',
};

@Injectable()
export class ProveedoresService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  async buscar(s: Sesion, texto: string, todos: boolean) {
    const rut = parsearRut(texto);
    const filas = await this.db.tx(s.tenantId, (q) =>
      q(
        `SELECT * FROM proveedores
          WHERE ($3 OR activo)
            AND ($1::text = '' OR lower(razon_social) LIKE '%' || lower($1) || '%' OR rut = $2 OR lower(identificador_fiscal) = lower($1))
          ORDER BY lower(razon_social) LIMIT 50`,
        [texto.trim(), rut?.cuerpo ?? -1, todos],
      ),
    );
    return filas.map(aProveedor);
  }

  async obtener(s: Sesion, id: string) {
    const [p] = await this.db.tx(s.tenantId, (q) => q(`SELECT * FROM proveedores WHERE id = $1`, [id]));
    if (!p) throw new NotFoundException('El proveedor no existe');
    return aProveedor(p);
  }

  crear(s: Sesion, d: z.infer<typeof ProveedorSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      if (d.rut) {
        const [existe] = await q(`SELECT 1 FROM proveedores WHERE rut = $1`, [d.rut.cuerpo]);
        if (existe) throw new ConflictException('Ya hay un proveedor con ese RUT');
      } else if (d.identificadorFiscal) {
        const [existe] = await q(`SELECT 1 FROM proveedores WHERE extranjero AND pais = $1 AND lower(identificador_fiscal) = lower($2)`, [d.pais, d.identificadorFiscal]);
        if (existe) throw new ConflictException('Ya hay un proveedor extranjero con ese país e identificador fiscal');
      }
      const [p] = await q(
        `INSERT INTO proveedores (tenant_id, rut, dv, razon_social, giro, direccion, comuna, email, telefono, contacto, dias_credito,
                                  banco, tipo_cuenta, numero_cuenta, categoria_gasto_id, email_pagos, extranjero, pais, identificador_fiscal, moneda, plazo_dias)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING *`,
        [
          s.tenantId, d.rut?.cuerpo ?? null, d.rut?.dv ?? null, d.razonSocial, d.giro, d.direccion, d.comuna, d.email, d.telefono, d.contacto,
          d.diasCredito, d.banco, d.tipoCuenta, d.numeroCuenta, d.categoriaGastoId, d.emailPagos, d.extranjero, d.pais, d.identificadorFiscal, d.moneda, d.plazoDias,
        ],
      );
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'proveedor', entidadId: p.id, accion: 'crear',
        cambios: d.rut ? { rut: normalizarRut(d.rut), razonSocial: d.razonSocial } : { extranjero: true, pais: d.pais, identificadorFiscal: d.identificadorFiscal, razonSocial: d.razonSocial, moneda: d.moneda },
        ip: s.ip,
      });
      return aProveedor(p);
    });
  }

  actualizar(s: Sesion, id: string, d: z.infer<typeof ActualizarProveedorSchema>, version?: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [antes] = await q(`SELECT * FROM proveedores WHERE id = $1 FOR UPDATE`, [id]);
      if (!antes) throw new NotFoundException('El proveedor no existe');
      await exigirVersion(q, { leida: version, entidad: 'proveedor', id, actual: async () => aProveedor(antes) });
      const presentes = Object.entries(d).filter(([k, v]) => v !== undefined && COLUMNAS[k]);
      const [despues] = presentes.length
        ? await q(
            `UPDATE proveedores SET ${presentes.map(([k], i) => `${COLUMNAS[k]} = $${i + 2}`).join(', ')}, actualizado_en = now() WHERE id = $1 RETURNING *`,
            [id, ...presentes.map(([, v]) => v)],
          )
        : [antes];
      const cambios = this.auditoria.diferencias(aProveedor(antes), d);
      if (Object.keys(cambios).length) {
        await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'proveedor', entidadId: id, accion: 'editar', cambios, ip: s.ip });
      }
      return aProveedor(despues);
    });
  }

  async categoriasGasto(s: Sesion) {
    const filas = await this.db.tx(s.tenantId, (q) => q(`SELECT id, nombre, activa FROM categorias_gasto ORDER BY lower(nombre)`));
    return filas.map((c) => ({ id: c.id as string, nombre: c.nombre as string, activa: c.activa as boolean }));
  }

  crearCategoriaGasto(s: Sesion, nombre: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [existe] = await q(`SELECT 1 FROM categorias_gasto WHERE lower(nombre) = lower($1)`, [nombre]);
      if (existe) throw new ConflictException('Ya existe una categoría con ese nombre');
      const [c] = await q(`INSERT INTO categorias_gasto (tenant_id, nombre) VALUES ($1,$2) RETURNING id, nombre, activa`, [s.tenantId, nombre]);
      return { id: c.id as string, nombre: c.nombre as string, activa: c.activa as boolean };
    });
  }
}

@ApiTags('Compras')
@Controller()
export class ProveedoresController {
  constructor(private readonly proveedores: ProveedoresService) {}

  @Requiere('compras.ver')
  @Get('proveedores')
  buscar(@SesionActual() s: Sesion, @Query('buscar') buscar = '', @Query('todos') todos?: string) {
    return this.proveedores.buscar(s, String(buscar).slice(0, 80), todos === '1');
  }

  @Requiere('compras.ver')
  @Get('proveedores/:id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.proveedores.obtener(s, parsearId(id));
  }

  @Requiere('compras.editar')
  @Post('proveedores')
  @Cuerpo(ProveedorSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.proveedores.crear(s, ProveedorSchema.parse(cuerpo));
  }

  @Requiere('compras.editar')
  @Patch('proveedores/:id')
  @Cuerpo(ActualizarProveedorSchema)
  @ConVersion()
  actualizar(@SesionActual() s: Sesion, @Param('id') id: string, @VersionLeida() version: string | undefined, @Body() cuerpo: unknown) {
    return this.proveedores.actualizar(s, parsearId(id), ActualizarProveedorSchema.parse(cuerpo), version);
  }

  @Requiere('compras.ver')
  @Get('categorias-gasto')
  categorias(@SesionActual() s: Sesion) {
    return this.proveedores.categoriasGasto(s);
  }

  @Requiere('compras.editar')
  @Post('categorias-gasto')
  @Cuerpo(CategoriaGastoSchema)
  crearCategoria(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    const { nombre } = CategoriaGastoSchema.parse(cuerpo);
    return this.proveedores.crearCategoriaGasto(s, nombre);
  }
}
