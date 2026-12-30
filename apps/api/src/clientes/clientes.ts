import { Cuerpo } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { Body, ConflictException, Controller, ForbiddenException, Get, Injectable, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { normalizarRut, parsearRut } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { deudaDe, saldosAFavor } from '../cobranza/credito';
import { DbService, Q } from '../comun/db.service';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { parsearId } from '../comun/id';
import { RutSchema } from '../empresas/empresas.esquemas';
import { GLOSA_PAIS } from '../exportacion/tablas';
import { anotarEvento } from '../integracion/anotar';
import { tienePermiso } from '../permisos/catalogo';
import { cambioDeLista } from '../precios/comun';
import { parcial } from '../comun/parcial';
import { ConVersion, exigirVersion, resumenDe, VersionLeida } from '../comun/version';

const textoOpcional = (max: number) => z.string().trim().max(max).nullish().transform((v) => (v ? v : null));

// Largos máximos de los campos del receptor en los documentos del SII.
const CamposCliente = z.object({
  /** Obligatorio salvo en los clientes extranjeros, que no tienen RUT (hito C7.2). */
  rut: RutSchema.optional(),
  extranjero: z.boolean().default(false),
  /** País del cliente extranjero: código de país de Aduana (Anexo 51-9), el que pide la factura de exportación. */
  pais: z
    .number()
    .int()
    .refine((v) => GLOSA_PAIS.has(v), 'No es un código de país de Aduana')
    .nullish()
    .transform((v) => v ?? null),
  /** Identificador fiscal en su país (NumId de la factura de exportación). */
  identificadorFiscal: textoOpcional(20),
  razonSocial: z.string().trim().min(2).max(100),
  giro: textoOpcional(40),
  direccion: textoOpcional(70),
  comuna: textoOpcional(20),
  ciudad: textoOpcional(20),
  email: z.string().trim().email().max(80).nullish().transform((v) => v || null),
  telefono: textoOpcional(20),
  activo: z.boolean().optional(),
  /** Compra para revender: su factura lleva el impuesto adicional de las bebidas (ILA). */
  revende: z.boolean().optional(),
  // Condiciones de crédito: exigen credito.autorizar.
  limiteCredito: z.number().int().min(0).max(1e13).optional(),
  diasCredito: z.number().int().min(0).max(365).optional(),
  bloqueado: z.boolean().optional(),
  motivoBloqueo: z.string().trim().max(200).nullish(),
  /** Lista de precios con que se le vende; sin ella, la de la sucursal o el precio de góndola. Cambiarla exige precios.editar. */
  listaPrecioId: z.string().uuid().nullable().optional(),
});
export const ClienteSchema = CamposCliente.superRefine((d, ctx) => {
  if (d.extranjero) {
    if (d.rut) ctx.addIssue({ code: 'custom', path: ['rut'], message: 'Un cliente extranjero no lleva RUT: indica su país y su identificador fiscal' });
    if (!d.pais) ctx.addIssue({ code: 'custom', path: ['pais'], message: 'Indica el país del cliente extranjero' });
  } else if (!d.rut) {
    ctx.addIssue({ code: 'custom', path: ['rut'], message: 'Indica el RUT del cliente' });
  }
});
export const ActualizarClienteSchema = parcial(CamposCliente.omit({ rut: true, extranjero: true }));

/** RUT de un cliente para mostrar ("76086428-5"), o null si es extranjero (hito C7.2). */
export const rutCliente = (rut: number | string | null | undefined, dv: string | null | undefined): string | null =>
  rut === null || rut === undefined || !dv ? null : normalizarRut({ cuerpo: Number(rut), dv });

/** Condiciones de crédito de un cliente (PUT /cobranza/clientes/:id/credito). */
export const CreditoClienteSchema = z.object({
  limiteCredito: z.number().int().min(0).max(1e13),
  diasCredito: z.number().int().min(0).max(365),
  bloqueado: z.boolean(),
  motivoBloqueo: textoOpcional(200),
});

const CAMPOS_CREDITO = ['limiteCredito', 'diasCredito', 'bloqueado', 'motivoBloqueo'] as const;

export const aCliente = (c: Record<string, any>, deuda = 0, saldoAFavor = 0) => ({
  id: c.id as string,
  rut: rutCliente(c.rut, c.dv),
  razonSocial: c.razon_social as string,
  extranjero: Boolean(c.extranjero),
  pais: c.pais === null || c.pais === undefined ? null : Number(c.pais),
  paisNombre: c.pais === null || c.pais === undefined ? null : (GLOSA_PAIS.get(Number(c.pais)) ?? null),
  identificadorFiscal: (c.identificador_fiscal ?? null) as string | null,
  giro: c.giro as string | null,
  direccion: c.direccion as string | null,
  comuna: c.comuna as string | null,
  ciudad: c.ciudad as string | null,
  email: c.email as string | null,
  telefono: c.telefono as string | null,
  /** Tiene lo que el SII exige para facturarle. */
  facturable: Boolean(c.giro && c.direccion && c.comuna),
  limiteCredito: Number(c.limite_credito ?? 0),
  diasCredito: Number(c.dias_credito ?? 30),
  bloqueado: Boolean(c.bloqueado),
  motivoBloqueo: (c.motivo_bloqueo ?? null) as string | null,
  activo: c.activo !== false,
  revende: Boolean(c.revende),
  listaPrecioId: (c.lista_precio_id ?? null) as string | null,
  /** Deuda vigente: ventas a crédito pendientes y cheques protestados sin regularizar. */
  deuda,
  /** Anticipos recibidos y sin usar. */
  saldoAFavor,
  /** Lo que se le puede vender a crédito: límite menos deuda, más su saldo a favor. */
  disponible: Math.max(0, Number(c.limite_credito ?? 0) - deuda + saldoAFavor),
  /** De lo que se edita en la ficha: ni su deuda ni sus avisos de cobranza cuentan. */
  version: resumenDe([
    c.razon_social, c.pais, c.identificador_fiscal, c.giro, c.direccion, c.comuna, c.ciudad, c.email, c.telefono, Number(c.limite_credito ?? 0), Number(c.dias_credito ?? 30), Boolean(c.bloqueado),
    c.motivo_bloqueo, c.activo !== false, Boolean(c.revende), c.lista_precio_id,
  ]),
});

/** Clientes con su deuda vigente. */
export async function conDeuda(q: Q, filas: Record<string, any>[]) {
  const ids = filas.map((c) => c.id as string);
  const deudas = await deudaDe(q, ids);
  const favor = await saldosAFavor(q, ids);
  return filas.map((c) => aCliente(c, deudas.get(c.id) ?? 0, favor.get(c.id) ?? 0));
}

@Injectable()
export class ClientesService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  async buscar(s: Sesion, texto: string) {
    const rut = parsearRut(texto);
    return this.db.tx(s.tenantId, async (q) =>
      conDeuda(
        q,
        await q(
          `SELECT * FROM clientes
            WHERE $1::text = '' OR lower(razon_social) LIKE '%' || lower($1) || '%' OR rut = $2
            ORDER BY lower(razon_social) LIMIT 20`,
          [texto.trim(), rut?.cuerpo ?? -1],
        ),
      ),
    );
  }

  async porRut(s: Sesion, texto: string) {
    const rut = parsearRut(texto);
    if (!rut) throw new NotFoundException('RUT inválido');
    return this.db.tx(s.tenantId, async (q) => {
      const [c] = await q(`SELECT * FROM clientes WHERE rut = $1`, [rut.cuerpo]);
      if (!c) throw new NotFoundException('No hay un cliente con ese RUT');
      return (await conDeuda(q, [c]))[0];
    });
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [c] = await q(`SELECT * FROM clientes WHERE id = $1`, [id]);
      if (!c) throw new NotFoundException('El cliente no existe');
      return (await conDeuda(q, [c]))[0];
    });
  }

  private exigirPermisoCredito(s: Sesion, d: Record<string, unknown>) {
    if (CAMPOS_CREDITO.some((k) => d[k] !== undefined) && !tienePermiso(s, 'credito.autorizar')) {
      throw new ForbiddenException('Solo quien autoriza créditos puede cambiar las condiciones de crédito del cliente');
    }
  }

  crear(s: Sesion, d: z.infer<typeof ClienteSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      this.exigirPermisoCredito(s, d);
      if (d.rut) {
        const [existe] = await q(`SELECT 1 FROM clientes WHERE rut = $1`, [d.rut.cuerpo]);
        if (existe) throw new ConflictException('Ya hay un cliente con ese RUT');
      }
      const lista = await cambioDeLista(q, s, null, d.listaPrecioId ?? null);
      const [c] = await q(
        `INSERT INTO clientes (tenant_id, rut, dv, razon_social, giro, direccion, comuna, ciudad, email, telefono, activo, limite_credito, dias_credito,
                               bloqueado, motivo_bloqueo, extranjero, pais, identificador_fiscal, lista_precio_id, revende)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING *`,
        [
          s.tenantId, d.rut?.cuerpo ?? null, d.rut?.dv ?? null, d.razonSocial, d.giro, d.direccion, d.comuna, d.ciudad, d.email, d.telefono, d.activo ?? true,
          d.limiteCredito ?? 0, d.diasCredito ?? 30, d.bloqueado ?? false, d.motivoBloqueo || null, d.extranjero, d.extranjero ? d.pais : null,
          d.identificadorFiscal, d.listaPrecioId ?? null, !d.extranjero && (d.revende ?? false),
        ],
      );
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cliente', entidadId: c.id, accion: 'crear',
        cambios: { rut: d.rut ? normalizarRut(d.rut) : null, razonSocial: d.razonSocial, ...(d.extranjero ? { extranjero: true, pais: d.pais } : {}), ...lista }, ip: s.ip,
      });
      anotarEvento(q, 'cliente.guardado', c.id);
      return aCliente(c, 0);
    });
  }

  actualizar(s: Sesion, id: string, d: z.infer<typeof ActualizarClienteSchema>, version?: string) {
    return this.db.tx(s.tenantId, async (q) => {
      this.exigirPermisoCredito(s, d);
      const [antes] = await q(`SELECT * FROM clientes WHERE id = $1 FOR UPDATE`, [id]);
      if (!antes) throw new NotFoundException('El cliente no existe');
      await exigirVersion(q, { leida: version, entidad: 'cliente', id, actual: async () => (await conDeuda(q, [antes]))[0] });
      const { listaPrecioId, ...datos } = d;
      const lista = await cambioDeLista(q, s, antes.lista_precio_id, listaPrecioId);
      const columnas: Record<string, unknown> = {
        razon_social: d.razonSocial, giro: d.giro, direccion: d.direccion, comuna: d.comuna, ciudad: d.ciudad, email: d.email, telefono: d.telefono,
        activo: d.activo, revende: antes.extranjero ? undefined : d.revende, limite_credito: d.limiteCredito, dias_credito: d.diasCredito, bloqueado: d.bloqueado,
        motivo_bloqueo: d.motivoBloqueo === undefined ? undefined : d.motivoBloqueo || null,
        // Hito C7.2: el país solo aplica a los clientes extranjeros.
        pais: antes.extranjero ? (d.pais ?? undefined) : undefined, identificador_fiscal: d.identificadorFiscal,
        lista_precio_id: listaPrecioId,
      };
      const presentes = Object.entries(columnas).filter(([, v]) => v !== undefined);
      const [despues] = presentes.length
        ? await q(`UPDATE clientes SET ${presentes.map(([c], i) => `${c} = $${i + 2}`).join(', ')}, actualizado_en = now() WHERE id = $1 RETURNING *`, [id, ...presentes.map(([, v]) => v)])
        : [antes];
      const cambios = { ...this.auditoria.diferencias(aCliente(antes), datos), ...lista };
      if (Object.keys(cambios).length) {
        await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cliente', entidadId: id, accion: 'editar', cambios, ip: s.ip });
        anotarEvento(q, 'cliente.guardado', id);
      }
      return (await conDeuda(q, [despues]))[0];
    });
  }
}

@ApiTags('Clientes')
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

  @SoloSesion()
  @Get(':id')
  obtener(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.clientes.obtener(s, parsearId(id));
  }

  @Requiere('clientes.editar')
  @Post()
  @Cuerpo(ClienteSchema)
  crear(@SesionActual() s: Sesion, @Body() cuerpo: unknown) {
    return this.clientes.crear(s, ClienteSchema.parse(cuerpo));
  }

  @Requiere('clientes.editar')
  @Patch(':id')
  @Cuerpo(ActualizarClienteSchema)
  @ConVersion()
  actualizar(@SesionActual() s: Sesion, @Param('id') id: string, @VersionLeida() version: string | undefined, @Body() cuerpo: unknown) {
    return this.clientes.actualizar(s, parsearId(id), ActualizarClienteSchema.parse(cuerpo), version);
  }
}
