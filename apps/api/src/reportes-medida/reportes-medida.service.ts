import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { cargarCampos } from '../campos-propios/en-reportes';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { CONJUNTOS, Definicion, DefinicionSchema, OrdenSchema, PeriodoSchema } from './definicion';
import { buscarOpciones, describirCatalogo, ejecutarReporte, prepararReporte, puedeVerConjunto, ResultadoReporte } from './motor';
import { PLANTILLAS } from './plantillas';

const FILAS_EXPORTADAS = 10_000;

const campos = {
  nombre: z.string().trim().min(2, 'Ponle un nombre de al menos 2 letras').max(80, 'Usa hasta 80 letras'),
  descripcion: z.string().trim().max(300, 'Usa hasta 300 letras').nullable().default(null),
  definicion: DefinicionSchema,
  /** true: lo ven las demás personas de la empresa que tengan permiso sobre esos datos. */
  compartido: z.boolean().default(false),
  /** true: otros sistemas lo leen por la API, con los permisos que tenga quien lo creó. Solo esa persona lo cambia. */
  disponibleApi: z.boolean().optional(),
};
export const EditarReporteSchema = z.object(campos);
export const CrearReporteSchema = z.object({ id: z.string().uuid(), ...campos, origen: z.enum(['manual', 'asistente']).default('manual') });
export const ExportarSchema = z.object({ nombre: z.string().trim().max(80).optional(), definicion: DefinicionSchema });
/** Lo que puede mover quien abre un reporte sin permiso para diseñar. */
export const AjusteSchema = z.object({
  periodo: PeriodoSchema.optional(),
  orden: OrdenSchema.optional(),
  comparar: z.enum(['periodo_anterior', 'anio_anterior']).nullable().optional(),
});
export const OpcionesSchema = z.object({
  conjunto: z.enum(CONJUNTOS),
  campo: z.string().max(50),
  buscar: z.string().trim().max(60).default(''),
  /** Ids separados por coma, para mostrar los nombres de un filtro ya guardado. */
  ids: z.string().max(2000).transform((t) => t.split(',').filter(Boolean)).pipe(z.array(z.string().uuid())).optional(),
});
export const EliminarReporteSchema = z.object({ confirmar: z.enum(['true', 'false']).default('false').transform((v) => v === 'true') });

interface FilaReporte {
  id: string;
  nombre: string;
  descripcion: string | null;
  definicion: unknown;
  compartido: boolean;
  disponible_api: boolean;
  origen: string;
  creado_por: string;
  creador: string;
  actualizado_en: Date;
  alertas: number;
}

const REPORTES_SQL = `SELECT r.*, u.nombre AS creador, (SELECT count(*)::int FROM alertas_propias a WHERE a.reporte_id = r.id) AS alertas
  FROM reportes_medida r JOIN usuarios u ON u.id = r.creado_por`;

/** El reporte, si es de esa persona o está compartido. Los permisos sobre sus datos los revisa el motor. */
export async function reporteVisible(q: Q, usuarioId: string, id: string): Promise<FilaReporte & { definicion: Definicion }> {
  const [r] = await q<FilaReporte>(`${REPORTES_SQL} WHERE r.id = $1 AND (r.creado_por = $2 OR r.compartido)`, [id, usuarioId]);
  if (!r) throw new NotFoundException('El reporte no existe o ya no está compartido');
  return { ...r, definicion: DefinicionSchema.parse(r.definicion) };
}

