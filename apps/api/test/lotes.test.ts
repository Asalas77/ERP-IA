import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { estimarSobrantes } from '../src/inventario/calculo';
import { Contexto, crearContexto, invitar } from './harness';
import { Bodegas, dia, empresaConBodegas } from './inventario-apoyo';

/** Lotes y vencimientos (hito M2). */
describe('lotes y vencimientos', () => {
  let ctx: Contexto;
  let e: Bodegas;

  beforeAll(async () => {
    ctx = await crearContexto();
    e = await empresaConBodegas(ctx);
  });
  afterAll(() => ctx.cerrar());

  const mover = (cuerpo: Record<string, unknown>) => e.llamar('POST', '/stock/movimientos', { sucursalId: e.a, ...cuerpo });

  it('sale primero lo que está sin lote, después lo que vence antes, lo que no vence y al final lo vencido', async () => {
    const p = await e.producto('Yogur');
    await e.ingresar(p, 17, [
      { codigo: 'vencido', vencimiento: dia(-1), cantidad: 4 }, { codigo: 'lejos', vencimiento: dia(40), cantidad: 3 }, { codigo: 'nunca', cantidad: 2 },
      { codigo: 'hoy', vencimiento: dia(0), cantidad: 3 },
    ]);
    expect(await e.estante(p)).toEqual({ stock: 17, sinLote: 5, lotes: { HOY: 3, LEJOS: 3, NUNCA: 2, VENCIDO: 4 } });
    await e.vender([[p, 5]]);
    expect(await e.estante(p)).toMatchObject({ sinLote: 0, lotes: { HOY: 3, LEJOS: 3, NUNCA: 2, VENCIDO: 4 } });
    await e.vender([[p, 4]]);
    expect((await e.estante(p)).lotes).toEqual({ LEJOS: 2, NUNCA: 2, VENCIDO: 4 });
    await e.vender([[p, 5]]);
    expect((await e.estante(p)).lotes).toEqual({ VENCIDO: 3 });
    // La caja no se frena: el stock queda negativo y ningún lote bajo cero.
    await e.vender([[p, 5]]);
    expect(await e.estante(p)).toEqual({ stock: -2, sinLote: 0, lotes: {} });
    // Lo que cubre el negativo ya se vendió: no queda en el lote.
    await e.ingresar(p, 5, [{ codigo: 'nuevo', vencimiento: dia(20), cantidad: 5 }]);
    expect(await e.estante(p)).toEqual({ stock: 3, sinLote: 0, lotes: { NUEVO: 3 } });
    const [fila] = (await e.ok('GET', `/productos/${p}/kardex`)).datos;
    expect(fila).toMatchObject({ cantidad: 5, saldo: 3, lotes: [{ codigo: 'NUEVO', vencimiento: dia(20), cantidad: 3 }] });
    await e.revisarLibro();
  });

  it('valida los lotes indicados al ingresar, mermar y contar', async () => {
    const p = await e.producto('Queso fresco');
    const otro = await e.producto('Leche');
    const suelto = await e.producto('Clavos', { controlLotes: false });
    const r = await e.ingresar(p, 10, [{ codigo: ' l-1 ', vencimiento: dia(10), cantidad: 6 }]);
    const loteId = r.lotes[0].loteId as string;

    const choque = await mover({ productoId: p, tipo: 'ingreso', cantidad: 2, lotes: [{ codigo: 'L-1', vencimiento: dia(11), cantidad: 2 }] });
    expect(choque).toMatchObject({ estado: 409, cuerpo: { codigo: 'lote_otro_vencimiento', loteId, lote: 'L-1', vencimiento: dia(10) } });
    // Sin repetir la fecha, o con la misma, es el mismo lote.
    await e.ingresar(p, 2, [{ codigo: 'l-1', cantidad: 2 }]);
    expect(await e.estante(p)).toEqual({ stock: 12, sinLote: 4, lotes: { 'L-1': 8 } });

    const estado = async (cuerpo: Record<string, unknown>) => (await mover(cuerpo)).estado;
    expect(await estado({ productoId: p, tipo: 'ingreso', cantidad: 2, lotes: [{ codigo: 'X', cantidad: 3 }] })).toBe(400);
    expect(await estado({ productoId: p, tipo: 'ingreso', cantidad: 2, lotes: [{ codigo: 'X', cantidad: 0.5 }] })).toBe(400);
    expect(await estado({ productoId: p, tipo: 'ingreso', cantidad: 2, lotes: [{ codigo: 'X', vencimiento: '2027-02-30', cantidad: 1 }] })).toBe(400);
    expect(await estado({ productoId: p, tipo: 'ingreso', cantidad: 2, lotes: [{ cantidad: 1 }] })).toBe(400);
    expect(await estado({ productoId: suelto, tipo: 'ingreso', cantidad: 2, lotes: [{ codigo: 'X', cantidad: 1 }] })).toBe(400);
    expect(await estado({ productoId: p, tipo: 'conteo', cantidad: 2, lotes: [{ loteId, cantidad: 1 }] })).toBe(400);
    expect(await estado({ productoId: otro, tipo: 'merma', motivo: 'Roto', cantidad: 1, lotes: [{ loteId, cantidad: 1 }] })).toBe(404);
    expect(await mover({ productoId: p, tipo: 'merma', motivo: 'Roto', cantidad: 9, lotes: [{ loteId, cantidad: 9 }] })).toMatchObject({ estado: 409, cuerpo: { codigo: 'lote_sin_stock', lote: 'L-1', disponible: 8 } });

    // La merma de un lote sale de ese lote, aunque haya mercadería sin lote, y tiene su asiento.
    await e.ok('POST', '/stock/movimientos', { productoId: p, sucursalId: e.a, tipo: 'merma', motivo: 'Roto', cantidad: 3, lotes: [{ loteId, cantidad: 3 }] });
    expect(await e.estante(p)).toEqual({ stock: 9, sinLote: 4, lotes: { 'L-1': 5 } });
    // El conteo saca o agrega sin que haya que indicar el lote.
    await e.ok('POST', '/stock/movimientos', { productoId: p, sucursalId: e.a, tipo: 'conteo', cantidad: 3 });
    expect(await e.estante(p)).toEqual({ stock: 3, sinLote: 0, lotes: { 'L-1': 3 } });
    expect(await e.sinAsiento()).toBe(0);
    await e.revisarLibro();
  });

  it('una devolución en dos partes vuelve a los lotes con que salió la venta, sin repetir', async () => {
    const p = await e.producto('Mantequilla');
    await e.ingresar(p, 9, [{ codigo: 'A', vencimiento: dia(5), cantidad: 4 }, { codigo: 'B', vencimiento: dia(9), cantidad: 4 }]);
    const v = await e.vender([[p, 7]]); // 1 sin lote, 4 de A y 2 de B
    await e.vender([[p, 2]]); // lo que quedaba de B
    await e.ingresar(p, 5, [{ codigo: 'C', vencimiento: dia(2), cantidad: 5 }]);
    await e.devolver(v.id, 3);
    expect((await e.estante(p)).lotes).toEqual({ C: 5, A: 3 });
    await e.devolver(v.id, 3);
    expect((await e.estante(p)).lotes).toEqual({ C: 5, A: 4, B: 2 });
    await e.devolver(v.id, 1);
    expect(await e.estante(p)).toEqual({ stock: 12, sinLote: 1, lotes: { C: 5, A: 4, B: 2 } });
    await e.revisarLibro();
  });

  it('una receta descuenta y devuelve los lotes de sus insumos, también en fracciones', async () => {
    const limon = await e.producto('Limón');
    const pisco = await e.producto('Pisco', { tipo: 'pesable', unidad: 'LT' });
    const sour = await e.producto('Pisco sour', { controlLotes: false });
    await e.ok('PUT', `/recetas/${sour}`, { modo: 'venta', rendimiento: 1, insumos: [{ productoId: limon, cantidad: 0.5 }, { productoId: pisco, cantidad: 0.09 }] });
    await e.ingresar(limon, 4, [{ codigo: 'LIM', vencimiento: dia(3), cantidad: 4 }]);
    await e.ingresar(pisco, 1, [{ codigo: 'PIS', cantidad: 1 }]);
    const v = await e.vender([[sour, 3]]);
    expect((await e.estante(limon)).lotes).toEqual({ LIM: 2.5 });
    expect((await e.estante(pisco)).lotes).toEqual({ PIS: 0.73 });
    await e.devolver(v.id, 1);
    expect((await e.estante(limon)).lotes).toEqual({ LIM: 3 });
    expect((await e.estante(pisco)).lotes).toEqual({ PIS: 0.82 });
    await e.revisarLibro();
  });

  it('asigna, quita y corrige lotes con motivo, y nunca más de lo que hay sin lote', async () => {
    const p = await e.producto('Jamón', { controlLotes: false });
    await e.ingresar(p, 10);
    const asignar = (cuerpo: Record<string, unknown>) => e.llamar('POST', '/inventario/lotes/asignar', { productoId: p, sucursalId: e.a, codigo: 'J1', vencimiento: dia(8), motivo: 'Inventario inicial', ...cuerpo });
    expect((await asignar({ cantidad: 5 })).estado).toBe(400);
    await e.ok('PATCH', `/productos/${p}`, { controlLotes: true });
    expect((await asignar({ cantidad: 5, motivo: '' })).estado).toBe(400);
    expect(await asignar({ cantidad: 11 })).toMatchObject({ estado: 409, cuerpo: { codigo: 'sin_lote_insuficiente', disponible: 10 } });
    // Dos personas a la vez: solo cabe una.
    const [uno, dos] = await Promise.all([asignar({ cantidad: 6 }), asignar({ cantidad: 6 })]);
    expect([uno.estado, dos.estado].sort()).toEqual([201, 409]);
    expect(await e.estante(p)).toEqual({ stock: 10, sinLote: 4, lotes: { J1: 6 } });

    const loteId = (uno.estado === 201 ? uno : dos).cuerpo.lote.id as string;
    expect(await e.llamar('POST', '/inventario/lotes/quitar', { loteId, sucursalId: e.a, cantidad: 7, motivo: 'Lote equivocado' })).toMatchObject({ estado: 409, cuerpo: { codigo: 'lote_sin_stock', disponible: 6 } });
    expect((await e.llamar('POST', '/inventario/lotes/quitar', { loteId, sucursalId: e.a, cantidad: 1.5, motivo: 'Lote equivocado' })).estado).toBe(400);
    await e.ok('POST', '/inventario/lotes/quitar', { loteId, sucursalId: e.a, cantidad: 2, motivo: 'Lote equivocado' });
    expect(await e.estante(p)).toEqual({ stock: 10, sinLote: 6, lotes: { J1: 4 } });
    expect(await e.ok('PATCH', `/inventario/lotes/${loteId}`, { vencimiento: dia(12) })).toMatchObject({ codigo: 'J1', vencimiento: dia(12) });
    // Ni el stock ni el kardex cambian: solo el rótulo.
    expect((await e.ok('GET', `/productos/${p}/kardex`)).datos).toHaveLength(1);
    const rastro = await e.ok('GET', `/inventario/lotes/${loteId}`);
    expect(rastro.movimientos.map((m: any) => [m.tipo, m.cantidad, m.motivo])).toEqual([['asignacion', -2, 'Lote equivocado'], ['asignacion', 6, 'Inventario inicial']]);

    // Con lotes en stock no se apaga el control; sin ellos, sí.
    expect(await e.llamar('PATCH', `/productos/${p}`, { controlLotes: false })).toMatchObject({ estado: 409, cuerpo: { codigo: 'con_lotes', enLotes: 4 } });
    await e.ok('POST', '/inventario/lotes/quitar', { loteId, sucursalId: e.a, cantidad: 4, motivo: 'Sin rótulo' });
    await e.ok('PATCH', `/productos/${p}`, { controlLotes: false });
    await e.revisarLibro();
  });

  it('el producto guarda su control, sus días de aviso y su vida útil; un pack responde por su base', async () => {
    const p = await e.producto('Cerveza', { diasAvisoVencimiento: 45, vidaUtilDias: 90 });
    expect(await e.ok('GET', `/productos/${p}`)).toMatchObject({ controlLotes: true, diasAvisoVencimiento: 45, vidaUtilDias: 90 });
    await e.ok('PATCH', `/productos/${p}`, { vidaUtilDias: null, diasAvisoVencimiento: 10 });
    expect(await e.ok('GET', `/productos/${p}`)).toMatchObject({ controlLotes: true, diasAvisoVencimiento: 10, vidaUtilDias: null });
    // Pasar a servicio exige soltar el control en la misma edición, como hace el formulario.
    const flete = await e.producto('Flete');
    expect((await e.llamar('PATCH', `/productos/${flete}`, { tipo: 'servicio' })).estado).toBe(400);
    await e.ok('PATCH', `/productos/${flete}`, { tipo: 'servicio', controlLotes: false });
    const pack = { nombre: 'Six-pack', precio: 5000, tipo: 'pack', packDe: p, packCantidad: 6 };
    expect((await e.llamar('POST', '/productos', { ...pack, controlLotes: true })).estado).toBe(400);
    const { id } = await e.ok('POST', '/productos', pack);
    expect(await e.ok('GET', `/productos/${id}`)).toMatchObject({ controlLotes: true });
    // Los lotes de un pack van en unidades del producto base.
    await e.ingresar(id, 2, [{ codigo: 'CER', cantidad: 12 }]);
    expect(await e.estante(p)).toEqual({ stock: 12, sinLote: 0, lotes: { CER: 12 } });
    expect((await e.estante(id)).lotes).toEqual({ CER: 12 });
  });

  it('compras y recepciones dejan la mercadería en sus lotes, y anular la compra los descuenta', async () => {
    const p = await e.producto('Atún');
    const gasto = (await e.ok('GET', '/categorias-gasto'))[0].id;
    const prov = await e.ok('POST', '/proveedores', { rut: '76.086.428-5', razonSocial: 'Conservas del Sur Ltda.' });
    const compra = (lotes: unknown, extra: Record<string, unknown> = {}) =>
      e.llamar('POST', '/compras', {
        proveedorId: prov.id, tipo: 'sin_documento', fechaEmision: dia(0), sucursalId: e.a,
        lineas: [{ descripcion: 'Caja de atún', productoId: p, cantidad: 2, factor: 12, costoUnitario: 12000, lotes, ...extra }],
      });
    expect((await compra([{ codigo: 'AT1', cantidad: 25 }])).estado).toBe(400);
    expect((await compra([{ codigo: 'AT1', cantidad: 1 }], { productoId: undefined, categoriaGastoId: gasto })).estado).toBe(400);
    const c = await compra([{ codigo: 'at1', vencimiento: dia(100), cantidad: 14 }, { codigo: 'at2', vencimiento: dia(200), cantidad: 6 }]);
    expect(c.cuerpo.lineas[0]).toMatchObject({ producto: { controlLotes: true }, lotes: [{ codigo: 'AT1', cantidad: 14 }, { codigo: 'AT2', cantidad: 6 }] });
    // Otro ingreso crea el lote con otra fecha antes de aceptar: se avisa y no se acepta nada.
    await e.ingresar(p, 1, [{ codigo: 'AT2', vencimiento: dia(201), cantidad: 1 }]);
    expect(await e.llamar('POST', `/compras/${c.cuerpo.id}/aceptar`, {})).toMatchObject({ estado: 409, cuerpo: { codigo: 'lote_otro_vencimiento', lote: 'AT2' } });
    const at2 = (await e.ok('GET', `/inventario/lotes?productoId=${p}`)).sucursales[0].lotes[0].id;
    await e.ok('PATCH', `/inventario/lotes/${at2}`, { vencimiento: dia(200) });
    await e.ok('POST', `/compras/${c.cuerpo.id}/aceptar`, {});
    expect(await e.estante(p)).toEqual({ stock: 25, sinLote: 4, lotes: { AT1: 14, AT2: 7 } });
    await e.vender([[p, 6]]);
    await e.ok('POST', `/compras/${c.cuerpo.id}/anular`);
    // Se van los 12 que quedaban de AT1 y los 6 de AT2; el resto ya se había vendido.
    expect(await e.estante(p)).toEqual({ stock: -5, sinLote: 0, lotes: {} });

    const oc = await e.ok('POST', '/ordenes-compra', { proveedorId: prov.id, sucursalId: e.b, lineas: [{ productoId: p, cantidad: 10, costoUnitario: 900 }] });
    expect(oc.lineas[0]).toMatchObject({ controlLotes: true });
    await e.ok('POST', `/ordenes-compra/${oc.id}/recepciones`, { lineas: [{ productoId: p, cantidad: 10, lotes: [{ codigo: 'OC1', vencimiento: dia(30), cantidad: 8 }] }] });
    expect(await e.estante(p, e.b)).toEqual({ stock: 10, sinLote: 2, lotes: { OC1: 8 } });
    await e.revisarLibro();
  });

  it('una importación deja sus lotes al costear', async () => {
    const p = await e.producto('Whisky importado');
    await e.ok('PUT', '/tipos-cambio', { valores: [{ moneda: 'USD', fecha: dia(0), valor: 950 }] });
    const prov = await e.ok('POST', '/proveedores', { extranjero: true, pais: 'GB', identificadorFiscal: 'GB-1', razonSocial: 'Highland Ltd.', moneda: 'USD' });
    const im = await e.ok('POST', '/importaciones', { proveedorId: prov.id, referencia: 'Contenedor 9', sucursalId: e.a });
    const f = await e.ok('POST', '/compras', {
      proveedorId: prov.id, tipo: 'factura_extranjera', folio: 1, fechaEmision: dia(0), sucursalId: e.a, moneda: 'USD', importacionId: im.id,
      lineas: [{ descripcion: 'Whisky', productoId: p, cantidad: 10, costoUnitario: 20 }],
    });
    await e.ok('POST', `/compras/${f.id}/aceptar`, {});
    const lotes = (cantidad: number) => ({ lotes: [{ compraId: f.id, linea: 1, lotes: [{ codigo: 'HL-7', cantidad }] }] });
    expect((await e.llamar('PATCH', `/importaciones/${im.id}`, lotes(11))).estado).toBe(400);
    const d = await e.ok('PATCH', `/importaciones/${im.id}`, { ...lotes(9), din: { numero: '1', fechaAceptacion: dia(0), tipoCambio: 950, fob: 200, flete: 0, seguro: 0 } });
    expect(d.prorrateo.lineas[0]).toMatchObject({ producto: { controlLotes: true }, lotes: [{ codigo: 'HL-7', cantidad: 9 }] });
    await e.ok('POST', `/importaciones/${im.id}/pago-din`, { fecha: dia(0) });
    await e.ok('POST', `/importaciones/${im.id}/costear`, {});
    expect(await e.estante(p)).toEqual({ stock: 10, sinLote: 1, lotes: { 'HL-7': 9 } });
  });

  it('la producción entra a su lote, y la trazabilidad llega del insumo al cliente', async () => {
    const harina = await e.producto('Harina', { tipo: 'pesable', unidad: 'KG' });
    const pan = await e.producto('Pan envasado', { vidaUtilDias: 7 });
    await e.ok('PUT', `/recetas/${pan}`, { modo: 'produccion', rendimiento: 10, insumos: [{ productoId: harina, cantidad: 5 }] });
    const [{ id: provId }] = await e.ok('GET', '/proveedores');
    const oc = await e.ok('POST', '/ordenes-compra', { proveedorId: provId, sucursalId: e.a, lineas: [{ productoId: harina, cantidad: 20, costoUnitario: 800 }] });
    await e.ok('POST', `/ordenes-compra/${oc.id}/recepciones`, { lineas: [{ productoId: harina, cantidad: 20, lotes: [{ codigo: 'H1', vencimiento: dia(60), cantidad: 20 }] }] });

    const orden = await e.ok('POST', '/produccion/ordenes', { productoId: pan, sucursalId: e.a, cantidad: 10 });
    expect(orden.lote).toEqual({ id: null, codigo: `OP-${orden.numero}`, vencimiento: dia(7) });
    const fin = await e.ok('POST', `/produccion/ordenes/${orden.id}/terminar`, { cantidadProducida: 10 });
    expect(fin.lote).toMatchObject({ codigo: `OP-${orden.numero}`, vencimiento: dia(7) });
    expect((await e.estante(pan)).lotes).toEqual({ [`OP-${orden.numero}`]: 10 });
    const otra = await e.ok('POST', '/produccion/ordenes', { productoId: pan, sucursalId: e.a, cantidad: 10 });
    const editada = await e.ok('POST', `/produccion/ordenes/${otra.id}/terminar`, { cantidadProducida: 10, lote: { codigo: 'pan-2', vencimiento: dia(5) } });
    expect(editada.lote).toMatchObject({ codigo: 'PAN-2', vencimiento: dia(5) });

    // Un nombre que Excel leería como fórmula no llega así al CSV.
    const cliente = await e.ok('POST', '/clientes', { rut: '11.111.111-1', razonSocial: '=Almacén; Doña Rosa', telefono: '+56 9 1234 5678', email: 'rosa@prueba.test' });
    await e.vender([[pan, 4]], { clienteId: cliente.id });
    await e.vender([[pan, 2]]);
    const r = await e.ok('GET', `/inventario/lotes/${editada.lote.id}`);
    expect(r).toMatchObject({ codigo: 'PAN-2', dias: 5, vendido: 6, vendidoSinCliente: 2, clientes: 1, total: 3, existencias: [{ sucursal: { id: e.a }, cantidad: 4 }], enCamino: [] });
    expect(r.movimientos[1]).toMatchObject({ tipo: 'venta', cantidad: -4, cliente: { nombre: '=Almacén; Doña Rosa', rut: '11111111-1', telefono: '+56 9 1234 5678' } });
    expect(r.movimientos[2]).toMatchObject({ tipo: 'produccion_ingreso', origen: { tipo: 'orden_produccion', id: otra.id }, lotesProduccion: [{ codigo: 'H1', producto: 'Harina' }] });
    expect((await e.ok('GET', `/inventario/lotes/${editada.lote.id}?limite=1&desde=1`)).movimientos).toEqual([r.movimientos[1]]);

    const h1 = r.movimientos[2].lotesProduccion[0].id;
    const insumo = await e.ok('GET', `/inventario/lotes/${h1}`);
    expect(insumo.movimientos.map((m: any) => [m.tipo, m.proveedor?.nombre ?? null, m.lotesProduccion.map((l: any) => l.codigo)])).toEqual([
      ['produccion_consumo', null, ['PAN-2']], ['produccion_consumo', null, [`OP-${orden.numero}`]], ['ingreso', 'Conservas del Sur Ltda.', []],
    ]);
    expect(insumo.movimientos[2].origen).toEqual({ tipo: 'recepcion', id: oc.id });

    const csv = await fetch(`${await ctx.app.getUrl()}/api/inventario/lotes/${editada.lote.id}/trazabilidad.csv`, { headers: { authorization: `Bearer ${e.t}` } });
    expect(csv.headers.get('content-disposition')).toMatch(/lote-PAN-2-/);
    const bytes = Buffer.from(await csv.arrayBuffer()).toString('utf8');
    expect(bytes.startsWith('\uFEFF')).toBe(true);
    expect(bytes).toContain(`"'=Almacén; Doña Rosa";11111111-1;+56 9 1234 5678;rosa@prueba.test`);
    expect(bytes.trim().split('\r\n')).toHaveLength(5);
  });

  it('estima lo que no se alcanzará a vender descontando lo que sale antes', () => {
    const lotes = [{ cantidad: 5, dias: -2 }, { cantidad: 10, dias: 5 }, { cantidad: 10, dias: 10 }];
    // Dos al día: 10 en cinco días y 20 en diez.
    expect(estimarSobrantes(lotes, 0, 2, 'UN')).toEqual([5, 0, 0]);
    expect(estimarSobrantes(lotes, 4, 2, 'UN')).toEqual([5, 4, 0]);
    expect(estimarSobrantes(lotes, 0, 1, 'UN')).toEqual([5, 5, 5]);
    expect(estimarSobrantes(lotes, 0, 0, 'UN')).toEqual([5, 10, 10]);
    expect(estimarSobrantes([{ cantidad: 1, dias: 3 }], 0, 0.1234, 'KG')).toEqual([0.63]);
  });

  it('lista los vencimientos con su valor y su sobrante, y avisa en el panel', async () => {
    const f = await empresaConBodegas(ctx, 'Vencimientos SpA');
    const categoria = (await f.ok('POST', '/categorias', { nombre: 'Lácteos fríos' })).id;
    const p = await f.producto('Crema', { categoriaId: categoria, diasAvisoVencimiento: 15 });
    await f.ingresar(p, 50, [{ codigo: 'V', vencimiento: dia(-3), cantidad: 5 }, { codigo: 'P', vencimiento: dia(10), cantidad: 40 }, { codigo: 'L', vencimiento: dia(60), cantidad: 5 }]);
    await f.ingresar(p, 4, [{ codigo: 'P', cantidad: 4 }], { sucursalId: f.b });
    // 28 vendidos en 28 días: uno al día. Quedan 12 de P y en diez días salen 10.
    await f.vender([[p, 28]]);
    const r = await f.ok('GET', `/inventario/vencimientos?sucursalId=${f.a}`);
    expect(r.total).toBe(3);
    expect(r.datos.map((l: any) => [l.codigo, l.dias, l.cantidad, l.sobrante, l.valor, l.valorSobrante])).toEqual([['V', -3, 5, 5, 2500, 2500], ['P', 10, 12, 2, 6000, 1000], ['L', 60, 5, 0, 2500, 0]]);
    expect(r.totales).toEqual({ vencidos: { lotes: 1, valor: 2500, valorSobrante: 2500 }, porVencer: { lotes: 1, valor: 6000, valorSobrante: 1000 } });
    const codigos = async (consulta: string) => (await f.ok('GET', `/inventario/vencimientos?${consulta}`)).datos.map((l: any) => `${l.codigo}-${l.sucursal.nombre === 'Norte' ? 'N' : 'C'}`);
    expect(await codigos('estado=vencidos')).toEqual(['V-C']);
    expect((await codigos('estado=por_vencer')).sort()).toEqual(['P-C', 'P-N']);
    expect(await codigos('estado=por_vencer&dias=5')).toEqual([]);
    expect(await codigos(`estado=todos&limite=1&desde=3`)).toEqual(['L-C']);
    expect(await codigos(`categoriaId=${categoria}`)).toHaveLength(4);

    const panel = await f.ok('GET', '/reportes/panel');
    const alertas = Object.fromEntries((panel.alertas as any[]).map((a) => [a.clave, a.texto]));
    expect(alertas).toMatchObject({ lotes_vencidos: '1 lote vencido sigue en stock', lotes_por_vencer: '1 lote vencerá pronto sin alcanzar a venderse' });
    expect(alertas).not.toHaveProperty('traslados_en_camino');
  });

  it('exige permisos y no mezcla empresas', async () => {
    const cajero = (await invitar(ctx, e.t, { rol: 'Cajero' })).tokens.accessToken;
    const bodega = (await invitar(ctx, e.t, { rol: 'Bodega' })).tokens.accessToken;
    const p = await e.producto('Galletas');
    const { lotes } = await e.ingresar(p, 5, [{ codigo: 'G1', vencimiento: dia(20), cantidad: 5 }]);
    const loteId = lotes[0].loteId;
    for (const ruta of ['/inventario/vencimientos', `/inventario/lotes/${loteId}`, `/inventario/lotes/${loteId}/trazabilidad.csv`]) expect((await e.llamar('GET', ruta, undefined, cajero)).estado).toBe(403);
    expect((await e.llamar('PATCH', `/inventario/lotes/${loteId}`, { vencimiento: null }, cajero)).estado).toBe(403);
    expect((await e.llamar('GET', `/inventario/lotes?productoId=${p}`, undefined, cajero)).estado).toBe(200);
    expect((await e.llamar('GET', '/inventario/vencimientos', undefined, bodega)).estado).toBe(200);

    const otra = await empresaConBodegas(ctx, 'Otra Empresa SpA');
    expect((await otra.llamar('GET', `/inventario/lotes/${loteId}`)).estado).toBe(404);
    expect((await otra.llamar('GET', `/inventario/lotes?productoId=${p}`)).estado).toBe(404);
    expect((await otra.llamar('PATCH', `/inventario/lotes/${loteId}`, { vencimiento: null })).estado).toBe(404);
    expect((await otra.llamar('POST', '/inventario/lotes/quitar', { loteId, sucursalId: e.a, cantidad: 1, motivo: 'Ajena' })).estado).toBe(404);
    const suyo = await otra.producto('Galletas');
    expect((await otra.llamar('POST', '/stock/movimientos', { productoId: suyo, sucursalId: otra.a, tipo: 'ingreso', cantidad: 1, lotes: [{ loteId, cantidad: 1 }] })).estado).toBe(404);
    expect((await otra.ok('GET', '/inventario/vencimientos')).total).toBe(0);
  });
});
