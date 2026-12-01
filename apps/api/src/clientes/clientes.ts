import { Body, ConflictException, Controller, Get, Injectable, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { normalizarRut, parsearRut } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService } from '../comun/db.service';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { RutSchema } from '../empresas/empresas.esquemas';

const textoOpcional = (max: number) => z.string().trim().max(max).nullish().transform((v) => (v ? v : null));

// Largos máximos de los campos del receptor en los documentos del SII.
export const ClienteSchema = z.object({
  rut: RutSchema,
  razonSocial: z.string().trim().min(2).max(100),
  giro: textoOpcional(40),
  direccion: textoOpcional(70),
  comuna: textoOpcional(20),
  ciudad: textoOpcional(20),
  email: z.string().trim().email().max(80).nullish().transform((v) => v || null),
  telefono: textoOpcional(20),
});
export const ActualizarClienteSchema = ClienteSchema.omit({ rut: true }).partial();

const aCliente = (c: Record<string, any>) => ({
  id: c.id as string,
  rut: normalizarRut({ cuerpo: c.rut, dv: c.dv }),
  razonSocial: c.razon_social as string,
  giro: c.giro as string | null,
  direccion: c.direccion as string | null,
  comuna: c.comuna as string | null,
  ciudad: c.ciudad as string | null,
  email: c.email as string | null,
  telefono: c.telefono as string | null,
  /** Tiene lo que el SII exige para facturarle. */
  facturable: Boolean(c.giro && c.direccion && c.comuna),
});

@Injectable()
export class ClientesService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  async buscar(s: Sesion, texto: string) {
    const rut = parsearRut(texto);
    const filas = await this.db.tx(s.tenantId, (q) =>
      q(
        `SELECT * FROM clientes
          WHERE $1::text = '' OR lower(razon_social) LIKE '%' || lower($1) || '%' OR rut = $2
          ORDER BY lower(razon_social) LIMIT 20`,
        [texto.trim(), rut?.cuerpo ?? -1],
      ),
    );
    return filas.map(aCliente);
  }

  async porRut(s: Sesion, texto: string) {
    const rut = parsearRut(texto);
    if (!rut) throw new NotFoundException('RUT inválido');
    const [c] = await this.db.tx(s.tenantId, (q) => q(`SELECT * FROM clientes WHERE rut = $1`, [rut.cuerpo]));
    if (!c) throw new NotFoundException('No hay un cliente con ese RUT');
    return aCliente(c);
  }

  crear(s: Sesion, d: z.infer<typeof ClienteSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [existe] = await q(`SELECT 1 FROM clientes WHERE rut = $1`, [d.rut.cuerpo]);
      if (existe) throw new ConflictException('Ya hay un cliente con ese RUT');
      const [c] = await q(
        `INSERT INTO clientes (tenant_id, rut, dv, razon_social, giro, direccion, comuna, ciudad, email, telefono)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [s.tenantId, d.rut.cuerpo, d.rut.dv, d.razonSocial, d.giro, d.direccion, d.comuna, d.ciudad, d.email, d.telefono],
      );
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cliente', entidadId: c.id, accion: 'crear', cambios: { rut: normalizarRut(d.rut), razonSocial: d.razonSocial }, ip: s.ip });
      return aCliente(c);
    });
  }

  actualizar(s: Sesion, id: string, d: z.infer<typeof ActualizarClienteSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [antes] = await q(`SELECT * FROM clientes WHERE id = $1 FOR UPDATE`, [id]);
      if (!antes) throw new NotFoundException('El cliente no existe');
      const columnas: Record<string, unknown> = {
        razon_social: d.razonSocial, giro: d.giro, direccion: d.direccion, comuna: d.comuna, ciudad: d.ciudad, email: d.email, telefono: d.telefono,
      };
      const presentes = Object.entries(columnas).filter(([, v]) => v !== undefined);
      const [despues] = presentes.length
        ? await q(`UPDATE clientes SET ${presentes.map(([c], i) => `${c} = $${i + 2}`).join(', ')}, actualizado_en = now() WHERE id = $1 RETURNING *`, [id, ...presentes.map(([, v]) => v)])
        : [antes];
      const cambios = this.auditoria.diferencias(aCliente(antes), d);
      if (Object.keys(cambios).length) {
        await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cliente', entidadId: id, accion: 'editar', cambios, ip: s.ip });
      }
      return aCliente(despues);
    });
  }
}

@Controller('clientes')
export class ClientesController {
  constructor(private readonly clientes: ClientesService) {}

  /** El cajero busca clientes para facturar; crearlos o editarlos exige clientes.editar. */
  @SoloSesion()
  @Get()
  buscar(@SesionActual() s: Sesion, @Query('buscar') buscar = '') {
    return this.clientes.buscar(s, String(buscar).slice(0, 80));
  }

  @SoloSesion()
  @Get('rut/:rut')
  porRut(@SesionActual() s: Sesion, @Param('rut') rut: string) {
    return this.clientes.porRut(s, rut);
  }

  @Requiere('clientes.editar')
  @Post()
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.clientes.crear(s, ClienteSchema.parse(cuerpo));
  }

  @Requiere('clientes.editar')
  @Patch(':id')
  actualizar(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.clientes.actualizar(s, parsearId(id), ActualizarClienteSchema.parse(cuerpo));
  }
}
