import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { esReintentable, Transaccion } from '../src/comun/db.service';
import { hoyEnChile } from '../src/comun/fechas';
import { conPostgres, Contexto, crearContexto, registrarEmpresa } from './harness';

/**
 * Carreras reales contra PostgreSQL (varias conexiones del pool a la vez). Se salta sin PRUEBAS_DATABASE_URL: PGlite
 * tiene una sola conexión y ejecuta en serie (lo que sí se puede probar ahí está en concurrencia.test.ts).
 *
 * Las ventas en orden inverso corren con Promise.all varias veces. Las demás carreras se fuerzan en los dos órdenes con
 * un bloqueo del superusuario (enCarrera) para que el resultado sea determinista. El estado final se revisa en la base.
 */
describe.skipIf(!conPostgres)('concurrencia real en PostgreSQL', () => {
  let ctx: Contexto;
  let t: string;
  let refresh: string;
  let tenantId: string;
  let cajaId: string;
  let sucursalId: string;
  const productos: string[] = [];
  /** Transacciones que Postgres abortó por deadlock o serialización (luego conReintento las repite). */
  const abortadas: string[] = [];

  const sql = async <T = any>(texto: string, params: unknown[] = []) => (await ctx.db.pg.query<T>(texto, params)).rows;

  beforeAll(async () => {
    ctx = await crearContexto();
    // Cuenta los deadlocks antes de que conReintento los oculte repitiendo la transacción.
    const original = ctx.db.transaccion.bind(ctx.db);
    ctx.db.transaccion = (async <T>(fn: (tx: Transaccion) => Promise<T>) => {
      try {
        return await original(fn);
      } catch (e) {
        if (esReintentable(e)) abortadas.push(String((e as { code?: unknown }).code));
        throw e;
      }
    }) as typeof ctx.db.transaccion;

    const d = await registrarEmpresa(ctx);
    t = d.tokens.accessToken;
    refresh = d.tokens.refreshToken;
    tenantId = d.tenantId;
    const sucursales = (await ctx.http('GET', '/sucursales', { token: t })).cuerpo;
    sucursalId = sucursales[0].id;
    cajaId = sucursales[0].cajas[0].id;
    for (const nombre of ['Bebida', 'Galletas', 'Jugo', 'Pan']) {
      const r = await ctx.http('POST', '/productos', { token: t, cuerpo: { nombre, precio: 1000 } });
      expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
      const m = await ctx.http('POST', '/stock/movimientos', {
        token: t, cuerpo: { productoId: r.cuerpo.id, sucursalId, tipo: 'ingreso', cantidad: 1000, costoUnitario: 500 },
      });
      expect(m.estado, JSON.stringify(m.cuerpo)).toBe(201);
      productos.push(r.cuerpo.id);
    }
  });
  afterAll(async () => {
    await ctx?.cerrar();
  });

  const vender = (lineas: string[]) =>
    ctx.http('POST', '/ventas', {
      token: t,
      cuerpo: {
        id: randomUUID(),
        cajaId,
        lineas: lineas.map((productoId) => ({ productoId, cantidad: 1 })),
        pagos: [{ medio: 'debito', monto: lineas.length * 1000 }],
      },
    });

  const abrirTurno = async () => {
    const r = await ctx.http('POST', `/cajas/${cajaId}/turnos`, { token: t, cuerpo: { fondoInicial: 0 } });
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
    return (await ctx.http('GET', `/cajas/${cajaId}/turno`, { token: t })).cuerpo.turno.id as string;
  };

  const stock = async () =>
    Object.fromEntries(
      (await sql<{ producto_id: string; cantidad: string }>(`SELECT producto_id, cantidad FROM stock WHERE tenant_id = $1 AND sucursal_id = $2`, [tenantId, sucursalId]))
        .map((f) => [f.producto_id, Number(f.cantidad)]),
    );

  const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

  /** Espera hasta que haya `n` sesiones de la base de la prueba esperando un bloqueo. */
  const esperandoBloqueo = async (n: number) => {
    for (let i = 0; i < 400; i++) {
      const [{ k }] = await sql<{ k: number }>(
        `SELECT count(*)::int AS k FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      if (k >= n) return;
      await esperar(25);
    }
    throw new Error(`No llegaron ${n} sesiones a esperar el bloqueo`);
  };

  /**
   * Fuerza la carrera en un orden conocido: el superusuario toma `bloqueo` en una transacción abierta, lanza `primero`
   * y espera a que quede bloqueado, lanza `segundo` y espera lo mismo, y recién entonces suelta el bloqueo. Las dos
   * peticiones están en vuelo a la vez y Postgres les da el bloqueo en el orden en que llegaron.
   */
  async function enCarrera<A, B>(bloqueo: { sql: string; params: unknown[] }, primero: () => Promise<A>, segundo: () => Promise<B>): Promise<[A, B]> {
    const cliente = await (ctx.db.pg as unknown as Pool).connect();
    try {
      await cliente.query('BEGIN');
      const filas = await cliente.query(bloqueo.sql, bloqueo.params as any[]);
      expect(filas.rowCount).toBe(1);
      const p1 = primero();
      await esperandoBloqueo(1);
      const p2 = segundo();
      await esperandoBloqueo(2);
      await cliente.query('COMMIT');
      return await Promise.all([p1, p2]);
    } catch (e) {
      await cliente.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      cliente.release();
    }
  }

  it('(a) dos ventas simultáneas con los productos en orden inverso no producen deadlock y ambas quedan bien', async () => {
    const turnoId = await abrirTurno();
    const antes = await stock();
    const [a, b, c] = productos;
    abortadas.length = 0;
    const RONDAS = 15;
    for (let i = 0; i < RONDAS; i++) {
      const [r1, r2] = await Promise.all([vender([a, b, c]), vender([c, b, a])]);
      expect(r1.estado, JSON.stringify(r1.cuerpo)).toBe(201);
      expect(r2.estado, JSON.stringify(r2.cuerpo)).toBe(201);
    }
    // Los productos se bloquean en orden de id: no hubo ni un deadlock que reintentar.
    expect(abortadas).toEqual([]);
    const despues = await stock();
    for (const p of [a, b, c]) expect(antes[p] - despues[p]).toBe(2 * RONDAS);
    const [{ n }] = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM ventas WHERE turno_id = $1`, [turnoId]);
    expect(n).toBe(2 * RONDAS);
    // El kardex cuadra con el stock.
    const kardex = await sql<{ producto_id: string; suma: string }>(
      `SELECT producto_id, sum(cantidad) AS suma FROM movimientos_stock WHERE tenant_id = $1 AND sucursal_id = $2 GROUP BY producto_id`,
      [tenantId, sucursalId],
    );
    for (const k of kardex) expect(Number(k.suma)).toBe(despues[k.producto_id]);

    const cierre = await ctx.http('POST', `/turnos/${turnoId}/cerrar`, { token: t, cuerpo: { declarado: { efectivo: 0, debito: 0, credito: 0, transferencia: 0 } } });
    expect(cierre.estado, JSON.stringify(cierre.cuerpo)).toBe(200);
  });

  it('(b) una venta y el cierre del turno simultáneos: la venta entra al cierre o se rechaza, nunca queda fuera', async () => {
    const declarado = { efectivo: 0, debito: 0, credito: 0, transferencia: 0 };
    for (let i = 0; i < 6; i++) {
      const ventaPrimero = i % 2 === 0;
      const turnoId = await abrirTurno();
      expect((await vender([productos[3]])).estado).toBe(201);
      const ventaCarrera = () => vender([productos[3]]);
      const cerrar = () => ctx.http('POST', `/turnos/${turnoId}/cerrar`, { token: t, cuerpo: { declarado } });
      const bloqueo = { sql: `SELECT 1 FROM turnos_caja WHERE id = $1 FOR UPDATE`, params: [turnoId] };
      const [venta, cierre] = ventaPrimero
        ? await enCarrera(bloqueo, ventaCarrera, cerrar)
        : await enCarrera(bloqueo, cerrar, ventaCarrera).then(([c, v]) => [v, c] as const);
      expect(cierre.estado, JSON.stringify(cierre.cuerpo)).toBe(200);
      if (ventaPrimero) {
        // La venta tomó el turno (FOR SHARE) antes: el cierre la esperó y la incluye.
        expect(venta.estado, JSON.stringify(venta.cuerpo)).toBe(201);
        expect(venta.cuerpo.turnoId).toBe(turnoId);
      } else {
        // El cierre tomó el turno (FOR UPDATE) antes: la venta esperó y lo vio cerrado.
        expect(venta.estado, JSON.stringify(venta.cuerpo)).toBe(409);
        expect(venta.cuerpo.mensaje).toBe('La caja no tiene un turno abierto');
      }
      const [turno] = await sql<{ estado: string; cerrado_en: Date; esperado: Record<string, number> }>(
        `SELECT estado, cerrado_en, esperado FROM turnos_caja WHERE id = $1`,
        [turnoId],
      );
      expect(turno.estado).toBe('cerrado');
      const ventas = await sql<{ id: string; creada_en: Date; debito: string }>(
        `SELECT v.id, v.creada_en, (SELECT coalesce(sum(p.monto), 0) FROM pagos p WHERE p.venta_id = v.id AND p.medio = 'debito') AS debito
           FROM ventas v WHERE v.turno_id = $1`,
        [turnoId],
      );
      expect(ventas).toHaveLength(ventaPrimero ? 2 : 1);
      // Toda venta del turno es anterior al cierre y está en lo esperado que se guardó al cerrar.
      for (const v of ventas) expect(v.creada_en.getTime()).toBeLessThanOrEqual(turno.cerrado_en.getTime());
      expect(Number(turno.esperado.debito)).toBe(ventas.reduce((suma, v) => suma + Number(v.debito), 0));
      // Y el asiento resumido del turno existe (las boletas se contabilizan al cerrar).
      const asiento = await sql(`SELECT 1 FROM asientos WHERE tenant_id = $1 AND origen = 'turno' AND origen_id = $2 AND vigente`, [tenantId, turnoId]);
      expect(asiento).toHaveLength(1);
    }
  });

  it('(c) un asiento y el cierre del mes simultáneos: el asiento queda antes del cierre o se rechaza', async () => {
    const cuentas = Object.fromEntries(((await ctx.http('GET', '/contabilidad/cuentas', { token: t })).cuerpo as any[]).map((c) => [c.codigo, c.id]));
    const asiento = (fecha: string, glosa: string) =>
      ctx.http('POST', '/contabilidad/asientos', {
        token: t,
        cuerpo: { fecha, glosa, lineas: [{ cuentaId: cuentas['1.1.01.001'], debe: 1000 }, { cuentaId: cuentas['3.1.01.001'], haber: 1000 }] },
      });
    // Meses de un año pasado, en orden: cada uno se cierra después del anterior.
    const anio = Number(hoyEnChile().slice(0, 4)) - 3;
    for (let mes = 1; mes <= 6; mes++) {
      const asientoPrimero = mes % 2 === 1;
      const fecha = `${anio}-${String(mes).padStart(2, '0')}-15`;
      // El primer asiento crea la fila del período, que es la que se bloquea.
      expect((await asiento(fecha, 'Base del mes')).estado).toBe(201);
      const enCurso = () => asiento(fecha, 'En carrera');
      const cerrar = () => ctx.http('POST', `/contabilidad/periodos/${anio}/${mes}/cerrar`, { token: t });
      const bloqueo = { sql: `SELECT 1 FROM periodos WHERE tenant_id = $1 AND anio = $2 AND mes = $3 FOR UPDATE`, params: [tenantId, anio, mes] };
      const [a, cierre] = asientoPrimero
        ? await enCarrera(bloqueo, enCurso, cerrar)
        : await enCarrera(bloqueo, cerrar, enCurso).then(([c, x]) => [x, c] as const);
      expect(cierre.estado, JSON.stringify(cierre.cuerpo)).toBe(200);
      if (asientoPrimero) {
        expect(a.estado, JSON.stringify(a.cuerpo)).toBe(201);
      } else {
        expect(a.estado, JSON.stringify(a.cuerpo)).toBe(409);
        expect(a.cuerpo.mensaje).toMatch(/está cerrado/);
      }
      const [p] = await sql<{ estado: string; cerrado_en: Date }>(`SELECT estado, cerrado_en FROM periodos WHERE tenant_id = $1 AND anio = $2 AND mes = $3`, [tenantId, anio, mes]);
      expect(p.estado).toBe('cerrado');
      const filas = await sql<{ glosa: string; creado_en: Date }>(
        `SELECT glosa, creado_en FROM asientos WHERE tenant_id = $1 AND anio = $2 AND fecha BETWEEN $3::date AND ($3::date + interval '1 month' - interval '1 day')`,
        [tenantId, anio, `${anio}-${String(mes).padStart(2, '0')}-01`],
      );
      expect(filas).toHaveLength(asientoPrimero ? 2 : 1);
      // Ningún asiento del mes se registró después de cerrarlo.
      for (const f of filas) expect(f.creado_en.getTime()).toBeLessThanOrEqual(p.cerrado_en.getTime());
    }
  });

  it('(d) dos canjes simultáneos del mismo token de refresco: los dos reciben tokens (margen de reintento) y la familia sigue viva', async () => {
    const [r1, r2] = await Promise.all([
      ctx.http('POST', '/auth/refrescar', { cuerpo: { refreshToken: refresh } }),
      ctx.http('POST', '/auth/refrescar', { cuerpo: { refreshToken: refresh } }),
    ]);
    expect(r1.estado, JSON.stringify(r1.cuerpo)).toBe(200);
    expect(r2.estado, JSON.stringify(r2.cuerpo)).toBe(200);
    expect(r1.cuerpo.refreshToken).not.toBe(r2.cuerpo.refreshToken);

    // El token original quedó usado una sola vez y no se revocó nada.
    const filas = await sql<{ usado: boolean; revocado: boolean }>(
      `SELECT usado_en IS NOT NULL AS usado, revocado_en IS NOT NULL AS revocado
         FROM sesiones_refresco WHERE familia = (SELECT familia FROM sesiones_refresco WHERE usuario_id = (SELECT usuario_id FROM membresias WHERE tenant_id = $1 LIMIT 1) ORDER BY creado_en LIMIT 1)`,
      [tenantId],
    );
    expect(filas.filter((f) => f.revocado)).toEqual([]);
    expect(filas.filter((f) => f.usado)).toHaveLength(1);

    // Los dos tokens nuevos sirven (cada uno una vez).
    const [s1, s2] = await Promise.all([
      ctx.http('POST', '/auth/refrescar', { cuerpo: { refreshToken: r1.cuerpo.refreshToken } }),
      ctx.http('POST', '/auth/refrescar', { cuerpo: { refreshToken: r2.cuerpo.refreshToken } }),
    ]);
    expect([s1.estado, s2.estado]).toEqual([200, 200]);

    // Pasado el margen, volver a usar uno ya canjeado es reutilización: se revoca la familia completa.
    await sql(`UPDATE sesiones_refresco SET usado_en = now() - interval '1 minute' WHERE usado_en IS NOT NULL`);
    const [x1, x2] = await Promise.all([
      ctx.http('POST', '/auth/refrescar', { cuerpo: { refreshToken: refresh } }),
      ctx.http('POST', '/auth/refrescar', { cuerpo: { refreshToken: refresh } }),
    ]);
    expect([x1.estado, x2.estado]).toEqual([401, 401]);
    const sigue = await ctx.http('POST', '/auth/refrescar', { cuerpo: { refreshToken: s1.cuerpo.refreshToken } });
    expect(sigue.estado).toBe(401);
  });

  describe('bodega y venta a empresas', () => {
    let otraId: string;
    let clienteId: string;
    const estados = (rs: { estado: number }[]) => rs.map((r) => r.estado).sort();
    const post = (ruta: string, cuerpo: unknown = {}) => ctx.http('POST', ruta, { token: t, cuerpo });
    const bien = <R extends { estado: number; cuerpo: any }>(r: R) => {
      expect(r.estado, JSON.stringify(r.cuerpo)).toBeLessThan(300);
      return r.cuerpo;
    };

    beforeAll(async () => {
      // La sesión original se revocó en (d), pero su token de acceso sigue vigente.
      otraId = bien(await post('/sucursales', { nombre: 'Sucursal Dos', direccion: 'Calle Dos 2', comuna: 'Maipú' })).id;
      clienteId = bien(await post('/clientes', { rut: '77.777.777-7', razonSocial: 'Constructora', giro: 'Obras', direccion: 'Calle 1', comuna: 'Maipú', limiteCredito: 10_000_000, diasCredito: 30 })).id;
      for (const productoId of productos) bien(await post('/stock/movimientos', { productoId, sucursalId: otraId, tipo: 'ingreso', cantidad: 500, costoUnitario: 500 }));
    });

    const trasladar = (origenId: string, destinoId: string, ids: string[]) =>
      post('/inventario/traslados', { origenId, destinoId, enviar: true, lineas: ids.map((productoId) => ({ productoId, cantidad: 2 })) });
    const pedido = async (cantidad: number) => {
      const p = bien(await post('/pedidos', { id: randomUUID(), sucursalId, clienteId, condicion: 'credito', lineas: productos.slice(0, 2).map((productoId) => ({ productoId, cantidad })) }));
      return bien(await post(`/pedidos/${p.id}/confirmar`));
    };
    const despachar = (pedidoId: string, cantidad: number) =>
      post(`/pedidos/${pedidoId}/despachar`, { id: randomUUID(), lineas: [1, 2].map((linea) => ({ linea, cantidad })), destino: { direccion: 'Calle 1', comuna: 'Maipú' } });
    const guiaDe = async (pedidoId: string) => bien(await despachar(pedidoId, 3)).id as string;
    /** El kardex cuadra con el stock, y lo de cada guía sin facturar está en su cuenta. */
    const cuadra = async () => {
      const malos = await sql(
        `SELECT s.producto_id FROM stock s WHERE s.tenant_id = $1 AND s.cantidad <> (SELECT sum(m.cantidad) FROM movimientos_stock m WHERE m.producto_id = s.producto_id AND m.sucursal_id = s.sucursal_id)`,
        [tenantId],
      );
      expect(malos).toEqual([]);
      const [{ saldo, esperado }] = await sql<{ saldo: string; esperado: string }>(
        `SELECT (SELECT COALESCE(sum(l.debe - l.haber), 0) FROM asiento_lineas l JOIN cuentas c ON c.id = l.cuenta_id WHERE l.tenant_id = $1 AND c.codigo = '1.1.04.005') AS saldo,
                (SELECT COALESCE(sum(-m.cantidad * m.costo_unitario), 0) FROM movimientos_stock m JOIN despachos d ON d.id = m.origen_id
                  WHERE m.tenant_id = $1 AND m.origen_tipo = 'despacho' AND d.estado = 'emitido') AS esperado`,
        [tenantId],
      );
      expect(Number(saldo)).toBeCloseTo(Number(esperado), 0);
    };

    it('(e) traslados cruzados entre dos sucursales, con ventas en orden inverso, no se traban', async () => {
      await abrirTurno();
      abortadas.length = 0;
      const [a, b, c] = productos;
      for (let i = 0; i < 8; i++) {
        const [t1, t2, v] = await Promise.all([trasladar(sucursalId, otraId, [a, b, c]), trasladar(otraId, sucursalId, [c, b, a]), vender([b, c, a])]);
        bien(v);
        const recibir = (x: any) => post(`/inventario/traslados/${x.id}/recibir`, { lineas: [1, 2, 3].map((linea) => ({ linea, recibida: 2 })) });
        (await Promise.all([recibir(bien(t1)), recibir(bien(t2))])).forEach(bien);
      }
      expect(abortadas).toEqual([]);
      await cuadra();
    });

    it('(f) recibir y anular un mismo traslado a la vez: gana uno solo', async () => {
      for (let i = 0; i < 5; i++) {
        const x = bien(await trasladar(sucursalId, otraId, [productos[0]]));
        const r = await Promise.all([
          post(`/inventario/traslados/${x.id}/recibir`, { lineas: [{ linea: 1, recibida: 2 }] }), post(`/inventario/traslados/${x.id}/recibir`, { lineas: [{ linea: 1, recibida: 2 }] }),
          post(`/inventario/traslados/${x.id}/anular`, { motivo: 'Se cruzó' }),
        ]);
        expect(estados(r), JSON.stringify(r.map((y) => y.cuerpo?.mensaje))).toEqual([200, 409, 409]);
      }
      await cuadra();
    });

    it('(g) la guía de un traslado y su anulación a la vez: nunca queda una guía vigente de un traslado anulado', async () => {
      for (let i = 0; i < 5; i++) {
        const x = bien(await trasladar(sucursalId, otraId, [productos[0]]));
        await Promise.all([post('/despachos/traslado', { id: randomUUID(), trasladoId: x.id }), post(`/inventario/traslados/${x.id}/anular`, { motivo: 'Se cruzó' })]);
      }
      expect(await sql(`SELECT 1 FROM despachos d JOIN traslados t ON t.id = d.traslado_id WHERE d.estado <> 'anulado' AND t.estado = 'anulado'`)).toEqual([]);
    });

    it('(h) dos despachos del mismo pedido a la vez no entregan más de lo pedido', async () => {
      for (let i = 0; i < 5; i++) {
        const p = await pedido(5);
        const r = await Promise.all([despachar(p.id, 3), despachar(p.id, 3)]);
        expect(estados(r), JSON.stringify(r.map((y) => y.cuerpo?.mensaje))).toEqual([201, 409]);
      }
      expect(await sql(`SELECT 1 FROM pedido_lineas WHERE despachada > cantidad`)).toEqual([]);
      await cuadra();
    });

    it('(i) facturar dos veces una guía, y anularla, a la vez: gana uno solo y la contabilidad cuadra', async () => {
      abortadas.length = 0;
      for (let i = 0; i < 6; i++) {
        const g1 = await guiaDe((await pedido(3)).id);
        const g2 = await guiaDe((await pedido(3)).id);
        const r = await Promise.all([
          post('/despachos/facturar', { id: randomUUID(), despachoIds: [g1, g2] }), post('/despachos/facturar', { id: randomUUID(), despachoIds: [g2, g1] }),
          post(`/despachos/${g1}/anular`, { motivo: 'Se cruzó' }),
        ]);
        const facturas = r.slice(0, 2).filter((x) => x.estado === 201).length;
        expect(facturas + (r[2].estado === 200 ? 1 : 0), JSON.stringify(r.map((y) => y.cuerpo?.mensaje))).toBe(1);
      }
      expect(abortadas).toEqual([]);
      await cuadra();
    });
  });
});
