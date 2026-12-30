import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { parcial } from '../comun/parcial';
import { anotarEvento } from '../integracion/anotar';
import { esFecha } from '../reportes-medida/definicion';
import { claveDeCampo } from './en-reportes';
import { ENTIDADES, EntidadConCampos, exigirCampos } from './entidades';

const MAX_POR_ENTIDAD = 30;
/** Una línea: el nombre y las opciones aparecen en reportes, filtros y en las instrucciones del asistente. */
const Linea = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{C}]*$/u, 'Usa solo letras, números y signos');

const Entidad = z.enum(Object.keys(ENTIDADES) as [EntidadConCampos, ...EntidadConCampos[]]);
const Opciones = z
  .array(Linea(60))
  .max(50, 'Usa hasta 50 opciones')
  .refine((xs) => new Set(xs.map((x) => x.toLowerCase())).size === xs.length, 'Hay una opción repetida');

export const CrearCampoSchema = z
  .object({
    entidad: Entidad,
    nombre: Linea(40),
    tipo: z.enum(['texto', 'numero', 'fecha', 'si_no', 'lista']),
    ayuda: Linea(120).nullish(),
    /** Solo en las listas. */
    opciones: Opciones.default([]),
  })
  .refine((c) => (c.tipo === 'lista') === c.opciones.length > 0, { path: ['opciones'], error: (e) => ((e.input as { tipo?: string })?.tipo === 'lista' ? 'Escribe al menos una opción' : 'Solo las listas llevan opciones') });
/** Ni el tipo ni la ficha se cambian: lo ya escrito dejaría de calzar. */
export const EditarCampoSchema = parcial(z.object({ nombre: Linea(40), ayuda: Linea(120).nullable(), opciones: Opciones, activo: z.boolean() }));

