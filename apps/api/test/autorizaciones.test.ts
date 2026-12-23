import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLAVE, Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

const PIN = '4826';

describe('PIN del encargado y autorizaciones', () => {
  let ctx: Contexto;
  let dueno: string;
  let tenantId: string;
  let cajero: string;
  let encargado: string;
  let encargadoId: string;
  let cajaId: string;
  let turnoId: string;
  let producto: string;

  const llamar = (metodo: string, ruta: string, token: string, cuerpo?: unknown, autorizacion?: string) =>
    ctx.http(metodo as 'POST', ruta, { token, cuerpo, ...(autorizacion ? { cabeceras: { 'x-autorizacion': autorizacion } } : {}) });
  const venta = (descuentoPorcentaje: number, id = randomUUID(), cantidad = 1) => {
    const total = Math.round(1000 * cantidad * (1 - descuentoPorcentaje / 100));
    return { id, cajaId, tipoDocumento: 'boleta', lineas: [{ productoId: producto, cantidad, descuentoPorcentaje }], pagos: [{ medio: 'debito', monto: total }] };
  };
  const conPin = (permiso: string, valor: number, referencia: string | null, pin = PIN, token = cajero) =>
    llamar('POST', '/autorizaciones', token, { permiso, valor, referencia, encargadoId, pin });

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Minimarket del PIN SpA', rubro: 'minimarket' });
    dueno = d.tokens.accessToken;
    tenantId = d.tenantId;
    cajero = (await invitar(ctx, dueno, { rol: 'Cajero' })).tokens.accessToken;
    encargado = (await invitar(ctx, dueno, { rol: 'Encargado' })).tokens.accessToken;
    encargadoId = (await llamar('GET', '/auth/yo', encargado)).cuerpo.usuario.id;
    cajaId = (await llamar('GET', '/sucursales', dueno)).cuerpo[0].cajas[0].id;
    producto = (await llamar('POST', '/productos', dueno, { nombre: 'Arroz', precio: 1000 })).cuerpo.id;
    await llamar('PATCH', '/empresa', dueno, { topeDescuento: 10 });
    await llamar('POST', `/cajas/${cajaId}/turnos`, cajero, { fondoInicial: 50_000 });
    turnoId = (await llamar('GET', `/cajas/${cajaId}/turno`, cajero)).cuerpo.turno.id;
  });
  afterAll(() => ctx.cerrar());

  it('el PIN: lo fija quien puede autorizar, con su contraseña, y nunca se devuelve ni se guarda en claro', async () => {
    expect((await llamar('GET', '/autorizaciones/pin', cajero)).cuerpo).toEqual({ tiene: false, puedeAutorizar: false });
    expect((await llamar('PUT', '/autorizaciones/pin', cajero, { clave: CLAVE, pin: PIN })).estado).toBe(403);
    expect((await llamar('PUT', '/autorizaciones/pin', encargado, { clave: 'otra-clave-cualquiera', pin: PIN })).estado).toBe(400);
    for (const facil of ['1111', '1234', '9876', '123', 'abcd']) expect((await llamar('PUT', '/autorizaciones/pin', encargado, { clave: CLAVE, pin: facil })).estado).toBe(400);
    const r = await llamar('PUT', '/autorizaciones/pin', encargado, { clave: CLAVE, pin: PIN });
    expect(r).toMatchObject({ estado: 200, cuerpo: { tiene: true, puedeAutorizar: true } });
    const { rows } = await ctx.db.pg.query<{ hash: string }>('SELECT hash FROM autorizacion_pines WHERE usuario_id = $1', [encargadoId]);
    expect(rows[0].hash).toMatch(/^\$2/);
    const { rows: registro } = await ctx.db.pg.query('SELECT * FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    expect(JSON.stringify(registro)).not.toContain(PIN);
    expect((await llamar('GET', '/autorizaciones/encargados?permiso=caja.retirar', cajero)).cuerpo.map((x: any) => x.id)).toEqual([encargadoId]);
  });

  it('descuento sobre el tope: la venta pide autorización, pasa con ella una sola vez, y solo esa venta', async () => {
    const v = venta(30);
    const sin = await llamar('POST', '/ventas', cajero, v);
    expect(sin).toMatchObject({ estado: 403, cuerpo: { codigo: 'requiere_autorizacion', permiso: 'descuentos.sobre_tope', valor: 30, referencia: v.id, detalle: 'Descuento de 30 %' } });
    const a = await conPin('descuentos.sobre_tope', 30, v.id);
    expect(a).toMatchObject({ estado: 201, cuerpo: { estado: 'aprobada' } });

    // Ni para otra venta, ni por más descuento, ni para otra persona.
    expect((await llamar('POST', '/ventas', cajero, venta(30), a.cuerpo.id)).estado).toBe(403);
    expect((await llamar('POST', '/ventas', cajero, venta(31, v.id), a.cuerpo.id)).estado).toBe(403);
    const otro = (await invitar(ctx, dueno, { rol: 'Cajero' })).tokens.accessToken;
    expect((await llamar('POST', '/ventas', otro, v, a.cuerpo.id)).estado).toBe(403);
    // Una venta que falla por otra causa no la gasta.
    expect((await llamar('POST', '/ventas', cajero, { ...v, pagos: [{ medio: 'debito', monto: 1 }] }, a.cuerpo.id)).estado).toBe(400);

    expect((await llamar('POST', '/ventas', cajero, v, a.cuerpo.id)).estado).toBe(201);
    const { rows } = await ctx.db.pg.query<any>('SELECT usada_en, decidida_por, con_pin FROM autorizaciones WHERE id = $1', [a.cuerpo.id]);
    expect(rows[0]).toMatchObject({ decidida_por: encargadoId, con_pin: true });
    expect(rows[0].usada_en).not.toBeNull();
  });

  it('retiro: por hasta el monto autorizado, una vez, y queda quién lo autorizó', async () => {
    const retirar = (monto: number, a?: string) => llamar('POST', `/turnos/${turnoId}/movimientos`, cajero, { tipo: 'retiro', monto, motivo: 'Depósito al banco' }, a);
    expect((await retirar(5000)).cuerpo).toMatchObject({ codigo: 'requiere_autorizacion', permiso: 'caja.retirar', valor: 5000, referencia: turnoId });
    const a = (await conPin('caja.retirar', 5000, turnoId)).cuerpo.id;
    expect((await retirar(5001, a)).estado).toBe(403);
    // Dos a la vez: solo uno la usa.
    const dos = await Promise.all([retirar(5000, a), retirar(5000, a)]);
    expect(dos.map((r) => r.estado).sort()).toEqual([201, 403]);
    const { rows } = await ctx.db.pg.query<any>(`SELECT cambios FROM audit_logs WHERE entidad_id = $1 AND accion = 'retiro'`, [turnoId]);
    expect(rows.map((x) => x.cambios.autorizadoPor)).toEqual([encargadoId]);
    // Vencida no sirve.
    const b = (await conPin('caja.retirar', 5000, turnoId)).cuerpo.id;
    await ctx.db.pg.query(`UPDATE autorizaciones SET vence_en = now() - interval '1 second' WHERE id = $1`, [b]);
    expect((await retirar(5000, b)).estado).toBe(403);
  });

  it('devolución: el cajero busca la venta y la arma; registrarla necesita autorización', async () => {
    const v = await llamar('POST', '/ventas', cajero, venta(0, randomUUID(), 2));
    const buscada = await llamar('GET', `/ventas?numero=${v.cuerpo.numero}`, cajero);
    expect(buscada.estado).toBe(200);
    const d = { id: randomUUID(), lineas: [{ linea: 1, cantidad: 1 }], motivo: 'Producto dañado', medio: 'debito', reingresaStock: false };
    const sin = await llamar('POST', `/ventas/${v.cuerpo.id}/devoluciones`, cajero, d);
    expect(sin).toMatchObject({ estado: 403, cuerpo: { permiso: 'devoluciones.crear', valor: 1000, referencia: d.id } });
    const a = (await conPin('devoluciones.crear', 1000, d.id)).cuerpo.id;
    expect((await llamar('POST', `/ventas/${v.cuerpo.id}/devoluciones`, cajero, d, a)).estado).toBe(201);
    // Con el permiso propio no se pide nada.
    expect((await llamar('POST', `/ventas/${v.cuerpo.id}/devoluciones`, encargado, { ...d, id: randomUUID() })).estado).toBe(201);
  });

  it('sin PIN: avisa a los encargados, que aprueban o rechazan desde su sesión; nadie se autoriza a sí mismo', async () => {
    const pedir = async () => (await llamar('POST', '/autorizaciones', cajero, { permiso: 'caja.retirar', valor: 2000, referencia: turnoId })).cuerpo.id as string;
    const id = await pedir();
    const avisos = (await llamar('GET', '/notificaciones', encargado)).cuerpo.datos;
    expect(avisos[0]).toMatchObject({ enlace: '/autorizaciones' });
    expect((await llamar('GET', '/autorizaciones', dueno)).cuerpo.pendientes.map((x: any) => x.id)).toEqual([id]);
    expect((await llamar('GET', '/autorizaciones', cajero)).cuerpo).toEqual({ puedeAutorizar: false, pendientes: [], recientes: [] });
    // Pendiente no sirve, y el propio cajero no puede aprobarla.
    const retirar = (a: string) => llamar('POST', `/turnos/${turnoId}/movimientos`, cajero, { tipo: 'retiro', monto: 2000, motivo: 'Sencillo' }, a);
    expect((await retirar(id)).estado).toBe(403);
    expect((await llamar('POST', `/autorizaciones/${id}/responder`, cajero, { aprobar: true })).estado).toBe(404);
    expect((await llamar('POST', `/autorizaciones/${id}/responder`, dueno, { aprobar: true })).cuerpo).toMatchObject({ estado: 'aprobada', conPin: false });
    expect((await llamar('POST', `/autorizaciones/${id}/responder`, encargado, { aprobar: false })).estado).toBe(409);
    expect((await llamar('GET', `/autorizaciones/${id}`, cajero)).cuerpo.estado).toBe('aprobada');
    expect((await retirar(id)).estado).toBe(201);

    const no = await pedir();
    await llamar('POST', `/autorizaciones/${no}/responder`, encargado, { aprobar: false });
    expect((await retirar(no)).estado).toBe(403);
    const cancelada = await pedir();
    expect((await llamar('POST', `/autorizaciones/${cancelada}/cancelar`, cajero)).cuerpo.estado).toBe('cancelada');
    expect((await llamar('POST', `/autorizaciones/${cancelada}/responder`, encargado, { aprobar: true })).estado).toBe(409);
    // Quien ya tiene el permiso no pide.
    expect((await llamar('POST', '/autorizaciones', encargado, { permiso: 'caja.retirar', valor: 1 })).estado).toBe(400);
  });

  it('si quien autorizó pierde el permiso o el acceso, su autorización deja de servir', async () => {
    const a = (await conPin('caja.retirar', 1000, turnoId)).cuerpo.id;
    await ctx.db.pg.query('UPDATE membresias SET activa = false WHERE tenant_id = $1 AND usuario_id = $2', [tenantId, encargadoId]);
    expect((await llamar('POST', `/turnos/${turnoId}/movimientos`, cajero, { tipo: 'retiro', monto: 1000, motivo: 'Sencillo' }, a)).estado).toBe(403);
    expect((await llamar('GET', '/autorizaciones/encargados?permiso=caja.retirar', cajero)).cuerpo).toEqual([]);
    expect((await conPin('caja.retirar', 1000, turnoId)).estado).toBe(400);
    await ctx.db.pg.query('UPDATE membresias SET activa = true WHERE tenant_id = $1 AND usuario_id = $2', [tenantId, encargadoId]);
  });

  it('cinco PIN equivocados lo bloquean, aunque después venga el correcto, y se avisa a su dueño', async () => {
    const intentos = await Promise.all(Array.from({ length: 5 }, () => conPin('caja.retirar', 1000, turnoId, '0000')));
    expect(intentos.map((r) => r.estado).sort()).toEqual([400, 400, 400, 400, 429]);
    expect((await conPin('caja.retirar', 1000, turnoId)).estado).toBe(429);
    expect((await llamar('GET', '/notificaciones', encargado)).cuerpo.datos[0].titulo).toBe('Tu PIN se bloqueó');
    // Cambiarlo lo desbloquea.
    await llamar('PUT', '/autorizaciones/pin', encargado, { clave: CLAVE, pin: '7391' });
    expect((await conPin('caja.retirar', 1000, turnoId, '7391')).estado).toBe(201);
    expect((await llamar('DELETE', '/autorizaciones/pin', encargado)).cuerpo.tiene).toBe(false);
    expect((await conPin('caja.retirar', 1000, turnoId, '7391')).estado).toBe(400);
  });

  it('reglas por monto: bajo el límite no se pide; la suma cuenta, lo autorizado no, y en cero siempre se pide', async () => {
    expect((await llamar('PATCH', '/empresa', cajero, { retiroSinAutorizacion: 999 })).estado).toBe(403);
    const r = await llamar('PATCH', '/empresa', dueno, { retiroSinAutorizacion: 10_000, devolucionSinAutorizacion: 1500 });
    expect(r.cuerpo).toMatchObject({ retiroSinAutorizacion: 10_000, devolucionSinAutorizacion: 1500, topeDescuento: 10 });
    await llamar('PUT', '/autorizaciones/pin', encargado, { clave: CLAVE, pin: PIN });

    // Los retiros de las pruebas anteriores fueron autorizados: no descuentan.
    const retirar = (monto: number, a?: string) => llamar('POST', `/turnos/${turnoId}/movimientos`, cajero, { tipo: 'retiro', monto, motivo: 'Sencillo' }, a);
    expect((await retirar(4000)).estado).toBe(201);
    const pasa = await retirar(6001);
    expect(pasa).toMatchObject({ estado: 403, cuerpo: { codigo: 'requiere_autorizacion', valor: 6001 } });
    expect(pasa.cuerpo.mensaje).toContain('$10.000 en el turno');
    expect((await retirar(6001, (await conPin('caja.retirar', 6001, turnoId)).cuerpo.id)).estado).toBe(201);
    // Dos a la vez por lo que queda: solo entra uno.
    expect((await Promise.all([retirar(6000), retirar(6000)])).map((x) => x.estado).sort()).toEqual([201, 403]);

    const v = await llamar('POST', '/ventas', cajero, venta(0, randomUUID(), 1));
    const w = await llamar('POST', '/ventas', cajero, venta(0, randomUUID(), 1));
    const devolver = (id: string) =>
      llamar('POST', `/ventas/${id}/devoluciones`, cajero, { id: randomUUID(), lineas: [{ linea: 1, cantidad: 1 }], motivo: 'Producto dañado', medio: 'debito', reingresaStock: false });
    // Cada una cabe, las dos no: ni partiéndolas en ventas distintas ni a la vez.
    expect((await Promise.all([devolver(v.cuerpo.id), devolver(w.cuerpo.id)])).map((x) => x.estado).sort()).toEqual([201, 403]);

    await llamar('PATCH', '/empresa', dueno, { retiroSinAutorizacion: 0 });
    expect((await retirar(1)).estado).toBe(403);
    expect((await llamar('PATCH', '/empresa', dueno, { retiroSinAutorizacion: -1 })).estado).toBe(400);
  });

  it('aislamiento: otra empresa no ve ni usa las solicitudes', async () => {
    const id = (await llamar('POST', '/autorizaciones', cajero, { permiso: 'caja.retirar', valor: 10, referencia: turnoId })).cuerpo.id;
    const otra = (await registrarEmpresa(ctx, { razonSocial: 'Vecina SpA', rubro: 'minimarket' })).tokens.accessToken;
    expect((await llamar('GET', '/autorizaciones', otra)).cuerpo.pendientes).toEqual([]);
    expect((await llamar('POST', `/autorizaciones/${id}/responder`, otra, { aprobar: true })).estado).toBe(404);
  });
});
