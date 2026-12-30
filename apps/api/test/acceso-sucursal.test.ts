import { randomUUID } from 'node:crypto';
import { RequestMethod } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { META_PERMISOS, META_PUBLICO } from '../src/comun/decoradores';
import { CATALOGO_PERMISOS } from '../src/permisos/catalogo';
import { META_DE_SUCURSAL, META_SOLO_LEE } from '../src/permisos/sucursales';
import { Contexto, crearContexto, invitar } from './harness';
import { Bodegas, empresaConBodegas } from './inventario-apoyo';

/** Rutas de escritura con parámetro que no apuntan a un registro de una sucursal, cada grupo con su razón. */
const SIN_SUCURSAL: [RegExp, string][] = [
  [/^(productos|categorias|proveedores|clientes|campos-propios|modificadores|recetas)\//, 'catálogo y fichas de toda la empresa'],
  [/^precios\//, 'los precios y promociones son de la empresa'],
  [/^cobranza\/clientes\//, 'condiciones y avisos del cliente, que son de la empresa'],
  [/^asistente\/conversaciones\//, 'conversaciones de la propia persona'],
  [/^(reportes\/medida|alertas|notificaciones)\//, 'reportes, alertas y avisos propios; se leen con su límite'],
  [/^autorizaciones\//, 'la solicitud no tiene sucursal; la resuelve quien tiene el permiso'],
  [/^auth\/invitaciones\//, 'invitaciones propias'],
  [/^inventario\/lotes\//, 'el lote es del producto; sus existencias se validan por sucursalId'],
  [/^integraciones\/|^integracion\/v1\/(webhooks|productos|clientes)\b/, 'de la empresa'],
];

describe('acceso por sucursal', () => {
  let ctx: Contexto;
  let e: Bodegas;
  let token: string;
  let usuarioId: string;
  let ventaA: any;
  let ventaB: any;
  let producto: string;

  beforeAll(async () => {
    ctx = await crearContexto();
    e = await empresaConBodegas(ctx);
    producto = await e.producto('Leche', { controlLotes: false });
    await e.ingresar(producto, 20);
    await e.ingresar(producto, 20, undefined, { sucursalId: e.b });
    ventaA = await e.vender([[producto, 1]]);
    ventaB = await e.vender([[producto, 2]], { sucursalId: e.b });
    const persona = await invitar(ctx, e.t, { rol: 'Encargado' });
    usuarioId = persona.usuarioId;
    token = persona.tokens.accessToken;
    await e.ok('PATCH', `/usuarios/${usuarioId}`, { sucursalIds: [e.a] });
  });
  afterAll(() => ctx.cerrar());

  const pedir = (metodo: string, ruta: string, cuerpo?: unknown) => e.llamar(metodo, ruta, cuerpo, token);

  it('lee solo lo suyo, y lo ajeno es 404', async () => {
    const yo = await pedir('GET', '/auth/yo');
    expect(yo.cuerpo.sucursales).toEqual([e.a]);
    const ventas = await pedir('GET', `/productos/${producto}/kardex`);
    const ids = JSON.stringify(ventas.cuerpo);
    expect(ids).toContain(e.a);
    expect(ids).not.toContain(e.b);
    expect((await pedir('GET', `/ventas/${ventaA.id}`)).estado).toBe(200);
    expect((await pedir('GET', `/ventas/${ventaB.id}`)).estado).toBe(404);
    expect((await pedir('GET', `/cajas/${e.cajas[e.b]}/turno`)).estado).toBe(404);
    expect((await pedir('GET', `/reportes/indicadores?sucursalId=${e.b}`)).estado).toBe(404);
    const ficha = await pedir('GET', `/productos/${producto}`);
    expect(ficha.cuerpo.stockPorSucursal.map((x: any) => x.sucursal.id)).toEqual([e.a]);
    // La caja, el IVA, el resultado y los indicadores son de toda la empresa: ni sus cifras ni sus alertas.
    const panel = (await pedir('GET', '/reportes/panel')).cuerpo;
    expect(panel).toMatchObject({ caja: null, iva: null, resultado: null, semana: { proyeccion: null } });
    expect((await pedir('GET', '/reportes/indicadores')).estado).toBe(403);
    expect((await e.llamar('GET', '/reportes/panel')).cuerpo.caja.total).toEqual(expect.any(Number));
    // El dueño, en la petición siguiente y por la misma conexión, lo ve todo.
    expect(JSON.stringify((await e.llamar('GET', `/productos/${producto}/kardex`)).cuerpo)).toContain(e.b);
  });

  it('no escribe en otra sucursal', async () => {
    const mov = { productoId: producto, tipo: 'ingreso', cantidad: 1, costoUnitario: 500 };
    expect((await pedir('POST', '/stock/movimientos', { ...mov, sucursalId: e.b })).estado).toBe(404);
    expect((await pedir('POST', '/stock/movimientos', { ...mov, sucursalId: e.a })).estado).toBeLessThan(300);
    expect((await pedir('POST', `/ventas/${ventaB.id}/revisada`)).estado).toBe(404);
    expect((await pedir('POST', `/cajas/${e.cajas[e.b]}/turnos`, { fondoInicial: 0 })).estado).toBe(404);
    const venta = { id: randomUUID(), cajaId: e.cajas[e.b], lineas: [{ productoId: producto, cantidad: 1 }], pagos: [{ medio: 'efectivo', monto: 1000 }] };
    expect((await pedir('POST', '/ventas', venta)).estado).toBe(404);
  });

  it('en un traslado basta el origen para enviar y el destino para recibir', async () => {
    const t = await pedir('POST', '/inventario/traslados', { origenId: e.a, destinoId: e.b, lineas: [{ productoId: producto, cantidad: 2 }] });
    expect(t.estado).toBeLessThan(300);
    expect((await pedir('POST', `/inventario/traslados/${t.cuerpo.id}/enviar`, {})).estado).toBeLessThan(300);
    expect((await pedir('POST', `/inventario/traslados/${t.cuerpo.id}/recibir`, { lineas: [{ recibida: 2 }] })).estado).toBe(404);
    expect((await pedir('POST', '/inventario/traslados', { origenId: e.b, destinoId: e.a, lineas: [{ productoId: producto, cantidad: 1 }] })).estado).toBe(404);
  });

  it('no tiene los permisos de toda la empresa, y el acceso se ve y se cambia en usuarios', async () => {
    for (const ruta of ['/impuestos/f29', '/presupuestos']) expect((await pedir('GET', ruta)).estado).toBe(403);
    const lista = await e.ok('GET', '/usuarios');
    expect(lista.find((u: any) => u.id === usuarioId)).toMatchObject({ sucursales: [{ id: e.a }], llavesACargo: [], segundoFactor: false });
    expect((await e.llamar('PATCH', `/usuarios/${usuarioId}`, { sucursalIds: [] })).estado).toBe(400);
    expect((await e.llamar('PATCH', `/usuarios/${usuarioId}`, { sucursalIds: [randomUUID()] })).estado).toBe(400);
    const catalogo = await e.ok('GET', '/permisos');
    expect(catalogo.every((p: any) => p.alcance === 'sucursal' || p.alcance === 'empresa')).toBe(true);
    expect(CATALOGO_PERMISOS.every((p) => p.alcance)).toBe(true);
  });

  it('la deuda de un cliente se ve completa', async () => {
    const cliente = await e.ok('POST', '/clientes', { rut: '12345678-5', razonSocial: 'Cliente SpA', giro: 'Comercio', direccion: 'Calle 1', comuna: 'Santiago', ciudad: 'Santiago' });
    await e.ok('PUT', `/cobranza/clientes/${cliente.id}/credito`, { creditoHabilitado: true, limiteCredito: 1_000_000, diasCredito: 30, bloqueado: false });
    for (const sucursal of [e.a, e.b]) {
      await e.ok('POST', '/ventas', {
        id: randomUUID(), cajaId: e.cajas[sucursal], clienteId: cliente.id, tipoDocumento: 'factura', condicion: 'credito', lineas: [{ productoId: producto, cantidad: 1 }], pagos: [],
      });
    }
    const suyo = await pedir('GET', `/cobranza/clientes/${cliente.id}`);
    const todo = await e.ok('GET', `/cobranza/clientes/${cliente.id}`);
    expect(suyo.cuerpo.deuda).toBe(todo.deuda);
  });

  it('una política de lectura no deja escapar un UPDATE ni un DELETE con WHERE cuando hay límite', async () => {
    const { rows } = await ctx.db.pg.query<{ tabla: string; cmd: string }>(`SELECT tablename AS tabla, cmd FROM pg_policies WHERE policyname = 'limite_sucursal'`);
    expect(rows.filter((p) => p.cmd !== 'SELECT')).toEqual([]);
  });

  it('toda tabla con sucursal tiene la política o está justificada', async () => {
    const SIN_POLITICA: Record<string, string> = {
      centros_costo: 'contabilidad, permisos de empresa',
      cuentas_tesoreria: 'tesorería, permisos de empresa',
      membresia_sucursales: 'es el límite mismo',
      promocion_sucursales: 'configuración de precios de la empresa',
    };
    const { rows } = await ctx.db.pg.query<{ tabla: string }>(
      `SELECT DISTINCT c.table_name AS tabla FROM information_schema.columns c
        WHERE c.table_schema = 'public' AND c.column_name = 'sucursal_id'
          AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.tablename = c.table_name AND p.policyname = 'limite_sucursal')`,
    );
    expect(rows.map((r) => r.tabla).sort()).toEqual(Object.keys(SIN_POLITICA).sort());
  });

  it('toda ruta de escritura con parámetro sobre algo de una sucursal lo declara', () => {
    const deEmpresa = new Set<string>(CATALOGO_PERMISOS.filter((p) => p.alcance === 'empresa').map((p) => p.clave));
    const faltan: string[] = [];
    let revisadas = 0;
    for (const modulo of ctx.app.get(ModulesContainer).values()) {
      for (const { metatype } of modulo.controllers.values()) {
        const prototipo = (metatype as any).prototype;
        for (const nombre of Object.getOwnPropertyNames(prototipo)) {
          const fn = prototipo[nombre];
          const ruta = typeof fn === 'function' ? Reflect.getMetadata('path', fn) : undefined;
          if (ruta === undefined) continue;
          const metodo = Reflect.getMetadata('method', fn) as RequestMethod;
          const completa = [Reflect.getMetadata('path', metatype as object), ruta].join('/').split('/').filter(Boolean).join('/');
          if (metodo === RequestMethod.GET || !completa.includes(':')) continue;
          if (Reflect.getMetadata(META_PUBLICO, fn) || Reflect.getMetadata(META_SOLO_LEE, fn)) continue;
          // A quien está limitado le falta alguno de esos permisos: no llega.
          if ((Reflect.getMetadata(META_PERMISOS, fn) as string[] | undefined)?.some((p) => deEmpresa.has(p))) continue;
          revisadas++;
          if (!Reflect.getMetadata(META_DE_SUCURSAL, fn) && !SIN_SUCURSAL.some(([r]) => r.test(completa))) faltan.push(`${RequestMethod[metodo]} ${completa}`);
        }
      }
    }
    expect(revisadas).toBeGreaterThan(50);
    expect(faltan).toEqual([]);
  });
});