@Injectable()
export class ReportesMedidaService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  async catalogo(s: Sesion) {
    return describirCatalogo(s, await this.db.tx(s.tenantId, (q) => cargarCampos(q)));
  }

  opciones(s: Sesion, f: z.infer<typeof OpcionesSchema>) {
    return this.db.tx(s.tenantId, (q) => buscarOpciones(q, s, f.conjunto, f.campo, f));
  }

  ejecutar(s: Sesion, d: Definicion) {
    return this.db.tx(s.tenantId, (q) => ejecutarReporte(q, s, d));
  }

  async exportar(s: Sesion, nombre: string, d: Definicion) {
    return aCsv(nombre, d, await this.db.tx(s.tenantId, (q) => ejecutarReporte(q, s, d, { limite: FILAS_EXPORTADAS })));
  }

  /* ------------------------------------------------------------------ guardados */

  /** Los propios, los compartidos cuyos datos puede ver y las plantillas que puede ejecutar. */
  async listar(s: Sesion) {
    const filas = await this.db.tx(s.tenantId, (q) => q<FilaReporte>(`${REPORTES_SQL} WHERE r.creado_por = $1 OR r.compartido ORDER BY lower(r.nombre), r.id`, [s.usuarioId]));
    const reportes = filas.flatMap((r) => {
      const conjunto = CONJUNTOS.find((c) => c === (r.definicion as Definicion).conjunto);
      return conjunto && puedeVerConjunto(s, conjunto) ? [{ ...this.resumir(s, r), conjunto }] : [];
    });
    return {
      propios: reportes.filter((r) => r.esMio),
      compartidos: reportes.filter((r) => !r.esMio),
      plantillas: PLANTILLAS.filter((p) => puedeVerConjunto(s, p.definicion.conjunto)),
    };
  }

  private resumir(s: Sesion, r: FilaReporte) {
    const esMio = r.creado_por === s.usuarioId;
    return {
      id: r.id, nombre: r.nombre, descripcion: r.descripcion, compartido: r.compartido, disponibleApi: r.disponible_api, origen: r.origen, creador: r.creador, esMio, puedeEditar: esMio || s.esDueno,
      alertas: Number(r.alertas), actualizadoEn: r.actualizado_en,
    };
  }

  private async abrir(q: Q, s: Sesion, id: string) {
    const r = await reporteVisible(q, s.usuarioId, id);
    if (!puedeVerConjunto(s, r.definicion.conjunto)) throw new ForbiddenException('Tu rol no puede ver los datos de este reporte');
    return r;
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const r = await this.abrir(q, s, id);
      return { ...this.resumir(s, r), definicion: r.definicion };
    });
  }

  private async ajustado(s: Sesion, id: string, a: z.infer<typeof AjusteSchema>) {
    const r = await this.db.tx(s.tenantId, (q) => this.abrir(q, s, id));
    const d: Definicion = { ...r.definicion, ...(a.periodo ? { periodo: a.periodo } : {}), ...(a.orden ? { orden: a.orden } : {}), ...(a.comparar !== undefined ? { comparar: a.comparar ?? undefined } : {}) };
    return { nombre: r.nombre, d };
  }

  async ejecutarGuardado(s: Sesion, id: string, a: z.infer<typeof AjusteSchema>) {
    return this.ejecutar(s, (await this.ajustado(s, id, a)).d);
  }

  async exportarGuardado(s: Sesion, id: string, a: z.infer<typeof AjusteSchema>) {
    const { nombre, d } = await this.ajustado(s, id, a);
    return this.exportar(s, nombre, d);
  }

  async crear(s: Sesion, d: z.infer<typeof CrearReporteSchema>) {
    await this.db.tx(s.tenantId, async (q) => {
      await prepararReporte(q, s, d.definicion);
      const filas = await q(
        `INSERT INTO reportes_medida (id, tenant_id, nombre, descripcion, definicion, compartido, origen, creado_por, disponible_api) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (id) DO NOTHING RETURNING id`,
        [d.id, s.tenantId, d.nombre, d.descripcion, JSON.stringify(d.definicion), d.compartido, d.origen, s.usuarioId, d.disponibleApi ?? false],
      );
      if (!filas.length) {
        const [previo] = await q(`SELECT id FROM reportes_medida WHERE id = $1 AND creado_por = $2`, [d.id, s.usuarioId]);
        if (!previo) throw new ConflictException('Ese identificador ya está en uso: vuelve a guardar');
        return;
      }
      await this.anotar(q, s, d.id, 'crear', { nombre: d.nombre, compartido: d.compartido, origen: d.origen, ...(d.disponibleApi ? { disponibleApi: true } : {}) });
    });
    return this.obtener(s, d.id);
  }

  async editar(s: Sesion, id: string, d: z.infer<typeof EditarReporteSchema>) {
    await this.db.tx(s.tenantId, async (q) => {
      const antes = await this.propioODueno(q, s, id);
      const disponibleApi = d.disponibleApi ?? antes.disponible_api;
      if (disponibleApi && !antes.disponible_api && antes.creado_por !== s.usuarioId) throw new ForbiddenException('Solo quien creó el reporte puede dejarlo disponible por la API: se lee con sus permisos');
      await prepararReporte(q, s, d.definicion);
      await q(`UPDATE reportes_medida SET nombre = $2, descripcion = $3, definicion = $4, compartido = $5, disponible_api = $6, actualizado_en = now() WHERE id = $1`, [
        id, d.nombre, d.descripcion, JSON.stringify(d.definicion), d.compartido, disponibleApi,
      ]);
      await this.anotar(q, s, id, 'editar', this.auditoria.diferencias({ nombre: antes.nombre, descripcion: antes.descripcion, definicion: antes.definicion, compartido: antes.compartido, disponibleApi: antes.disponible_api }, { ...d, disponibleApi }));
    });
    // Un dueño que deja de compartir el reporte de otra persona ya no lo ve.
    return this.db.tx(s.tenantId, async (q) => {
      const [r] = await q<FilaReporte>(`${REPORTES_SQL} WHERE r.id = $1`, [id]);
      return { ...this.resumir(s, r), definicion: d.definicion };
    });
  }

  /** Con el reporte se van sus alertas: si tiene, hay que confirmarlo. */
  async eliminar(s: Sesion, id: string, confirmar: boolean) {
    await this.db.tx(s.tenantId, async (q) => {
      const r = await this.propioODueno(q, s, id);
      if (r.alertas && !confirmar) {
        throw new ConflictException({
          message: r.alertas === 1 ? 'Este reporte tiene una alerta, que también se eliminará' : `Este reporte tiene ${r.alertas} alertas, que también se eliminarán`, codigo: 'tiene_alertas', alertas: r.alertas,
        });
      }
      await q(`DELETE FROM reportes_medida WHERE id = $1`, [id]);
      await this.anotar(q, s, id, 'eliminar', { nombre: r.nombre, alertas: r.alertas });
    });
  }

  private async propioODueno(q: Q, s: Sesion, id: string) {
    const r = await this.abrir(q, s, id);
    if (r.creado_por !== s.usuarioId && !s.esDueno) throw new ForbiddenException('Solo quien creó el reporte o un dueño puede cambiarlo. Guarda una copia para hacerlo tuyo');
    return r;
  }

  private anotar(q: Q, s: Sesion, id: string, accion: string, cambios: Record<string, unknown>) {
    return this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'reporte_medida', entidadId: id, accion, cambios, ip: s.ip });
  }
}

