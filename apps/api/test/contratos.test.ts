import { randomUUID } from 'node:crypto';
import { calcularCobro, repartirContrato } from '@erpia/dominio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { alertasContratos } from '../src/contratos/alertas';
import { hoyEnChile } from '../src/comun/fechas';
import { Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';
import { Bodegas, dia, empresaConBodegas } from './inventario-apoyo';

describe('reparto de líneas entre contrato y precio normal (función pura)', () => {
  const c = { lineaId: 'l', contratoId: 'c', numero: 1, precio: 800, disponible: 10, alAgotar: 'precio_normal' as const };

  it('parte la línea que se pasa y lleva la cuenta entre líneas del mismo producto', () => {
    const r = repartirContrato([{ productoId: 'p', cantidad: 7 }, { productoId: 'p', cantidad: 5 }, { productoId: 'x', cantidad: 1 }], { p: c });
    expect(r.map((x) => [x.indice, x.linea.cantidad, x.linea.contrato?.precio])).toEqual([[0, 7, 800], [1, 3, 800], [1, 2, undefined], [2, 1, undefined]]);
  });

  it('con bloquear rechaza lo que no cabe; sin contratos no cambia nada', () => {
    expect(() => repartirContrato([{ productoId: 'p', cantidad: 11 }], { p: { ...c, alAgotar: 'bloquear' } })).toThrow(/no alcanza/);
    const lineas = [{ productoId: 'p', cantidad: 11 }];
    expect(repartirContrato(lineas, undefined)[0].linea).toBe(lineas[0]);
  });
});

describe('contratos marco', () => {
  let ctx: Contexto;
  let e: Bodegas;

  beforeAll(async () => {
    ctx = await crearContexto();
    e = await empresaConBodegas(ctx, 'Contratos SpA');
  });
  afterAll(() => ctx.cerrar());

  const producto = async (nombre: string, stock = 500) => {
    const id = await e.producto(nombre, { controlLotes: false });
    if (stock) await e.ingresar(id, stock);
    return id;
  };
  const cliente = async () => {
    const { id } = await e.ok('POST', '/clientes', { rut: rutDePrueba(), razonSocial: 'Empresa Compradora SpA', giro: 'Comercio', direccion: 'Calle 1', comuna: 'Santiago', ciudad: 'Santiago' });
    await e.ok('PUT', `/cobranza/clientes/${id}/credito`, { bloqueado: false, limiteCredito: 100_000_000, diasCredito: 30 });
    return id as string;
  };
  const cuerpo = (o: Record<string, unknown>) => ({ tipo: 'venta', nombre: 'Marco', desde: dia(-1), hasta: dia(60), ...o });
  const contrato = async (o: Record<string, unknown>) => {
    const c = await e.ok('POST', '/contratos', cuerpo(o));
    return e.ok('POST', `/contratos/${c.id}/activar`);
  };
  const saldo = async (id: string) => {
    const c = await e.ok('GET', `/contratos/${id}`);
    return [c.lineas[0].reservado, c.lineas[0].consumido] as [number, number];
  };
  const pedir = (clienteId: string, productoId: string, cantidad: number) =>
    e.ok('POST', '/pedidos', { id: randomUUID(), sucursalId: e.a, clienteId, lineas: [{ productoId, cantidad }] });
  const despachar = (pedidoId: string, cantidad: number) =>
    e.ok('POST', `/pedidos/${pedidoId}/despachar`, { id: randomUUID(), lineas: [{ linea: 1, cantidad }], destino: { direccion: 'Bodega 2', comuna: 'Maipú' } });
  const vender = (clienteId: string, productoId: string, cantidad: number, precio = 800) => {
    const { efectivoACobrar } = calcularCobro(cantidad * precio, 0);
    return e.llamar('POST', '/ventas', { id: randomUUID(), cajaId: e.cajas[e.a], clienteId, lineas: [{ productoId, cantidad }], pagos: [{ medio: 'efectivo', monto: efectivoACobrar }] });
  };

  it('el precio de contrato rige en pedidos y la línea que se pasa se parte', async () => {
    const [p, c] = [await producto('Harina'), await cliente()];
    const k = await contrato({ clienteId: c, lineas: [{ productoId: p, cantidad: 10, precio: 800 }] });
    const pedido = await pedir(c, p, 12);
    expect(pedido.lineas.map((l: any) => [l.cantidad, l.precioUnitario, l.contrato?.numero ?? null])).toEqual([[10, 800, k.numero], [2, 1000, null]]);
    expect(await saldo(k.id)).toEqual([0, 0]);
    // La caja y el pedido ven lo mismo que calcula el dominio.
    const { contexto } = await e.ok('GET', `/precios/vigentes?sucursalId=${e.a}&clienteId=${c}`);
    expect(contexto.contratos[p]).toMatchObject({ precio: 800, disponible: 10 });
  });

  it('la cadena completa (reservar, despachar, facturar, cerrar, anular guía y devolver) termina en cero', async () => {
    const [p, c] = [await producto('Azúcar'), await cliente()];
    const k = await contrato({ clienteId: c, lineas: [{ productoId: p, cantidad: 20, precio: 800 }] });
    const pedido = await pedir(c, p, 10);
    await e.ok('POST', `/pedidos/${pedido.id}/confirmar`, {});
    expect(await saldo(k.id)).toEqual([10, 0]);
    const guia = await despachar(pedido.id, 6);
    const factura = await e.ok('POST', '/despachos/facturar', { id: randomUUID(), despachoIds: [guia.id] });
    expect(await saldo(k.id)).toEqual([4, 6]);
    const otra = await despachar(pedido.id, 2);
    await e.ok('POST', `/pedidos/${pedido.id}/cerrar`, { motivo: 'No se entrega el resto' });
    expect(await saldo(k.id)).toEqual([2, 6]);
    // Anular la guía reabre el pedido: vuelve a reservar todo lo que falta facturar.
    await e.ok('POST', `/despachos/${otra.id}/anular`, { motivo: 'Se devolvió el camión' });
    expect(await saldo(k.id)).toEqual([4, 6]);
    await e.ok('POST', `/pedidos/${pedido.id}/cerrar`, { motivo: 'Ahora sí' });
    expect(await saldo(k.id)).toEqual([0, 6]);
    await e.devolver(factura.id, 2);
    expect(await saldo(k.id)).toEqual([0, 4]);
    await e.devolver(factura.id, 4);
    expect(await saldo(k.id)).toEqual([0, 0]);
    expect((await e.ok('GET', `/contratos/${k.id}`)).documentos).toEqual([]);
    // Anular un pedido confirmado libera; uno facturado directo consume.
    const anulado = await pedir(c, p, 5);
    await e.ok('POST', `/pedidos/${anulado.id}/confirmar`, {});
    await e.ok('POST', `/pedidos/${anulado.id}/anular`, { motivo: 'El cliente desistió' });
    expect(await saldo(k.id)).toEqual([0, 0]);
    const directo = await pedir(c, p, 3);
    await e.ok('POST', `/pedidos/${directo.id}/confirmar`, {});
    const f = await e.ok('POST', `/pedidos/${directo.id}/facturar`, { id: randomUUID(), lineas: [{ linea: 1, cantidad: 3 }] });
    expect(await saldo(k.id)).toEqual([0, 3]);
    await e.devolver(f.id, 3);
    expect(await saldo(k.id)).toEqual([0, 0]);
    const relacionados = await e.ok('GET', `/relacionados/${k.id}?tipo=contrato`);
    expect(relacionados.documentos.map((d: any) => d.tipo)).toContain('pedido');
  });

  it('nunca pasa del tope con dos operaciones a la vez', async () => {
    const [p, c] = [await producto('Arroz'), await cliente()];
    const k = await contrato({ clienteId: c, alAgotar: 'bloquear', lineas: [{ productoId: p, cantidad: 10, precio: 800 }] });
    const pedidos = [await pedir(c, p, 6), await pedir(c, p, 6)];
    const estados = (await Promise.all(pedidos.map((x) => e.llamar('POST', `/pedidos/${x.id}/confirmar`, {})))).map((r) => r.estado);
    expect(estados.sort()).toEqual([200, 409]);
    expect(await saldo(k.id)).toEqual([6, 0]);
    const ventas = await Promise.all([vender(c, p, 3), vender(c, p, 3)]);
    expect(ventas.map((r) => r.estado).sort()).toEqual([201, 409]);
    expect(await saldo(k.id)).toEqual([6, 3]);
  });

  it('facturar un pedido con la reserva incompleta no pasa del tope', async () => {
    const [p, c] = [await producto('Fideos'), await cliente()];
    const k = await contrato({ clienteId: c, lineas: [{ productoId: p, cantidad: 10, precio: 800 }] });
    const pedido = await pedir(c, p, 10);
    await e.ok('POST', `/pedidos/${pedido.id}/confirmar`, {});
    const guia = await despachar(pedido.id, 4);
    await e.ok('POST', `/pedidos/${pedido.id}/cerrar`, { motivo: 'No se entrega el resto' });
    expect((await vender(c, p, 4)).estado).toBe(201);
    // Se reabre y ya no cabe entero: reserva lo que queda.
    await e.ok('POST', `/despachos/${guia.id}/anular`, { motivo: 'Se devolvió el camión' });
    expect(await saldo(k.id)).toEqual([6, 4]);
    const facturar = (cantidad: number) => e.llamar('POST', `/pedidos/${pedido.id}/facturar`, { id: randomUUID(), lineas: [{ linea: 1, cantidad }] });
    expect((await facturar(10)).estado).toBe(409);
    expect(await saldo(k.id)).toEqual([6, 4]);
    expect((await facturar(6)).estado).toBeLessThan(300);
    expect(await saldo(k.id)).toEqual([0, 10]);
  });

  it('una cotización conserva el precio y la venta consume', async () => {
    const [p, c] = [await producto('Aceite'), await cliente()];
    const k = await contrato({ clienteId: c, lineas: [{ productoId: p, cantidad: 4, precio: 800 }] });
    const cot = await e.ok('POST', '/cotizaciones', { cajaId: e.cajas[e.a], clienteId: c, lineas: [{ productoId: p, cantidad: 6 }] });
    expect(cot.lineas.map((l: any) => [l.cantidad, l.precioUnitario])).toEqual([[4, 800], [2, 1000]]);
    const venta = await e.ok('POST', '/ventas', { id: randomUUID(), cajaId: e.cajas[e.a], clienteId: c, cotizacionId: cot.id, lineas: [{ productoId: p, cantidad: 6 }], pagos: [{ medio: 'efectivo', monto: 5200 }] });
    expect(venta.lineas.map((l: any) => [l.cantidad, l.precioUnitario, Boolean(l.contrato)])).toEqual([[4, 800, true], [2, 1000, false]]);
    expect(await saldo(k.id)).toEqual([0, 4]);
  });

  it('una venta sin conexión que se pasa se registra y queda por revisar', async () => {
    const [p, c] = [await producto('Sal'), await cliente()];
    const k = await contrato({ clienteId: c, alAgotar: 'bloquear', lineas: [{ productoId: p, cantidad: 2, precio: 800 }] });
    const turno = await e.ok('GET', `/cajas/${e.cajas[e.a]}/turno`);
    const [{ vendedor }] = await e.sql(`SELECT usuario_id AS vendedor FROM membresias WHERE tenant_id = $1 LIMIT 1`, [e.tenantId]);
    const r = await e.ok('POST', '/ventas/sin-conexion', {
      id: randomUUID(), cajaId: e.cajas[e.a], turnoId: turno.id ?? turno.turno.id, vendedorId: vendedor, clienteId: c, ocurridaEn: new Date().toISOString(),
      lineas: [{ productoId: p, descripcion: 'Sal', cantidad: 5, precio: 800, precioBase: 1000, exento: false }], pagos: [{ medio: 'efectivo', monto: 4000 }], total: 4000,
    });
    expect(r.porRevisar).toBe(true);
    const [x] = await e.sql(`SELECT motivos FROM ventas_sin_conexion WHERE venta_id = $1`, [r.id]);
    expect(x.motivos).toContain('contrato_excedido');
    expect(await saldo(k.id)).toEqual([0, 5]);
  });

  it('en compra la orden reserva al aprobarse, consume al recibir y la devolución libera', async () => {
    const p = await producto('Cacao', 0);
    const { id: proveedorId } = await e.ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial: 'Proveedor SpA' });
    const k = await contrato({ tipo: 'compra', proveedorId, lineas: [{ productoId: p, cantidad: 10, precio: 500 }] });
    const orden = await e.ok('POST', '/ordenes-compra', { proveedorId, sucursalId: e.a, lineas: [{ productoId: p, cantidad: 8, costoUnitario: 550 }] });
    expect(orden.lineas[0]).toMatchObject({ contrato: { numero: k.numero, precio: 500 }, precioDistinto: true });
    expect(await saldo(k.id)).toEqual([8, 0]);
    await e.ok('POST', `/ordenes-compra/${orden.id}/recepciones`, { lineas: [{ productoId: p, cantidad: 5 }] });
    expect(await saldo(k.id)).toEqual([3, 5]);
    await e.ok('POST', `/ordenes-compra/${orden.id}/cerrar`);
    expect(await saldo(k.id)).toEqual([0, 5]);
    const dev = await e.ok('POST', '/devoluciones-proveedor', { id: randomUUID(), proveedorId, sucursalId: e.a, motivo: 'Llegó dañado', lineas: [{ productoId: p, cantidad: 5 }] });
    expect(await saldo(k.id)).toEqual([0, 0]);
    await e.ok('POST', `/devoluciones-proveedor/${dev.id}/anular`, { motivo: 'No se la llevaron' });
    expect(await saldo(k.id)).toEqual([0, 5]);
    const otra = await e.ok('POST', '/ordenes-compra', { proveedorId, sucursalId: e.a, lineas: [{ productoId: p, cantidad: 5, costoUnitario: 500 }] });
    expect(await saldo(k.id)).toEqual([5, 5]);
    await e.ok('POST', `/ordenes-compra/${otra.id}/anular`);
    expect(await saldo(k.id)).toEqual([0, 5]);
  });

  it('dos contratos que se cruzan no quedan vigentes, aunque se activen a la vez', async () => {
    const [p, c] = [await producto('Té', 0), await cliente()];
    const borradores = [];
    for (let i = 0; i < 2; i++) borradores.push(await e.ok('POST', '/contratos', cuerpo({ clienteId: c, lineas: [{ productoId: p, precio: 900 }] })));
    const estados = (await Promise.all(borradores.map((b) => e.llamar('POST', `/contratos/${b.id}/activar`)))).map((r) => r.estado);
    expect(estados.sort()).toEqual([200, 409]);
  });

  it('uno vigente solo se amplía, y uno usado no se anula', async () => {
    const [p, c] = [await producto('Café'), await cliente()];
    const datos = cuerpo({ clienteId: c, lineas: [{ productoId: p, cantidad: 5, precio: 800 }] });
    const k = await contrato(datos);
    expect((await e.llamar('PUT', `/contratos/${k.id}`, { ...datos, lineas: [{ productoId: p, cantidad: 4, precio: 800 }] })).estado).toBe(409);
    expect((await e.llamar('PUT', `/contratos/${k.id}`, { ...datos, lineas: [{ productoId: p, cantidad: 5, precio: 700 }] })).estado).toBe(409);
    const ampliado = await e.ok('PUT', `/contratos/${k.id}`, { ...datos, hasta: dia(90), lineas: [{ productoId: p, cantidad: 8, precio: 800 }] });
    expect(ampliado.lineas[0].cantidad).toBe(8);
    expect((await vender(c, p, 8)).estado).toBe(201);
    expect((await e.llamar('POST', `/contratos/${k.id}/anular`)).estado).toBe(409);
    const alertas = await ctx.db.tx(e.tenantId, (q) => alertasContratos(q, hoyEnChile()));
    expect(alertas.map((a) => a.clave)).toContain('contratos_consumidos');
    expect((await e.ok('POST', `/contratos/${k.id}/terminar`, { motivo: 'Se renegocia' })).estado).toBe('terminado');
    const [a] = await e.sql(`SELECT cambios FROM audit_logs WHERE entidad_id = $1 AND accion = 'terminar'`, [k.id]);
    expect(a.cambios.motivo).toBe('Se renegocia');
    expect(JSON.stringify(await e.ok('GET', '/buscar?texto=contrato%20' + k.numero))).toContain(k.id);
  });

  it('respeta permisos, empresas y sucursales', async () => {
    const [p, c] = [await producto('Miel', 0), await cliente()];
    const soloNorte = await e.ok('POST', '/contratos', cuerpo({ clienteId: c, sucursalIds: [e.b], lineas: [{ productoId: p, precio: 900 }] }));
    const cajero = await invitar(ctx, e.t, { rol: 'Cajero' });
    expect((await e.llamar('POST', '/contratos', cuerpo({ clienteId: c, lineas: [{ productoId: p, precio: 900 }] }), cajero.tokens.accessToken)).estado).toBe(403);
    expect((await e.llamar('GET', `/contratos/${soloNorte.id}`, undefined, cajero.tokens.accessToken)).estado).toBe(403);
    const encargado = await invitar(ctx, e.t, { rol: 'Encargado' });
    await e.ok('PATCH', `/usuarios/${encargado.usuarioId}`, { sucursalIds: [e.a] });
    const t = encargado.tokens.accessToken;
    expect((await e.llamar('GET', `/contratos/${soloNorte.id}`, undefined, t)).estado).toBe(404);
    expect((await e.llamar('GET', '/contratos?limite=200', undefined, t)).cuerpo.datos.map((x: any) => x.id)).not.toContain(soloNorte.id);
    expect((await e.llamar('POST', `/contratos/${soloNorte.id}/activar`, undefined, t)).estado).toBe(404);
    expect((await e.llamar('POST', '/contratos', cuerpo({ clienteId: c, lineas: [{ productoId: p, precio: 900 }] }), t)).estado).toBe(403);
    const otra = await registrarEmpresa(ctx);
    expect((await ctx.http('GET', `/contratos/${soloNorte.id}`, { token: otra.tokens.accessToken })).estado).toBe(404);
  });
});
