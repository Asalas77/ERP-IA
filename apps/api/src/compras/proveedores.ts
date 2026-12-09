import { Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { Body, ConflictException, Controller, Get, Injectable, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { normalizarRut, parsearRut } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { RutSchema } from '../empresas/empresas.esquemas';

const CategoriaGastoSchema = z.object({ nombre: z.string().trim().min(2).max(60) });

const textoOpcional = (max: number) => z.string().trim().max(max).nullish().transform((v) => (v ? v : null));

export const ProveedorSchema = z.object({
  rut: RutSchema,
  razonSocial: z.string().trim().min(2).max(100),
  giro: textoOpcional(80),
  direccion: textoOpcional(70),
  comuna: textoOpcional(40),
  email: z.string().trim().email().max(80).nullish().transform((v) => v || null),
  telefono: textoOpcional(20),
  contacto: textoOpcional(80),
  diasCredito: z.number().int().min(0).max(365).default(30),
  banco: textoOpcional(40),
  tipoCuenta: z.enum(['corriente', 'vista', 'ahorro']).nullish().transform((v) => v ?? null),
  numeroCuenta: textoOpcional(30),
  emailPagos: z.string().trim().email().max(80).nullish().transform((v) => v || null),
  categoriaGastoId: z.string().uuid().nullish().transform((v) => v ?? null),
});
export const ActualizarProveedorSchema = ProveedorSchema.omit({ rut: true }).partial().extend({ activo: z.boolean().optional() });

export const aProveedor = (p: Record<string, any>) => ({
  id: p.id as string,
  rut: normalizarRut({ cuerpo: p.rut, dv: p.dv }),
  razonSocial: p.razon_social as string,
  giro: p.giro as string | null,
  direccion: p.direccion as string | null,
  comuna: p.comuna as string | null,
  email: p.email as string | null,
  telefono: p.telefono as string | null,
  contacto: p.contacto as string | null,
  diasCredito: Number(p.dias_credito),
  banco: p.banco as string | null,
  tipoCuenta: p.tipo_cuenta as string | null,
  numeroCuenta: p.numero_cuenta as string | null,
  emailPagos: (p.email_pagos ?? null) as string | null,
  categoriaGastoId: p.categoria_gasto_id as string | null,
  activo: p.activo as boolean,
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
  categoriaGastoId: 'categoria_gasto_id', activo: 'activo', emailPagos: 'email_pagos',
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
            AND ($1::text = '' OR lower(razon_social) LIKE '%' || lower($1) || '%' OR rut = $2)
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
      const [existe] = await q(`SELECT 1 FROM proveedores WHERE rut = $1`, [d.rut.cuerpo]);
      if (existe) throw new ConflictException('Ya hay un proveedor con ese RUT');
      const [p] = await q(
        `INSERT INTO proveedores (tenant_id, rut, dv, razon_social, giro, direccion, comuna, email, telefono, contacto, dias_credito,
                                  banco, tipo_cuenta, numero_cuenta, categoria_gasto_id, email_pagos)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
        [
          s.tenantId, d.rut.cuerpo, d.rut.dv, d.razonSocial, d.giro, d.direccion, d.comuna, d.email, d.telefono, d.contacto,
          d.diasCredito, d.banco, d.tipoCuenta, d.numeroCuenta, d.categoriaGastoId, d.emailPagos,
        ],
      );
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'proveedor', entidadId: p.id, accion: 'crear',
        cambios: { rut: normalizarRut(d.rut), razonSocial: d.razonSocial }, ip: s.ip,
      });
      return aProveedor(p);
    });
  }

  actualizar(s: Sesion, id: string, d: z.infer<typeof ActualizarProveedorSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [antes] = await q(`SELECT * FROM proveedores WHERE id = $1 FOR UPDATE`, [id]);
      if (!antes) throw new NotFoundException('El proveedor no existe');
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
  actualizar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.proveedores.actualizar(s, parsearId(id), ActualizarProveedorSchema.parse(cuerpo));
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
