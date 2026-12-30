import { fechaRecurrente, fechasRecurrentes } from '@erpia/dominio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile, sumarDias } from '../src/comun/fechas';
import { RecurrentesService } from '../src/recurrentes/recurrentes.service';
import { Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';

describe('calendario de recurrencias', () => {
  it('el día 31 no se pierde en los meses cortos', () => {
    expect(fechasRecurrentes({ frecuencia: 'mensual', cada: 1, dia: 31, desde: '2027-01-01' }, 4)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
    expect(fechaRecurrente({ frecuencia: 'mensual', cada: 1, dia: 29, desde: '2028-02-01' }, 0)).toBe('2028-02-29');
    // Si el día del mes del inicio ya pasó, parte el período siguiente. El viernes es el 5.
    expect(fechaRecurrente({ frecuencia: 'trimestral', cada: 1, dia: 5, desde: '2027-01-10' }, 0)).toBe('2027-04-05');
    expect(fechasRecurrentes({ frecuencia: 'semanal', cada: 2, dia: 5, desde: '2027-01-04' }, 2)).toEqual(['2027-01-08', '2027-01-22']);
  });
});

describe('ventas y compras recurrentes', () => {
  let ctx: Contexto;
  let dueno: string;
  let encargado: string;
  let encargadoId: string;
  let tenantId: string;
  let sucursalId: string;
  let clienteId: string;
  let proveedorId: string;
  let productoId: string;
  const hoy = hoyEnChile();
  const diaSemana = (f: string) => new Date(`${f}T00:00:00Z`).getUTCDay() || 7;
  const pedir = (metodo: string, ruta: string, cuerpo?: unknown, t = dueno) => ctx.http(metodo as 'POST', ruta, { token: t, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown, t = dueno): Promise<any> => {
    const r = await pedir(metodo, ruta, cuerpo, t);
    expect(r.estado, `${metodo} ${ruta}: ${JSON.stringify(r.cuerpo)}`).toBeLessThan(300);
    return r.cuerpo;
  };
  const sql = async (texto: string, p: unknown[] = []) => (await ctx.db.pg.query<any>(texto, p)).rows;
  const procesar = () => ctx.app.get(RecurrentesService).procesar(tenantId);
  const nueva = (extra: Record<string, unknown> = {}, t = dueno) =>
    ok('POST', '/recurrentes', {
      nombre: 'Arriendo mensual', genera: 'pedido', clienteId, sucursalId, frecuencia: 'semanal', dia: diaSemana(hoy), desde: hoy,
      lineas: [{ productoId, cantidad: 2 }], ...extra,
    }, t);
  /** Como si la app hubiera estado apagada: la serie partió hace `dias` días. */
  const atrasar = (id: string, dias: number) =>
    sql(`UPDATE recurrentes SET desde = $2, indice = 0, proxima = $2, generadas = 0, dia = $3 WHERE id = $1`, [id, sumarDias(hoy, -dias), diaSemana(sumarDias(hoy, -dias))]);
  const pedidos = async () => Number((await sql(`SELECT count(*) AS n FROM pedidos WHERE tenant_id = $1`, [tenantId]))[0].n);

  beforeAll(async () => {
    ctx = await crearContexto();
    const e = await registrarEmpresa(ctx);
    dueno = e.tokens.accessToken;
    tenantId = e.tenantId;
    const persona = await invitar(ctx, dueno, { rol: 'Encargado' });
    encargado = persona.tokens.accessToken;
    encargadoId = persona.usuarioId;
    sucursalId = (await ok('GET', '/sucursales'))[0].id;
    proveedorId = (await ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial: 'Proveedor' })).id;
    productoId = (await ok('POST', '/productos', { nombre: 'Saco de cemento', precio: 5000 })).id;
    clienteId = (await ok('POST', '/clientes', { rut: rutDePrueba(), razonSocial: 'Constructora', giro: 'Obras', direccion: 'Uno 1', comuna: 'Maipú' })).id;
    await ok('POST', '/stock/movimientos', { productoId, sucursalId, tipo: 'ingreso', cantidad: 500, costoUnitario: 3000 });
  }, 180_000);
  afterAll(() => ctx?.cerrar());

  it('genera una vez por fecha, aunque el trabajo se repita o se pida a la vez', async () => {
    const r = await nueva();
    expect(r.proxima).toBe(hoy);
    const antes = await pedidos();
    const [, , ahora] = await Promise.all([procesar(), procesar(), pedir('POST', `/recurrentes/${r.id}/generar-ahora`)]);
    await procesar();
    expect(await pedidos()).toBe(antes + 1);
    expect([200, 409]).toContain(ahora.estado);
    const ficha = await ok('GET', `/recurrentes/${r.id}`);
    expect(ficha.historial).toHaveLength(1);
    expect(ficha.historial[0].documento.tipo).toBe('pedido');
    expect(ficha.proxima).toBe(sumarDias(hoy, 7));
    expect((await pedir('POST', `/recurrentes/${r.id}/generar-ahora`)).estado).toBe(409);
    const rel = await ok('GET', `/relacionados/${r.id}?tipo=recurrente`);
    expect(rel.documentos.map((d: any) => d.tipo).sort()).toEqual(['pedido', 'recurrente']);
    await ok('POST', `/recurrentes/${r.id}/terminar`);
  });

  it('dos personas que editan a la vez: la segunda recibe 409', async () => {
    const r = await nueva();
    const cuerpo = { nombre: 'Cambiada', genera: 'pedido', clienteId, sucursalId, frecuencia: 'semanal', dia: diaSemana(hoy), desde: hoy, lineas: [{ productoId, cantidad: 2 }] };
    const guardar = () => ctx.http('PUT', `/recurrentes/${r.id}`, { token: dueno, cuerpo, cabeceras: { 'if-match': `"${r.version}"` } });
    expect((await guardar()).estado).toBe(200);
    const tarde = await guardar();
    expect(tarde.estado).toBe(409);
    expect(tarde.cuerpo.codigo).toBe('editado_por_otro');
    await ok('POST', `/recurrentes/${r.id}/terminar`);
  });

  it('al volver genera hasta 3 atrasadas y la de hoy, y avisa del resto', async () => {
    const r = await nueva();
    await atrasar(r.id, 35);
    const antes = await pedidos();
    await procesar();
    expect(await pedidos()).toBe(antes + 4);
    const ficha = await ok('GET', `/recurrentes/${r.id}`);
    expect(ficha.historial).toHaveLength(6);
    expect(ficha.historial.filter((h: any) => !h.documento)).toHaveLength(2);
    expect(ficha.proxima).toBe(sumarDias(hoy, 7));
    const avisos = await sql(`SELECT cuerpo FROM notificaciones WHERE origen_id = $1`, [r.id]);
    expect(avisos[0].cuerpo).toContain('2 fechas atrasadas');
    await ok('POST', `/recurrentes/${r.id}/terminar`);
  });

  it('respeta las veces, la pausa y los permisos para activarla', async () => {
    const r = await nueva({ veces: 1 });
    await procesar();
    expect((await ok('GET', `/recurrentes/${r.id}`)).estado).toBe('terminada');
    const p = await nueva();
    await ok('POST', `/recurrentes/${p.id}/pausar`);
    const antes = await pedidos();
    await atrasar(p.id, 14);
    await procesar();
    expect(await pedidos()).toBe(antes);
    expect((await ok('POST', `/recurrentes/${p.id}/reanudar`)).proxima).toBe(hoy);
    await ok('POST', `/recurrentes/${p.id}/terminar`);
    const cajero = (await invitar(ctx, dueno, { rol: 'Cajero' })).tokens.accessToken;
    expect((await pedir('GET', '/recurrentes', undefined, cajero)).estado).toBe(403);
    const otra = (await registrarEmpresa(ctx)).tokens.accessToken;
    expect((await pedir('GET', `/recurrentes/${p.id}`, undefined, otra)).estado).toBe(404);
  });

  it('la factura automática se emite con las reglas de crédito; si no se puede, queda el borrador con su motivo', async () => {
    const r = await nueva({ genera: 'factura', modo: 'automatico', lineas: [{ productoId, cantidad: 1, precio: 4500 }] }, encargado);
    await procesar();
    let ficha = await ok('GET', `/recurrentes/${r.id}`);
    expect(ficha.historial[0].motivo).toContain('borrador');
    expect((await ok('GET', `/pedidos/${ficha.historial[0].documento.id}`)).estado).toBe('borrador');
    await ok('POST', `/recurrentes/${r.id}/terminar`);

    await ok('PUT', `/cobranza/clientes/${clienteId}/credito`, { creditoHabilitado: true, limiteCredito: 1_000_000, diasCredito: 30, bloqueado: false });
    const buena = await nueva({ genera: 'factura', modo: 'automatico', lineas: [{ productoId, cantidad: 1, precio: 4500 }] }, encargado);
    await procesar();
    ficha = await ok('GET', `/recurrentes/${buena.id}`);
    expect(ficha.historial[0].motivo).toBeNull();
    const [venta] = await sql(`SELECT total, vendedor_id FROM ventas WHERE pedido_id = $1`, [ficha.historial[0].documento.id]);
    expect(Math.abs(Number(venta.total) - 4500)).toBeLessThanOrEqual(1);
    expect(venta.vendedor_id).toBe(encargadoId);
    await ok('POST', `/recurrentes/${buena.id}/terminar`);
  });

  it('si quien la activó perdió el permiso, queda un borrador y se le avisa', async () => {
    const r = await nueva({ genera: 'factura', modo: 'automatico' }, encargado);
    const roles = await ok('GET', '/roles');
    await ok('PATCH', `/usuarios/${encargadoId}`, { rolId: roles.find((x: any) => x.nombre === 'Cajero').id });
    await procesar();
    const ficha = await ok('GET', `/recurrentes/${r.id}`);
    expect(ficha.historial[0].motivo).toContain('ya no tiene el permiso');
    expect((await ok('GET', `/pedidos/${ficha.historial[0].documento.id}`)).estado).toBe('borrador');
    expect(await sql(`SELECT 1 FROM notificaciones WHERE origen_id = $1 AND usuario_id = $2`, [r.id, encargadoId])).toHaveLength(1);
    await ok('PATCH', `/usuarios/${encargadoId}`, { rolId: roles.find((x: any) => x.nombre === 'Encargado').id });
    await ok('POST', `/recurrentes/${r.id}/terminar`);
  });

  it('las órdenes de compra en borrador quedan por aprobar, y el flujo de caja estima las automáticas', async () => {
    const base = { genera: 'orden_compra', clienteId: null, proveedorId, lineas: [{ productoId, cantidad: 10, precio: 1000 }] };
    const borrador = await nueva(base);
    await procesar();
    const h = (await ok('GET', `/recurrentes/${borrador.id}`)).historial[0];
    expect((await ok('GET', `/ordenes-compra/${h.documento.id}`)).estado).toBe('por_aprobar');
    await ok('POST', `/recurrentes/${borrador.id}/terminar`);
    const auto = await nueva({ ...base, modo: 'automatico' });
    const flujo = await ok('GET', '/tesoreria/flujo?dias=90');
    expect(flujo.semanas.reduce((t: number, s: any) => t + s.estimadoPagos, 0)).toBeGreaterThan(0);
    expect((await ok('GET', '/recurrentes/proximas?dias=14')).length).toBeGreaterThanOrEqual(2);
    await ok('POST', `/recurrentes/${auto.id}/terminar`);
  });

  it('al precio que rija ese día, la orden usa el del contrato de compra vigente', async () => {
    const producto = (await ok('POST', '/productos', { nombre: 'Fierro', precio: 9000 })).id;
    const k = await ok('POST', '/contratos', { tipo: 'compra', proveedorId, nombre: 'Marco', desde: hoy, hasta: sumarDias(hoy, 30), lineas: [{ productoId: producto, precio: 4200 }] });
    await ok('POST', `/contratos/${k.id}/activar`);
    const r = await nueva({ genera: 'orden_compra', clienteId: null, proveedorId, lineas: [{ productoId: producto, cantidad: 3 }] });
    await procesar();
    const [l] = await sql(
      `SELECT l.costo_unitario, l.contrato_linea_id FROM orden_compra_lineas l JOIN ordenes_compra o ON o.id = l.orden_compra_id WHERE l.producto_id = $1`, [producto],
    );
    expect(Number(l.costo_unitario)).toBe(4200);
    expect(l.contrato_linea_id).toBe(k.lineas[0].id);
    await ok('POST', `/recurrentes/${r.id}/terminar`);
  });
});