export const RegistroSchema = z.object({ entidad: Entidad, entidadId: z.string().uuid() });
export const GuardarValoresSchema = RegistroSchema.extend({
  /** Por id de campo: texto, número, fecha AAAA-MM-DD, verdadero o falso, una opción de la lista, o null para vaciarlo. */
  valores: z.record(z.string().uuid(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
});

type Tipo = 'texto' | 'numero' | 'fecha' | 'si_no' | 'lista';
interface FilaCampo {
  id: string;
  entidad: EntidadConCampos;
  nombre: string;
  tipo: Tipo;
  ayuda: string | null;
  opciones: string[];
  activo: boolean;
}

const LISTAR = `SELECT c.*, (SELECT count(*)::int FROM campos_valores v WHERE v.campo_id = c.id) AS usos FROM campos_propios c`;

@Injectable()
export class CamposPropiosService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /* ------------------------------------------------------------------ los campos */

  async listar(s: Sesion) {
    return (await this.db.tx(s.tenantId, (q) => q(`${LISTAR} ORDER BY c.creado_en, c.id`))).map(aRespuesta);
  }

  crear(s: Sesion, d: z.infer<typeof CrearCampoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      // De a uno por empresa: dos a la vez no pueden pasar juntos el límite.
      await q(`SELECT pg_advisory_xact_lock(hashtext('campos_propios:' || $1::text))`, [s.tenantId]);
      const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM campos_propios WHERE entidad = $1`, [d.entidad]);
      if (n >= MAX_POR_ENTIDAD) throw new ConflictException(`Cada ficha admite hasta ${MAX_POR_ENTIDAD} campos propios, contando los archivados`);
      await this.exigirNombreLibre(q, d.entidad, d.nombre);
      const [{ id }] = await q<{ id: string }>(
        `INSERT INTO campos_propios (tenant_id, entidad, nombre, tipo, ayuda, opciones, creado_por) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [s.tenantId, d.entidad, d.nombre, d.tipo, d.ayuda ?? null, d.opciones, s.usuarioId],
      );
      await this.anotar(q, s, 'campo_propio', id, 'crear', { ficha: d.entidad, nombre: d.nombre, tipo: d.tipo, ...(d.opciones.length ? { opciones: d.opciones } : {}) });
      return this.uno(q, id);
    });
  }

  editar(s: Sesion, id: string, d: z.infer<typeof EditarCampoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await q(`SELECT pg_advisory_xact_lock(hashtext('campos_propios:' || $1::text))`, [s.tenantId]);
      const c = await this.bloquear(q, id);
      if (d.nombre) await this.exigirNombreLibre(q, c.entidad, d.nombre, id);
      if (d.opciones) {
        if (c.tipo !== 'lista') throw new BadRequestException('Solo las listas llevan opciones');
        if (!d.opciones.length) throw new BadRequestException('Escribe al menos una opción');
        const [enUso] = await q<{ valor: string; n: number }>(
          `SELECT valor, count(*)::int AS n FROM campos_valores WHERE campo_id = $1 AND valor <> ALL($2::text[]) GROUP BY valor ORDER BY 2 DESC, 1 LIMIT 1`, [id, d.opciones],
        );
        if (enUso) throw new ConflictException(`No se puede quitar «${enUso.valor}»: ${enUso.n === 1 ? 'la usa 1 registro' : `la usan ${enUso.n} registros`}`);
      }
      await q(`UPDATE campos_propios SET nombre = $2, ayuda = $3, opciones = $4, activo = $5 WHERE id = $1`, [
        id, d.nombre ?? c.nombre, d.ayuda === undefined ? c.ayuda : d.ayuda, d.opciones ?? c.opciones, d.activo ?? c.activo,
      ]);
      const cambios = this.auditoria.diferencias({ nombre: c.nombre, ayuda: c.ayuda, opciones: c.opciones, activo: c.activo }, d);
      if (Object.keys(cambios).length) await this.anotar(q, s, 'campo_propio', id, 'editar', { campo: c.nombre, ...cambios });
      return this.uno(q, id);
    });
  }

  eliminar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const c = await this.bloquear(q, id);
      const [{ usos, reportes }] = await q<{ usos: number; reportes: number }>(
        `SELECT (SELECT count(*)::int FROM campos_valores WHERE campo_id = $1) AS usos,
                (SELECT count(*)::int FROM reportes_medida WHERE strpos(definicion::text, $2) > 0) AS reportes`, [id, claveDeCampo(id)],
      );
      if (usos || reportes) {
        const donde = usos ? (usos === 1 ? 'lo tiene 1 registro' : `lo tienen ${usos} registros`) : reportes === 1 ? 'lo usa 1 reporte' : `lo usan ${reportes} reportes`;
        throw new ConflictException(`No se puede eliminar «${c.nombre}»: ${donde}. Archívalo para que deje de aparecer`);
      }
      await q(`DELETE FROM campos_propios WHERE id = $1`, [id]);
      await this.anotar(q, s, 'campo_propio', id, 'eliminar', { ficha: c.entidad, nombre: c.nombre });
      return { ok: true };
    });
  }

  /* ------------------------------------------------------------------ lo escrito en cada ficha */

  valores(s: Sesion, d: z.infer<typeof RegistroSchema>) {
    exigirCampos(s, d.entidad, 'ver');
    return this.db.tx(s.tenantId, (q) => this.leer(q, d));
  }

  guardar(s: Sesion, d: z.infer<typeof GuardarValoresSchema>) {
    exigirCampos(s, d.entidad, 'editar');
    return this.db.tx(s.tenantId, async (q) => {
      // El registro se bloquea para que dos guardados a la vez queden bien anotados; los campos, para que no cambien sus opciones.
      const [registro] = await q(`SELECT id FROM ${ENTIDADES[d.entidad].tabla} WHERE id = $1 FOR UPDATE`, [d.entidadId]);
      if (!registro) throw new NotFoundException('El registro no existe');
      const ids = Object.keys(d.valores);
      const campos = await q<FilaCampo>(`SELECT * FROM campos_propios WHERE entidad = $1 AND activo AND id = ANY($2::uuid[]) ORDER BY id FOR SHARE`, [d.entidad, ids]);
      if (campos.length !== ids.length) throw new ConflictException('Los campos de esta ficha cambiaron: actualiza la página');
      const previos = new Map((await q<{ campo_id: string; valor: string }>(`SELECT campo_id, valor FROM campos_valores WHERE registro_id = $1 AND campo_id = ANY($2::uuid[])`, [d.entidadId, ids])).map((v) => [v.campo_id, v.valor]));
      const cambios: Record<string, { antes: string | null; despues: string | null }> = {};
      for (const c of campos) {
        const antes = previos.get(c.id) ?? null;
        const despues = normalizar(c, d.valores[c.id]);
        if (antes === despues) continue;
        cambios[c.nombre] = { antes, despues };
        if (despues === null) await q(`DELETE FROM campos_valores WHERE campo_id = $1 AND registro_id = $2`, [c.id, d.entidadId]);
        else {
          await q(
            `INSERT INTO campos_valores (tenant_id, campo_id, registro_id, valor) VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id, campo_id, registro_id) DO UPDATE SET valor = excluded.valor`,
            [s.tenantId, c.id, d.entidadId, despues],
          );
        }
      }
      if (Object.keys(cambios).length) {
        await this.anotar(q, s, d.entidad, d.entidadId, 'editar', cambios);
        const { tabla, marca } = ENTIDADES[d.entidad];
        if (marca) await q(`UPDATE ${tabla} SET actualizado_en = now() WHERE id = $1`, [d.entidadId]);
        if (d.entidad === 'producto' || d.entidad === 'cliente') anotarEvento(q, `${d.entidad}.guardado`, d.entidadId);
      }
      return this.leer(q, d);
    });
  }

  /** Lo mismo, con los campos por su nombre (sin importar mayúsculas) o por su id: así los escribe otro sistema. */
  async guardarPorNombre(q: Q, s: Sesion, entidad: EntidadConCampos, entidadId: string, valores: Record<string, unknown>): Promise<void> {
    if (!Object.keys(valores).length) return;
    const campos = await q<{ id: string; nombre: string }>(`SELECT id, nombre FROM campos_propios WHERE entidad = $1 AND activo ORDER BY creado_en, id`, [entidad]);
    const porId: Record<string, unknown> = {};
    const errores: Record<string, string[]> = {};
    for (const [clave, valor] of Object.entries(valores)) {
      const c = campos.find((x) => x.id === clave || x.nombre.toLowerCase() === clave.trim().toLowerCase());
      if (c) porId[c.id] = valor;
      else errores[`camposPropios.${clave}`] = [campos.length ? `No existe. Los campos son: ${campos.map((x) => x.nombre).join(', ')}` : 'No existe: esta ficha no tiene campos propios'];
    }
    if (Object.keys(errores).length) throw new BadRequestException({ message: 'Revisa los campos propios', errores });
    await this.guardar(s, GuardarValoresSchema.parse({ entidad, entidadId, valores: porId }));
  }

  private async leer(q: Q, d: z.infer<typeof RegistroSchema>) {
    const filas = await q<FilaCampo & { valor: string | null }>(
      `SELECT c.*, v.valor FROM campos_propios c LEFT JOIN campos_valores v ON v.campo_id = c.id AND v.registro_id = $2 WHERE c.entidad = $1 AND c.activo ORDER BY c.creado_en, c.id`,
      [d.entidad, d.entidadId],
    );
    return filas.map((f) => ({
      id: f.id, nombre: f.nombre, tipo: f.tipo, ayuda: f.ayuda, opciones: f.opciones,
      valor: f.valor === null ? null : f.tipo === 'numero' ? Number(f.valor) : f.tipo === 'si_no' ? f.valor === 'true' : f.valor,
    }));
  }

  private async exigirNombreLibre(q: Q, entidad: string, nombre: string, salvo: string | null = null) {
    const [otro] = await q<{ activo: boolean }>(`SELECT activo FROM campos_propios WHERE entidad = $1 AND lower(nombre) = lower($2) AND id IS DISTINCT FROM $3::uuid`, [entidad, nombre, salvo]);
    if (otro) throw new ConflictException(otro.activo ? 'Ya hay un campo con ese nombre' : 'Ya hay un campo archivado con ese nombre: puedes volver a usarlo');
  }

  private async bloquear(q: Q, id: string) {
    const [c] = await q<FilaCampo>(`SELECT * FROM campos_propios WHERE id = $1 FOR UPDATE`, [id]);
    if (!c) throw new NotFoundException('El campo no existe');
    return c;
  }

  private async uno(q: Q, id: string) {
    return aRespuesta((await q(`${LISTAR} WHERE c.id = $1`, [id]))[0]);
  }

  private anotar(q: Q, s: Sesion, entidad: string, entidadId: string, accion: string, cambios: Record<string, unknown>) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad, entidadId, accion, cambios, ip: s.ip });
  }
}

