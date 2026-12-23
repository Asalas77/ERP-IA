import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conReintento, esReintentable, Q } from '../src/comun/db.service';
import { hoyEnChile } from '../src/comun/fechas';
import { bloquearProductos } from '../src/stock/movimientos';
import { conPostgres, Contexto, crearContexto, registrarEmpresa } from './harness';

/**
 * PGlite tiene una sola conexión y ejecuta las transacciones en serie, así que la carrera real no se puede reproducir
 * aquí. Se prueba lo que la evita: que las sentencias toman los bloqueos correctos y en orden, que la transacción se
 * repite ante un deadlock y que el mes en curso no se cierra.
 */

const errorPg = (code: string) => Object.assign(new Error(`error simulado ${code}`), { code });
const sinEspera = async () => undefined;

describe('reintento de transacciones ante deadlock o serialización', () => {
  it('reconoce solo los códigos 40P01 y 40001', () => {
    expect(esReintentable(errorPg('40P01'))).toBe(true);
    expect(esReintentable(errorPg('40001'))).toBe(true);
    expect(esReintentable(errorPg('23505'))).toBe(false);
    expect(esReintentable(new Error('otro'))).toBe(false);
    expect(esReintentable(null)).toBe(false);
  });

  it('repite ante un deadlock y devuelve el resultado del intento que funciona', async () => {
    let intentos = 0;
    const esperas: number[] = [];
    const r = await conReintento(
      async () => {
        intentos++;
        if (intentos < 3) throw errorPg(intentos === 1 ? '40P01' : '40001');
        return 'ok';
      },
      { esperar: async (ms) => void esperas.push(ms) },
    );
    expect(r).toBe('ok');
    expect(intentos).toBe(3);
    expect(esperas).toHaveLength(2);
    expect(esperas.every((ms) => ms >= 10 && ms < 200)).toBe(true);
  });

  it('se rinde después de 3 intentos y no repite otros errores', async () => {
    let intentos = 0;
    await expect(conReintento(async () => { intentos++; throw errorPg('40P01'); }, { esperar: sinEspera })).rejects.toMatchObject({ code: '40P01' });
    expect(intentos).toBe(3);
    intentos = 0;
    await expect(conReintento(async () => { intentos++; throw errorPg('23505'); }, { esperar: sinEspera })).rejects.toMatchObject({ code: '23505' });
    expect(intentos).toBe(1);
  });
});

describe('bloqueo de productos en orden', () => {
  it('bloquea todos los productos (y las bases de los packs) en una sola sentencia ordenada por id', async () => {
    const llamadas: { sql: string; params?: unknown[] }[] = [];
    const q = (async (sql: string, params?: unknown[]) => {
      llamadas.push({ sql, params });
      return [];
    }) as Q;
    const [a, b, c] = ['00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b', '00000000-0000-4000-8000-00000000000c'];
    await bloquearProductos(q, [c, a, b, a]);
    expect(llamadas).toHaveLength(1);
    expect(llamadas[0].sql).toMatch(/ORDER BY id FOR NO KEY UPDATE/);
    expect(llamadas[0].sql).toMatch(/pack_de/);
    expect(llamadas[0].params).toEqual([[a, b, c]]);
    await bloquearProductos(q, []);
    expect(llamadas).toHaveLength(1);
  });
});

