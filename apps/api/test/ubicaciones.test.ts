import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { codigosDeRango } from '../src/ubicaciones/rango';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';
import { Bodegas, dia, empresaConBodegas } from './inventario-apoyo';

/** Las tres reglas, para todos los productos de la empresa. */
async function revisarUbicaciones(e: Bodegas, cuando: string) {
  const libro = await e.sql(
    `SELECT * FROM (SELECT ubicacion_id, producto_id, lote_id, cantidad FROM stock_ubicaciones WHERE tenant_id = $1) s
      FULL JOIN (SELECT ubicacion_id, producto_id, lote_id, sum(cantidad) AS libro FROM movimientos_ubicacion WHERE tenant_id = $1 GROUP BY 1, 2, 3) m
        ON s.ubicacion_id = m.ubicacion_id AND s.producto_id = m.producto_id AND s.lote_id IS NOT DISTINCT FROM m.lote_id
     WHERE COALESCE(s.cantidad, 0) <> COALESCE(m.libro, 0) OR s.cantidad < 0`,
    [e.tenantId],
  );
  expect(libro, `saldo y libro de cada ubicación ${cuando}`).toEqual([]);
  const tope = await e.sql(
    `SELECT u.producto_id, u.sucursal_id, u.total, st.cantidad FROM (SELECT producto_id, sucursal_id, sum(cantidad) AS total FROM stock_ubicaciones WHERE tenant_id = $1 GROUP BY 1, 2) u
       LEFT JOIN stock st USING (producto_id, sucursal_id) WHERE u.total > GREATEST(COALESCE(st.cantidad, 0), 0)`,
    [e.tenantId],
  );
  expect(tope, `lo ubicado no supera el stock ${cuando}`).toEqual([]);
  const porLote = await e.sql(
    `SELECT u.lote_id, u.sucursal_id FROM (SELECT lote_id, producto_id, sucursal_id, sum(cantidad) AS total FROM stock_ubicaciones WHERE tenant_id = $1 GROUP BY 1, 2, 3) u
       LEFT JOIN stock_lotes l ON l.lote_id = u.lote_id AND l.sucursal_id = u.sucursal_id
       LEFT JOIN stock st ON st.producto_id = u.producto_id AND st.sucursal_id = u.sucursal_id
      WHERE u.total > CASE WHEN u.lote_id IS NULL
        THEN GREATEST(COALESCE(st.cantidad, 0) - COALESCE((SELECT sum(x.cantidad) FROM stock_lotes x WHERE x.producto_id = u.producto_id AND x.sucursal_id = u.sucursal_id), 0), 0)
        ELSE COALESCE(l.cantidad, 0) END`,
    [e.tenantId],
  );
  expect(porLote, `lo ubicado por lote no supera el lote ${cuando}`).toEqual([]);
}

describe('rango de códigos', () => {
  it('números y letras, con su relleno', () => {
    const c = codigosDeRango('A-01-1', 'A-10-4');
    expect(c).toHaveLength(40);
    expect([c[0], c.at(-1)]).toEqual(['A-01-1', 'A-10-4']);
    expect(codigosDeRango('A-1', 'C-1')).toEqual(['A-1', 'B-1', 'C-1']);
    expect(() => codigosDeRango('A-1', 'A-1-2')).toThrow();
    expect(() => codigosDeRango('A-1', 'Z-999')).toThrow(/más de 2000/);
  });
});

