import { randomUUID } from 'node:crypto';
import { calcularCobro } from '@erpia/dominio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

/** Caja que vende sin conexión (docs/diseno-caja-sin-conexion.md, etapa 1): lo que pasa al subir las ventas. */
describe('ventas sin conexión', () => {
  let ctx: Contexto;
  let t: string;
  let tenantId: string;
  let dueno: string;
  let cajaId: string;
  let sucursalId: string;
  let turnoId: string;
  let pan: string;
  let bebida: string;
  let cajero: Awaited<ReturnType<typeof invitar>>;
  let cajeroId: string;

  const sql = <T = any>(consulta: string, valores: unknown[] = []) => ctx.db.tx(tenantId, (q) => q<any>(consulta, valores)) as Promise<T[]>;
  const http = (metodo: string, ruta: string, cuerpo?: unknown, token = t) => ctx.http(metodo, ruta, { token, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown, token = t) => {
    const r = await http(metodo, ruta, cuerpo, token);
    expect(r.estado, `${metodo} ${ruta}: ${JSON.stringify(r.cuerpo)}`).toBeLessThan(300);
    return r.cuerpo;
  };
  const linea = (productoId: string, precio: number, cantidad = 1, extra: object = {}) => ({ productoId, descripcion: 'Producto', cantidad, precio, precioBase: precio, exento: false, ...extra });
  const venta = (total: number, lineas: object[], extra: object = {}) => {
    const { efectivoACobrar } = calcularCobro(total, 0);
    return { id: randomUUID(), cajaId, turnoId, vendedorId: dueno, ocurridaEn: new Date().toISOString(), lineas, pagos: [{ medio: 'efectivo', monto: efectivoACobrar }], total, ...extra };
  };
  const subir = (v: object, token = t) => http('POST', '/ventas/sin-conexion', v, token);
  const anotada = async (id: string) => (await sql(`SELECT * FROM ventas_sin_conexion WHERE venta_id = $1`, [id]))[0];
  const stock = async (id: string) => Number((await sql(`SELECT sum(cantidad) AS n FROM movimientos_stock WHERE producto_id = $1`, [id]))[0].n);
  const abrir = async () => (turnoId = (await ok('POST', `/cajas/${cajaId}/turnos`, { fondoInicial: 10_000 })).id);
  const saldos = async () => {
    const filas = await sql<{ codigo: string; saldo: string }>(
      `SELECT c.codigo, sum(l.debe - l.haber) AS saldo FROM asiento_lineas l JOIN cuentas c ON c.id = l.cuenta_id GROUP BY c.codigo HAVING sum(l.debe - l.haber) <> 0`,
    );
    return Object.fromEntries(filas.map((f) => [f.codigo, Number(f.saldo)]));
  };

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx);
    t = d.tokens.accessToken;
    tenantId = d.tenantId;
    dueno = (await ok('GET', '/auth/yo')).usuario.id;
    const [s] = await ok('GET', '/sucursales');
    [sucursalId, cajaId] = [s.id, s.cajas[0].id];
    pan = (await ok('POST', '/productos', { nombre: 'Pan', precio: 1000 })).id;
    bebida = (await ok('POST', '/productos', { nombre: 'Bebida', precio: 1990 })).id;
    for (const [productoId, costoUnitario] of [[pan, 400], [bebida, 900]]) {
      await ok('POST', '/stock/movimientos', { productoId, sucursalId, tipo: 'ingreso', cantidad: 1000, costoUnitario });
    }
    cajero = await invitar(ctx, t, { rol: 'Cajero' });
    cajeroId = (await ok('GET', '/auth/yo', undefined, cajero.tokens.accessToken)).usuario.id;
    await ok('PATCH', `/cajas/${cajaId}`, { sinConexion: true });
    await abrir();
  }, 120_000);
  afterAll(() => ctx?.cerrar());

  it('se activa por caja; no en una de restaurante', async () => {
    expect((await ok('GET', `/cajas/${cajaId}/turno`)).caja.sinConexion).toBe(true);
    expect((await http('PATCH', `/cajas/${cajaId}`, { modoPos: 'restaurante' })).estado).toBe(400);
    expect((await http('PATCH', `/cajas/${cajaId}`, { sinConexion: false }, cajero.tokens.accessToken)).estado).toBe(403);
  });

  it('registra lo cobrado con su hora real, descuenta stock y no queda por revisar', async () => {
    const antes = await stock(pan);
    await sql(`UPDATE turnos_caja SET abierto_en = now() - interval '3 hours' WHERE id = $1`, [turnoId]);
    const ocurridaEn = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const v = venta(3990, [linea(pan, 1000, 2), linea(bebida, 1990)], { ocurridaEn });
    const r = await subir(v);
    expect([r.estado, r.cuerpo]).toEqual([200, { id: v.id, numero: expect.any(Number), repetida: false, porRevisar: false }]);
    const guardada = await ok('GET', `/ventas/${v.id}`);
    expect(guardada).toMatchObject({ creadaEn: ocurridaEn, totales: { total: 3990 }, turnoId, tipoDocumento: 'boleta', documento: null });
    expect(await stock(pan)).toBe(antes - 2);
    expect(await anotada(v.id)).toMatchObject({ motivos: [], cuadre_antes: null, subida_por: dueno });

    // La respuesta se perdió y la caja la vuelve a enviar, incluso dos a la vez.
    const otras = await Promise.all([subir(v), subir(v)]);
    expect(otras.map((x) => [x.estado, x.cuerpo.repetida, x.cuerpo.numero])).toEqual([[200, true, r.cuerpo.numero], [200, true, r.cuerpo.numero]]);
    expect(await stock(pan)).toBe(antes - 2);
  });

  it('una venta que sí llegó en línea no se duplica; si decía otra cosa, queda por revisar', async () => {
    const id = randomUUID();
    await ok('POST', '/ventas', { id, cajaId, lineas: [{ productoId: pan, cantidad: 1 }], pagos: [{ medio: 'efectivo', monto: 1000 }] });
    const antes = await stock(pan);
    expect((await subir(venta(1000, [linea(pan, 1000)], { id }))).cuerpo).toMatchObject({ repetida: true, porRevisar: false });
    expect((await subir(venta(2000, [linea(pan, 1000, 2)], { id }))).cuerpo).toMatchObject({ repetida: true, porRevisar: true });
    expect((await ok('GET', `/ventas/${id}`)).totales.total).toBe(1000);
    expect(await stock(pan)).toBe(antes);
    expect((await anotada(id)).motivos).toEqual(['repetida_distinta']);
    await ok('POST', `/ventas/${id}/revisada`);
  });

  it('respeta lo cobrado aunque el precio o los permisos hayan cambiado, y avisa una sola vez', async () => {
    const avisos = async () => (await ok('GET', '/notificaciones/sin-leer')).sinLeer;
    const previos = await avisos();
    await ok('PATCH', `/productos/${bebida}`, { precio: 2190 });
    const cara = venta(1990, [linea(bebida, 1990)]);
    expect((await subir(cara)).cuerpo.porRevisar).toBe(true);
    expect((await ok('GET', `/ventas/${cara.id}`)).totales.total).toBe(1990);
    expect(await anotada(cara.id)).toMatchObject({ motivos: ['precio_distinto'], total_servidor: expect.anything() });
    expect(Number((await anotada(cara.id)).total_servidor)).toBe(2190);

    await ok('PATCH', `/productos/${bebida}`, { precio: 1990, activo: false });
    const vieja = venta(1390, [linea(bebida, 1990, 1, { descuentoPorcentaje: 30.15 })], { vendedorId: cajeroId, ocurridaEn: new Date(Date.now() + 3_600_000).toISOString() });
    expect((await subir(vieja)).estado).toBe(200);
    expect((await anotada(vieja.id)).motivos.sort()).toEqual(['descuento', 'hora_corregida', 'producto_inactivo', 'subida_por_otro']);
    expect(Date.parse((await ok('GET', `/ventas/${vieja.id}`)).creadaEn)).toBeLessThanOrEqual(Date.now());
    await ok('PATCH', `/productos/${bebida}`, { activo: true });
    expect(await avisos()).toBe(previos + 1);

    const lista = await ok('GET', '/ventas/sin-conexion');
    expect(lista.total).toBe(2);
    expect(lista.datos.find((x: any) => x.id === cara.id)).toMatchObject({ referencia: `SC-${cara.id.slice(0, 8).toUpperCase()}`, total: 1990, totalServidor: 2190, productos: 'Producto', lineas: 1 });
    // El cliente vuelve con su comprobante, que trae la referencia y no el número.
    expect((await ok('GET', `/ventas?numero=${lista.datos[0].referencia.toLowerCase()}`)).id).toBe(lista.datos[0].id);
    expect((await http('GET', '/ventas?numero=SC-00000000')).estado).toBe(404);
    expect((await http('GET', '/ventas?numero=hola')).estado).toBe(400);
    expect((await http('GET', '/ventas/sin-conexion', undefined, cajero.tokens.accessToken)).estado).toBe(403);
    expect((await http('POST', `/ventas/${cara.id}/revisada`, undefined, cajero.tokens.accessToken)).estado).toBe(403);
    for (const v of lista.datos) await ok('POST', `/ventas/${v.id}/revisada`);
    expect((await ok('GET', '/ventas/sin-conexion')).total).toBe(0);
    expect((await ok('GET', '/ventas/sin-conexion?porRevisar=false')).datos.find((x: any) => x.id === cara.id).revisadaPor).toBe('Dueño de Prueba');
  });

  it('solo detiene lo que no se puede registrar, sin dejar rastro', async () => {
    const [{ n: antes }] = await sql(`SELECT count(*)::int AS n FROM ventas`);
    const malas: [object, RegExp][] = [
      [venta(1000, [linea(randomUUID(), 1000)]), /no existe en el catálogo/],
      [venta(1500, [linea(pan, 1000)]), /no calza/],
      [venta(1000, [linea(pan, 1000)], { pagos: [{ medio: 'efectivo', monto: 500 }] }), /efectivo debe ser/],
      [venta(1000, [linea(pan, 1000)], { pagos: [] }), /Falta pagar/],
      [venta(1000, [linea(pan, 1000)], { turnoId: randomUUID() }), /turno/],
      [venta(1000, [linea(pan, 1000)], { vendedorId: randomUUID() }), /empresa/],
      [venta(500, [linea(pan, 1000, 0.5)]), /por unidades/],
      [venta(0, [linea(pan, 1000, 1, { descuentoPromocion: 5000 })], { pagos: [] }), /supera/],
    ];
    for (const [v, mensaje] of malas) {
      const r = await subir(v);
      expect(r.estado, JSON.stringify(r.cuerpo)).toBe(400);
      expect(r.cuerpo.mensaje).toMatch(mensaje);
    }
    expect((await sql(`SELECT count(*)::int AS n FROM ventas`))[0].n).toBe(antes);
    // Otra empresa no puede subir a esta caja.
    const otra = await registrarEmpresa(ctx);
    expect((await subir(venta(1000, [linea(pan, 1000)]), otra.tokens.accessToken)).estado).toBe(400);
  });

  it('con el turno cerrado corrige el cuadre, y la contabilidad queda igual que si hubiera llegado a tiempo', async () => {
    // El turno anterior se cierra cuadrado para partir de cero.
    const cerrar = async (sobra: number) => {
      const [fila] = await sql(
        `SELECT 10000 + COALESCE(sum(p.monto) FILTER (WHERE p.medio = 'efectivo'), 0) AS efectivo, COALESCE(sum(p.monto) FILTER (WHERE p.medio = 'debito'), 0) AS debito
           FROM pagos p JOIN ventas v ON v.id = p.venta_id WHERE v.turno_id = $1`, [turnoId],
      );
      return ok('POST', `/turnos/${turnoId}/cerrar`, { declarado: { efectivo: Number(fila.efectivo) + sobra, debito: Number(fila.debito), credito: 0, transferencia: 0 } });
    };
    await cerrar(0);
    const inicio = await saldos();

    // A tiempo: una venta en línea y dos sin conexión que suben antes de cerrar.
    const par = () => [venta(1000, [linea(pan, 1000)]), venta(3000, [linea(pan, 1000, 3)], { pagos: [{ medio: 'debito', monto: 2000 }, { medio: 'efectivo', monto: 1000 }] })];
    const enLinea = () => ok('POST', '/ventas', { id: randomUUID(), cajaId, lineas: [{ productoId: pan, cantidad: 1 }], pagos: [{ medio: 'efectivo', monto: 1000 }] });
    await abrir();
    await enLinea();
    for (const v of par()) await subir(v);
    await cerrar(0);
    const aTiempo = await saldos();

    // Tarde: se cierra contando la plata de las dos que faltan (sobran $2.000 en efectivo) y suben después.
    await abrir();
    await enLinea();
    const tardias = par();
    expect((await cerrar(2000)).diferencia).toBe(2000);
    for (const v of tardias) expect((await subir(v)).estado).toBe(200);
    const [primera] = tardias;
    expect(await anotada(primera.id)).toMatchObject({ motivos: ['turno_cerrado'], cuadre_antes: { efectivo: 2000, debito: 0, credito: 0, transferencia: 0 } });
    const informe = await ok('GET', `/turnos/${turnoId}/informe`);
    // El débito no se contó al cerrar: ahora se ve que falta.
    expect(informe).toMatchObject({ ventas: { cantidad: 3, total: 5000 }, diferencia: -2000 });

    const tarde = await saldos();
    const delta = (a: Record<string, number>, b: Record<string, number>) =>
      Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].sort().map((c) => [c, (b[c] ?? 0) - (a[c] ?? 0)]).filter(([, n]) => n));
    const [esperado, real] = [delta(inicio, aTiempo), delta(aTiempo, tarde)];
    // Lo único distinto son los $2.000 de débito que nadie declaró: están en faltante en vez de por cobrar a Transbank.
    const diferencias = Object.keys({ ...esperado, ...real }).map((c) => (real[c] ?? 0) - (esperado[c] ?? 0)).filter(Boolean).sort((a, b) => a - b);
    expect(diferencias).toEqual([-2000, 2000]);

    // Rehacer la contabilidad da lo mismo y no deja nada pendiente.
    const hoy = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' });
    const r = await ok('POST', '/contabilidad/recontabilizar', { desde: `${hoy.slice(0, 4)}-01-01`, hasta: hoy, rehacer: true });
    expect(r.errores).toEqual([]);
    expect(await saldos()).toEqual(tarde);
    const otraVez = await ok('POST', '/contabilidad/recontabilizar', { desde: `${hoy.slice(0, 4)}-01-01`, hasta: hoy, rehacer: false });
    expect(otraVez).toMatchObject({ creados: 0, errores: [] });
  });

  it('si el turno cerró sin ventas ni diferencias, la que llega después no lo deja pendiente de contabilizar', async () => {
    await abrir();
    await ok('POST', `/turnos/${turnoId}/cerrar`, { declarado: { efectivo: 10_000, debito: 0, credito: 0, transferencia: 0 } });
    expect((await subir(venta(1000, [linea(pan, 1000)]))).estado).toBe(200);
    const hoy = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' });
    expect(await ok('POST', '/contabilidad/recontabilizar', { desde: hoy, hasta: hoy, rehacer: false })).toMatchObject({ creados: 0, omitidos: 0, errores: [] });
  });

  it('si el período de la venta ya se cerró, conserva su fecha y el asiento va al día en que llegó', async () => {
    // Un turno del mes antepasado, cerrado, y su mes contable cerrado después.
    const abierto = new Date();
    abierto.setMonth(abierto.getMonth() - 2, 10);
    const cerrado = new Date(abierto.getTime() + 8 * 3_600_000);
    await sql(`UPDATE turnos_caja SET abierto_en = $2, cerrado_en = $3 WHERE id = $1`, [turnoId, abierto, cerrado]);
    await ok('POST', `/contabilidad/periodos/${abierto.getFullYear()}/${abierto.getMonth() + 1}/cerrar`);
    const v = venta(1000, [linea(pan, 1000)], { ocurridaEn: new Date(abierto.getTime() + 3_600_000).toISOString() });
    expect((await subir(v)).estado).toBe(200);
    expect((await anotada(v.id)).motivos).toEqual(['demora', 'turno_cerrado', 'periodo_cerrado']);
    expect((await ok('GET', `/ventas/${v.id}`)).creadaEn).toBe(v.ocurridaEn);
    const [asiento] = await sql(`SELECT fecha::text AS fecha FROM asientos WHERE origen = 'venta_tardia' AND origen_id = $1 AND vigente`, [v.id]);
    expect(asiento.fecha).toBe(new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' }));
  });
});