/** Variación con un decimal; null si antes no había con qué comparar. La misma regla del panel. */
const variacion = (ahora: number | null, antes: number | null) => (ahora !== null && antes !== null && antes > 0 ? Math.round(((ahora - antes) / antes) * 1000) / 10 : null);

/** CSV para Excel: separador `;`, coma decimal y BOM. Un texto que parece fórmula lleva un apóstrofo para que no se ejecute. */
export function aCsv(nombre: string, d: Definicion, r: ResultadoReporte) {
  const celda = (v: string | number | null | undefined) => {
    if (v === null || v === undefined) return '';
    const t = typeof v === 'number' ? String(v).replace('.', ',') : /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return /[";\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const conAnterior = (clave: string) => r.anterior && clave.endsWith('_anterior');
  const fila = (x: Record<string, unknown>, esTotal = false) =>
    r.columnas.flatMap((c, i): (string | number | null)[] => {
      if (!c.esMedida) return [esTotal ? (i === 0 ? 'Total' : null) : String(x[c.clave])];
      const valor = x[c.clave] as number | null;
      return conAnterior(c.clave) ? [valor, variacion(x[c.clave.replace(/_anterior$/, '')] as number | null, valor)] : [valor];
    });
  const filas: (string | number | null)[][] = [
    r.columnas.flatMap((c) => (conAnterior(c.clave) ? [c.nombre, 'Variación %'] : [c.nombre])),
    ...r.filas.map((x) => fila(x)),
    ...(d.dimensiones.length ? [fila(r.totales, true)] : []),
    ...(r.truncado ? [[`Solo van las primeras ${r.filas.length} filas. El total las cuenta todas`]] : []),
  ];
  const archivo = nombre.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'reporte';
  return { contenido: `\uFEFF${filas.map((x) => x.map(celda).join(';')).join('\r\n')}\r\n`, nombre: `${archivo}-${r.periodo.desde}-${r.periodo.hasta}.csv` };
}
