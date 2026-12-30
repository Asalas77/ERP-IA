import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { contextoDe } from '../src/comun/contexto-tx';
import { hoyEnChile } from '../src/comun/fechas';
import { fetchSeguro } from '../src/integracion/destino-seguro';
import { NOMBRES_EVENTOS } from '../src/integracion/eventos';
import { EntregasService } from '../src/integracion/outbox.service';
import { urlDeWebhook } from '../src/integracion/suscripciones.service';
import { TrabajosService } from '../src/trabajos/trabajos.service';
import { Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';

type Empresa = Awaited<ReturnType<typeof registrarEmpresa>>;
interface Llamada {
  url: string;
  encabezados: Record<string, string>;
  cuerpo: any;
  crudo: string;
}

describe('webhooks a cualquier dirección', () => {
  let ctx: Contexto;
  let e: Empresa;
  let t: string;
  let sucursalId: string;
  let entregas: EntregasService;
  let llamadas: Llamada[];
  let responder: (url: string) => Response | Promise<Response>;
  const hoy = hoyEnChile();

  const pedir = (metodo: string, ruta: string, cuerpo?: unknown, token = t) => ctx.http(metodo as 'POST', ruta, { token, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown, token = t): Promise<any> => {
    const r = await pedir(metodo, ruta, cuerpo, token);
    expect(r.estado, `${metodo} ${ruta}: ${JSON.stringify(r.cuerpo)}`).toBeLessThan(300);
    return r.cuerpo;
  };
  const suscribir = (eventos: string[], o: Record<string, unknown> = {}) =>
    ok('POST', '/integraciones/suscripciones', { nombre: `Aviso ${randomUUID().slice(0, 8)}`, url: 'https://tienda.prueba.test/avisos?clave=abc', eventos, ...o });
  /** Los avisos escritos para una suscripción, del primero al último. */
  const avisos = (id: string, tenantId = e.tenantId) =>
    ctx.db.tx(tenantId, (q) => q<Record<string, any>>(`SELECT * FROM outbox_eventos WHERE suscripcion_id = $1 ORDER BY secuencia`, [id]));
  const quitarTodas = async () => {
    for (const s of await ok('GET', '/integraciones/suscripciones')) await ok('DELETE', `/integraciones/suscripciones/${s.id}`);
  };
  const producto = async (o: Record<string, unknown> = {}, stock = 0) => {
    const { id } = await ok('POST', '/productos', { nombre: `Producto ${randomUUID().slice(0, 8)}`, precio: 1190, ...o });
    if (stock) await ok('POST', '/stock/movimientos', { productoId: id, sucursalId, tipo: 'ingreso', cantidad: stock, costoUnitario: 500 });
    return id as string;
  };
  const cliente = async (o: Record<string, unknown> = {}) =>
    (await ok('POST', '/clientes', { rut: rutDePrueba(), razonSocial: 'Constructora Avisos Ltda', giro: 'Obras', direccion: 'Uno 1', comuna: 'Maipú', limiteCredito: 10_000_000, ...o })).id as string;

  beforeAll(async () => {
    ctx = await crearContexto();
    e = await registrarEmpresa(ctx);
    t = e.tokens.accessToken;
    sucursalId = (await ok('GET', '/sucursales'))[0].id;
    entregas = ctx.app.get(EntregasService);
    entregas.http = async (url, init) => {
      const crudo = String(init.body);
      llamadas.push({ url, encabezados: init.headers as Record<string, string>, cuerpo: JSON.parse(crudo), crudo });
      return responder(url);
    };
  });
  beforeEach(async () => {
    llamadas = [];
    responder = () => new Response(null, { status: 204 });
    await quitarTodas();
  });
  afterAll(() => ctx.cerrar());

  describe('administración', () => {
    it('el catálogo sale de una sola lista, con los filtros que admite cada evento', async () => {
      const catalogo = await ok('GET', '/integraciones/eventos');
      expect(catalogo.map((x: any) => x.evento)).toEqual(NOMBRES_EVENTOS);
      expect(catalogo.every((x: any) => x.grupo && x.descripcion)).toBe(true);
      const filtros = (evento: string) => catalogo.find((x: any) => x.evento === evento).filtros;
      expect([filtros('cliente.guardado'), filtros('stock.cambiado'), filtros('venta.registrada'), filtros('cobro.registrado')]).toEqual([[], ['sucursal'], ['sucursal', 'monto'], ['monto']]);
    });

    it('se crea mostrando el secreto una vez, se edita, se pausa, se reactiva y se elimina, y todo queda en la auditoría sin la clave de la dirección', async () => {
      const s = await suscribir(['venta.registrada'], { nombre: 'Tienda', filtros: { sucursalIds: [sucursalId], montoMinimo: 1000 } });
      expect(s).toMatchObject({
        nombre: 'Tienda', url: 'https://tienda.prueba.test/avisos?clave=abc', eventos: ['venta.registrada'], filtros: { sucursalIds: [sucursalId], montoMinimo: 1000 }, activa: true, pausadaEn: null,
        motivoPausa: null, ultimaEntrega: null, pendientes: 0, fallidos: 0,
      });
      expect(s.secreto).toMatch(/^whsec_[0-9a-f]{64}$/);
      const [vista] = await ok('GET', '/integraciones/suscripciones');
      expect(vista.id).toBe(s.id);
      expect(JSON.stringify(vista)).not.toContain(s.secreto);

      expect(await ok('PATCH', `/integraciones/suscripciones/${s.id}`, { nombre: 'Tienda web', eventos: ['venta.registrada', 'stock.cambiado'] })).toMatchObject({ nombre: 'Tienda web', filtros: { montoMinimo: 1000 }, activa: true });
      expect(await ok('PATCH', `/integraciones/suscripciones/${s.id}`, { activa: false })).toMatchObject({ activa: false, motivoPausa: 'Se pausó a mano', pausadaEn: expect.any(String) });
      expect((await pedir('POST', `/integraciones/suscripciones/${s.id}/probar`)).estado).toBe(409);
      expect(await ok('PATCH', `/integraciones/suscripciones/${s.id}`, { activa: true })).toMatchObject({ activa: true, pausadaEn: null, motivoPausa: null });
      expect((await pedir('DELETE', `/integraciones/suscripciones/${s.id}`)).estado).toBe(204);
      expect((await pedir('PATCH', `/integraciones/suscripciones/${s.id}`, { nombre: 'x' })).estado).toBe(404);

      const { rows } = await ctx.db.pg.query<{ accion: string; cambios: string }>(`SELECT accion, cambios::text AS cambios FROM audit_logs WHERE entidad = 'suscripcion_webhook' AND entidad_id = $1 ORDER BY id`, [s.id]);
      expect(rows.map((r) => r.accion)).toEqual(['crear', 'editar', 'editar', 'editar', 'eliminar']);
      for (const r of rows) {
        expect(r.cambios).not.toContain('clave=abc');
        expect(r.cambios).not.toContain(s.secreto);
      }
    });

    it('la dirección debe ser https y pública', async () => {
      for (const url of ['http://tienda.prueba.test/x', 'https://10.0.0.5/x', 'https://169.254.169.254/latest', 'https://[::1]/x', 'https://usuario:clave@tienda.prueba.test/x', 'ftp://tienda.prueba.test', 'nada', 'https://3232235777/x']) {
        const r = await pedir('POST', '/integraciones/suscripciones', { nombre: 'Mala', url, eventos: ['venta.registrada'] });
        expect(r.estado, url).toBe(400);
        expect(r.cuerpo.errores.url, url).toBeDefined();
      }
      expect(urlDeWebhook('https://hooks.ejemplo.cl/a/b/?sig=1%2B2')).toBe('https://hooks.ejemplo.cl/a/b/?sig=1%2B2');
      const s = await suscribir(['venta.registrada']);
      expect((await pedir('PATCH', `/integraciones/suscripciones/${s.id}`, { url: 'https://192.168.1.10/x' })).estado).toBe(400);
    });

    it('valida eventos y filtros, y no pasa de 20', async () => {
      const mala = async (cuerpo: Record<string, unknown>) => (await pedir('POST', '/integraciones/suscripciones', { nombre: 'X', url: 'https://tienda.prueba.test/x', eventos: ['venta.registrada'], ...cuerpo })).estado;
      expect(await mala({ eventos: [] })).toBe(400);
      expect(await mala({ eventos: ['venta.inventada'] })).toBe(400);
      expect(await mala({ filtros: { sucursalIds: [randomUUID()] } })).toBe(400);
      expect(await mala({ eventos: ['cliente.guardado'], filtros: { montoMinimo: 10 } })).toBe(400);
      expect(await mala({ eventos: ['cobro.registrado'], filtros: { sucursalIds: [sucursalId] } })).toBe(400);
      for (let i = 0; i < 20; i++) await suscribir(['turno.cerrado']);
      const r = await pedir('POST', '/integraciones/suscripciones', { nombre: 'La 21', url: 'https://tienda.prueba.test/x', eventos: ['turno.cerrado'] });
      expect(r.estado).toBe(409);
      expect(r.cuerpo.mensaje).toContain('20');
    });

    it('solo la administra quien tiene el permiso, nunca otra empresa, y nadie envía afuera lo que no puede ver', async () => {
      const s = await suscribir(['venta.registrada']);
      const encargado = await invitar(ctx, t, { rol: 'Encargado' });
      expect((await pedir('GET', '/integraciones/suscripciones', undefined, encargado.tokens.accessToken)).estado).toBe(403);
      const otra = (await registrarEmpresa(ctx)).tokens.accessToken;
      expect(await ok('GET', '/integraciones/suscripciones', undefined, otra)).toEqual([]);
      for (const [metodo, ruta] of [['PATCH', ''], ['DELETE', ''], ['POST', '/probar'], ['POST', '/rotar-secreto'], ['GET', '/entregas'], ['POST', '/reenviar-pendientes']]) {
        expect((await pedir(metodo, `/integraciones/suscripciones/${s.id}${ruta}`, metodo === 'PATCH' ? { nombre: 'Robada' } : undefined, otra)).estado, `${metodo} ${ruta}`).toBe(404);
      }
      const rol = await ok('POST', '/roles', { nombre: 'Integrador', permisos: ['integraciones.gestionar', 'pedidos.ver'] });
      const integrador = await invitar(ctx, t, { rol: 'Integrador' });
      expect(rol.id).toBeDefined();
      const intentar = (eventos: string[]) => pedir('POST', '/integraciones/suscripciones', { nombre: 'Suya', url: 'https://tienda.prueba.test/x', eventos }, integrador.tokens.accessToken);
      expect((await intentar(['pedido.creado', 'compra.aceptada'])).estado).toBe(403);
      expect((await intentar(['pedido.creado'])).estado).toBe(201);
      // Tampoco puede desviar a otra dirección lo que ya se envía.
      expect((await pedir('PATCH', `/integraciones/suscripciones/${s.id}`, { url: 'https://otra.prueba.test/x' }, integrador.tokens.accessToken)).estado).toBe(403);
    });
  });

  describe('qué se avisa', () => {
    it('sin suscriptores no se escribe nada ni se hace una consulta de más', async () => {
      const p = await producto({}, 5);
      const contar = async () => {
        const consultas: string[] = [];
        await ctx.db.tx(e.tenantId, async (q) => {
          expect([...contextoDe(q)!.eventos]).toEqual([]);
          const contexto = contextoDe(q)!;
          const { anotarEvento, anotarStock } = await import('../src/integracion/anotar');
          anotarEvento(q, 'producto.guardado', p);
          anotarStock(q, sucursalId, [p], 'venta');
          consultas.push(...contexto.alTerminar.keys(), ...contexto.alConfirmar.keys());
        });
        return consultas;
      };
      expect(await contar()).toEqual([]);
      const [{ n }] = await ctx.db.tx(e.tenantId, (q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM outbox_eventos`));
      expect(n).toBe(0);
      // Con una suscripción a otra cosa, tampoco.
      const s = await suscribir(['turno.cerrado']);
      await producto({}, 3);
      expect(await avisos(s.id)).toEqual([]);
    });

    it('una venta de caja con dos productos avisa la venta y un solo cambio de stock, con lo que quedó de cada uno', async () => {
      const s = await suscribir(['venta.registrada', 'stock.cambiado', 'turno.cerrado', 'venta.anulada']);
      const [a, b] = [await producto({ precio: 1000 }, 10), await producto({ precio: 500 }, 8)];
      const caja = (await ok('GET', '/sucursales'))[0].cajas[0];
      const turno = await ok('POST', `/cajas/${caja.id}/turnos`, { fondoInicial: 0 });
      const previos = (await avisos(s.id)).length;
      const venta = await ok('POST', '/ventas', { id: randomUUID(), cajaId: caja.id, lineas: [{ productoId: a, cantidad: 2 }, { productoId: b, cantidad: 3 }], pagos: [{ medio: 'debito', monto: 3500 }] });
      let nuevos = (await avisos(s.id)).slice(previos);
      expect(nuevos.map((x) => x.evento)).toEqual(['venta.registrada', 'stock.cambiado']);
      expect(nuevos[0].cuerpo).toMatchObject({ id: venta.id, canal: 'pos', tipoDocumento: 'boleta', estado: 'vigente', sucursalId, totales: { total: 3500 }, pagos: [{ medio: 'debito', monto: 3500 }], devuelto: 0 });
      expect(nuevos[0].cuerpo.lineas).toHaveLength(2);
      expect(nuevos[0].recurso_id).toBe(venta.id);
      expect(nuevos[1].cuerpo).toMatchObject({ sucursalId, motivo: 'venta' });
      expect(nuevos[1].cuerpo.productos.sort((x: any, y: any) => x.cantidad - y.cantidad)).toEqual([{ productoId: b, cantidad: 5, disponible: 5 }, { productoId: a, cantidad: 8, disponible: 8 }]);

      // Devolver una parte no la anula; devolver el resto, sí.
      await ok('POST', `/ventas/${venta.id}/devoluciones`, { id: randomUUID(), lineas: [{ linea: 1, cantidad: 2 }], motivo: 'No servía', medio: 'debito' });
      expect((await avisos(s.id)).filter((x) => x.evento === 'venta.anulada')).toHaveLength(0);
      await ok('POST', `/ventas/${venta.id}/devoluciones`, { id: randomUUID(), lineas: [{ linea: 2, cantidad: 3 }], motivo: 'Tampoco', medio: 'debito' });
      const [anulada] = (await avisos(s.id)).filter((x) => x.evento === 'venta.anulada');
      expect(anulada.cuerpo).toMatchObject({ id: venta.id, estado: 'anulada', devuelto: 3500 });

      await ok('POST', `/turnos/${turno.id}/cerrar`, { declarado: { efectivo: 0, debito: 3400, credito: 0, transferencia: 0 } });
      nuevos = (await avisos(s.id)).filter((x) => x.evento === 'turno.cerrado');
      expect(nuevos).toHaveLength(1);
      expect(nuevos[0].cuerpo).toMatchObject({ id: turno.id, sucursalId, caja: { id: caja.id, nombre: caja.nombre }, ventas: 1, total: 3500, diferencia: -100 });
    });

    it('un pedido avisa cada paso, con su despacho, su factura y su cobro; el disponible descuenta lo comprometido', async () => {
      const s = await suscribir([
        'pedido.creado', 'pedido.confirmado', 'pedido.cerrado', 'pedido.anulado', 'despacho.emitido', 'despacho.anulado', 'venta.registrada', 'cobro.registrado', 'cobro.anulado', 'stock.cambiado',
      ]);
      const p = await producto({ precio: 11_900 }, 20);
      const c = await cliente();
      const crear = async (cantidad: number) => {
        const id = randomUUID();
        await ok('POST', '/pedidos', { id, sucursalId, clienteId: c, lineas: [{ productoId: p, cantidad }] });
        return id;
      };
      const desde = (await avisos(s.id)).length;
      const pedidoId = await crear(4);
      await ok('POST', `/pedidos/${pedidoId}/confirmar`, {});
      const despacho = await ok('POST', `/pedidos/${pedidoId}/despachar`, { id: randomUUID(), lineas: [{ linea: 1, cantidad: 1 }], destino: { direccion: 'Uno 1', comuna: 'Maipú' } });
      let xs = (await avisos(s.id)).slice(desde);
      expect(xs.map((x) => x.evento)).toEqual(['pedido.creado', 'pedido.confirmado', 'despacho.emitido', 'stock.cambiado']);
      expect(xs[0].cuerpo).toMatchObject({ id: pedidoId, estado: 'borrador', cliente: { id: c }, totales: { total: 47_600 } });
      expect(xs[1].cuerpo).toMatchObject({ estado: 'confirmado', estadoEntrega: 'pendiente' });
      expect(xs[2].cuerpo).toMatchObject({ id: despacho.id, tipo: 'venta', pedidoId, lineas: [{ productoId: p, cantidad: 1 }] });
      expect(xs[3].cuerpo.productos).toEqual([{ productoId: p, cantidad: 19, disponible: 16 }]);

      await ok('POST', `/despachos/${despacho.id}/anular`, { motivo: 'Dirección mala' });
      const factura = await ok('POST', `/pedidos/${pedidoId}/facturar`, { id: randomUUID(), lineas: [{ linea: 1, cantidad: 4 }] });
      const cobro = await ok('POST', '/cobros', { clienteId: c, fecha: hoy, medio: 'transferencia', monto: 47_600 });
      await ok('POST', `/cobros/${cobro.id}/anular`, { motivo: 'Rechazado' });
      const otro = await crear(1);
      await ok('POST', `/pedidos/${otro}/anular`, {});
      xs = (await avisos(s.id)).slice(desde + 4).filter((x) => x.evento !== 'stock.cambiado');
      expect(xs.map((x) => x.evento)).toEqual(['despacho.anulado', 'pedido.cerrado', 'venta.registrada', 'cobro.registrado', 'cobro.anulado', 'pedido.creado', 'pedido.anulado']);
      expect(xs[1].cuerpo).toMatchObject({ id: pedidoId, estado: 'cerrado', estadoFacturacion: 'facturado' });
      expect(xs[2].cuerpo).toMatchObject({ id: factura.id, canal: 'empresa', condicion: 'credito', saldo: 47_600, pedidoId });
      expect(xs[3].cuerpo).toMatchObject({ id: cobro.id, estado: 'vigente', monto: 47_600, aplicaciones: [{ ventaId: factura.id, monto: 47_600 }] });
      expect(xs[4].cuerpo).toMatchObject({ id: cobro.id, estado: 'anulado' });
    });

    it('compras y pagos a proveedores, clientes y productos con sus campos propios', async () => {
      const s = await suscribir(['compra.aceptada', 'pago_proveedor.registrado', 'pago_proveedor.anulado', 'cliente.guardado', 'producto.guardado']);
      const campo = await ok('POST', '/campos-propios', { entidad: 'producto', nombre: `Marca ${randomUUID().slice(0, 6)}`, tipo: 'texto' });
      const p = await producto();
      await ok('PUT', '/campos-propios/valores', { entidad: 'producto', entidadId: p, valores: { [campo.id]: 'Acme' } });
      const proveedorId = (await ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial: 'Mayorista' })).id;
      const compra = await ok('POST', '/compras', { proveedorId, tipo: 'factura', folio: 77, fechaEmision: hoy, sucursalId, lineas: [{ descripcion: 'Cosa', productoId: p, cantidad: 2, costoUnitario: 1000 }] });
      expect((await avisos(s.id)).filter((x) => x.evento === 'compra.aceptada')).toHaveLength(0);
      await ok('POST', `/compras/${compra.id}/aceptar`, {});
      const pago = await ok('POST', '/pagos-proveedores', { proveedorId, fecha: hoy, medio: 'transferencia', aplicaciones: [{ compraId: compra.id, monto: 2380 }] });
      await ok('POST', `/pagos-proveedores/${pago.id}/anular`, { motivo: 'Equivocado' });
      const c = await cliente();
      await ok('PUT', `/cobranza/clientes/${c}/credito`, { limiteCredito: 5, diasCredito: 10, bloqueado: false });
      const xs = await avisos(s.id);
      expect(xs.map((x) => x.evento)).toEqual(['producto.guardado', 'producto.guardado', 'compra.aceptada', 'pago_proveedor.registrado', 'pago_proveedor.anulado', 'cliente.guardado', 'cliente.guardado']);
      expect(xs[1].cuerpo.camposPropios).toMatchObject({ [campo.nombre]: 'Acme' });
      expect(xs[2].cuerpo).toMatchObject({ id: compra.id, estado: 'aceptada', saldo: 2380, totales: { neto: 2000, total: 2380 }, lineas: [{ productoId: p, costoUnitario: 1000 }] });
      expect(xs[3].cuerpo).toMatchObject({ id: pago.id, monto: 2380, aplicaciones: [{ compraId: compra.id, monto: 2380 }] });
      expect(xs[6].cuerpo).toMatchObject({ id: c, limiteCredito: 5, diasCredito: 10 });
    });

    it('los filtros valen solo para los eventos que tienen sucursal o monto', async () => {
      const otra = (await ok('POST', '/sucursales', { nombre: `Bodega ${randomUUID().slice(0, 6)}` })).id;
      const s = await suscribir(['stock.cambiado', 'cobro.registrado', 'cliente.guardado'], { filtros: { sucursalIds: [otra], montoMinimo: 5000 } });
      const p = await producto({}, 5);
      await ok('POST', '/stock/movimientos', { productoId: p, sucursalId: otra, tipo: 'ingreso', cantidad: 1, costoUnitario: 1 });
      const c = await cliente();
      await ok('POST', '/cobros', { clienteId: c, fecha: hoy, medio: 'efectivo', monto: 4999, saldoAFavor: true });
      await ok('POST', '/cobros', { clienteId: c, fecha: hoy, medio: 'efectivo', monto: 5000, saldoAFavor: true });
      const xs = await avisos(s.id);
      expect(xs.map((x) => x.evento)).toEqual(['stock.cambiado', 'cliente.guardado', 'cobro.registrado']);
      expect(xs[0].cuerpo.sucursalId).toBe(otra);
      expect(xs[2].cuerpo.monto).toBe(5000);
    });

    it('va en la transacción del hecho: si falla, no queda aviso; pausada no acumula', async () => {
      const s = await suscribir(['stock.cambiado', 'producto.guardado']);
      const p = await producto();
      const antes = (await avisos(s.id)).length;
      await expect(
        ctx.db.tx(e.tenantId, async (q) => {
          const { registrarMovimiento } = await import('../src/stock/movimientos');
          await registrarMovimiento(q, { tenantId: e.tenantId, productoId: p, sucursalId, tipo: 'ajuste', cantidad: 5, motivo: 'x', usuarioId: null });
          throw new Error('se cae al final');
        }),
      ).rejects.toThrow('se cae al final');
      expect(await avisos(s.id)).toHaveLength(antes);
      await ok('PATCH', `/integraciones/suscripciones/${s.id}`, { activa: false });
      await producto({}, 4);
      expect(await avisos(s.id)).toHaveLength(antes);
    });
  });

  describe('entrega', () => {
    const vencer = (id: string) => ctx.db.pg.query(`UPDATE outbox_eventos SET proximo_intento_en = now() WHERE suscripcion_id = $1 AND estado = 'pendiente'`, [id]);

    it('la prueba llega a la dirección exacta, firmada; después de rotar van las dos firmas por 24 horas', async () => {
      const s = await suscribir(['venta.registrada']);
      const { eventoId } = await ok('POST', `/integraciones/suscripciones/${s.id}/probar`);
      expect(await ctx.worker.procesarPendientes()).toBeGreaterThan(0);
      const [l] = llamadas;
      expect(l.url).toBe('https://tienda.prueba.test/avisos?clave=abc');
      expect(l.cuerpo).toMatchObject({ id: eventoId, evento: 'ping', empresa: { rut: e.yo.empresa.rut } });
      const firma = (secreto: string, x: Llamada) => `v1=${createHmac('sha256', secreto).update(`${x.encabezados['X-Integracion-Timestamp']}.${x.crudo}`).digest('hex')}`;
      expect(l.encabezados).toMatchObject({ 'X-Integracion-Sistema': 'erpia', 'X-Integracion-Id': eventoId, 'X-Integracion-Evento': 'ping', 'X-Integracion-Firma': firma(s.secreto, l) });

      const rotada = await ok('POST', `/integraciones/suscripciones/${s.id}/rotar-secreto`);
      expect(rotada).toMatchObject({ id: s.id, secreto: expect.stringMatching(/^whsec_/) });
      expect(rotada.secreto).not.toBe(s.secreto);
      await ok('POST', `/integraciones/suscripciones/${s.id}/probar`);
      await entregas.entregarSuscripcion(e.tenantId, s.id);
      expect(llamadas[1].encabezados['X-Integracion-Firma']).toBe(`${firma(rotada.secreto, llamadas[1])},${firma(s.secreto, llamadas[1])}`);
      await ctx.db.pg.query(`UPDATE suscripciones_webhook SET secreto_anterior_vence_en = now() WHERE id = $1`, [s.id]);
      await ok('POST', `/integraciones/suscripciones/${s.id}/probar`);
      await entregas.entregarSuscripcion(e.tenantId, s.id);
      expect(llamadas[2].encabezados['X-Integracion-Firma']).toBe(firma(rotada.secreto, llamadas[2]));

      const { datos, total } = await ok('GET', `/integraciones/suscripciones/${s.id}/entregas?estado=entregado&limite=2`);
      expect(total).toBe(3);
      expect(datos).toHaveLength(2);
      expect(datos[0]).toMatchObject({ evento: 'ping', estado: 'entregado', intentos: 1, ultimoCodigo: 204, ultimoError: null, proximoIntentoEn: null, cuerpo: { mensaje: expect.any(String) } });
    });

    it('una caída no retrasa a otra, y cada una lleva sus reintentos', async () => {
      const [mala, buena] = [await suscribir(['producto.guardado'], { url: 'https://caida.prueba.test/x' }), await suscribir(['producto.guardado'], { url: 'https://buena.prueba.test/x' })];
      responder = (url) => {
        if (url.includes('caida')) throw Object.assign(new Error('no responde'), { name: 'TimeoutError' });
        return new Response(null, { status: 200 });
      };
      for (let i = 0; i < 3; i++) await producto();
      expect(await ctx.db.query(`SELECT 1 FROM jobs WHERE tenant_id = $1 AND clave_unica = ANY($2::text[]) AND estado = 'pendiente'`, [e.tenantId, [mala.id, buena.id].map((id) => `suscripcion:${id}`)])).toHaveLength(2);
      await ctx.worker.procesarPendientes();
      expect((await avisos(buena.id)).map((x) => x.estado)).toEqual(['entregado', 'entregado', 'entregado']);
      // Sin respuesta se corta la vuelta: solo se probó el primero, y los demás siguen listos.
      expect((await avisos(mala.id)).map((x) => [x.estado, x.intentos])).toEqual([['pendiente', 1], ['pendiente', 0], ['pendiente', 0]]);
      expect((await avisos(mala.id))[0].ultimo_error).toBe('tiempo agotado');
      const vista = await ok('GET', '/integraciones/suscripciones');
      expect(vista.map((x: any) => [x.pendientes, x.ultimaEntrega !== null])).toEqual([[3, false], [0, true]]);
    });

    it('en orden por recurso, aunque sean muchos seguidos del mismo', async () => {
      const s = await suscribir(['stock.cambiado']);
      const p = await producto();
      for (let i = 1; i <= 12; i++) await ok('POST', '/stock/movimientos', { productoId: p, sucursalId, tipo: 'ingreso', cantidad: 1, costoUnitario: 1 });
      expect(await entregas.entregarSuscripcion(e.tenantId, s.id)).toMatchObject({ entregados: 12, repetirEnSegundos: null });
      expect(llamadas.map((l) => l.cuerpo.datos.productos[0].cantidad)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    });

    it('un aviso que llega mientras corre la entrega no se queda esperando', async () => {
      const s = await suscribir(['producto.guardado']);
      await producto();
      // El trabajo está tomado: pedirlo de nuevo lo deja marcado, y al terminar vuelve a la cola para ahora mismo.
      const [job] = await ctx.db.query<{ id: string }>(`UPDATE jobs SET estado = 'en_curso', bloqueado_por = 'yo', bloqueado_hasta = now() + interval '1 minute' WHERE tenant_id = $1 AND clave_unica = $2 RETURNING id`, [e.tenantId, `suscripcion:${s.id}`]);
      await producto();
      expect(await ctx.db.query(`SELECT estado, pedido_de_nuevo FROM jobs WHERE id = $1`, [job.id])).toEqual([{ estado: 'en_curso', pedido_de_nuevo: true }]);
      await ctx.db.pg.query(`UPDATE jobs SET estado = 'pendiente', ejecutar_en = now() + interval '1 hour', pedido_de_nuevo = false WHERE id = $1`, [job.id]);
      // Y si esperaba para más tarde, se adelanta.
      await producto();
      const [{ pronto }] = await ctx.db.query(`SELECT ejecutar_en <= now() AS pronto FROM jobs WHERE id = $1`, [job.id]);
      expect(pronto).toBe(true);
      await ctx.db.pg.query(`UPDATE outbox_eventos SET proximo_intento_en = now() WHERE suscripcion_id = $1`, [s.id]);
      await ctx.worker.procesarPendientes();
      expect((await avisos(s.id)).every((x) => x.estado === 'entregado')).toBe(true);
    });

    it('al terminar un trabajo pedido de nuevo, corre otra vez', async () => {
      let veces = 0;
      const trabajos = ctx.app.get(TrabajosService);
      const encolar = () => ctx.db.tx(e.tenantId, (q) => trabajos.encolar(q, e.tenantId, { tipo: 'prueba.despertar', claveUnica: 'despertar', despertar: true }));
      ctx.worker.registrarExterno('prueba.despertar', async () => {
        if (++veces === 1) await encolar();
      });
      await encolar();
      await ctx.worker.procesarPendientes();
      expect(veces).toBe(2);
      expect(await ctx.db.query(`SELECT estado, pedido_de_nuevo FROM jobs WHERE tipo = 'prueba.despertar'`)).toEqual([{ estado: 'hecho', pedido_de_nuevo: false }]);
    });

    it('una redirección no se sigue, y una dirección interna no se contacta aunque ya esté guardada', async () => {
      const s = await suscribir(['producto.guardado']);
      await producto();
      responder = () => new Response(null, { status: 302, headers: { location: 'https://10.0.0.1/' } });
      await entregas.entregarSuscripcion(e.tenantId, s.id);
      expect((await avisos(s.id))[0]).toMatchObject({ estado: 'pendiente', intentos: 1, ultimo_codigo: 302 });
      expect(llamadas).toHaveLength(1);
      // Como si el nombre se hubiera apuntado adentro después de guardarla: se revisa otra vez al enviar.
      await ctx.db.pg.query(`UPDATE suscripciones_webhook SET url = 'https://192.168.0.10/x' WHERE id = $1`, [s.id]);
      await vencer(s.id);
      await entregas.entregarSuscripcion(e.tenantId, s.id);
      expect(llamadas).toHaveLength(1);
      expect((await avisos(s.id))[0]).toMatchObject({ estado: 'pendiente', intentos: 2, ultimo_codigo: null, ultimo_error: 'destino no permitido' });
      await expect(fetchSeguro('https://169.254.169.254/latest/meta-data')).rejects.toThrow('Destino no permitido');
    });

    it('tras 24 horas queda sin entregar; después de muchos seguidos se pausa sola y avisa a quienes la administran', async () => {
      await ok('PUT', '/parametros', { valores: { webhookFallosPausa: 5 } });
      const s = await suscribir(['producto.guardado'], { nombre: 'Tienda caída' });
      responder = () => new Response('error', { status: 500 });
      const envejecer = () => ctx.db.pg.query(`UPDATE outbox_eventos SET creado_en = now() - interval '25 hours', proximo_intento_en = now() WHERE suscripcion_id = $1 AND estado = 'pendiente'`, [s.id]);
      for (let i = 0; i < 4; i++) await producto();
      await envejecer();
      expect(await entregas.entregarSuscripcion(e.tenantId, s.id)).toMatchObject({ muertos: 4, pausada: false });
      // Uno que llega corta la cuenta.
      responder = () => new Response(null, { status: 200 });
      await producto();
      await entregas.entregarSuscripcion(e.tenantId, s.id);
      responder = () => new Response('error', { status: 503 });
      for (let i = 0; i < 7; i++) await producto();
      await envejecer();
      expect(await entregas.entregarSuscripcion(e.tenantId, s.id)).toMatchObject({ muertos: 5, pausada: true, repetirEnSegundos: null });
      const [vista] = await ok('GET', '/integraciones/suscripciones');
      expect(vista).toMatchObject({ activa: false, pausadaEn: expect.any(String), motivoPausa: '5 avisos seguidos quedaron sin entregar', pendientes: 0, fallidos: 11 });
      const { datos } = await ok('GET', '/notificaciones');
      expect(datos[0]).toMatchObject({ titulo: 'Se pausó el webhook «Tienda caída»', enlace: '/configuracion/integraciones?ver=webhooks' });
      const antes = (await avisos(s.id)).length;
      await producto();
      expect(await avisos(s.id)).toHaveLength(antes);

      // Reactivada, se puede pedir lo que no llegó en los últimos días: lo más viejo no.
      expect((await pedir('POST', `/integraciones/suscripciones/${s.id}/reenviar-pendientes`)).estado).toBe(409);
      await ok('PATCH', `/integraciones/suscripciones/${s.id}`, { activa: true });
      const [viejo] = await avisos(s.id);
      await ctx.db.pg.query(`UPDATE outbox_eventos SET creado_en = now() - interval '8 days' WHERE id = $1`, [viejo.id]);
      responder = () => new Response(null, { status: 200 });
      llamadas = [];
      expect(await ok('POST', `/integraciones/suscripciones/${s.id}/reenviar-pendientes`)).toEqual({ reenviados: 10 });
      await ctx.worker.procesarPendientes();
      expect(llamadas).toHaveLength(10);
      expect((await avisos(s.id)).filter((x) => x.estado === 'muerto').map((x) => x.id)).toEqual([viejo.id]);
      // Uno en particular, aunque ya se haya entregado: con su mismo id.
      expect(await ok('POST', `/integraciones/suscripciones/${s.id}/entregas/${viejo.id}/reenviar`)).toEqual({ ok: true });
      await ctx.worker.procesarPendientes();
      expect(llamadas.at(-1)!.cuerpo.id).toBe(viejo.id);
      await ok('PUT', '/parametros', { valores: { webhookFallosPausa: 50 } });
    });

    it('CRMV y los demás sistemas conectados siguen recibiendo solo lo suyo, y las alertas cuentan solo sus conexiones', async () => {
      await ok('PUT', '/integraciones/conexiones/crmv', { activa: true, urlBase: 'https://crmv.prueba.test/api' });
      const s = await suscribir(['producto.guardado', 'stock.cambiado']);
      const p = await producto({}, 2);
      const filas = await ctx.db.tx(e.tenantId, (q) => q(`SELECT sistema_destino, evento, idempotencia, id FROM outbox_eventos WHERE recurso_id = $1 AND sistema_destino IS NOT NULL`, [p]));
      expect(filas).toEqual([{ sistema_destino: 'crmv', evento: 'producto.guardado', id: filas[0].id, idempotencia: `erpia:${e.tenantId}:${filas[0].id}` }]);
      expect((await avisos(s.id)).map((x) => x.evento)).toEqual(['producto.guardado', 'stock.cambiado']);
      expect(await ok('GET', '/integraciones/alertas')).toEqual({ fallidos: 0, pendientes: 1 });
      await entregas.entregarPendientes(e.tenantId);
      expect(llamadas.map((l) => l.url)).toEqual(['https://crmv.prueba.test/api/integracion/webhooks/erpia']);
      await ok('PUT', '/integraciones/conexiones/crmv', { activa: false, urlBase: 'https://crmv.prueba.test/api' });
    });
  });
});
