import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { parsearRut } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { ComprasService } from '../compras/compras.service';
import { proveedorPorRut } from '../compras/proveedores';
import { comprasDelPeriodo, rangoPeriodo, ventasDelPeriodo } from './datos';
import { parsearHonorarios } from './honorarios';
import { Periodo } from './impuestos.service';
import { BOLETAS, BoletaErp, cuadrarRcv, DocErp, ESTADOS_RCV, parsearRcv, RcvDoc, ResultadoCuadratura, TipoRcv } from './rcv';

const Filas = z.array(z.array(z.coerce.string().max(500)).max(80)).min(1).max(50000);
export const TipoRcvSchema = z.enum(['compras', 'ventas']);
export const ImportarRcvSchema = z.object({
  periodo: Periodo,
  nombreArchivo: z.string().trim().min(1).max(200),
  filas: Filas,
  /** Estado del RCV del archivo, si no trae columna de estado (el SII entrega un archivo por estado). */
  estado: z.enum(ESTADOS_RCV).optional(),
});
export const PeriodoConsultaSchema = z.object({ periodo: Periodo });
export const ImportarHonorariosSchema = z.object({ nombreArchivo: z.string().trim().min(1).max(200), filas: Filas });

const mesTexto = (periodo: string) => `${periodo.slice(5, 7)}-${periodo.slice(0, 4)}`;

/**
 * De dónde salen los documentos del RCV. Hoy, del archivo que el usuario baja del sitio del SII; cuando API_SII
 * pueda leer el RCV (brecha abierta), se agrega la implementación `api_sii`.
 */
export interface FuenteRcv {
  readonly nombre: 'archivo' | 'api_sii';
  documentos(q: Q, tipo: TipoRcv, periodo: string): Promise<RcvDoc[]>;
}

/** El RCV importado desde el archivo del SII: la última importación del período. */
export const FUENTE_ARCHIVO: FuenteRcv = {
  nombre: 'archivo',
  async documentos(q, tipo, periodo) {
    const filas = await q<Record<string, any>>(
      `SELECT fila, tipo_dte, rut_contraparte, razon_social, folio, cantidad, fecha::text AS fecha, exento, neto, iva, iva_no_recuperable, total, estado_sii
         FROM rcv_documentos WHERE tipo = $1 AND periodo = $2 ORDER BY fila NULLS LAST, tipo_dte, folio`,
      [tipo, periodo],
    );
    return filas.map((f) => ({
      fila: f.fila === null ? null : Number(f.fila), tipoDte: Number(f.tipo_dte), rut: f.rut_contraparte, razonSocial: f.razon_social,
      folio: f.folio === null ? null : Number(f.folio), cantidad: Number(f.cantidad), fecha: f.fecha, exento: Number(f.exento), neto: Number(f.neto),
      iva: Number(f.iva), ivaNoRecuperable: Number(f.iva_no_recuperable), total: Number(f.total), estadoSii: f.estado_sii,
    }));
  },
};

/** Hueco para leer el RCV desde API_SII cuando exista ese endpoint. */
export const FUENTE_API_SII: FuenteRcv = {
  nombre: 'api_sii',
  documentos() {
    throw new ConflictException('API_SII todavía no permite leer el RCV: importa el archivo que entrega el sitio del SII');
  },
};

function aCuadratura(c: Record<string, any> | undefined) {
  if (!c) return null;
  return {
    id: c.id as string,
    tipo: c.tipo as TipoRcv,
    periodo: c.periodo as string,
    calculadaEn: c.calculada_en as Date,
    importacion: c.importacion_id
      ? { id: c.importacion_id as string, nombreArchivo: c.nombre_archivo as string, filas: Number(c.filas), importadaEn: c.importada_en as Date }
      : null,
    resultado: c.resultado as ResultadoCuadratura,
  };
}