describe('bloqueos en ventas, devoluciones, turnos y períodos (con la API)', () => {
  let ctx: Contexto;
  let t: string;
  let tenantId: string;
  let cajaId: string;
  let sucursalId: string;
  const productos: string[] = [];
  let sentencias: string[] = [];
  let consultaOriginal: any;

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx);
    t = d.tokens.accessToken;
    tenantId = d.tenantId;
    const sucursales = (await ctx.http('GET', '/sucursales', { token: t })).cuerpo;
    cajaId = sucursales[0].cajas[0].id;
    sucursalId = sucursales[0].id;
    for (const nombre of ['Bebida', 'Galletas', 'Jugo']) {
      const r = await ctx.http('POST', '/productos', { token: t, cuerpo: { nombre, precio: 1000 } });
      await ctx.http('POST', '/stock/movimientos', { token: t, cuerpo: { productoId: r.cuerpo.id, sucursalId, tipo: 'ingreso', cantidad: 100, costoUnitario: 500 } });
      productos.push(r.cuerpo.id);
    }
    // Registra cada sentencia que llega a PGlite. Con PostgreSQL real la API usa su propio pool y estas pruebas se
    // saltan: la carrera real se prueba en concurrencia-postgres.test.ts.
    consultaOriginal = ctx.db.pg.query.bind(ctx.db.pg);
    (ctx.db.pg as any).query = (sql: string, ...resto: unknown[]) => {
      sentencias.push(sql);
      return consultaOriginal(sql, ...resto);
    };
  });
  afterAll(async () => {
    if (consultaOriginal) (ctx.db.pg as any).query = consultaOriginal;
    await ctx?.cerrar();
  });

  const vender = (lineas: string[]) =>
    ctx.http('POST', '/ventas', {
      token: t,
      cuerpo: { id: randomUUID(), cajaId, lineas: lineas.map((productoId) => ({ productoId, cantidad: 1 })), pagos: [{ medio: 'debito', monto: lineas.length * 1000 }] },
    });

  it.skipIf(conPostgres)('la venta toma el turno con FOR SHARE y bloquea sus productos en orden de id antes de mover el stock', async () => {
    expect((await ctx.http('POST', `/cajas/${cajaId}/turnos`, { token: t, cuerpo: { fondoInicial: 0 } })).estado).toBe(201);
    const desordenados = [...productos].sort().reverse();
    sentencias = [];
    const r = await vender(desordenados);
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);

    const turno = sentencias.findIndex((s) => /FROM turnos_caja t/.test(s));
    expect(sentencias[turno]).toMatch(/FOR SHARE OF t/);
    const bloqueo = sentencias.findIndex((s) => /id = ANY\(\$1::uuid\[\]\).*ORDER BY id FOR NO KEY UPDATE/s.test(s));
    const primerMovimiento = sentencias.findIndex((s) => /INSERT INTO movimientos_stock/.test(s));
    expect(bloqueo).toBeGreaterThan(turno);
    expect(bloqueo).toBeLessThan(primerMovimiento);
  });

  it.skipIf(conPostgres)('la devolución en efectivo toma el turno con FOR SHARE y bloquea los productos antes de reingresarlos', async () => {
    const venta = await vender(productos);
    expect(venta.estado).toBe(201);
    sentencias = [];
    const r = await ctx.http('POST', `/ventas/${venta.cuerpo.id}/devoluciones`, {
      token: t,
      cuerpo: { id: randomUUID(), lineas: [{ linea: 2, cantidad: 1 }, { linea: 1, cantidad: 1 }], motivo: 'Prueba de bloqueos', medio: 'efectivo', cajaId },
    });
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
    expect(sentencias.find((s) => /FROM turnos_caja/.test(s))).toMatch(/FOR SHARE/);
    const bloqueo = sentencias.findIndex((s) => /id = ANY\(\$1::uuid\[\]\).*ORDER BY id FOR NO KEY UPDATE/s.test(s));
    expect(bloqueo).toBeGreaterThanOrEqual(0);
    expect(bloqueo).toBeLessThan(sentencias.findIndex((s) => /INSERT INTO movimientos_stock/.test(s)));
  });

  it('una venta después del cierre del turno responde que la caja no tiene un turno abierto', async () => {
    // Con PostgreSQL real la primera prueba (que abre el turno) se salta: se abre aquí si hace falta.
    if (!(await ctx.http('GET', `/cajas/${cajaId}/turno`, { token: t })).cuerpo.turno) {
      expect((await ctx.http('POST', `/cajas/${cajaId}/turnos`, { token: t, cuerpo: { fondoInicial: 0 } })).estado).toBe(201);
    }
    const turno = (await ctx.http('GET', `/cajas/${cajaId}/turno`, { token: t })).cuerpo.turno;
    const declarado = { efectivo: 0, debito: 0, credito: 0, transferencia: 0 };
    const cierre = await ctx.http('POST', `/turnos/${turno.id}/cerrar`, { token: t, cuerpo: { declarado } });
    expect(cierre.estado, JSON.stringify(cierre.cuerpo)).toBe(200);
    const r = await vender([productos[0]]);
    expect(r.estado).toBe(409);
    expect(r.cuerpo.mensaje).toBe('La caja no tiene un turno abierto');
  });

  it.skipIf(conPostgres)('registrar un asiento crea la fila del período y la toma con FOR SHARE; cerrar el mes la toma con FOR UPDATE', async () => {
    const cuentas = Object.fromEntries(((await ctx.http('GET', '/contabilidad/cuentas', { token: t })).cuerpo as any[]).map((c) => [c.codigo, c.id]));
    const hoy = hoyEnChile();
    const [anio, mes] = [Number(hoy.slice(0, 4)), Number(hoy.slice(5, 7))];
    const [pa, pm] = mes === 1 ? [anio - 1, 12] : [anio, mes - 1];
    const fecha = `${pa}-${String(pm).padStart(2, '0')}-10`;
    // El mes anterior no tiene asientos todavía: no hay fila del período.
    expect(await ctx.db.tx(tenantId, (q) => q(`SELECT 1 FROM periodos WHERE anio = $1 AND mes = $2`, [pa, pm]))).toEqual([]);

    sentencias = [];
    const asiento = await ctx.http('POST', '/contabilidad/asientos', {
      token: t, cuerpo: { fecha, glosa: 'Aporte', lineas: [{ cuentaId: cuentas['1.1.01.001'], debe: 1000 }, { cuentaId: cuentas['3.1.01.001'], haber: 1000 }] },
    });
    expect(asiento.estado, JSON.stringify(asiento.cuerpo)).toBe(201);
    const insercion = sentencias.findIndex((s) => /INSERT INTO periodos/.test(s) && /ON CONFLICT DO NOTHING/.test(s));
    const lectura = sentencias.findIndex((s) => /FROM periodos WHERE anio = \$1 AND mes = \$2 FOR SHARE/.test(s));
    expect(insercion).toBeGreaterThanOrEqual(0);
    expect(lectura).toBeGreaterThan(insercion);
    expect(lectura).toBeLessThan(sentencias.findIndex((s) => /INSERT INTO asientos/.test(s)));

    sentencias = [];
    const cerrado = await ctx.http('POST', `/contabilidad/periodos/${pa}/${pm}/cerrar`, { token: t });
    expect(cerrado.estado, JSON.stringify(cerrado.cuerpo)).toBe(200);
    expect(sentencias.some((s) => /FROM periodos WHERE anio = \$1 AND mes = \$2 FOR UPDATE/.test(s))).toBe(true);
    const bloqueado = await ctx.http('POST', '/contabilidad/asientos', {
      token: t, cuerpo: { fecha, glosa: 'Tarde', lineas: [{ cuentaId: cuentas['1.1.01.001'], debe: 1 }, { cuentaId: cuentas['3.1.01.001'], haber: 1 }] },
    });
    expect(bloqueado.estado).toBe(409);
    expect(bloqueado.cuerpo.mensaje).toMatch(/está cerrado/);
  });

  it('el mes en curso no se puede cerrar', async () => {
    const hoy = hoyEnChile();
    const r = await ctx.http('POST', `/contabilidad/periodos/${Number(hoy.slice(0, 4))}/${Number(hoy.slice(5, 7))}/cerrar`, { token: t });
    expect(r.estado).toBe(400);
    expect(r.cuerpo.mensaje).toBe('El mes en curso no se puede cerrar hasta que termine');
  });

  it('una transacción abortada por deadlock se repite completa: lo del intento fallido no queda', async () => {
    let intentos = 0;
    const r = await ctx.db.tx(tenantId, async (q) => {
      intentos++;
      await q(`INSERT INTO periodos (tenant_id, anio, mes) VALUES ($1, 2001, $2)`, [tenantId, intentos]);
      if (intentos === 1) throw errorPg('40P01');
      return 'listo';
    });
    expect(r).toBe('listo');
    expect(intentos).toBe(2);
    const filas = await ctx.db.tx(tenantId, (q) => q<{ mes: number }>(`SELECT mes FROM periodos WHERE anio = 2001`));
    expect(filas.map((f) => Number(f.mes))).toEqual([2]);
  });
});