describe('ubicaciones', () => {
  let ctx: Contexto;
  let e: Bodegas;
  const ubi: Record<string, string> = {};

  beforeAll(async () => {
    ctx = await crearContexto();
    e = await empresaConBodegas(ctx);
    for (const [codigo, tipo] of [['V1', 'venta'], ['V2', 'venta'], ['R1', 'reserva'], ['D1', 'danado']]) {
      ubi[codigo] = (await e.ok('POST', '/ubicaciones', { sucursalId: e.a, codigo, tipo })).id;
    }
    await e.ok('PATCH', `/sucursales/${e.a}`, { usaUbicaciones: true });
  });
  afterAll(() => ctx.cerrar());

  const de = async (productoId: string): Promise<Record<string, number>> => {
    const r = await e.ok('GET', `/productos/${productoId}/ubicaciones?sucursalId=${e.a}`);
    return { sinUbicar: r.sinUbicar, ...Object.fromEntries(r.ubicaciones.map((u: any) => [u.ubicacion.codigo + (u.lote ? `/${u.lote.codigo}` : ''), u.cantidad])) };
  };
  const mover = (productoId: string, desde: string | null, hacia: string | null, cantidad: number, id = randomUUID()) =>
    e.llamar('POST', '/ubicaciones/mover', { id, sucursalId: e.a, lineas: [{ productoId, desdeId: desde && ubi[desde], haciaId: hacia && ubi[hacia], cantidad }] });
  const enStock = async (p: string) => Number((await e.sql(`SELECT cantidad FROM stock WHERE producto_id = $1 AND sucursal_id = $2`, [p, e.a]))[0].cantidad);
  const salir = (productoId: string, cantidad: number, extra: Record<string, unknown> = {}) =>
    e.ok('POST', '/stock/movimientos', { productoId, sucursalId: e.a, tipo: 'merma', cantidad, motivo: 'Prueba', ...extra });

  it('crea por rango con vista previa, sin repetir', async () => {
    const cuerpo = { sucursalId: e.b, desde: 'P-1', hasta: 'P-3', tipo: 'venta' };
    expect(await e.ok('POST', '/ubicaciones/rango', { ...cuerpo, soloVer: true })).toMatchObject({ total: 3, creadas: 0 });
    expect(await e.ok('POST', '/ubicaciones/rango', cuerpo)).toMatchObject({ creadas: 3 });
    expect(await e.ok('POST', '/ubicaciones/rango', cuerpo)).toMatchObject({ creadas: 0, existentes: 3 });
    expect((await e.ok('GET', `/ubicaciones?sucursalId=${e.b}`)).total).toBe(3);
  });

  it('entra a la habitual, sale de habitual, venta y reserva, y lo dañado solo en merma', async () => {
    const p = await e.producto('Arroz', { controlLotes: false });
    await e.ok('PUT', `/productos/${p}/ubicaciones/${e.a}/habitual`, { ubicacionId: ubi.V2, minimo: 5, maximo: 8 });
    await e.ingresar(p, 20);
    expect(await de(p)).toEqual({ sinUbicar: 0, V2: 20 });
    expect((await mover(p, 'V2', 'V1', 4)).estado).toBe(200);
    expect((await mover(p, 'V2', 'R1', 6)).estado).toBe(200);
    expect((await mover(p, 'V2', 'D1', 3)).estado).toBe(200);
    expect((await mover(p, 'V2', null, 2)).estado).toBe(200);
    expect(await de(p)).toEqual({ sinUbicar: 2, V2: 5, V1: 4, R1: 6, D1: 3 });
    await e.vender([[p, 10]]);
    expect(await de(p)).toEqual({ sinUbicar: 2, V2: 0, R1: 5, D1: 3 });
    // Queda menos stock que lo dañado y lo de reserva: se descuenta, y la venta no se bloquea.
    await e.vender([[p, 6]]);
    expect(await de(p)).toEqual({ sinUbicar: 1, V2: 0, D1: 3 });
    await e.vender([[p, 2]]);
    expect(await de(p)).toEqual({ sinUbicar: 0, V2: 0, D1: 2 });
    await e.vender([[p, 10]]);
    expect(await de(p)).toEqual({ sinUbicar: 0, V2: 0 });
    await revisarUbicaciones(e, 'tras vender en negativo');
  });

  it('mover es idempotente y no deja mover lo que no hay', async () => {
    const p = await e.producto('Fideos', { controlLotes: false });
    await e.ingresar(p, 10);
    const id = randomUUID();
    expect((await mover(p, null, 'V1', 4, id)).estado).toBe(200);
    expect((await mover(p, null, 'V1', 4, id)).estado).toBe(200);
    expect(await de(p)).toEqual({ sinUbicar: 6, V1: 4 });
    expect((await mover(p, 'V1', 'V2', 5)).estado).toBe(409);
    const dos = await Promise.all([mover(p, 'V1', 'V2', 3), mover(p, 'V1', 'R1', 3)]);
    expect(dos.map((r) => r.estado).sort()).toEqual([200, 409]);
    await revisarUbicaciones(e, 'tras mover');
    expect((await e.llamar('PATCH', `/ubicaciones/${ubi.V1}`, { activa: false })).estado).toBe(409);
  });

  it('el conteo ajusta solo esa ubicación y el stock, con su asiento', async () => {
    const p = await e.producto('Azúcar', { controlLotes: false });
    await e.ingresar(p, 10);
    await mover(p, null, 'V1', 6);
    const id = randomUUID();
    const contar = () => e.ok('POST', `/ubicaciones/${ubi.V1}/contar`, { id, lineas: [{ productoId: p, cantidad: 4 }] });
    await contar();
    await contar();
    expect(await de(p)).toEqual({ sinUbicar: 4, V1: 4 });
    expect(await enStock(p)).toBe(8);
    await e.ok('POST', `/ubicaciones/${ubi.V1}/contar`, { id: randomUUID(), lineas: [], completo: true });
    expect(await de(p)).toEqual({ sinUbicar: 4 });
    expect(await e.sinAsiento()).toBe(0);
    await revisarUbicaciones(e, 'tras contar');
  });

  it('el conteo pasa por las aprobaciones', async () => {
    const p = await e.producto('Sal', { controlLotes: false });
    await e.ingresar(p, 10);
    await mover(p, null, 'V2', 10);
    const roles = await e.ok('GET', '/roles');
    const regla = await e.ok('POST', '/aprobaciones/flujos', {
      nombre: 'Mermas', tipo: 'movimiento_stock', duenoSeAprueba: true, condiciones: {}, etapas: [{ nombre: 'Dueño', roles: [roles.find((r: any) => r.nombre === 'Dueño').id], usuarios: [], minimo: 1 }],
    });
    const cuerpo = { id: randomUUID(), lineas: [{ productoId: p, cantidad: 7 }] };
    const r = await e.llamar('POST', `/ubicaciones/${ubi.V2}/contar`, cuerpo);
    expect(r.estado).toBe(202);
    expect((await de(p)).V2).toBe(10);
    expect((await e.llamar('POST', `/ubicaciones/${ubi.V2}/contar`, cuerpo)).cuerpo.porAprobar.id).toBe(r.cuerpo.porAprobar.id);
    await e.ok('POST', `/aprobaciones/${r.cuerpo.porAprobar.id}/aprobar`, {});
    expect((await de(p)).V2).toBe(7);
    expect(await enStock(p)).toBe(7);
    expect(await e.sinAsiento()).toBe(0);
    await e.ok('DELETE', `/aprobaciones/flujos/${regla.id}`);
  });

  it('con lotes, lo ubicado por lote no supera el lote, aun al quitar o asignar lotes', async () => {
    const p = await e.producto('Yogur');
    await e.ok('PUT', `/productos/${p}/ubicaciones/${e.a}/habitual`, { ubicacionId: ubi.V1 });
    await e.ingresar(p, 5, [{ codigo: 'TARDE', vencimiento: dia(60), cantidad: 5 }]);
    await e.ingresar(p, 8, [{ codigo: 'PRONTO', vencimiento: dia(10), cantidad: 5 }]);
    expect(await de(p)).toEqual({ sinUbicar: 0, 'V1/PRONTO': 5, 'V1/TARDE': 5, V1: 3 });
    await e.vender([[p, 5]]);
    expect(await de(p)).toEqual({ sinUbicar: 0, 'V1/PRONTO': 3, 'V1/TARDE': 5 });
    const lote = (await e.sql(`SELECT id FROM lotes WHERE producto_id = $1 AND codigo = 'TARDE'`, [p]))[0].id;
    await e.ok('POST', '/inventario/lotes/quitar', { loteId: lote, sucursalId: e.a, cantidad: 2, motivo: 'Error' });
    expect(await de(p)).toEqual({ sinUbicar: 0, 'V1/PRONTO': 3, 'V1/TARDE': 3, V1: 2 });
    await revisarUbicaciones(e, 'tras quitar lote');
    await e.ok('POST', '/inventario/lotes/asignar', { productoId: p, sucursalId: e.a, codigo: 'PRONTO', cantidad: 2, motivo: 'Era de este' });
    expect(await de(p)).toEqual({ sinUbicar: 0, 'V1/PRONTO': 5, 'V1/TARDE': 3 });
    await revisarUbicaciones(e, 'tras asignar lote');
  });

  it('una secuencia al azar mantiene las tres reglas', async () => {
    let semilla = 12345;
    const azar = (n: number) => {
      semilla = (semilla * 1103515245 + 12345) % 2147483648;
      return Math.floor((semilla / 2147483648) * n);
    };
    const uno = await e.producto('Aceite', { controlLotes: false });
    const dos = await e.producto('Leche', {});
    await e.ok('PATCH', `/sucursales/${e.b}`, { usaUbicaciones: true });
    const codigos = ['V1', 'V2', 'R1', 'D1'];
    const uno2 = async () => [uno, dos][azar(2)];
    for (let paso = 0; paso < 90; paso++) {
      const p = await uno2();
      const n = 1 + azar(6);
      const que = azar(7);
      let detalle = '';
      if (que === 0) await e.ingresar(p, n, p === dos && azar(2) ? [{ codigo: `L${azar(3)}`, cantidad: 1 + azar(n) }] : undefined);
      else if (que === 1) await e.vender([[p, n]]);
      else if (que === 2) await salir(p, n, azar(2) ? { ubicacionId: ubi[codigos[azar(4)]] } : {});
      else if (que === 3) {
        const t = await e.ok('POST', '/inventario/traslados', { origenId: e.a, destinoId: e.b, lineas: [{ productoId: p, cantidad: n }] });
        await e.ok('POST', `/inventario/traslados/${t.id}/enviar`, { permitirNegativo: true });
        const llego = azar(n + 1);
        await e.ok('POST', `/inventario/traslados/${t.id}/recibir`, { lineas: [{ linea: 1, recibida: llego, motivoDiferencia: 'Se perdió' }] });
      } else if (que === 4 || que === 5) {
        const r = await mover(p, azar(2) ? null : codigos[azar(4)], azar(4) ? codigos[azar(4)] : null, n);
        expect([200, 400, 409], JSON.stringify(r.cuerpo)).toContain(r.estado);
        detalle = `(${r.estado})`;
      } else {
        const r = await e.llamar('POST', `/ubicaciones/${ubi[codigos[azar(4)]]}/contar`, { id: randomUUID(), lineas: [{ productoId: p, cantidad: azar(8) }] });
        expect(r.estado, JSON.stringify(r.cuerpo)).toBe(200);
      }
      await revisarUbicaciones(e, `en el paso ${paso}, operación ${que} ${detalle}`);
      await e.revisarLibro(`en el paso ${paso}`);
      const kardex = await e.sql(
        `SELECT 1 FROM stock s JOIN (SELECT producto_id, sucursal_id, sum(cantidad) AS n FROM movimientos_stock GROUP BY 1, 2) k USING (producto_id, sucursal_id) WHERE s.cantidad <> k.n`,
      );
      expect(kardex).toEqual([]);
    }
    expect(await e.sinAsiento()).toBe(0);
  }, 180_000);

  it('sin ubicaciones activas no ubica nada, y al desactivar no se pierde', async () => {
    const p = await e.producto('Té', { controlLotes: false });
    await e.ok('PUT', `/productos/${p}/ubicaciones/${e.a}/habitual`, { ubicacionId: ubi.V1 });
    await e.ingresar(p, 5);
    await e.ok('PATCH', `/sucursales/${e.a}`, { usaUbicaciones: false });
    await e.ingresar(p, 5);
    expect(await de(p)).toEqual({ sinUbicar: 5, V1: 5 });
    await e.vender([[p, 8]]);
    expect(await de(p)).toEqual({ sinUbicar: 0, V1: 2 });
    expect((await mover(p, 'V1', 'V2', 1)).estado).toBe(409);
    await e.ok('PATCH', `/sucursales/${e.a}`, { usaUbicaciones: true });
    await revisarUbicaciones(e, 'al reactivar');
  });

  it('permisos y aislamiento entre empresas', async () => {
    const cajero = (await invitar(ctx, e.t, { rol: 'Cajero' })).tokens.accessToken;
    expect((await e.llamar('GET', '/ubicaciones', undefined, cajero)).estado).toBe(200);
    expect((await e.llamar('POST', '/ubicaciones', { sucursalId: e.a, codigo: 'X' }, cajero)).estado).toBe(403);
    expect((await e.llamar('POST', `/ubicaciones/${ubi.V1}/contar`, { id: randomUUID(), lineas: [], completo: true }, cajero)).estado).toBe(403);
    const otra = (await registrarEmpresa(ctx)).tokens.accessToken;
    expect((await e.llamar('GET', `/ubicaciones/${ubi.V1}`, undefined, otra)).estado).toBe(404);
    expect((await e.llamar('GET', '/ubicaciones', undefined, otra)).cuerpo.total).toBe(0);
  });
});