/** Al borrar registros, lo escrito en sus campos propios se va con ellos. */
export async function borrarCamposDe(q: Q, registroIds: string[]): Promise<void> {
  await q(`DELETE FROM campos_valores WHERE registro_id = ANY($1::uuid[])`, [registroIds]);
}

/** El valor como se guarda, o null si queda vacío. Explica qué se espera si no calza con el tipo del campo. */
function normalizar(c: FilaCampo, valor: string | number | boolean | null): string | null {
  const v = typeof valor === 'string' ? valor.trim() : valor;
  if (v === null || v === '') return null;
  const falla = (espera: string): never => {
    throw new BadRequestException({ message: `«${c.nombre}» ${espera}`, errores: { [c.id]: [espera.charAt(0).toUpperCase() + espera.slice(1)] } });
  };
  switch (c.tipo) {
    case 'numero': {
      if (typeof v !== 'number' || Math.abs(v) >= 1e12) return falla('debe ser un número');
      const texto = v.toFixed(6).replace(/\.?0+$/, '');
      if (Number(texto) !== v) return falla('admite hasta 6 decimales');
      return texto === '-0' ? '0' : texto;
    }
    case 'fecha': return typeof v === 'string' && esFecha(v) ? v : falla('debe ser una fecha');
    case 'si_no': return typeof v === 'boolean' ? String(v) : falla('debe ser sí o no');
    case 'lista': return typeof v === 'string' && c.opciones.includes(v) ? v : falla('debe ser una de sus opciones');
    case 'texto': return typeof v === 'string' && v.length <= 200 ? v : falla('debe ser un texto de hasta 200 letras');
  }
}

const aRespuesta = (c: Record<string, any>) => ({
  id: c.id as string, entidad: c.entidad as EntidadConCampos, nombre: c.nombre as string, tipo: c.tipo as Tipo, ayuda: c.ayuda as string | null,
  opciones: c.opciones as string[], activo: c.activo as boolean, usos: Number(c.usos),
});
