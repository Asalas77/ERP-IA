import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';

describe('aprobaciones por etapas', () => {
  let ctx: Contexto;
  let dueno: string;
  let admin: string;
  let encargado: string;
  let sucursalId: string;
  let proveedorId: string;
  let productoId: string;
  let clienteId: string;
  const roles: Record<string, string> = {};
  const hoy = hoyEnChile();
  const pedir = (metodo: string, ruta: string, cuerpo?: unknown, t = dueno) => ctx.http(metodo as 'POST', ruta, { token: t, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown, t = dueno): Promise<any> => {
    const r = await pedir(metodo, ruta, cuerpo, t);
    expect(r.estado, `${metodo} ${ruta}: ${JSON.stringify(r.cuerpo)}`).toBeLessThan(300);
    return r.cuerpo;
  };
  const etapa = (roles: string[], minimo = 1, nombre = 'Jefatura') => ({ nombre, roles, usuarios: [], minimo });
  const flujo = (tipo: string, etapas: unknown[], condiciones: unknown = {}, extra: Record<string, unknown> = {}) =>
    ok('POST', '/aprobaciones/flujos', { nombre: `Regla ${tipo}`, tipo, etapas, condiciones, ...extra });
  const sinFlujos = async () => {
    for (const f of await ok('GET', '/aprobaciones/flujos')) await ok('DELETE', `/aprobaciones/flujos/${f.id}`);
  };
  const stock = async () => Number((await ctx.db.pg.query<any>(`SELECT COALESCE(sum(cantidad), 0) AS n FROM stock WHERE producto_id = $1`, [productoId])).rows[0].n);
  const merma = (cantidad: number, t = encargado, motivo = 'Se rompió') => pedir('POST', '/stock/movimientos', { productoId, sucursalId, tipo: 'merma', cantidad, motivo }, t);
  const compra = async (folio: number, total = 10) => {
    const c = (await ok('POST', '/compras', { proveedorId, tipo: 'factura', folio, fechaEmision: hoy, sucursalId, lineas: [{ descripcion: 'Taladro', productoId, cantidad: total, costoUnitario: 1000 }] })) as { id: string; total: number };
    await ok('POST', `/compras/${c.id}/aceptar`, {});
    return c;
  };

  beforeAll(async () => {
    ctx = await crearContexto();
    dueno = (await registrarEmpresa(ctx)).tokens.accessToken;
    for (const r of await ok('GET', '/roles')) roles[r.nombre] = r.id;
    // Un administrador: otro rol con todos los permisos de un encargado y los de configuración.
    const encargados = (await ok('GET', '/roles')).find((r: any) => r.nombre === 'Encargado');
    roles.Administrador = (await ok('POST', '/roles', { nombre: 'Administrador', permisos: [...new Set([...encargados.permisos, 'configuracion.editar'])] })).id;
    admin = (await invitar(ctx, dueno, { rol: 'Administrador' })).tokens.accessToken;
    encargado = (await invitar(ctx, dueno, { rol: 'Encargado' })).tokens.accessToken;
    sucursalId = (await ok('GET', '/sucursales'))[0].id;
    proveedorId = (await ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial: 'Proveedor' })).id;
    productoId = (await ok('POST', '/productos', { nombre: 'Taladro', precio: 20_000 })).id;
    clienteId = (await ok('POST', '/clientes', { rut: rutDePrueba(), razonSocial: 'Constructora', giro: 'Obras', direccion: 'Uno 1', comuna: 'Maipú' })).id;
    await ok('POST', '/stock/movimientos', { productoId, sucursalId, tipo: 'ingreso', cantidad: 100, costoUnitario: 1000 });
  }, 120_000);
  afterAll(() => ctx?.cerrar());

  it('sin reglas todo sigue como antes', async () => {
    expect((await merma(1)).estado).toBe(201);
    expect(await ok('GET', '/aprobaciones/pendientes')).toEqual({ cantidad: 0 });
  });

  it('las reglas exigen gente suficiente y el permiso de configurar', async () => {
    const r = await pedir('POST', '/aprobaciones/flujos', { nombre: 'Imposible', tipo: 'movimiento_stock', etapas: [etapa([roles.Administrador], 2)] });
    expect(r.estado).toBe(400);
    expect(r.cuerpo.errores['etapas.0.minimo']).toBeDefined();
    expect((await pedir('GET', '/aprobaciones/flujos', undefined, encargado)).estado).toBe(403);
    expect((await pedir('GET', '/aprobaciones?vista=todas', undefined, encargado)).estado).toBe(403);
  });

  it('una merma espera; dos clics son una solicitud; dos aprobaciones a la vez la ejecutan una vez', async () => {
    await sinFlujos();
    await flujo('movimiento_stock', [etapa([roles.Administrador, roles['Dueño']])]);
    const antes = await stock();
    const [a, b] = await Promise.all([merma(3), merma(3)]);
    expect([a.estado, b.estado]).toEqual([202, 202]);
    const id = a.cuerpo.porAprobar.id;
    expect(b.cuerpo.porAprobar.id).toBe(id);
    expect(await stock()).toBe(antes);
    expect(a.cuerpo.porAprobar.monto).toBe(3000);
    // Un ingreso no se retiene.
    expect((await pedir('POST', '/stock/movimientos', { productoId, sucursalId, tipo: 'ingreso', cantidad: 1, costoUnitario: 1000 })).estado).toBe(201);
    // Quien pide no decide; quien no está en la etapa tampoco.
    expect((await pedir('POST', `/aprobaciones/${id}/aprobar`, {}, encargado)).estado).toBe(403);
    const dos = await Promise.all([pedir('POST', `/aprobaciones/${id}/aprobar`, {}, admin), pedir('POST', `/aprobaciones/${id}/aprobar`, {}, dueno)]);
    expect(dos.map((x) => x.estado).sort()).toEqual([200, 409]);
    expect(await stock()).toBe(antes + 1 - 3);
    expect((await ok('GET', `/aprobaciones/${id}`)).estado).toBe('aprobada');
  });

  it('ni el administrador ni el dueño se aprueban a sí mismos, salvo que la regla lo deje; una persona cuenta una vez', async () => {
    await sinFlujos();
    const f = await flujo('movimiento_stock', [etapa([roles.Administrador, roles['Dueño']], 2)]);
    const propia = (await merma(1, admin, 'del admin')).cuerpo.porAprobar;
    expect((await pedir('POST', `/aprobaciones/${propia.id}/aprobar`, {}, admin)).estado).toBe(403);
    const delDueno = (await merma(1, dueno, 'del dueño')).cuerpo.porAprobar;
    expect((await pedir('POST', `/aprobaciones/${delDueno.id}/aprobar`, {}, dueno)).estado).toBe(403);
    const otra = (await merma(2, encargado, 'dos firmas')).cuerpo.porAprobar;
    await ok('POST', `/aprobaciones/${otra.id}/aprobar`, {}, admin);
    expect((await pedir('POST', `/aprobaciones/${otra.id}/aprobar`, {}, admin)).estado).toBe(403);
    expect((await ok('GET', `/aprobaciones/${otra.id}`)).estado).toBe('pendiente');
    await ok('PUT', `/aprobaciones/flujos/${f.id}`, { nombre: 'Con dueño', tipo: 'movimiento_stock', duenoSeAprueba: true, etapas: [etapa([roles['Dueño']])] });
    const suya = (await merma(1, dueno, 'me apruebo')).cuerpo.porAprobar;
    expect((await ok('POST', `/aprobaciones/${suya.id}/aprobar`, {})).estado).toBe('aprobada');
  });

  it('si ya no se puede, queda con error y la decisión guardada, sin hacer nada; se reintenta', async () => {
    await sinFlujos();
    await flujo('pago_proveedor', [etapa([roles.Administrador])]);
    const c = await compra(900);
    const pago = { proveedorId, fecha: hoy, medio: 'transferencia', aplicaciones: [{ compraId: c.id, monto: c.total }] };
    const s = (await ok('POST', '/pagos-proveedores', pago)).porAprobar;
    await sinFlujos();
    const directo = await ok('POST', '/pagos-proveedores', pago);
    const r = await ok('POST', `/aprobaciones/${s.id}/aprobar`, { comentario: 'ok' }, admin);
    expect(r.estado).toBe('con_error');
    expect(r.error).toBeTruthy();
    expect(r.etapas[0].decisiones).toHaveLength(1);
    expect((await ok('GET', '/pagos-proveedores')).filter((p: any) => p.estado !== 'anulado')).toHaveLength(1);
    expect((await ok('POST', `/aprobaciones/${s.id}/reintentar`)).estado).toBe('con_error');
    await ok('POST', `/pagos-proveedores/${directo.id}/anular`, { motivo: 'Estaba repetido' });
    expect((await ok('POST', `/aprobaciones/${s.id}/reintentar`)).estado).toBe('aprobada');
  });

  it('un conteo no se aplica si el stock cambió entre medio', async () => {
    await sinFlujos();
    await ok('POST', '/stock/movimientos', { productoId, sucursalId, tipo: 'ingreso', cantidad: 50, costoUnitario: 1000 });
    await flujo('movimiento_stock', [etapa([roles.Administrador])]);
    const conteo = (await ok('POST', '/stock/movimientos', { productoId, sucursalId, tipo: 'conteo', cantidad: 45 }, encargado)).porAprobar;
    await ok('POST', '/stock/movimientos', { productoId, sucursalId, tipo: 'ingreso', cantidad: 2, costoUnitario: 1000 });
    expect((await ok('POST', `/aprobaciones/${conteo.id}/aprobar`, {}, admin)).estado).toBe('con_error');
    expect((await ok('POST', `/aprobaciones/${conteo.id}/cancelar`, undefined, encargado)).estado).toBe('cancelada');
  });

  it('la orden de compra pasa por dos etapas y no se aprueba por el camino de antes', async () => {
    await sinFlujos();
    await flujo('orden_compra', [etapa([roles.Administrador], 1, 'Uno'), etapa([roles['Dueño']], 1, 'Dos')], { montoDesde: 5000 });
    const lineas = (cantidad: number) => ({ proveedorId, sucursalId, lineas: [{ productoId, cantidad, costoUnitario: 1000 }] });
    expect((await ok('POST', '/ordenes-compra', lineas(1))).estado).toBe('aprobada');
    const o = await ok('POST', '/ordenes-compra', lineas(10), encargado);
    expect(o.estado).toBe('por_aprobar');
    expect(o.aprobacion.estado).toBe('pendiente');
    expect((await pedir('POST', `/ordenes-compra/${o.id}/aprobar`, {})).estado).toBe(409);
    expect((await pedir('POST', `/aprobaciones/${o.aprobacion.id}/aprobar`, {})).estado).toBe(403);
    expect((await ok('POST', `/aprobaciones/${o.aprobacion.id}/aprobar`, {}, admin)).etapaActual).toBe(2);
    expect((await ok('POST', `/aprobaciones/${o.aprobacion.id}/aprobar`, {})).estado).toBe('aprobada');
    expect((await ok('GET', `/ordenes-compra/${o.id}`)).estado).toBe('aprobada');
  });

  it('la orden aprobada por sus etapas queda aprobada, y la rechazada o anulada no', async () => {
    await sinFlujos();
    await flujo('orden_compra', [etapa([roles.Administrador])]);
    const cuerpo = { proveedorId, sucursalId, lineas: [{ productoId, cantidad: 2, costoUnitario: 1000 }] };
    const o = await ok('POST', '/ordenes-compra', cuerpo, encargado);
    expect((await ok('POST', `/aprobaciones/${o.aprobacion.id}/aprobar`, {}, admin)).estado).toBe('aprobada');
    expect((await ok('GET', `/ordenes-compra/${o.id}`)).estado).toBe('aprobada');
    const r = await ok('POST', '/ordenes-compra', cuerpo, encargado);
    expect((await pedir('POST', `/aprobaciones/${r.aprobacion.id}/rechazar`, {}, admin)).estado).toBe(400);
    expect((await ok('POST', `/aprobaciones/${r.aprobacion.id}/rechazar`, { motivo: 'Muy caro' }, admin)).estado).toBe('rechazada');
    const a = await ok('POST', '/ordenes-compra', cuerpo, encargado);
    expect((await ok('POST', `/ordenes-compra/${a.id}/anular`)).aprobacion.estado).toBe('cancelada');
  });

  it('el pedido queda en borrador sin poder editarse hasta que se aprueba', async () => {
    await sinFlujos();
    await flujo('pedido', [etapa([roles.Administrador])], { descuentoDesde: 10 });
    const nuevo = async (descuentoPorcentaje: number) => {
      const datos = { sucursalId, clienteId, condicion: 'contado', lineas: [{ productoId, cantidad: 1, descuentoPorcentaje }] };
      const p = await ok('POST', '/pedidos', { id: crypto.randomUUID(), ...datos });
      return { p, datos };
    };
    expect((await ok('POST', `/pedidos/${(await nuevo(0)).p.id}/confirmar`, {})).estado).toBe('confirmado');
    const { p, datos } = await nuevo(15);
    const r = await ok('POST', `/pedidos/${p.id}/confirmar`, {});
    expect(r.estado).toBe('borrador');
    expect(r.aprobacion.estado).toBe('pendiente');
    expect((await ok('POST', `/pedidos/${p.id}/confirmar`, {})).aprobacion.id).toBe(r.aprobacion.id);
    expect((await pedir('PUT', `/pedidos/${p.id}`, datos)).estado).toBe(409);
    expect((await ok('POST', `/aprobaciones/${r.aprobacion.id}/aprobar`, {}, admin)).estado).toBe('aprobada');
    expect((await ok('GET', `/pedidos/${p.id}`)).estado).toBe('confirmado');
  });

  it('el pago no existe mientras espera, y la nómina no se salta la regla de pagos', async () => {
    await sinFlujos();
    await flujo('pago_proveedor', [etapa([roles.Administrador])], { montoDesde: 5000 });
    const c = await compra(901);
    const pago = { proveedorId, fecha: hoy, medio: 'transferencia', aplicaciones: [{ compraId: c.id, monto: c.total }] };
    const contar = async () => (await ctx.db.pg.query<any>(`SELECT count(*)::int AS n FROM pagos_proveedores`)).rows[0].n;
    const antes = await contar();
    const r = await pedir('POST', '/pagos-proveedores', pago);
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(202);
    expect(await contar()).toBe(antes);
    expect((await ok('POST', `/aprobaciones/${r.cuerpo.porAprobar.id}/aprobar`, {}, admin)).estado).toBe('aprobada');
    expect(await contar()).toBe(antes + 1);

    const c2 = await compra(902);
    const cuenta = (await ok('GET', '/tesoreria/cuentas')).datos.find((x: any) => x.tipo === 'banco');
    const nomina = await ok('POST', '/nominas', { cuentaTesoreriaId: cuenta.id, compraIds: [c2.id] });
    const n = await pedir('POST', `/nominas/${nomina.id}/aprobar`);
    expect(n.estado).toBe(202);
    expect(n.cuerpo.porAprobar.tipo).toBe('nomina_pago');
    expect(await contar()).toBe(antes + 1);
    await ok('POST', `/aprobaciones/${n.cuerpo.porAprobar.id}/aprobar`, {}, admin);
    expect((await ok('GET', `/nominas/${nomina.id}`)).estado).toBe('aprobada');
    expect(await contar()).toBe(antes + 2);
  });

  it('recuerda a quienes faltan y otra empresa no ve nada', async () => {
    await sinFlujos();
    await flujo('movimiento_stock', [etapa([roles.Administrador])]);
    const s = (await merma(1, encargado, 'recordar')).cuerpo.porAprobar;
    const avisos = async () => (await ctx.db.pg.query<any>(`SELECT count(*)::int AS n FROM notificaciones WHERE origen_id = $1`, [s.id])).rows[0].n;
    expect(await avisos()).toBe(1);
    await ctx.db.pg.query(`UPDATE aprobaciones SET avisada_en = now() - interval '25 hours' WHERE id = $1`, [s.id]);
    await ctx.db.pg.query(`UPDATE jobs SET ejecutar_en = now() WHERE clave_unica = $1`, [`aprobacion:${s.id}`]);
    await ctx.worker.procesarPendientes(50);
    expect(await avisos()).toBe(2);

    const ajena = (await registrarEmpresa(ctx)).tokens.accessToken;
    expect((await pedir('GET', `/aprobaciones/${s.id}`, undefined, ajena)).estado).toBe(404);
    expect((await pedir('POST', `/aprobaciones/${s.id}/aprobar`, {}, ajena)).estado).toBe(404);
    expect((await ok('GET', '/aprobaciones?vista=todas', undefined, ajena)).total).toBe(0);
  });
});
