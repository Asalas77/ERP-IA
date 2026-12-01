import { BadRequestException, Injectable } from '@nestjs/common';
import { parsearCantidad, parsearMonto, parsearNumero, unidadAdmiteDecimales } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { tienePermiso } from '../permisos/catalogo';
import { CODIGO_BARRA, FilaProducto, formatearSku, siguienteSku } from './productos.consultas';

const Celda = z.union([z.string().max(500), z.number(), z.boolean(), z.null()]).optional();

export const ImportarSchema = z.object({
  filas: z.array(z.record(z.string(), Celda)).min(1).max(5000),
  /** Sucursal donde queda el stock inicial. Por defecto, la primera activa. */
  sucursalId: z.string().uuid().optional(),
  /** Revisa todo y devuelve el resultado sin guardar nada. */
  soloValidar: z.boolean().default(false),
});

export interface ResultadoImportacion {
  soloValidar: boolean;
  creados: number;
  actualizados: number;
  omitidos: number;
  /** `indice` es la posición de la fila en `filas`, desde 0. */
  errores: { indice: number; mensaje: string }[];
  avisos: { indice: number; mensaje: string }[];
}

const UNIDADES: Record<string, 'UN' | 'KG' | 'MT' | 'LT'> = {
  UN: 'UN', U: 'UN', UND: 'UN', UNID: 'UN', UNIDAD: 'UN', UNIDADES: 'UN', 'C/U': 'UN', CU: 'UN',
  KG: 'KG', KGS: 'KG', KILO: 'KG', KILOS: 'KG', K: 'KG',
  MT: 'MT', MTS: 'MT', M: 'MT', METRO: 'MT', METROS: 'MT',
  LT: 'LT', LTS: 'LT', L: 'LT', LITRO: 'LT', LITROS: 'LT',
};

class SoloValidacion extends Error {
  constructor(readonly resultado: ResultadoImportacion) {
    super('solo validación');
  }
}

class ErrorFila extends Error {}

const texto = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());
const redondear4 = (n: number) => Math.round(n * 10000) / 10000;

interface FilaLimpia {
  nombre: string;
  sku: string | null;
  codigos: string[];
  precio: number | null;
  costo: number | null;
  categoria: string | null;
  unidad: 'UN' | 'KG' | 'MT' | 'LT' | null;
  stock: number | null;
  stockMinimo: number | null;
  ubicacion: string | null;
}

interface Nuevo {
  indice: number;
  f: FilaLimpia;
  unidad: 'UN' | 'KG' | 'MT' | 'LT';
  sku?: string;
  id?: string;
}

interface Actualizacion {
  indice: number;
  f: FilaLimpia;
  id: string;
}

/** Valida y normaliza una fila; lanza ErrorFila con un mensaje para la persona. */
function limpiar(f: Record<string, unknown>): FilaLimpia {
  const nombre = texto(f.nombre);
  if (nombre.length < 2) throw new ErrorFila('Falta el nombre');
  if (nombre.length > 120) throw new ErrorFila('El nombre tiene más de 120 caracteres');
  const precio = texto(f.precio) === '' ? null : parsearMonto(f.precio);
  if (texto(f.precio) !== '' && precio === null) throw new ErrorFila(`Precio inválido: "${texto(f.precio)}"`);
  if (precio !== null && (precio < 0 || precio > 999_999_999)) throw new ErrorFila('Precio fuera de rango');
  const numero = (campo: string, etiqueta: string) => {
    if (texto(f[campo]) === '') return null;
    const n = campo === 'costo' ? parsearNumero(f[campo]) : parsearCantidad(f[campo]);
    if (n === null || n < 0 || n > 1e9) throw new ErrorFila(`${etiqueta} inválido: "${texto(f[campo])}"`);
    return n;
  };
  const unidadTexto = texto(f.unidad).toUpperCase().replace(/\.$/, '');
  const unidad = unidadTexto ? (UNIDADES[unidadTexto] ?? null) : null;
  if (unidadTexto && !unidad) throw new ErrorFila(`Unidad desconocida: "${texto(f.unidad)}" (usa UN, KG, MT o LT)`);
  const sku = texto(f.sku).replace(/\s+/g, '') || null;
  if (sku && sku.length > 40) throw new ErrorFila('El SKU tiene más de 40 caracteres');
  const codigos = [...new Set(texto(f.codigoBarras).split(/[,;|\s]+/).filter(Boolean))];
  const malo = codigos.find((c) => !CODIGO_BARRA.test(c));
  if (malo) throw new ErrorFila(`Código de barras inválido: "${malo}"`);
  return {
    nombre, sku, codigos, precio, unidad,
    categoria: texto(f.categoria).slice(0, 60) || null,
    ubicacion: texto(f.ubicacion).slice(0, 40) || null,
    costo: numero('costo', 'Costo'), stock: numero('stock', 'Stock'), stockMinimo: numero('stockMinimo', 'Stock mínimo'),
  };
}

