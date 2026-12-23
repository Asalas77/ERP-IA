import { randomUUID } from 'node:crypto';
import { calcularCobro } from '@erpia/dominio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { hoyEnChile, sumarDias } from '../src/comun/fechas';
import { CATALOGO } from '../src/reportes-medida/catalogo';
import { CONJUNTOS, DefinicionSchema } from '../src/reportes-medida/definicion';
import { anteriorDe, ejecutarReporte, operadoresDe, rangoDe } from '../src/reportes-medida/motor';
import { notificar } from '../src/reportes-medida/notificaciones.service';
import { PLANTILLAS } from '../src/reportes-medida/plantillas';
import { aCsv } from '../src/reportes-medida/reportes-medida.service';
import { proximaRevision } from '../src/reportes-medida/alertas.service';
import { crearApiSiiFalsa } from './api-sii-falsa';
import { Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';

describe('períodos y piezas (funciones puras)', () => {
  const rango = (tipo: string, extra = {}) => rangoDe(DefinicionSchema.parse({ conjunto: 'ventas', medidas: ['venta_neta'], periodo: { tipo, ...extra } }).periodo, '2026-03-31');
  const antes = (tipo: any, comparar: any = 'periodo_anterior', extra = {}) => anteriorDe({ periodo: { tipo, ...extra } as any, comparar }, rango(tipo, extra));

  it('cada período termina hoy, salvo los cerrados', () => {
    expect(rango('hoy')).toEqual({ desde: '2026-03-31', hasta: '2026-03-31' });
    expect(rango('ayer')).toEqual({ desde: '2026-03-30', hasta: '2026-03-30' });
    expect(rango('esta_semana')).toEqual({ desde: '2026-03-30', hasta: '2026-03-31' });
    expect(rango('mes_pasado')).toEqual({ desde: '2026-02-01', hasta: '2026-02-28' });
    expect(rango('ultimos_dias', { dias: 7 })).toEqual({ desde: '2026-03-25', hasta: '2026-03-31' });
  });

  it('el anterior es el mismo tramo: mes a mes, semana a semana o el mismo largo', () => {
    expect(antes('este_mes')).toMatchObject({ desde: '2026-02-01', hasta: '2026-02-28' });
    expect(antes('mes_pasado')).toMatchObject({ desde: '2026-01-01', hasta: '2026-01-31' });
    expect(antes('esta_semana')).toMatchObject({ desde: '2026-03-23', hasta: '2026-03-24' });
    expect(antes('este_anio')).toMatchObject({ desde: '2025-01-01', hasta: '2025-03-31' });
    expect(antes('ultimos_dias', 'periodo_anterior', { dias: 7 })).toMatchObject({ desde: '2026-03-18', hasta: '2026-03-24' });
    expect(antes('ultimos_dias', 'anio_anterior', { dias: 7 })).toMatchObject({ desde: '2025-03-25', hasta: '2025-03-31' });
  });

  it('la definición es estricta y se convierte a JSON Schema', () => {
    const base = { conjunto: 'ventas', medidas: ['venta_neta'] };
    for (const mala of [
      { ...base, conjunto: 'usuarios' }, { ...base, sql: 'x' }, { ...base, medidas: [] }, { ...base, limite: 501 }, { ...base, dimensiones: ['dia', 'mes', 'hora', 'caja'] },
      { ...base, filtros: [{ campo: 'producto', operador: 'like', valor: 'x' }] }, { ...base, periodo: { tipo: 'rango', desde: '2026-02-30', hasta: '2026-03-01' } },
      { ...base, periodo: { tipo: 'rango', desde: '2026-03-02', hasta: '2026-03-01' } }, { ...base, periodo: { tipo: 'ultimos_dias' } },
    ]) expect(DefinicionSchema.safeParse(mala).success, JSON.stringify(mala)).toBe(false);
    const esquema = JSON.stringify(zodToJsonSchema(DefinicionSchema as any));
    expect(esquema).toContain('por_cobrar');
    expect(esquema).toContain('periodo_anterior');
  });

  it('el CSV usa coma decimal y neutraliza los textos que parecen fórmulas', () => {
    const d = DefinicionSchema.parse({ conjunto: 'ventas', medidas: ['unidades'], dimensiones: ['producto'] });
    const { contenido } = aCsv('Más «vendido»', d, {
      columnas: [{ clave: 'producto', nombre: 'Producto', tipo: 'texto', esMedida: false }, { clave: 'unidades', nombre: 'Unidades', tipo: 'numero', esMedida: true }],
      filas: [{ producto: '=1+1', unidades: -2.5 }, { producto: '@a;"b"', unidades: 1 }], totales: { unidades: -1.5 }, periodo: { desde: '2026-01-01', hasta: '2026-01-31' }, truncado: true,
    });
    expect(contenido).toBe(`\uFEFFProducto;Unidades\r\n'=1+1;-2,5\r\n"'@a;""b""";1\r\nTotal;-1,5\r\nSolo van las primeras 2 filas. El total las cuenta todas\r\n`);
  });

  it('la próxima revisión de una alerta: en una hora, mañana a la hora o el lunes', () => {
    const martes = new Date('2026-12-22T15:00:00Z');
    expect(proximaRevision({ frecuencia: 'hora', hora: 8 }, martes).toISOString()).toBe('2026-12-22T16:00:00.000Z');
    expect(proximaRevision({ frecuencia: 'dia', hora: 8 }, martes).toISOString()).toBe('2026-12-23T11:00:00.000Z');
    expect(proximaRevision({ frecuencia: 'semana', hora: 8 }, martes).toISOString()).toBe('2026-12-28T11:00:00.000Z');
  });
});

describe('reportes a medida (hito M4)', () => {
  let ctx: Contexto;
  let falsa: Awaited<ReturnType<typeof crearApiSiiFalsa>>;
  let t: string;
  let tenantId: string;
  let sucursalId: string;
  let cajaId: string;
  let clienteId: string;
  let otro: Awaited<ReturnType<typeof registrarEmpresa>>;
  const p: Record<string, string> = {};
  const hoy = hoyEnChile();
  const desde = sumarDias(hoy, -40);
  const periodo = { tipo: 'rango', desde, hasta: hoy };

  const llamar = (metodo: string, ruta: string, cuerpo?: unknown, token = t) => ctx.http(metodo, ruta, { token, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown, token = t) => {
    const r = await llamar(metodo, ruta, cuerpo, token);
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const sql = async <T = any>(texto: string, params: unknown[] = []) => (await ctx.db.pg.query<T>(texto, params)).rows;
  const correr = (d: Record<string, unknown>, token = t) => ok('POST', '/reportes/medida/ejecutar', { periodo, ...d }, token);
  const falla = async (d: Record<string, unknown>, estado = 400, token = t) => {
    const r = await llamar('POST', '/reportes/medida/ejecutar', { conjunto: 'ventas', medidas: ['venta_neta'], periodo, ...d }, token);
    expect(r.estado, JSON.stringify([d, r.cuerpo])).toBe(estado);
    return r.cuerpo.mensaje as string;
  };
  const vender = (lineas: [string, number][], total: number, extra: Record<string, unknown> = {}) =>
    ok('POST', '/ventas', {
      id: randomUUID(), cajaId, lineas: lineas.map(([productoId, cantidad]) => ({ productoId, cantidad })),
      pagos: extra.condicion === 'credito' ? [] : [{ medio: 'efectivo', monto: calcularCobro(total, 0).efectivoACobrar }], ...extra,
    });
  const rolCon = async (nombre: string, permisos: string[]) => {
    const { id } = await ok('POST', '/roles', { nombre, permisos });
    return { rolId: id as string, ...(await invitar(ctx, t, { rol: nombre })) };
  };
  const guardar = (nombre: string, definicion: Record<string, unknown>, extra: Record<string, unknown> = {}, token = t) =>
    ok('POST', '/reportes/medida', { id: randomUUID(), nombre, definicion: { periodo, ...definicion }, ...extra }, token);

  beforeAll(async () => {
    falsa = await crearApiSiiFalsa();
    process.env.API_SII_URL = falsa.url;
    ctx = await crearContexto();
    const e = await registrarEmpresa(ctx, { rubro: 'restaurante' });
    otro = await registrarEmpresa(ctx, { rubro: 'minimarket' });
    t = e.tokens.accessToken;
    tenantId = e.tenantId;
    await ok('PATCH', '/empresa', { giro: 'Restaurante' });
    await ok('PUT', '/facturacion/datos', { direccion: 'Calle 1', comuna: 'Ñuñoa', ciudad: 'Santiago', actecos: [561000] });
    await ok('POST', '/facturacion/conectar');
    const [su] = await ok('GET', '/sucursales');
    sucursalId = su.id;
    cajaId = su.cajas[0].id;
    clienteId = (await ok('POST', '/clientes', { rut: rutDePrueba(), razonSocial: 'Hotel Ñandú SpA', giro: 'Hotel', direccion: 'Calle 2', comuna: 'Talca', ciudad: 'Talca' })).id;
    await ok('PUT', `/cobranza/clientes/${clienteId}/credito`, { limiteCredito: 10_000_000, diasCredito: 30, bloqueado: false });
    const [bebidas] = await sql(`INSERT INTO categorias (tenant_id, nombre) VALUES ($1, 'Bebidas M4') RETURNING id`, [tenantId]);
    const [cervezas] = await sql(`INSERT INTO categorias (tenant_id, nombre, padre_id) VALUES ($1, 'Cervezas M4', $2) RETURNING id`, [tenantId, bebidas.id]);
    p.bebidas = bebidas.id;
    const producto = async (clave: string, precio: number, costo: number | null, extra: Record<string, unknown> = {}) => {
      p[clave] = (await ok('POST', '/productos', { nombre: `Producto ${clave}`, precio, ...extra })).id;
      if (costo !== null) await ok('POST', '/stock/movimientos', { productoId: p[clave], sucursalId, tipo: 'ingreso', cantidad: 500, costoUnitario: costo });
    };
    await producto('cola', 1190, 333.37, { categoriaId: bebidas.id });
    await producto('cerveza', 1490, 500.5, { categoriaId: cervezas.id });
    await producto('pan', 200, 80.3);
    await producto('palta', 5990, 3100, { tipo: 'pesable', unidad: 'KG' });
    await producto('libro', 7990, 3000, { exento: true });
    await producto('completo', 3490, null);
    await producto('pack', 7990, null, { tipo: 'pack', packDe: p.cerveza, packCantidad: 6, categoriaId: cervezas.id });
    await ok('PUT', `/recetas/${p.completo}`, { modo: 'venta', rendimiento: 1, insumos: [{ productoId: p.pan, cantidad: 1 }, { productoId: p.palta, cantidad: 0.07 }] });
    const [promo] = await sql(`INSERT INTO promociones (tenant_id, nombre, tipo, lleva, paga, alcance, desde) VALUES ($1, '3x2 en cola', 'lleva_paga', 3, 2, 'productos', $2) RETURNING id`, [tenantId, desde]);
    p.promo = promo.id;
    await sql(`INSERT INTO promocion_productos (tenant_id, promocion_id, producto_id) VALUES ($1, $2, $3)`, [tenantId, promo.id, p.cola]);
    await ok('POST', `/cajas/${cajaId}/turnos`, { fondoInicial: 0 });

    // Boletas: promoción, pack y su base en el mismo documento, receta, exento y dos líneas del mismo producto.
    const b1 = await vender([[p.cola, 3], [p.pack, 1], [p.cerveza, 2]], 2380 + 7990 + 2980);
    await vender([[p.completo, 2], [p.libro, 1], [p.pan, 3], [p.pan, 2]], 6980 + 7990 + 1000);
    // Facturas: contado con receta y crédito.
    const f1 = await vender([[p.completo, 3], [p.cola, 1]], 10470 + 1190, { tipoDocumento: 'factura', clienteId });
    await vender([[p.cerveza, 10], [p.libro, 2]], 0, { tipoDocumento: 'factura', clienteId, condicion: 'credito' });
    const devolver = (venta: string, lineas: { linea: number; cantidad: number }[]) =>
      ok('POST', `/ventas/${venta}/devoluciones`, { id: randomUUID(), cajaId, motivo: 'Cambio de opinión', medio: 'transferencia', clienteId, lineas });
    await devolver(b1.id, [{ linea: 1, cantidad: 1 }, { linea: 2, cantidad: 1 }]);
    await devolver(f1.id, [{ linea: 1, cantidad: 1 }]);
    // Un pedido despachado con guía y facturado, y otro despachado sin facturar.
    const transporte = { categoria: 'autogestionado', transportista: { rut: '76.086.428-5' }, chofer: { rut: '12.345.678-5', nombre: 'Juan Pérez' }, patente: 'bcdf-12', fechaSalida: hoy };
    const despachar = async (lineas: [string, number][]) => {
      const pedido = await ok('POST', '/pedidos', { id: randomUUID(), sucursalId, clienteId, lineas: lineas.map(([productoId, cantidad]) => ({ productoId, cantidad, descuentoPorcentaje: 10 })) });
      await ok('POST', `/pedidos/${pedido.id}/confirmar`, {});
      const id = randomUUID();
      await ok('POST', `/pedidos/${pedido.id}/despachar`, { id, lineas: lineas.map(([, cantidad], i) => ({ linea: i + 1, cantidad })), destino: { direccion: 'Bodega 12', comuna: 'Maipú' }, transporte });
      return id;
    };
    const guia = await despachar([[p.cerveza, 7], [p.pack, 2], [p.libro, 1]]);
    await despachar([[p.cola, 5]]);
    await ok('POST', '/despachos/facturar', { id: randomUUID(), despachoIds: [guia] });
  }, 120_000);
  afterAll(async () => {
    await ctx?.cerrar();
    await falsa?.cerrar();
  });

  /* ------------------------------------------------------------------ cuadratura */

  it('venta, costo y margen son los del margen por producto: en total, por producto y por categoría', async () => {
    const margen = await ok('GET', `/reportes/margen-productos?desde=${desde}&hasta=${hoy}&limite=200`);
    const medidas = ['venta_neta', 'costo', 'margen', 'margen_pct', 'unidades'];
    const r = await correr({ conjunto: 'ventas', medidas, dimensiones: ['producto'], limite: 500 });
    expect(margen.totales.costo).toBeGreaterThan(0);
    expect(r.totales).toMatchObject({ venta_neta: margen.totales.venta, costo: margen.totales.costo, margen: margen.totales.margen, margen_pct: margen.totales.margenPct });
    const orden = (xs: any[]) => xs.sort((a, b) => a[0].localeCompare(b[0]));
    expect(orden(r.filas.map((f: any) => [f.producto_id, f.venta_neta, f.costo, f.margen, f.margen_pct, f.unidades]))).toEqual(
      orden(margen.datos.map((m: any) => [m.productoId, m.venta, m.costo, m.margen, m.margenPct, m.unidades])),
    );
    // Sin agrupar, por documento y por mes, el total no cambia.
    for (const dimensiones of [[], ['tipo_documento'], ['mes', 'canal'], ['categoria']]) expect((await correr({ conjunto: 'ventas', medidas, dimensiones })).totales).toEqual(r.totales);
    // Las filas suman el total, también el costo repartido.
    for (const k of ['venta_neta', 'costo', 'margen']) expect(r.filas.reduce((s: number, f: any) => s + f[k], 0)).toBe(r.totales[k]);
  });

  it('la venta con IVA, los documentos y el ticket cuadran con las ventas', async () => {
    const [v] = await sql(`SELECT sum(total)::int AS total, sum(neto + exento)::int AS neto, count(*)::int AS n FROM ventas WHERE tenant_id = $1`, [tenantId]);
    const [d] = await sql(`SELECT sum(total)::int AS total FROM devoluciones WHERE tenant_id = $1`, [tenantId]);
    const r = await correr({ conjunto: 'ventas', medidas: ['venta_con_iva', 'documentos', 'ticket', 'venta_neta', 'devoluciones'], dimensiones: ['producto'] });
    expect(r.totales).toMatchObject({ venta_con_iva: v.total - d.total, documentos: v.n, ticket: Math.round(v.neto / v.n) });
    expect(r.totales.venta_neta + r.totales.devoluciones).toBe(v.neto);
    // Un documento con varios productos cuenta en cada uno, pero una sola vez en el total.
    expect(r.filas.reduce((s: number, f: any) => s + f.documentos, 0)).toBeGreaterThan(v.n);
  });

  it('las promociones: lo vendido y rebajado, neto de lo devuelto', async () => {
    const r = await correr({ conjunto: 'ventas', medidas: ['unidades', 'descuento'], dimensiones: ['promocion'], filtros: [{ campo: 'promocion', operador: 'no_vacio' }] });
    expect(r.filas).toEqual([{ promocion: '3x2 en cola', promocion_id: p.promo, unidades: 2, descuento: 1190 - 397 }]);
  });

  it('por cobrar es el de Cobranza y por pagar el de Compras', async () => {
    const c = await ok('GET', '/cobranza/antiguedad');
    const r = await correr({ conjunto: 'por_cobrar', medidas: ['saldo', 'vencido'], dimensiones: ['cliente'] });
    expect(c.totales.total).toBeGreaterThan(0);
    expect(r.totales.saldo).toBe(c.totales.total);
    expect(r.filas).toEqual([{ cliente: 'Hotel Ñandú SpA', cliente_id: clienteId, saldo: c.totales.total, vencido: 0 }]);

    const proveedor = await ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial: 'Distribuidora Sur' });
    const comprar = async (tipo: string, folio: number, cantidad: number) => {
      const x = await ok('POST', '/compras', {
        proveedorId: proveedor.id, tipo, folio, fechaEmision: sumarDias(hoy, -35), fechaVencimiento: sumarDias(hoy, -5), sucursalId, lineas: [{ descripcion: 'Pan', productoId: p.pan, cantidad, costoUnitario: 90 }],
      });
      await ok('POST', `/compras/${x.id}/aceptar`, {});
    };
    await comprar('factura', 101, 10);
    await comprar('factura', 102, 7);
    const pagar = await ok('GET', '/cuentas-por-pagar');
    const pp = await correr({ conjunto: 'por_pagar', medidas: ['saldo', 'vencido', 'documentos'], dimensiones: ['atraso'] });
    expect(pp.totales).toEqual({ saldo: pagar.totales.saldo, vencido: pagar.totales.vencido, documentos: 2 });
    expect(pp.filas).toMatchObject([{ atraso: '1 a 30 días' }]);
    const compras = await correr({ conjunto: 'compras', medidas: ['compra_neta', 'compra_total', 'unidades'], dimensiones: ['proveedor'] });
    expect(compras.filas).toEqual([{ proveedor: 'Distribuidora Sur', proveedor_id: proveedor.id, compra_neta: 1530, compra_total: 1821, unidades: 17 }]);
  });

  it('la contabilidad es la del libro mayor, con sus subcuentas', async () => {
    const cuentas = await sql(`SELECT DISTINCT c.id, c.codigo, c.nombre FROM asiento_lineas l JOIN cuentas c ON c.id = l.cuenta_id WHERE l.tenant_id = $1`, [tenantId]);
    expect(cuentas.length).toBeGreaterThan(3);
    const r = await correr({ conjunto: 'contabilidad', medidas: ['debe', 'haber', 'saldo'], dimensiones: ['cuenta'], limite: 500 });
    expect(r.totales.saldo).toBe(0);
    for (const c of cuentas) {
      const mayor = await ok('GET', `/contabilidad/mayor?cuentaId=${c.id}&desde=${desde}&hasta=${hoy}&libro=ifrs`);
      expect(r.filas.find((f: any) => f.cuenta_id === c.id)).toMatchObject({ cuenta: `${c.codigo} ${c.nombre}`, debe: mayor.totalDebe, haber: mayor.totalHaber });
    }
    const [grupo] = await sql(`SELECT id FROM cuentas WHERE tenant_id = $1 AND codigo = '1'`, [tenantId]);
    const activos = await correr({ conjunto: 'contabilidad', medidas: ['debe'], filtros: [{ campo: 'cuenta', operador: 'igual', valor: grupo.id }, { campo: 'libro', operador: 'igual', valor: 'tributario' }] });
    expect(activos.totales.debe).toBe((await ok('GET', `/contabilidad/mayor?cuentaId=${grupo.id}&desde=${desde}&hasta=${hoy}&libro=tributario`)).totalDebe);
  });

  it('pedidos, guías, stock y medios de pago cuadran con sus tablas', async () => {
    const pedidos = await correr({ conjunto: 'pedidos', medidas: ['pedidos', 'neto', 'total', 'por_entregar'], dimensiones: ['producto'] });
    const [x] = await sql(`SELECT count(*)::int AS n, sum(neto + exento)::int AS neto, sum(total)::int AS total FROM pedidos WHERE tenant_id = $1`, [tenantId]);
    expect(pedidos.totales).toEqual({ pedidos: x.n, neto: x.neto, total: x.total, por_entregar: 0 });
    const guias = await correr({ conjunto: 'guias', medidas: ['guias', 'neto', 'por_facturar', 'costo'], dimensiones: ['estado'] });
    const g = await sql(`SELECT estado, (neto + exento)::int AS neto FROM despachos WHERE tenant_id = $1`, [tenantId]);
    expect(guias.totales).toMatchObject({ guias: 2, neto: g.reduce((s, d) => s + d.neto, 0), por_facturar: g.find((d) => d.estado === 'emitido')!.neto });
    expect(guias.filas.find((f: any) => f.estado === 'Emitida').costo).toBe(Math.round(5 * 333.37));
    const stock = await correr({ conjunto: 'stock', medidas: ['unidades'], dimensiones: ['producto'], limite: 500 });
    const existencias = await sql(`SELECT producto_id, cantidad FROM stock WHERE tenant_id = $1 AND cantidad <> 0`, [tenantId]);
    for (const s of existencias) expect(stock.filas.find((f: any) => f.producto_id === s.producto_id).unidades).toBe(Number(s.cantidad));
    expect(stock.filas.some((f: any) => f.producto_id === p.completo)).toBe(false);
    const medios = await correr({ conjunto: 'medios_pago', medidas: ['cobrado', 'devuelto'], dimensiones: ['medio'] });
    const [pa] = await sql(`SELECT sum(monto)::int AS n FROM pagos WHERE tenant_id = $1`, [tenantId]);
    const [de] = await sql(`SELECT sum(total - aplicado_saldo)::int AS n FROM devoluciones WHERE tenant_id = $1`, [tenantId]);
    expect(medios.totales).toEqual({ cobrado: pa.n, devuelto: de.n });
  });

  /* ------------------------------------------------------------------ todo el catálogo */

  it('cada medida se ejecuta con cada dimensión de su conjunto, y cada campo con cada operador', async () => {
    const correrDirecto = (d: Record<string, unknown>) => ctx.db.tx(tenantId, (q) => ejecutarReporte(q, { esDueno: true, permisos: [] }, DefinicionSchema.parse({ periodo, ...d })));
    const muestra = { pesos: 1, numero: 1, porcentaje: 1, texto: 'x', fecha: hoy, booleano: true };
    let n = 0;
    for (const conjunto of CONJUNTOS) {
      const c = CATALOGO[conjunto];
      const medidas = Object.keys(c.medidas);
      const solas: Record<string, number> = {};
      for (const m of medidas) solas[m] = (await correrDirecto({ conjunto, medidas: [m] })).totales[m];
      for (const dimension of Object.keys(c.dimensiones)) {
        for (const m of medidas) {
          const r = await correrDirecto({ conjunto, medidas: [m], dimensiones: [dimension], ...(c.foto ? {} : { comparar: 'anio_anterior' }) });
          // El total no depende de por qué se agrupa.
          expect(r.totales[m], `${conjunto}.${m} por ${dimension}`).toBe(solas[m]);
          n++;
        }
      }
      for (const [campo, x] of [...Object.entries(c.dimensiones), ...Object.entries(c.filtros ?? {}), ...Object.entries(c.medidas)]) {
        for (const operador of operadoresDe(x as any)) {
          const uno = 'valores' in x && x.valores ? Object.keys(x.valores)[0] : muestra[x.tipo];
          const valor = operador === 'entre' ? [uno, uno] : operador === 'en' ? [uno] : uno;
          await correrDirecto({ conjunto, medidas: [medidas[0]], dimensiones: [Object.keys(c.dimensiones)[0]], filtros: [{ campo, operador, ...(operador.endsWith('vacio') ? {} : { valor }) }] }).catch((e) => {
            if (!/No existe «x»/.test(e.message)) throw new Error(`${conjunto}: ${campo} ${operador}: ${e.message}`);
          });
        }
      }
    }
    expect(n).toBeGreaterThan(400);
    // Tras varios segundos sin pedidos HTTP, la conexión guardada ya se cerró: el primero la descarta.
    await llamar('GET', '/reportes/medida').catch(() => null);
  }, 180_000);

  it('todas las plantillas se ejecutan', async () => {
    const { plantillas } = await ok('GET', '/reportes/medida');
    expect(plantillas).toHaveLength(PLANTILLAS.length);
    expect(plantillas.length).toBeGreaterThanOrEqual(8);
    for (const x of plantillas) await ok('POST', '/reportes/medida/ejecutar', x.definicion);
  });

  /* ------------------------------------------------------------------ filtros, orden y límites */

  it('filtra por nombre, por id, por árbol y por lo que no tiene', async () => {
    const productos = async (filtros: unknown[]) => (await correr({ conjunto: 'ventas', medidas: ['unidades'], dimensiones: ['producto'], filtros, orden: { campo: 'producto', direccion: 'asc' } })).filas.map((f: any) => f.producto);
    expect(await productos([{ campo: 'producto', operador: 'contiene', valor: 'CERV' }])).toEqual(['Producto cerveza']);
    expect(await productos([{ campo: 'producto', operador: 'en', valor: [p.cola, 'producto LIBRO'] }])).toEqual(['Producto cola', 'Producto libro']);
    expect(await productos([{ campo: 'categoria', operador: 'igual', valor: 'Bebidas M4' }])).toEqual(['Producto cerveza', 'Producto cola', 'Producto pack']);
    const sinBebidas = await productos([{ campo: 'categoria', operador: 'distinto', valor: p.bebidas }]);
    expect(sinBebidas).toContain('Producto libro');
    expect(sinBebidas).not.toContain('Producto cola');
    const clientes = await correr({ conjunto: 'ventas', medidas: ['documentos'], dimensiones: ['cliente'] });
    expect(clientes.filas.map((f: any) => f.cliente).sort()).toEqual(['Hotel Ñandú SpA', 'Sin cliente']);
    expect((await correr({ conjunto: 'ventas', medidas: ['documentos'], filtros: [{ campo: 'cliente', operador: 'contiene', valor: 'nandu' }] })).totales.documentos).toBe(3);
    // Un filtro por una medida elige filas, no cambia el total del período.
    const altos = await correr({ conjunto: 'ventas', medidas: ['venta_neta'], dimensiones: ['producto'], filtros: [{ campo: 'unidades', operador: 'mayor', valor: 10 }] });
    const todos = await correr({ conjunto: 'ventas', medidas: ['venta_neta'], dimensiones: ['producto'] });
    expect(altos.filas.map((f: any) => f.producto)).toEqual(['Producto cerveza']);
    expect(altos.totales).toEqual(todos.totales);
  });

  it('el límite corta las filas, avisa y no cambia los totales', async () => {
    const todo = await correr({ conjunto: 'ventas', medidas: ['venta_neta'], dimensiones: ['producto'] });
    expect(todo.truncado).toBe(false);
    const dos = await correr({ conjunto: 'ventas', medidas: ['venta_neta'], dimensiones: ['producto'], limite: 2 });
    expect(dos).toMatchObject({ truncado: true, totales: todo.totales, filas: todo.filas.slice(0, 2) });
    expect((await correr({ conjunto: 'ventas', medidas: ['venta_neta'], dimensiones: ['producto'], limite: todo.filas.length })).truncado).toBe(false);
  });

  it('una venta de las 23:30 es de ese día en Chile, y la comparación calza cada día con el suyo', async () => {
    const [aparte] = await sql(`INSERT INTO sucursales (tenant_id, nombre) VALUES ($1, 'Local nocturno') RETURNING id`, [tenantId]);
    const venta = (instante: string, monto: number) =>
      sql(
        `WITH v AS (INSERT INTO ventas (id, tenant_id, numero, sucursal_id, caja_id, turno_id, vendedor_id, tipo_documento, neto, exento, iva, total, creada_en)
           SELECT gen_random_uuid(), tenant_id, (SELECT max(numero) + 1 FROM ventas WHERE tenant_id = $1), $2, caja_id, turno_id, vendedor_id, 'boleta', $4::int, 0, $5::int, $4::int + $5::int, $3 FROM ventas WHERE tenant_id = $1 AND turno_id IS NOT NULL LIMIT 1 RETURNING id)
         INSERT INTO venta_lineas (tenant_id, venta_id, linea, producto_id, descripcion, cantidad, precio_unitario, total) SELECT $1, id, 1, $6, 'x', 1, $4::int + $5::int, $4::int + $5::int FROM v`,
        [tenantId, aparte.id, instante, monto, Math.round(monto * 0.19), p.cola],
      );
    // En julio Chile va 4 horas detrás de UTC: las 23:30 del 10 son las 03:30 del 11.
    await venta('2026-07-11T03:30:00Z', 1000);
    await venta('2026-06-10T16:00:00Z', 400);
    await venta('2026-05-31T16:00:00Z', 50);
    const base = { conjunto: 'ventas', filtros: [{ campo: 'sucursal', operador: 'igual', valor: aparte.id }] };
    const dia = await correr({ ...base, medidas: ['venta_neta'], dimensiones: ['dia', 'hora'], periodo: { tipo: 'rango', desde: '2026-07-10', hasta: '2026-07-10' } });
    expect(dia.filas).toEqual([{ dia: '2026-07-10', hora: '23:00', venta_neta: 1000 }]);
    expect((await correr({ ...base, medidas: ['venta_neta'], periodo: { tipo: 'rango', desde: '2026-07-11', hasta: '2026-07-11' } })).totales.venta_neta).toBe(0);
    const c = await correr({ ...base, medidas: ['venta_neta'], dimensiones: ['dia'], comparar: 'periodo_anterior', periodo: { tipo: 'rango', desde: '2026-07-01', hasta: '2026-07-30' } });
    // 30 días antes: del 1 al 30 de junio; el 10 de junio calza con el 10 de julio.
    expect(c.anterior).toEqual({ desde: '2026-06-01', hasta: '2026-06-30' });
    expect(c.filas).toEqual([{ dia: '2026-07-10', venta_neta: 1000, venta_neta_anterior: 400 }]);
    expect(c.columnas.map((x: any) => x.clave)).toEqual(['dia', 'venta_neta', 'venta_neta_anterior']);
    for (const [dimension, esperado] of [['semana', '2026-07-06'], ['mes', '2026-07'], ['trimestre', '2026-T3'], ['anio', '2026'], ['dia_semana', 'Viernes']] as const) {
      expect((await correr({ ...base, medidas: ['venta_neta'], dimensiones: [dimension], periodo: { tipo: 'rango', desde: '2026-07-10', hasta: '2026-07-10' } })).filas[0][dimension]).toBe(esperado);
    }
  });

  /* ------------------------------------------------------------------ seguridad */

  it('rechaza claves inventadas, operadores que no van con el tipo y valores que no calzan', async () => {
    await falla({ medidas: ['venta_neta; DROP TABLE ventas'] });
    expect(await falla({ medidas: ['venta_bruta'] })).toContain('no tiene la medida');
    for (const clave of ['constructor', '__proto__', 'toString', 'h.costo']) {
      await falla({ medidas: [clave] });
      await falla({ dimensiones: [clave] });
      await falla({ filtros: [{ campo: clave, operador: 'igual', valor: 1 }] });
      await falla({ dimensiones: ['producto'], orden: { campo: clave, direccion: 'asc' } });
    }
    await falla({ filtros: [{ campo: 'producto', operador: 'mayor', valor: 'a' }] });
    await falla({ filtros: [{ campo: 'mes', operador: 'igual', valor: '2026-01' }] });
    await falla({ filtros: [{ campo: 'tipo_documento', operador: 'igual', valor: `boleta' OR 1=1` }] });
    await falla({ dimensiones: ['producto'], filtros: [{ campo: 'venta_neta', operador: 'mayor', valor: '1 OR 1=1' }] });
    await falla({ dimensiones: ['producto'], filtros: [{ campo: 'venta_neta', operador: 'entre', valor: [1] }] });
    expect(await falla({ filtros: [{ campo: 'venta_neta', operador: 'mayor', valor: 1 }] })).toContain('agrupa por algo');
    await falla({ orden: { campo: 'producto', direccion: 'asc' } });
    await falla({ conjunto: 'stock', medidas: ['unidades'], comparar: 'periodo_anterior' });
    expect(await falla({ periodo: { tipo: 'rango', desde: '2015-01-01', hasta: hoy } })).toContain('5 años');
  });

  it('un valor con comillas y punto y coma es solo un texto', async () => {
    const [{ n }] = await sql(`SELECT count(*)::int AS n FROM ventas`);
    for (const valor of [`'; DROP TABLE ventas; --`, `x') OR 1=1 --`, '%', '_', '\\']) {
      expect((await correr({ conjunto: 'ventas', medidas: ['documentos'], dimensiones: ['producto'], filtros: [{ campo: 'producto', operador: 'contiene', valor }] })).filas).toEqual([]);
      expect(await falla({ filtros: [{ campo: 'producto', operador: 'igual', valor }] })).toContain('No existe');
    }
    expect((await sql(`SELECT count(*)::int AS n FROM ventas`))[0].n).toBe(n);
  });

  it('corre en una transacción de solo lectura y explica cuando demora demasiado', async () => {
    const d = DefinicionSchema.parse({ conjunto: 'ventas', medidas: ['documentos'] });
    await expect(
      ctx.db.tx(tenantId, async (q) => {
        await ejecutarReporte(q, { esDueno: true, permisos: [] }, d);
        await q(`UPDATE ventas SET total = 0`);
      }),
    ).rejects.toThrow(/read-only/);
    const lento = async (texto: string) => {
      if (texto.startsWith('WITH')) throw Object.assign(new Error('canceling statement'), { code: '57014' });
      return [];
    };
    await expect(ejecutarReporte(lento as any, { esDueno: true, permisos: [] }, d)).rejects.toThrow(/más de 30 segundos/);

    // Los reportes largos no se quedan con todas las conexiones: el quinto a la vez se rechaza, y al terminar se vuelve a poder.
    let soltar = () => {};
    const espera = new Promise<void>((r) => (soltar = r));
    const pegado = async (texto: string) => {
      if (texto.startsWith('WITH')) await espera;
      return [{ es_total: true }];
    };
    const s = { esDueno: true, permisos: [] };
    const cuatro = Promise.all([1, 2, 3, 4].map(() => ejecutarReporte(pegado as any, s, d)));
    await expect(ejecutarReporte(pegado as any, s, d)).rejects.toThrow(/varios reportes/);
    soltar();
    await cuatro;
    await ejecutarReporte(pegado as any, s, d);
  });

  it('los datos de otra empresa no se ven ni se pueden nombrar', async () => {
    const ajeno = otro.tokens.accessToken;
    expect(await correr({ conjunto: 'ventas', medidas: ['venta_neta', 'documentos'], dimensiones: ['producto'] }, ajeno)).toMatchObject({ filas: [], totales: { venta_neta: 0, documentos: 0 } });
    await falla({ filtros: [{ campo: 'producto', operador: 'igual', valor: p.cola }] }, 400, ajeno);
    await falla({ filtros: [{ campo: 'vendedor', operador: 'igual', valor: (await sql(`SELECT vendedor_id FROM ventas WHERE tenant_id = $1 LIMIT 1`, [tenantId]))[0].vendedor_id }] }, 400, ajeno);
    expect(await ok('GET', `/reportes/medida/opciones?conjunto=ventas&campo=producto&buscar=cola`, undefined, ajeno)).toEqual([]);
    const vendedores = await ok('GET', `/reportes/medida/opciones?conjunto=ventas&campo=vendedor`, undefined, ajeno);
    expect(vendedores).toHaveLength(1);
    const r = await guardar('Solo mío', { conjunto: 'ventas', medidas: ['venta_neta'] }, { compartido: true });
    expect((await llamar('GET', `/reportes/medida/${r.id}`, undefined, ajeno)).estado).toBe(404);
    expect((await llamar('POST', `/reportes/medida/${r.id}/ejecutar`, {}, ajeno)).estado).toBe(404);
    await ok('DELETE', `/reportes/medida/${r.id}`);
  });

  it('sin permiso sobre un dato no se mide, no se filtra ni se ordena por él', async () => {
    const bodega = await rolCon('Despacho', ['pedidos.ver', 'reportes.disenar']);
    const suyo = bodega.tokens.accessToken;
    const catalogo = await ok('GET', '/reportes/medida/catalogo', undefined, suyo);
    expect(catalogo.map((c: any) => c.clave)).toEqual(['pedidos', 'guias']);
    expect(catalogo[1].medidas.map((m: any) => m.clave)).not.toContain('costo');
    const guias = { conjunto: 'guias', medidas: ['neto'], dimensiones: ['producto'] };
    expect((await correr(guias, suyo)).filas.length).toBeGreaterThan(0);
    await falla({ ...guias, medidas: ['costo'] }, 403, suyo);
    await falla({ ...guias, filtros: [{ campo: 'costo', operador: 'mayor', valor: 1000 }] }, 403, suyo);
    await falla({ ...guias, orden: { campo: 'costo', direccion: 'desc' } }, 403, suyo);
    await falla({}, 403, suyo);
    expect(await falla({ ...guias, medidas: ['nada'] }, 400, suyo)).not.toContain('costo');
    expect((await llamar('GET', '/reportes/medida/opciones?conjunto=ventas&campo=producto', undefined, suyo)).estado).toBe(403);
  });

  /* ------------------------------------------------------------------ guardados */

  it('guardados: propios y compartidos, según lo que cada persona puede ver', async () => {
    const encargado = await invitar(ctx, t, { rol: 'Encargado' });
    const cajero = await invitar(ctx, t, { rol: 'Cajero' });
    const lector = await rolCon('Lector de ventas', ['reportes.ver']);
    const id = randomUUID();
    const cuerpo = { id, nombre: 'Top productos', definicion: { conjunto: 'ventas', medidas: ['venta_neta'], dimensiones: ['producto'], periodo } };
    expect(await ok('POST', '/reportes/medida', cuerpo, encargado.tokens.accessToken)).toMatchObject({ id, esMio: true, compartido: false, origen: 'manual' });
    await ok('POST', '/reportes/medida', cuerpo, encargado.tokens.accessToken);
    expect((await sql(`SELECT count(*)::int AS n FROM reportes_medida WHERE id = $1`, [id]))[0].n).toBe(1);

    // Privado: para los demás no existe.
    expect((await llamar('GET', `/reportes/medida/${id}`)).estado).toBe(404);
    await ok('PUT', `/reportes/medida/${id}`, { ...cuerpo, id: undefined, compartido: true }, encargado.tokens.accessToken);

    // Compartido: quien ve ventas lo abre sin poder diseñar, y no lo cambia; quien no las ve, no.
    const l = lector.tokens.accessToken;
    expect((await ok('GET', '/reportes/medida', undefined, l)).compartidos).toMatchObject([{ id, puedeEditar: false }]);
    expect((await ok('POST', `/reportes/medida/${id}/ejecutar`, { orden: { campo: 'producto', direccion: 'asc' } }, l)).filas[0].producto).toBe('Producto cerveza');
    expect((await llamar('POST', '/reportes/medida/ejecutar', cuerpo.definicion, l)).estado).toBe(403);
    expect((await llamar('DELETE', `/reportes/medida/${id}`, undefined, l)).estado).toBe(403);
    const c = cajero.tokens.accessToken;
    const delCajero = await ok('GET', '/reportes/medida', undefined, c);
    expect(delCajero).toMatchObject({ propios: [], compartidos: [] });
    expect(delCajero.plantillas.map((x: any) => x.definicion.conjunto)).toEqual(['por_cobrar']);
    for (const [metodo, ruta] of [['GET', ''], ['POST', '/ejecutar'], ['POST', '/exportar']]) expect((await llamar(metodo, `/reportes/medida/${id}${ruta}`, metodo === 'POST' ? {} : undefined, c)).estado, ruta).toBe(403);

    // El dueño puede editar el de otra persona; una definición inválida no se guarda.
    expect((await llamar('PUT', `/reportes/medida/${id}`, { ...cuerpo, id: undefined, definicion: { conjunto: 'ventas', medidas: ['nada'] } })).estado).toBe(400);
    expect(await ok('PUT', `/reportes/medida/${id}`, { ...cuerpo, id: undefined, nombre: 'Los que más venden', compartido: true })).toMatchObject({ nombre: 'Los que más venden', esMio: false });

    const csv = await fetch(`${await ctx.app.getUrl()}/api/reportes/medida/${id}/exportar`, { method: 'POST', headers: { authorization: `Bearer ${l}`, 'content-type': 'application/json' }, body: '{}' });
    const texto = Buffer.from(await csv.arrayBuffer()).toString('utf8');
    expect(csv.headers.get('content-disposition')).toContain('los-que-mas-venden-');
    expect(texto.startsWith('\uFEFFProducto;Venta neta\r\n')).toBe(true);
    expect(texto.trim().split('\r\n').at(-1)).toMatch(/^Total;\d+$/);
    await ok('DELETE', `/reportes/medida/${id}`);
  });

  /* ------------------------------------------------------------------ alertas y notificaciones */

  const vencerRevision = async (id: string) => {
    const [{ proxima_revision }] = await sql(`UPDATE alertas_propias SET proxima_revision = now() - interval '1 minute' WHERE id = $1 RETURNING proxima_revision`, [id]);
    await sql(`UPDATE jobs SET ejecutar_en = now() - interval '1 second' WHERE clave_unica = $1 AND estado = 'pendiente'`, [`alerta:${id}`]);
    await ctx.worker.procesarPendientes(50);
    const [a] = await sql(`SELECT activa, en_alerta, ultimo_error, proxima_revision FROM alertas_propias WHERE id = $1`, [id]);
    expect(a.proxima_revision.getTime()).toBeGreaterThan(proxima_revision.getTime());
    return a;
  };
  const avisos = async (token = t) => (await ok('GET', '/notificaciones', undefined, token)).datos as any[];

  it('una alerta avisa una vez, no repite mientras siga y se rearma al dejar de cumplirse', async () => {
    const r = await guardar('Unidades por producto', { conjunto: 'ventas', medidas: ['unidades'], dimensiones: ['producto'], filtros: [{ campo: 'producto', operador: 'en', valor: [p.cola, p.libro] }] });
    const a = await ok('POST', '/alertas', { id: randomUUID(), nombre: 'Se vende mucho', reporteId: r.id, medida: 'unidades', operador: 'mayor', umbral: 3, frecuencia: 'hora' });
    expect(a).toMatchObject({ activa: true, enAlerta: false, umbral: 3, medidaNombre: 'Unidades' });
    const prueba = await ok('POST', `/alertas/${a.id}/probar`);
    expect(prueba).toEqual({ cumple: true, texto: 'Unidades, más de 3: Producto libro (4).' });
    expect(await avisos()).toEqual([]);

    expect(await vencerRevision(a.id)).toMatchObject({ activa: true, en_alerta: true, ultimo_error: null });
    expect(await avisos()).toMatchObject([{ titulo: 'Se vende mucho', cuerpo: prueba.texto, enlace: `/reportes/medida/${r.id}`, leida: false }]);
    await vencerRevision(a.id);
    expect(await avisos()).toHaveLength(1);

    // Deja de cumplirse (sube el umbral por debajo, sin pasar por la edición) y vuelve a cumplirse: avisa otra vez.
    await sql(`UPDATE alertas_propias SET umbral = 1000 WHERE id = $1`, [a.id]);
    expect(await vencerRevision(a.id)).toMatchObject({ en_alerta: false });
    await sql(`UPDATE alertas_propias SET umbral = 3 WHERE id = $1`, [a.id]);
    await vencerRevision(a.id);
    expect(await avisos()).toHaveLength(2);

    // Pausada no se revisa y su trabajo termina; al reactivarla queda uno solo pendiente.
    await ok('POST', `/alertas/${a.id}/activar`, { activa: false });
    await sql(`UPDATE jobs SET ejecutar_en = now() WHERE clave_unica = $1`, [`alerta:${a.id}`]);
    await ctx.worker.procesarPendientes(50);
    expect(await avisos()).toHaveLength(2);
    await ok('POST', `/alertas/${a.id}/activar`, { activa: true });
    expect((await sql(`SELECT count(*)::int AS n FROM jobs WHERE clave_unica = $1 AND estado = 'pendiente'`, [`alerta:${a.id}`]))[0].n).toBe(1);

    // Sin agrupar, mira el total.
    const total = await guardar('Venta total', { conjunto: 'ventas', medidas: ['documentos'] });
    const b = await ok('POST', '/alertas', { id: randomUUID(), nombre: 'Pocas ventas', reporteId: total.id, medida: 'documentos', operador: 'menor', umbral: 2 });
    expect(await ok('POST', `/alertas/${b.id}/probar`)).toMatchObject({ cumple: false });
    expect((await llamar('POST', '/alertas', { id: randomUUID(), nombre: 'Otra medida', reporteId: total.id, medida: 'costo', operador: 'menor', umbral: 2 })).estado).toBe(409);

    // Eliminar el reporte avisa que se van sus alertas.
    const aviso = await llamar('DELETE', `/reportes/medida/${r.id}`);
    expect(aviso).toMatchObject({ estado: 409, cuerpo: { codigo: 'tiene_alertas', alertas: 1 } });
    expect((await llamar('DELETE', `/reportes/medida/${r.id}?confirmar=true`)).estado).toBe(204);
    expect((await ok('GET', '/alertas')).datos.map((x: any) => x.id)).toEqual([b.id]);
  });

  it('se desactiva y deja el motivo si quien la creó pierde el permiso o el acceso', async () => {
    const persona = await rolCon('Analista', ['reportes.ver', 'reportes.disenar']);
    const suyo = persona.tokens.accessToken;
    const r = await guardar('Ventas', { conjunto: 'ventas', medidas: ['documentos'] }, {}, suyo);
    const crear = () => ok('POST', '/alertas', { id: randomUUID(), nombre: 'Hay ventas', reporteId: r.id, medida: 'documentos', operador: 'mayor', umbral: 0 }, suyo);
    const a = await crear();
    // Las alertas son de cada persona, también para el dueño.
    expect((await llamar('POST', `/alertas/${a.id}/probar`)).estado).toBe(404);

    await ok('PATCH', `/roles/${persona.rolId}`, { permisos: ['reportes.disenar', 'pedidos.ver'] });
    let fila = await vencerRevision(a.id);
    expect(fila.activa).toBe(false);
    expect(fila.ultimo_error).toContain('no puede ver los datos');
    await ok('PATCH', `/roles/${persona.rolId}`, { permisos: ['reportes.ver'] });
    await sql(`UPDATE alertas_propias SET activa = true WHERE id = $1`, [a.id]);
    await sql(`INSERT INTO jobs (tenant_id, tipo, payload, clave_unica) VALUES ($1, 'alertas.revisar', $2, $3)`, [tenantId, JSON.stringify({ alertaId: a.id }), `alerta:${a.id}`]);
    fila = await vencerRevision(a.id);
    expect(fila).toMatchObject({ activa: false, ultimo_error: 'Se desactivó: quien la creó ya no puede usar alertas' });

    await ok('PATCH', `/roles/${persona.rolId}`, { permisos: ['reportes.ver', 'reportes.disenar'] });
    await ok('POST', `/alertas/${a.id}/activar`, { activa: true }, suyo);
    await sql(`UPDATE membresias SET activa = false WHERE usuario_id = $1`, [persona.usuarioId]);
    fila = await vencerRevision(a.id);
    expect(fila).toMatchObject({ activa: false, ultimo_error: 'Se desactivó: quien la creó ya no tiene acceso a la empresa' });
    expect((await sql(`SELECT count(*)::int AS n FROM notificaciones WHERE usuario_id = $1`, [persona.usuarioId]))[0].n).toBe(0);
  });

  it('hasta 20 alertas activas por persona, también si se crean a la vez', async () => {
    const encargado = await invitar(ctx, t, { rol: 'Encargado' });
    const suyo = encargado.tokens.accessToken;
    const r = await guardar('Ventas', { conjunto: 'ventas', medidas: ['documentos'] }, {}, suyo);
    const crear = () => llamar('POST', '/alertas', { id: randomUUID(), nombre: 'Alerta', reporteId: r.id, medida: 'documentos', operador: 'mayor', umbral: 0 }, suyo);
    for (let i = 0; i < 18; i++) expect((await crear()).estado).toBe(201);
    const estados = (await Promise.all([crear(), crear(), crear(), crear()])).map((x) => x.estado).sort();
    expect(estados).toEqual([201, 201, 409, 409]);
  });

  it('las notificaciones son solo propias, se marcan leídas y las viejas se borran', async () => {
    const a = await invitar(ctx, t, { rol: 'Encargado' });
    const b = await invitar(ctx, t, { rol: 'Encargado' });
    const avisar = (titulo: string, ids = [a.usuarioId, b.usuarioId]) => ctx.db.tx(tenantId, (q) => notificar(q, tenantId, ids, { titulo, cuerpo: 'Detalle', enlace: '/stock', origen: { tipo: 'prueba' } }));
    await avisar('Uno');
    await avisar('Dos');
    const ta = a.tokens.accessToken;
    const tb = b.tokens.accessToken;
    expect(await ok('GET', '/notificaciones/sin-leer', undefined, ta)).toEqual({ sinLeer: 2 });
    const lista = await ok('GET', '/notificaciones?limite=1', undefined, ta);
    expect(lista).toMatchObject({ total: 2, sinLeer: 2, datos: [{ titulo: 'Dos', enlace: '/stock' }] });
    expect((await llamar('POST', `/notificaciones/${lista.datos[0].id}/leer`, undefined, tb)).estado).toBe(404);
    expect((await llamar('POST', `/notificaciones/${lista.datos[0].id}/leer`, undefined, otro.tokens.accessToken)).estado).toBe(404);
    expect(await ok('POST', `/notificaciones/${lista.datos[0].id}/leer`, undefined, ta)).toEqual({ sinLeer: 1 });
    expect(await ok('POST', '/notificaciones/leer-todas', undefined, ta)).toEqual({ sinLeer: 0 });
    expect(await ok('GET', '/notificaciones/sin-leer', undefined, tb)).toEqual({ sinLeer: 2 });

    await sql(`UPDATE notificaciones SET leida_en = now() - interval '91 days' WHERE usuario_id = $1 AND titulo = 'Uno'`, [a.usuarioId]);
    // A quien no es de la empresa no se le avisa.
    await avisar('Tres', [a.usuarioId, otro.yo.usuario.id]);
    expect((await avisos(ta)).map((n) => n.titulo)).toEqual(['Tres', 'Dos']);
    expect((await sql(`SELECT count(*)::int AS n FROM notificaciones WHERE usuario_id = $1`, [otro.yo.usuario.id]))[0].n).toBe(0);
  });
});