/** Cuadratura del RCV con ERP-IA e importación del informe de boletas de honorarios recibidas. */
@Injectable()
export class RcvService {
  private readonly fuente: FuenteRcv = FUENTE_ARCHIVO;

  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly compras: ComprasService,
  ) {}

  /* ------------------------------------------------------------------ RCV */

  importar(s: Sesion, tipo: TipoRcv, d: z.infer<typeof ImportarRcvSchema>) {
    let lectura;
    try {
      lectura = parsearRcv(tipo, d.filas, { periodo: d.periodo, estado: d.estado });
    } catch (e) {
      throw new BadRequestException(e instanceof Error ? e.message : 'No se pudo leer el archivo del RCV');
    }
    const fuera = lectura.documentos.filter((x) => x.fecha && x.fecha.slice(0, 7) !== d.periodo);
    return this.db.tx(s.tenantId, async (q) => {
      const [imp] = await q<{ id: string }>(
        `INSERT INTO rcv_importaciones (tenant_id, tipo, periodo, nombre_archivo, filas, importada_por) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [s.tenantId, tipo, d.periodo, d.nombreArchivo, lectura.documentos.length, s.usuarioId],
      );
      // Reimportar el mismo período reemplaza lo importado antes.
      await q(`DELETE FROM rcv_documentos WHERE tipo = $1 AND periodo = $2`, [tipo, d.periodo]);
      if (lectura.documentos.length) {
        await q(
          `INSERT INTO rcv_documentos (tenant_id, importacion_id, tipo, periodo, fila, tipo_dte, rut_contraparte, razon_social, folio, cantidad, fecha,
                                       exento, neto, iva, iva_no_recuperable, total, estado_sii)
           SELECT $1, $2, $3, $4, x.fila, x."tipoDte", x.rut, x."razonSocial", x.folio, x.cantidad, x.fecha, x.exento, x.neto, x.iva, x."ivaNoRecuperable",
                  x.total, x."estadoSii"
             FROM jsonb_to_recordset($5::jsonb) AS x(fila int, "tipoDte" smallint, rut text, "razonSocial" text, folio bigint, cantidad int, fecha date,
                  exento bigint, neto bigint, iva bigint, "ivaNoRecuperable" bigint, total bigint, "estadoSii" text)`,
          [s.tenantId, imp.id, tipo, d.periodo, JSON.stringify(lectura.documentos)],
        );
      }
      await this.cuadrarEn(q, s.tenantId, tipo, d.periodo, imp.id);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'rcv', entidadId: imp.id, accion: 'importar',
        cambios: { tipo, periodo: d.periodo, nombreArchivo: d.nombreArchivo, documentos: lectura.documentos.length }, ip: s.ip,
      });
      const advertencias = [
        ...(fuera.length ? [`${fuera.length} documento${fuera.length === 1 ? '' : 's'} del archivo tiene${fuera.length === 1 ? '' : 'n'} fecha fuera de ${mesTexto(d.periodo)}`] : []),
        ...lectura.ignoradas.map((x) => `Fila ${x.fila}: ${x.motivo}`),
      ];
      const ultima = (await this.ultimaEn(q, tipo, d.periodo))!;
      return { filas: d.filas.length, documentos: lectura.documentos.length, faltantes: lectura.faltantes, advertencias, cuadratura: ultima.resultado };
    });
  }

  ultima(s: Sesion, tipo: TipoRcv, periodo: string) {
    return this.db.tx(s.tenantId, (q) => this.ultimaEn(q, tipo, periodo));
  }

  /** Recalcula la cuadratura con lo importado, sin reimportar (pudo haber cambios en ERP-IA). */
  cuadrar(s: Sesion, tipo: TipoRcv, periodo: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [imp] = await q<{ id: string }>(`SELECT id FROM rcv_importaciones WHERE tipo = $1 AND periodo = $2 ORDER BY importada_en DESC LIMIT 1`, [tipo, periodo]);
      if (!imp) throw new ConflictException(`Primero importa el RCV de ${tipo} de ${mesTexto(periodo)}`);
      await this.cuadrarEn(q, s.tenantId, tipo, periodo, imp.id);
      return this.ultimaEn(q, tipo, periodo);
    });
  }

  private async ultimaEn(q: Q, tipo: TipoRcv, periodo: string) {
    const [c] = await q(
      `SELECT c.*, i.nombre_archivo, i.filas, i.importada_en FROM rcv_cuadraturas c LEFT JOIN rcv_importaciones i ON i.id = c.importacion_id
        WHERE c.tipo = $1 AND c.periodo = $2 ORDER BY c.calculada_en DESC, c.id LIMIT 1`,
      [tipo, periodo],
    );
    return aCuadratura(c);
  }

  private async cuadrarEn(q: Q, tenantId: string, tipo: TipoRcv, periodo: string, importacionId: string) {
    const sii = await this.fuente.documentos(q, tipo, periodo);
    let erp: DocErp[];
    let boletas: BoletaErp[] = [];
    if (tipo === 'compras') {
      // Toda compra salvo las anuladas, con su estado: una por revisar que ya está en el RCV hay que resolverla.
      const compras = await comprasDelPeriodo(q, periodo, ['por_revisar', 'aceptada', 'reclamada']);
      erp = compras
        .filter((c) => c.tipoDte !== null && c.folio !== null)
        .map((c) => ({
          id: c.id, tipoDte: c.tipoDte!, rut: c.rut, razonSocial: c.razonSocial, folio: c.folio, fecha: c.fecha, exento: c.exento, neto: c.neto, iva: c.iva,
          total: c.total, estado: c.estado, enlace: `/compras/${c.id}`,
        }));
    } else {
      const v = await ventasDelPeriodo(q, periodo);
      erp = v.documentos
        .filter((d) => !BOLETAS.includes(d.tipoDte))
        .map((d) => ({
          id: d.id, tipoDte: d.tipoDte, rut: d.rut, razonSocial: d.razonSocial, folio: d.folio, fecha: d.fecha, exento: d.exento, neto: d.neto, iva: d.iva,
          total: d.total, estado: d.estado, enlace: `/documentos?documento=${d.id}`,
        }));
      boletas = v.documentos.filter((d) => BOLETAS.includes(d.tipoDte)).map((d) => ({ tipoDte: d.tipoDte, fecha: d.fecha, iva: d.iva, total: d.total }));
    }
    const resultado = cuadrarRcv(tipo, sii, erp, boletas);
    await q(`INSERT INTO rcv_cuadraturas (tenant_id, tipo, periodo, importacion_id, resultado) VALUES ($1,$2,$3,$4,$5)`, [
      tenantId, tipo, periodo, importacionId, JSON.stringify(resultado),
    ]);
    return resultado;
  }

  /* ------------------------------------------------------------------ honorarios */

  /**
   * Importa el informe de boletas de honorarios recibidas. Cada boleta vigente que no está en Compras se registra
   * como compra aceptada (con la retención del archivo) y se contabiliza con las mismas reglas de Compras; las que
   * ya están se comparan, y las anuladas en el SII se informan para anularlas en Compras.
   */
  async importarHonorarios(s: Sesion, d: z.infer<typeof ImportarHonorariosSchema>) {
    let lectura;
    try {
      lectura = parsearHonorarios(d.filas, { anio: Number(hoyEnChile().slice(0, 4)) });
    } catch (e) {
      throw new BadRequestException(e instanceof Error ? e.message : 'No se pudo leer el informe de honorarios');
    }
    const ignoradas = [...lectura.ignoradas];
    type Item = { fila: number; folio: number; rut: string; nombre: string; compraId: string; mensaje: string; diferencias?: { campo: string; archivo: number; erp: number }[] };
    const distintas: Item[] = [];
    const anuladas: Item[] = [];
    let nuevas = 0;
    let existentes = 0;

    for (const b of lectura.boletas) {
      const rut = parsearRut(b.rut)!;
      const previa = await this.db.tx(s.tenantId, async (q) => {
        const [c] = await q<{ id: string; exento: string; retencion: string }>(
          `SELECT c.id, c.exento, c.retencion FROM compras c JOIN proveedores p ON p.id = c.proveedor_id
            WHERE p.rut = $1 AND c.tipo = 'boleta_honorarios' AND c.folio = $2 AND c.estado <> 'anulada'`,
          [rut.cuerpo, b.folio],
        );
        return c;
      });
      if (b.estado === 'anulada') {
        if (previa) anuladas.push({ fila: b.fila, folio: b.folio, rut: b.rut, nombre: b.nombre, compraId: previa.id, mensaje: 'Está anulada en el SII; anúlala en Compras' });
        continue;
      }
      if (previa) {
        existentes++;
        const diferencias = [
          { campo: 'bruto', archivo: b.bruto, erp: Number(previa.exento) },
          { campo: 'retencion', archivo: b.retenido, erp: Number(previa.retencion) },
        ].filter((x) => x.archivo !== x.erp);
        if (diferencias.length) {
          distintas.push({
            fila: b.fila, folio: b.folio, rut: b.rut, nombre: b.nombre, compraId: previa.id, diferencias,
            mensaje: 'Los montos no coinciden con los de Compras: revisa la boleta',
          });
        }
        continue;
      }
      try {
        const datos = await this.db.tx(s.tenantId, async (q) => {
          const proveedor = await proveedorPorRut(q, s.tenantId, rut, b.nombre);
          const [categoria] = await q<{ id: string }>(
            `SELECT id FROM categorias_gasto WHERE activa AND (id = $1 OR lower(nombre) IN ('honorarios', 'otros gastos'))
              ORDER BY (id = $1) DESC, (lower(nombre) = 'honorarios') DESC LIMIT 1`,
            [proveedor.categoria_gasto_id ?? null],
          );
          const [sucursal] = await q<{ id: string }>(`SELECT id FROM sucursales WHERE activa ORDER BY creado_en LIMIT 1`);
          return { proveedorId: proveedor.id as string, categoriaId: categoria?.id ?? null, sucursalId: sucursal?.id };
        });
        if (!datos.sucursalId) throw new Error('La empresa no tiene sucursales activas');
        const compra = await this.compras.registrarManual(s, {
          proveedorId: datos.proveedorId, tipo: 'boleta_honorarios', folio: b.folio, fechaEmision: b.fecha!, sucursalId: datos.sucursalId, moneda: 'CLP',
          nota: `Importada del informe de honorarios del SII (${d.nombreArchivo})`.slice(0, 500),
          lineas: [{ descripcion: `Boleta de honorarios N° ${b.folio}`, categoriaGastoId: datos.categoriaId, cantidad: 1, factor: 1, costoUnitario: b.bruto, exento: false }],
          impuestoCosto: 0, ivaAnticipado: 0,
        });
        // La retención es la que informa el SII (por ejemplo, sociedades profesionales sin retención).
        if (compra.retencion !== b.retenido) {
          await this.db.tx(s.tenantId, (q) => q(`UPDATE compras SET retencion = $2 WHERE id = $1 AND estado = 'por_revisar'`, [compra.id, b.retenido]));
        }
        await this.compras.aceptar(s, compra.id, {});
        nuevas++;
      } catch (e) {
        ignoradas.push({ fila: b.fila, motivo: e instanceof Error ? e.message : 'No se pudo registrar' });
      }
    }

    const resumen = {
      filas: lectura.boletas.length + lectura.ignoradas.length,
      nuevas,
      existentes,
      distintas,
      anuladas,
      ignoradas: ignoradas.sort((a, b) => a.fila - b.fila),
      faltantes: lectura.faltantes,
    };
    const importacionId = await this.db.tx(s.tenantId, async (q) => {
      const [imp] = await q<{ id: string }>(
        `INSERT INTO honorarios_importaciones (tenant_id, nombre_archivo, filas, nuevas, existentes, anuladas, importada_por) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [s.tenantId, d.nombreArchivo, resumen.filas, nuevas, existentes, lectura.boletas.filter((b) => b.estado === 'anulada').length, s.usuarioId],
      );
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'honorarios', entidadId: imp.id, accion: 'importar',
        cambios: { nombreArchivo: d.nombreArchivo, filas: resumen.filas, nuevas, existentes, distintas: distintas.length, anuladas: anuladas.length }, ip: s.ip,
      });
      return imp.id;
    });
    return { importacionId, ...resumen };
  }

  /** Boletas de honorarios del período (no anuladas), con su retención. */
  async honorariosDelPeriodo(s: Sesion, periodo: string) {
    const { desde, hasta } = rangoPeriodo(periodo);
    const filas = await this.db.tx(s.tenantId, (q) =>
      q<Record<string, any>>(
        `SELECT c.id, c.folio, c.fecha_emision::text AS fecha, c.exento, c.retencion, c.estado, p.rut, p.dv, p.razon_social
           FROM compras c JOIN proveedores p ON p.id = c.proveedor_id
          WHERE c.tipo = 'boleta_honorarios' AND c.estado <> 'anulada' AND c.fecha_emision BETWEEN $1::date AND $2::date
          ORDER BY c.fecha_emision, c.folio`,
        [desde, hasta],
      ),
    );
    return {
      datos: filas.map((c) => ({
        id: c.id as string, folio: c.folio === null ? null : Number(c.folio), fecha: c.fecha as string, rut: `${c.rut}-${c.dv}`, razonSocial: c.razon_social as string,
        bruto: Number(c.exento), retencion: Number(c.retencion), liquido: Number(c.exento) - Number(c.retencion), estado: c.estado as string, enlace: `/compras/${c.id}`,
      })),
    };
  }
}
