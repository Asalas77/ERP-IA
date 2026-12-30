import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { formatearRut, parsearRut } from '@erpia/dominio';
import { z } from 'zod';
import { DbService } from '../comun/db.service';
import { Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { Consulta } from '../comun/documentacion';
import { fechaIso } from '../comun/fechas';
import { Permiso, tienePermiso } from '../permisos/catalogo';

/** Búsqueda global (hito M6): lo que la persona puede abrir, por nombre, código, RUT o número. */

export const BuscarSchema = z.object({ texto: z.string().trim().min(2, 'Escribe al menos 2 caracteres').max(60) });

type Tipo = 'producto' | 'cliente' | 'proveedor' | 'documento' | 'pedido' | 'guia' | 'cotizacion' | 'compra' | 'orden_compra' | 'traslado' | 'orden_servicio' | 'devolucion_proveedor' | 'solicitud_compra' | 'cotizacion_compra' | 'contrato';

const COLUMNAS = { id: 'uuid', numero: 'bigint', dte: 'int', nombre: 'text', detalle: 'text', monto: 'bigint', fecha: 'date' } as const;
/** Las columnas de una fuente, siempre las mismas y con su tipo, para poder unirlas; las que no indica van nulas. */
const elegir = (tipo: Tipo, c: Partial<Record<keyof typeof COLUMNAS, string>>) =>
  `SELECT '${tipo}'::text, ${Object.entries(COLUMNAS).map(([k, t]) => `(${c[k as keyof typeof COLUMNAS] ?? 'NULL'})::${t}`).join(', ')}`;

const SIN_TILDES = (columna: string) => `translate(lower(${columna}), 'áéíóúüñ', 'aeiouun')`;
/** Primero los que empiezan con lo escrito. */
const POR_NOMBRE = (columna: string) => `ORDER BY (${SIN_TILDES(columna)} LIKE b.inicio) DESC, lower(${columna}) LIMIT 5`;
const DIA = (columna: string) => `${columna} AT TIME ZONE 'America/Santiago'`;

/**
 * Dónde se busca. `b` trae lo escrito: las palabras como patrones, el texto exacto (un SKU o un código de barras), el
 * número y el RUT; lo que no aplica llega nulo. `porNumero`: solo sirve si se escribió un número.
 */
const FUENTES: { tipo: Tipo; permiso?: Permiso; porNumero?: boolean; sql: string }[] = [
  {
    tipo: 'producto',
    sql: `${elegir('producto', { id: 'p.id', nombre: 'p.nombre', detalle: 'p.sku', monto: 'p.precio' })} FROM b, productos p
           WHERE p.activo AND (${SIN_TILDES('p.nombre')} LIKE ALL(b.patrones) OR lower(p.sku) = b.exacto
                 OR p.id IN (SELECT cb.producto_id FROM codigos_barra cb WHERE lower(cb.codigo) = b.exacto))
           ${POR_NOMBRE('p.nombre')}`,
  },
  {
    tipo: 'cliente',
    sql: `${elegir('cliente', { id: 'c.id', nombre: 'c.razon_social', detalle: "c.rut || '-' || c.dv" })} FROM b, clientes c
           WHERE ${SIN_TILDES('c.razon_social')} LIKE ALL(b.patrones) OR c.rut = b.rut ${POR_NOMBRE('c.razon_social')}`,
  },
  {
    tipo: 'proveedor', permiso: 'compras.ver',
    sql: `${elegir('proveedor', { id: 'p.id', nombre: 'p.razon_social', detalle: "p.rut || '-' || p.dv" })} FROM b, proveedores p
           WHERE p.activo AND (${SIN_TILDES('p.razon_social')} LIKE ALL(b.patrones) OR p.rut = b.rut) ${POR_NOMBRE('p.razon_social')}`,
  },
  {
    tipo: 'contrato', permiso: 'pedidos.ver',
    sql: `${elegir('contrato', { id: 'k.id', numero: 'k.numero', nombre: 'p.razon_social', detalle: 'k.nombre', fecha: 'k.desde' })} FROM b, contratos k JOIN clientes p ON p.id = k.cliente_id
           WHERE k.tipo = 'venta' AND (k.numero = b.numero OR ${SIN_TILDES('k.nombre')} LIKE ALL(b.patrones)) ORDER BY k.numero DESC LIMIT 5`,
  },
  {
    tipo: 'contrato', permiso: 'compras.ver',
    sql: `${elegir('contrato', { id: 'k.id', numero: 'k.numero', nombre: 'p.razon_social', detalle: 'k.nombre', fecha: 'k.desde' })} FROM b, contratos k JOIN proveedores p ON p.id = k.proveedor_id
           WHERE k.tipo = 'compra' AND (k.numero = b.numero OR ${SIN_TILDES('k.nombre')} LIKE ALL(b.patrones)) ORDER BY k.numero DESC LIMIT 5`,
  },
  {
    // La orden de compra que dio el cliente puede llevar letras.
    tipo: 'pedido', permiso: 'pedidos.ver',
    sql: `${elegir('pedido', { id: 'p.id', numero: 'p.numero', nombre: 'c.razon_social', detalle: 'p.orden_cliente', monto: 'p.total', fecha: DIA('p.creado_en') })}
            FROM b, pedidos p JOIN clientes c ON c.id = p.cliente_id
           WHERE p.numero = b.numero OR lower(p.orden_cliente) = b.exacto ORDER BY p.creado_en DESC LIMIT 5`,
  },
  {
    tipo: 'documento', permiso: 'documentos.leer', porNumero: true,
    sql: `${elegir('documento', { id: 'd.id', numero: 'd.folio', dte: 'd.tipo_dte', nombre: 'COALESCE(c.razon_social, pv.razon_social)', monto: 'd.monto_total', fecha: 'd.fecha_emision' })}
            FROM b, documentos d LEFT JOIN ventas v ON v.id = d.venta_id LEFT JOIN devoluciones dv ON dv.id = d.devolucion_id
            LEFT JOIN despachos de ON de.id = d.despacho_id LEFT JOIN clientes c ON c.id = COALESCE(v.cliente_id, dv.cliente_id, de.cliente_id)
            LEFT JOIN devoluciones_proveedor dp ON dp.id = de.devolucion_proveedor_id LEFT JOIN proveedores pv ON pv.id = dp.proveedor_id
           WHERE d.folio = b.numero AND d.tipo_dte = ANY(b.tipos_dte) ORDER BY d.creado_en DESC LIMIT 5`,
  },
  {
    tipo: 'guia', permiso: 'pedidos.ver', porNumero: true,
    sql: `${elegir('guia', { id: 'd.id', numero: 'd.numero', nombre: 'COALESCE(c.razon_social, pv.razon_social)', detalle: 'd.destino_comuna', monto: 'd.total', fecha: 'd.fecha' })}
            FROM b, despachos d LEFT JOIN clientes c ON c.id = d.cliente_id LEFT JOIN devoluciones_proveedor dp ON dp.id = d.devolucion_proveedor_id
            LEFT JOIN proveedores pv ON pv.id = dp.proveedor_id WHERE d.numero = b.numero`,
  },
  {
    tipo: 'cotizacion', permiso: 'ventas.crear', porNumero: true,
    sql: `${elegir('cotizacion', { id: 'q.id', numero: 'q.numero', nombre: 'c.razon_social', monto: 'q.total', fecha: DIA('q.creada_en') })}
            FROM b, cotizaciones q LEFT JOIN clientes c ON c.id = q.cliente_id WHERE q.numero = b.numero`,
  },
  {
    // También por el número de serie del equipo.
    tipo: 'orden_servicio', permiso: 'servicio.gestionar',
    sql: `${elegir('orden_servicio', { id: 'o.id', numero: 'o.numero', nombre: 'o.contacto', detalle: 'o.equipo', fecha: DIA('o.creada_en') })}
            FROM b, ordenes_servicio o WHERE o.numero = b.numero OR lower(o.numero_serie) = b.exacto ORDER BY o.creada_en DESC LIMIT 5`,
  },
  {
    tipo: 'compra', permiso: 'compras.ver', porNumero: true,
    sql: `${elegir('compra', { id: 'c.id', numero: 'c.folio', dte: 'c.tipo_dte', nombre: 'p.razon_social', monto: 'c.total', fecha: 'c.fecha_emision' })}
            FROM b, compras c JOIN proveedores p ON p.id = c.proveedor_id WHERE c.folio = b.numero ORDER BY c.fecha_emision DESC LIMIT 5`,
  },
  {
    tipo: 'orden_compra', permiso: 'compras.ver', porNumero: true,
    sql: `${elegir('orden_compra', { id: 'o.id', numero: 'o.numero', nombre: 'p.razon_social', monto: 'o.neto', fecha: DIA('o.creada_en') })}
            FROM b, ordenes_compra o JOIN proveedores p ON p.id = o.proveedor_id WHERE o.numero = b.numero`,
  },
  {
    tipo: 'solicitud_compra', permiso: 'compras.ver', porNumero: true,
    sql: `${elegir('solicitud_compra', { id: 'x.id', numero: 'x.numero', nombre: 'su.nombre', detalle: 'x.motivo', fecha: DIA('x.creada_en') })}
            FROM b, solicitudes_compra x JOIN sucursales su ON su.id = x.sucursal_id WHERE x.numero = b.numero`,
  },
  {
    tipo: 'cotizacion_compra', permiso: 'compras.ver', porNumero: true,
    sql: `${elegir('cotizacion_compra', { id: 'x.id', numero: 'x.numero', nombre: 'su.nombre', detalle: 'x.nota', fecha: DIA('x.creada_en') })}
            FROM b, cotizaciones_compra x JOIN sucursales su ON su.id = x.sucursal_id WHERE x.numero = b.numero`,
  },
  {
    tipo: 'devolucion_proveedor', permiso: 'compras.ver', porNumero: true,
    sql: `${elegir('devolucion_proveedor', { id: 'd.id', numero: 'd.numero', nombre: 'p.razon_social', detalle: 'd.motivo', monto: 'd.costo', fecha: 'd.fecha' })}
            FROM b, devoluciones_proveedor d JOIN proveedores p ON p.id = d.proveedor_id WHERE d.numero = b.numero`,
  },
  {
    tipo: 'traslado', permiso: 'stock.trasladar', porNumero: true,
    sql: `${elegir('traslado', { id: 't.id', numero: 't.numero', nombre: "so.nombre || ' → ' || sd.nombre", fecha: DIA('t.creado_en') })}
            FROM b, traslados t JOIN sucursales so ON so.id = t.origen_id JOIN sucursales sd ON sd.id = t.destino_id WHERE t.numero = b.numero`,
  },
];

const TODOS_LOS_DTE = [33, 34, 39, 41, 52, 56, 61, 110, 111, 112];
/** "factura 123", "guía de despacho 45", "oc 7": la palabra dice en qué buscar el número. */
const PALABRAS: [RegExp, Tipo[], number[]?][] = [
  [/^facturas?$/, ['documento', 'compra'], [33, 34, 110]],
  [/^boletas?$/, ['documento', 'compra'], [39, 41]],
  [/^(notas?|nc|nd)$/, ['documento', 'compra'], [56, 61, 111, 112]],
  [/^guias?$/, ['documento', 'guia'], [52]],
  [/^pedidos?$/, ['pedido']],
  [/^contratos?$/, ['contrato']],
  [/^cotizacion(es)?$/, ['cotizacion', 'cotizacion_compra']],
  [/^solicitud(es)?$/, ['solicitud_compra']],
  [/^compras?$/, ['compra']],
  [/^(orden|ordenes|oc)$/, ['orden_compra', 'pedido', 'orden_servicio']],
  [/^(os|servicio|servicios|reparacion|reparaciones)$/, ['orden_servicio']],
  [/^traslados?$/, ['traslado']],
  [/^devolucion(es)?$/, ['devolucion_proveedor']],
];

/** Sin tildes ni mayúsculas, igual que SIN_TILDES. */
const normalizar = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const comoPatron = (palabra: string) => palabra.replace(/[\\%_]/g, '\\$&');

/** Lee un número con o sin la palabra que lo acompaña. "cemento 25" no es un número: es un producto. */
function leerNumero(limpio: string) {
  const m = /^(?:([a-z]+)\s+(?:(?:de|a)\s+[a-z]+\s+)?)?(?:n[°ºo.]*\s*|#\s*)?(\d{1,12})$/.exec(limpio);
  if (!m) return { numero: null, en: undefined };
  const en = m[1] ? PALABRAS.find(([forma]) => forma.test(m[1])) : undefined;
  const sirve = !m[1] || en || /^(n|nro|num|numero|folio)$/.test(m[1]);
  return { numero: sirve ? Number(m[2]) : null, en };
}

@Injectable()
export class BuscadorService {
  constructor(private readonly db: DbService) {}

  async buscar(s: Sesion, texto: string) {
    const limpio = normalizar(texto);
    const { numero, en } = leerNumero(limpio);
    // Un RUT completo, o su número sin el dígito verificador.
    const rut = parsearRut(texto)?.cuerpo ?? (/^[\d.]{7,11}$/.test(texto) ? Number(texto.replace(/\./g, '')) : null);
    const fuentes = FUENTES.filter(
      (f) => (!f.permiso || tienePermiso(s, f.permiso)) && (en ? en[1].includes(f.tipo) : !f.porNumero || numero !== null),
    );
    if (!fuentes.length) return [];
    const filas = await this.db.tx(s.tenantId, (q) =>
      q<{ tipo: Tipo; id: string; numero: string | null; dte: number | null; nombre: string | null; detalle: string | null; monto: string | null; fecha: Date | string | null }>(
        `WITH b AS NOT MATERIALIZED (
           SELECT $1::text[] AS patrones, $2::text AS inicio, $3::text AS exacto, $4::bigint AS numero, $5::bigint AS rut, $6::int[] AS tipos_dte)
         SELECT * FROM (${fuentes.map((f) => `(${f.sql})`).join(' UNION ALL ')}) AS r (tipo, ${Object.keys(COLUMNAS).join(', ')})`,
        [limpio.split(/\s+/).map((p) => `%${comoPatron(p)}%`), `${comoPatron(limpio)}%`, texto.toLowerCase(), numero, rut, en?.[2] ?? TODOS_LOS_DTE],
      ),
    );
    return filas.map((f) => {
      const conRut = (f.tipo === 'cliente' || f.tipo === 'proveedor') && f.detalle ? parsearRut(f.detalle) : null;
      return {
        tipo: f.tipo,
        id: f.id,
        numero: f.numero === null ? null : Number(f.numero),
        dte: f.dte,
        nombre: f.nombre,
        detalle: conRut ? formatearRut(conRut) : f.detalle,
        monto: f.monto === null ? null : Number(f.monto),
        fecha: fechaIso(f.fecha),
      };
    });
  }
}

@ApiTags('Búsqueda')
@Controller('buscar')
export class BuscadorController {
  constructor(private readonly buscador: BuscadorService) {}

  /** Busca en todo lo que la persona puede ver. Entrega pocos resultados por tipo. */
  @SoloSesion()
  @Get()
  @Consulta(BuscarSchema)
  buscar(@SesionActual() s: Sesion, @Query() consulta: unknown) {
    return this.buscador.buscar(s, BuscarSchema.parse(consulta).texto);
  }
}