/**
 * Importación masiva de productos desde una planilla. Cada fila se busca por SKU o, si no trae, por código de barras:
 * si existe se actualiza y si no, se crea. Las filas con errores se informan y se omiten; las demás se guardan.
 * El stock de la planilla solo se carga en productos nuevos, como stock inicial con su costo.
 *
 * Trabaja por lotes (unas diez consultas para toda la planilla, no por fila): todas las reglas se revisan primero en
 * memoria y después se escriben productos, códigos, stock y kardex con inserciones masivas.
 */
@Injectable()
export class ImportacionService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  async importar(s: Sesion, d: z.infer<typeof ImportarSchema>): Promise<ResultadoImportacion> {
    try {
      return await this.db.tx(s.tenantId, async (q) => {
        const resultado = await this.procesar(q, s, d);
        await this.auditoria.registrar(q, {
          tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'producto', accion: 'importar',
          cambios: { filas: d.filas.length, creados: resultado.creados, actualizados: resultado.actualizados, omitidos: resultado.omitidos },
          ip: s.ip,
        });
        // Para solo validar se ejecuta todo y se deshace la transacción.
        if (d.soloValidar) throw new SoloValidacion(resultado);
        return resultado;
      });
    } catch (e) {
      if (e instanceof SoloValidacion) return e.resultado;
      throw e;
    }
  }

  private async procesar(q: Q, s: Sesion, d: z.infer<typeof ImportarSchema>): Promise<ResultadoImportacion> {
    const errores: { indice: number; mensaje: string }[] = [];
    const avisos: { indice: number; mensaje: string }[] = [];
    const puedePrecios = tienePermiso(s, 'precios.editar');
    const puedeStock = tienePermiso(s, 'stock.ajustar');

    const [sucursal] = d.sucursalId
      ? await q<{ id: string }>(`SELECT id FROM sucursales WHERE id = $1 AND activa`, [d.sucursalId])
      : await q<{ id: string }>(`SELECT id FROM sucursales WHERE activa ORDER BY creado_en LIMIT 1`);
    if (!sucursal) throw new BadRequestException('No hay una sucursal activa para el stock inicial');

    // 1. Validar cada fila y descartar repetidos dentro de la misma planilla.
    const limpias: { indice: number; f: FilaLimpia }[] = [];
    const skusVistos = new Set<string>();
    const codigosVistos = new Set<string>();
    d.filas.forEach((cruda, indice) => {
      try {
        const f = limpiar(cruda);
        if (f.sku && skusVistos.has(f.sku)) throw new ErrorFila(`El SKU ${f.sku} se repite en la planilla`);
        const repetido = f.codigos.find((c) => codigosVistos.has(c));
        if (repetido) throw new ErrorFila(`El código ${repetido} se repite en la planilla`);
        if (f.sku) skusVistos.add(f.sku);
        f.codigos.forEach((c) => codigosVistos.add(c));
        limpias.push({ indice, f });
      } catch (e) {
        errores.push({ indice, mensaje: (e as Error).message });
      }
    });

    // 2. Lo que ya existe: productos por SKU y dueños de los códigos de barra.
    const porSku = new Map(
      (await q<FilaProducto>(`SELECT * FROM productos WHERE sku = ANY($1::text[])`, [[...skusVistos]])).map((p) => [p.sku, p]),
    );
    const duenos = new Map(
      (
        await q<{ codigo: string; producto_id: string; nombre: string }>(
          `SELECT cb.codigo, cb.producto_id, p.nombre FROM codigos_barra cb JOIN productos p ON p.id = cb.producto_id
            WHERE cb.codigo = ANY($1::text[])`,
          [[...codigosVistos]],
        )
      ).map((c) => [c.codigo, c]),
    );
    const idsConCodigo = [...new Set([...duenos.values()].map((c) => c.producto_id))];
    const porId = new Map((await q<FilaProducto>(`SELECT * FROM productos WHERE id = ANY($1::uuid[])`, [idsConCodigo])).map((p) => [p.id, p]));

    // 3. Clasificar en nuevos y actualizaciones, con las reglas de negocio.
    const nuevos: Nuevo[] = [];
    const actualizaciones: Actualizacion[] = [];
    const actualizados = new Set<string>();
    for (const { indice, f } of limpias) {
      try {
        const porCodigo = f.codigos.map((c) => duenos.get(c)).find(Boolean);
        const existente = f.sku ? porSku.get(f.sku) : porCodigo ? porId.get(porCodigo.producto_id) : undefined;
        const ajeno = f.codigos.map((c) => duenos.get(c)).find((c) => c && c.producto_id !== existente?.id);
        if (ajeno) throw new ErrorFila(`El código ${ajeno.codigo} ya es del producto "${ajeno.nombre}"`);
        if (existente) {
          if (actualizados.has(existente.id)) throw new ErrorFila(`Otra fila de la planilla ya actualiza "${existente.nombre}"`);
          if (f.precio !== null && f.precio !== Number(existente.precio) && !puedePrecios) throw new ErrorFila('No tienes permiso para cambiar precios');
          if (f.unidad && f.unidad !== existente.unidad) throw new ErrorFila(`La unidad no se cambia al importar (el producto está en ${existente.unidad})`);
          actualizados.add(existente.id);
          actualizaciones.push({ indice, f, id: existente.id });
          if (f.stock !== null) avisos.push({ indice, mensaje: 'El stock solo se carga en productos nuevos: para corregirlo, usa un ajuste o un conteo' });
        } else {
          if (f.precio === null) throw new ErrorFila('Falta el precio');
          const unidad = f.unidad ?? 'UN';
          if (f.stock !== null && !unidadAdmiteDecimales(unidad) && !Number.isInteger(f.stock)) {
            throw new ErrorFila('El stock de un producto por unidad debe ser un número entero');
          }
          if (f.stock && !puedeStock) avisos.push({ indice, mensaje: 'No tienes permiso para cargar stock: el producto quedó sin stock' });
          nuevos.push({ indice, f, unidad });
        }
      } catch (e) {
        errores.push({ indice, mensaje: (e as Error).message });
      }
    }

    // 4. Categorías que faltan, todas de una vez.
    const categorias = new Map(
      (await q<{ id: string; nombre: string }>(`SELECT id, nombre FROM categorias WHERE padre_id IS NULL`)).map((c) => [c.nombre.toLowerCase(), c.id]),
    );
    const faltantes = new Map<string, string>();
    for (const { f } of [...nuevos, ...actualizaciones]) {
      if (f.categoria && !categorias.has(f.categoria.toLowerCase())) faltantes.set(f.categoria.toLowerCase(), f.categoria);
    }
    if (faltantes.size) {
      const creadas = await q<{ id: string; nombre: string }>(
        `INSERT INTO categorias (tenant_id, nombre) SELECT $1, n FROM unnest($2::text[]) AS n RETURNING id, nombre`,
        [s.tenantId, [...faltantes.values()]],
      );
      creadas.forEach((c) => categorias.set(c.nombre.toLowerCase(), c.id));
    }
    const categoriaDe = (f: FilaLimpia) => (f.categoria ? (categorias.get(f.categoria.toLowerCase()) ?? null) : null);

    // 5. Productos nuevos.
    if (nuevos.length) {
      let proximo = await siguienteSku(q);
      nuevos.forEach((n) => (n.sku = n.f.sku ?? formatearSku(proximo++)));
      const insertados = await q<{ id: string; sku: string }>(
        `INSERT INTO productos (tenant_id, sku, nombre, categoria_id, tipo, unidad, precio, costo_promedio, stock_minimo, ubicacion)
         SELECT $1, x.sku, x.nombre, x.categoria_id, x.tipo, x.unidad, x.precio, x.costo, x.stock_minimo, x.ubicacion
           FROM jsonb_to_recordset($2::jsonb)
             AS x(sku text, nombre text, categoria_id uuid, tipo text, unidad text, precio bigint, costo numeric, stock_minimo numeric, ubicacion text)
         RETURNING id, sku`,
        [
          s.tenantId,
          JSON.stringify(
            nuevos.map(({ f, unidad, sku }) => ({
              sku, nombre: f.nombre, categoria_id: categoriaDe(f), tipo: unidad === 'UN' ? 'simple' : 'pesable', unidad, precio: f.precio,
              costo: redondear4(f.costo ?? 0), stock_minimo: f.stockMinimo ?? 0, ubicacion: f.ubicacion,
            })),
          ),
        ],
      );
      const idPorSku = new Map(insertados.map((p) => [p.sku, p.id]));
      nuevos.forEach((n) => (n.id = idPorSku.get(n.sku!)));
    }

    // 6. Productos existentes.
    if (actualizaciones.length) {
      await q(
        `UPDATE productos p SET nombre = x.nombre, precio = COALESCE(x.precio, p.precio), categoria_id = COALESCE(x.categoria_id, p.categoria_id),
                stock_minimo = COALESCE(x.stock_minimo, p.stock_minimo), ubicacion = COALESCE(x.ubicacion, p.ubicacion), actualizado_en = now()
           FROM jsonb_to_recordset($1::jsonb) AS x(id uuid, nombre text, precio bigint, categoria_id uuid, stock_minimo numeric, ubicacion text)
          WHERE p.id = x.id`,
        [
          JSON.stringify(
            actualizaciones.map(({ f, id }) => ({
              id, nombre: f.nombre, precio: f.precio, categoria_id: categoriaDe(f), stock_minimo: f.stockMinimo, ubicacion: f.ubicacion,
            })),
          ),
        ],
      );
    }

    // 7. Códigos de barra de nuevos y existentes.
    const codigos = [...nuevos, ...actualizaciones].flatMap((x) => x.f.codigos.map((codigo) => ({ codigo, producto_id: x.id })));
    if (codigos.length) {
      await q(
        `INSERT INTO codigos_barra (tenant_id, codigo, producto_id)
         SELECT $1, x.codigo, x.producto_id FROM jsonb_to_recordset($2::jsonb) AS x(codigo text, producto_id uuid)
         ON CONFLICT (tenant_id, codigo) DO NOTHING`,
        [s.tenantId, JSON.stringify(codigos)],
      );
    }

    // 8. Stock inicial de los nuevos. Equivale a lo que registrarMovimiento hace con un producto sin existencias
    //    (saldo = cantidad y el costo del movimiento es el de la fila), pero en una sola inserción.
    const conStock = puedeStock ? nuevos.filter((n) => n.f.stock && n.f.stock > 0) : [];
    if (conStock.length) {
      const datos = JSON.stringify(conStock.map(({ id, f }) => ({ producto_id: id, cantidad: f.stock, costo: redondear4(f.costo ?? 0) })));
      await q(
        `INSERT INTO stock (tenant_id, producto_id, sucursal_id, cantidad)
         SELECT $1, x.producto_id, $2, x.cantidad FROM jsonb_to_recordset($3::jsonb) AS x(producto_id uuid, cantidad numeric)`,
        [s.tenantId, sucursal.id, datos],
      );
      await q(
        `INSERT INTO movimientos_stock (tenant_id, producto_id, sucursal_id, tipo, cantidad, saldo, costo_unitario, motivo, usuario_id)
         SELECT $1, x.producto_id, $2, 'inicial', x.cantidad, x.cantidad, x.costo, 'Importación', $4
           FROM jsonb_to_recordset($3::jsonb) AS x(producto_id uuid, cantidad numeric, costo numeric)`,
        [s.tenantId, sucursal.id, datos, s.usuarioId],
      );
    }

    errores.sort((a, b) => a.indice - b.indice);
    avisos.sort((a, b) => a.indice - b.indice);
    return {
      soloValidar: d.soloValidar,
      creados: nuevos.length,
      actualizados: actualizaciones.length,
      omitidos: errores.length,
      errores: errores.slice(0, 500),
      avisos: avisos.slice(0, 500),
    };
  }
}
