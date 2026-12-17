import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';

describe('recetas, producción y compras sugeridas (hito C8.2)', () => {
  let ctx: Contexto;
  let t: string;
  let sucursalId: string;
  let cajaId: string;
  let turnoId: string;
  let platos: string;
  let insumosCat: string;
  let elaborados: string;
  let pan: string;
  let vienesa: string;
  let palta: string;
  let tomate: string;
  let cebolla: string;
  let completo: string;
  let pebre: string;
  let opcionPalta: string;
  let ventaId: string;
  let cuentaPlatos: string;
  let ordenId: string;
  const hoy = hoyEnChile();

  const ok = async (metodo: string, ruta: string, cuerpo?: unknown, token = t) => {
    const r = await ctx.http(metodo, ruta, { token, cuerpo });
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const get = (ruta: string, token = t) => ok('GET', ruta, undefined, token);
  const stock = async (productoId: string) => (await get(`/productos/${productoId}`)).stock as number;
  const kardex = async (productoId: string) => (await get(`/productos/${productoId}/kardex`)).datos as any[];
  const asientos = async (origen: string, origenId: string) => {
    const lista = (await get(`/contabilidad/asientos?origen=${origen}&limite=200`)).datos as any[];
    return Promise.all(lista.filter((a) => a.origenId === origenId && a.vigente).map((a) => get(`/contabilidad/asientos/${a.id}`)));
  };
  const lineaDe = (asiento: any, cuentaId: string) => asiento.lineas.filter((l: any) => l.cuenta.id === cuentaId);

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Picada de Prueba SpA', rubro: 'restaurante' });
    t = d.tokens.accessToken;
    const [sucursal] = await get('/sucursales');
    sucursalId = sucursal.id;
    cajaId = sucursal.cajas[0].id;
    const categorias = (await get('/categorias')) as any[];
    platos = categorias.find((c) => c.nombre === 'Platos').id;
    insumosCat = categorias.find((c) => c.nombre === 'Insumos').id;
    elaborados = (await ok('POST', '/categorias', { nombre: 'Elaborados' })).id;
    const producto = async (nombre: string, extra: Record<string, unknown>, ingreso?: [number, number]) => {
      const id = (await ok('POST', '/productos', { nombre, precio: 0, categoriaId: insumosCat, ...extra })).id as string;
      if (ingreso) await ok('POST', '/stock/movimientos', { productoId: id, sucursalId, tipo: 'ingreso', cantidad: ingreso[0], costoUnitario: ingreso[1] });
      return id;
    };
    pan = await producto('Pan de completo', {}, [100, 150]);
    vienesa = await producto('Vienesa', {}, [100, 300]);
    palta = await producto('Palta', { tipo: 'pesable', unidad: 'KG' }, [5, 6000]);
    tomate = await producto('Tomate', { tipo: 'pesable', unidad: 'KG' }, [10, 1800]);
    cebolla = await producto('Cebolla', { tipo: 'pesable', unidad: 'KG' }, [10, 1000]);
    pebre = await producto('Pebre', { unidad: 'KG', categoriaId: elaborados });
    const grupos = (await get('/modificadores')) as any[];
    const agregados = grupos.find((g) => g.nombre === 'Agregados');
    opcionPalta = agregados.opciones.find((o: any) => o.nombre === 'Palta').id;
    // Completo italiano: $3.570 con IVA ($3.000 neto), en Platos, con el grupo «Agregados».
    completo = await producto('Completo italiano', { precio: 3570, categoriaId: platos, gruposModificadores: [agregados.id] });
    // El costo de ventas de los platos va a una cuenta propia, para ver que el costo de los insumos cae en la categoría del plato.
    cuentaPlatos = (await ok('POST', '/contabilidad/cuentas', { codigo: '5.1.01.010', nombre: 'Costo de platos', tipo: 'costo', imputable: true, exigeAuxiliar: null })).id;
    await ok('PUT', '/contabilidad/determinacion', { clave: 'costo_ventas', referenciaId: platos, cuentaId: cuentaPlatos });
    turnoId = (await ok('POST', `/cajas/${cajaId}/turnos`, { fondoInicial: 10_000 })).id;
  });
  afterAll(async () => {
    await ctx?.cerrar();
  });

  /* ------------------------------------------------------------------ recetas */

  it('receta de venta: versión 1 con su costo estándar, margen y validaciones', async () => {
    const r = await ctx.http('PUT', `/recetas/${completo}`, {
      token: t,
      cuerpo: {
        modo: 'venta', rendimiento: 1, nota: 'Receta de la casa',
        insumos: [
          { productoId: pan, cantidad: 1 },
          { productoId: vienesa, cantidad: 1 },
          { productoId: palta, cantidad: 0.05 },
          // 40 g útiles de tomate con 20 % de merma: se consumen 50 g.
          { productoId: tomate, cantidad: 0.04, mermaPct: 20 },
        ],
      },
    });
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(200);
    // 150 + 300 + 0,05 × 6.000 + 0,05 × 1.800 = 840.
    expect(r.cuerpo.receta).toMatchObject({ version: 1, modo: 'venta', rendimiento: 1, costoEstandar: 840, costoActual: 840, margenEstandar: 2160, margenEstandarPct: 72 });
    expect(r.cuerpo.receta.insumos[3]).toMatchObject({ consumoPorUnidad: 0.05, costoUnitario: 1800, costoLinea: 90, origenCosto: 'promedio' });
    expect(r.cuerpo.receta.insumos.reduce((t: number, i: any) => t + i.pctCosto, 0)).toBeCloseTo(100, 0);
    expect(r.cuerpo.versiones).toHaveLength(1);
    expect(r.cuerpo.producto).toMatchObject({ precioNeto: 3000 });

    const lista = await get('/recetas?modo=venta');
    expect(lista).toHaveLength(1);
    expect(lista[0]).toMatchObject({ producto: { id: completo }, costoEstandar: 840, precioNeto: 3000, margenActualPct: 72 });
    expect((await get('/recetas?buscar=italiano')).map((x: any) => x.producto.id)).toEqual([completo]);
    expect((await get('/productos?buscar=completo')).datos[0].conReceta).toBe(true);
    expect((await get(`/productos/${completo}`)).receta).toEqual({ modo: 'venta', costoEstandar: 840, costoActual: 840 });
    expect((await get(`/productos/${pan}`)).receta).toBeNull();
    expect((await get(`/recetas/${pan}/donde-se-usa`))[0]).toMatchObject({ producto: { id: completo }, cantidad: 1, consumoPorUnidad: 1 });

    // Un servicio no tiene receta; un insumo repetido o el mismo producto no se aceptan.
    const servicio = (await ok('POST', '/productos', { nombre: 'Descorche', tipo: 'servicio', precio: 3000 })).id;
    const put = (id: string, insumos: unknown[], modo = 'venta') => ctx.http('PUT', `/recetas/${id}`, { token: t, cuerpo: { modo, rendimiento: 1, insumos } });
    expect((await put(servicio, [{ productoId: pan, cantidad: 1 }])).estado).toBe(400);
    expect((await put(completo, [{ productoId: pan, cantidad: 1 }, { productoId: pan, cantidad: 2 }])).estado).toBe(400);
    expect((await put(completo, [{ productoId: completo, cantidad: 1 }])).estado).toBe(400);
    // Un plato con receta de venta no es insumo de otra receta.
    expect((await put(pebre, [{ productoId: completo, cantidad: 1 }], 'produccion')).cuerpo.mensaje).toMatch(/receta de venta/);
  });

  it('modificadores con insumos: «Palta» agrega 30 g de palta', async () => {
    const m = await ok('PUT', `/recetas/modificadores/${opcionPalta}`, { insumos: [{ productoId: palta, cantidad: 0.03 }] });
    expect(m).toMatchObject({ nombre: 'Palta', grupo: { nombre: 'Agregados' }, insumos: [{ producto: { id: palta }, cantidad: 0.03 }] });
    expect((await get('/recetas/modificadores')).find((x: any) => x.id === opcionPalta).insumos).toHaveLength(1);
  });

  /* ------------------------------------------------------------------ venta, devolución, costo y margen */

  it('vender un plato con receta descuenta sus insumos (no el plato), con el plato en el kardex de cada insumo', async () => {
    ventaId = randomUUID();
    // 2 completos con palta ($4.570 c/u) y 1 sin agregados ($3.570).
    await ok('POST', '/ventas', {
      id: ventaId, cajaId,
      lineas: [{ productoId: completo, cantidad: 2, modificadores: [opcionPalta] }, { productoId: completo, cantidad: 1 }],
      pagos: [{ medio: 'debito', monto: 12_710 }],
    });
    expect(await stock(completo)).toBe(0);
    expect(await kardex(completo)).toHaveLength(0);
    expect(await stock(pan)).toBe(97);
    expect(await stock(vienesa)).toBe(97);
    // Palta: 2 × (0,05 + 0,03) + 1 × 0,05 = 0,21.
    expect(await stock(palta)).toBeCloseTo(4.79, 3);
    expect(await stock(tomate)).toBeCloseTo(9.85, 3);
    const [ultimo] = await kardex(pan);
    expect(ultimo).toMatchObject({ tipo: 'venta', cantidad: -1, costoUnitario: 150, productoVenta: { id: completo, nombre: 'Completo italiano' } });
  });

  it('la devolución reingresa los insumos de la línea con el costo de la venta', async () => {
    const r = await ok('POST', `/ventas/${ventaId}/devoluciones`, { id: randomUUID(), motivo: 'Se equivocó de pedido', medio: 'debito', lineas: [{ linea: 2, cantidad: 1 }] });
    expect(r.total).toBe(3570);
    expect(await stock(pan)).toBe(98);
    expect(await stock(palta)).toBeCloseTo(4.84, 3);
    expect(await stock(completo)).toBe(0);
    const [ultimo] = await kardex(tomate);
    expect(ultimo).toMatchObject({ tipo: 'devolucion', cantidad: 0.05, costoUnitario: 1800, productoVenta: { id: completo } });
    // La devolución contabiliza el reverso del costo en la categoría del plato.
    const [a] = await asientos('devolucion', r.id);
    expect(lineaDe(a, cuentaPlatos)).toEqual([expect.objectContaining({ debe: 0, haber: 840 })]);
  });

  it('costo de ventas: el cierre del turno lleva la suma de los insumos en la categoría del plato, y sale del inventario de insumos', async () => {
    const informe = await get(`/turnos/${turnoId}/informe`);
    await ok('POST', `/turnos/${turnoId}/cerrar`, { declarado: Object.fromEntries(informe.porMedio.map((m: any) => [m.medio, m.esperado])) });
    const [a] = await asientos('turno', turnoId);
    // 3 × 840 + 2 × 0,03 × 6.000 = 2.880.
    expect(lineaDe(a, cuentaPlatos)).toEqual([expect.objectContaining({ debe: 2880, haber: 0 })]);
    const inventarioInsumos = a.lineas.find((l: any) => l.cuenta.nombre === 'Inventario de insumos');
    expect(inventarioInsumos).toMatchObject({ debe: 0, haber: 2880 });
    expect(a.lineas.reduce((t: number, l: any) => t + l.debe - l.haber, 0)).toBe(0);
  });

  it('margen por producto: el costo del plato es el de sus insumos', async () => {
    const m = await get(`/reportes/margen-productos?desde=${hoy}&hasta=${hoy}`);
    const fila = m.datos.find((x: any) => x.productoId === completo);
    // Venta neta: 9.140 / 1,19 = 7.681 (2 con palta), menos nada: la devuelta era la línea 2.
    expect(fila).toMatchObject({ unidades: 2, costo: 2040, conReceta: true });
    expect(m.datos.filter((x: any) => x.productoId !== completo)).toHaveLength(0);
  });

  /* ------------------------------------------------------------------ producción */

  it('receta de producción y ciclos: el pebre usa tomate; el tomate no puede usar pebre', async () => {
    const r = await ok('PUT', `/recetas/${pebre}`, {
      modo: 'produccion', rendimiento: 5,
      insumos: [{ productoId: tomate, cantidad: 2, mermaPct: 10 }, { productoId: cebolla, cantidad: 1 }],
    });
    // (2 / 0,9 × 1.800 + 1.000) / 5 = 1.000 por kilo.
    expect(r.receta).toMatchObject({ modo: 'produccion', costoEstandar: 1000 });
    const ciclo = await ctx.http('PUT', `/recetas/${tomate}`, { token: t, cuerpo: { modo: 'produccion', rendimiento: 1, insumos: [{ productoId: pebre, cantidad: 1 }] } });
    expect(ciclo.estado).toBe(400);
    expect(ciclo.cuerpo.mensaje).toBe('La receta forma un ciclo: Tomate → Pebre → Tomate');
    // Una receta de venta no se produce.
    expect((await ctx.http('POST', '/produccion/ordenes', { token: t, cuerpo: { productoId: completo, sucursalId, cantidad: 1 } })).estado).toBe(400);
  });

  it('una orden de 5 KG de pebre consume los insumos reales y deja el pebre a su costo real, con su asiento y su variación', async () => {
    const sim = await ok('POST', '/produccion/ordenes/simular', { productoId: pebre, sucursalId, cantidad: 5 });
    expect(sim).toMatchObject({ costoEstandarUnitario: 1000, costoEstandar: 5000 });
    const o = await ok('POST', '/produccion/ordenes', { productoId: pebre, sucursalId, cantidad: 5 });
    ordenId = o.id;
    expect(o).toMatchObject({ estado: 'planificada', numero: 1, cantidadPlanificada: 5, costoEstandar: 5000, costoReal: null });
    expect(o.consumos.map((c: any) => [c.producto.id, c.cantidadTeorica, c.costoEstandarUnitario])).toEqual([[tomate, 2.222, 1800], [cebolla, 1, 1000]]);
    // Planificar no mueve stock.
    expect(await stock(tomate)).toBeCloseTo(9.9, 3);
    expect((await ok('POST', `/produccion/ordenes/${ordenId}/iniciar`)).estado).toBe('en_proceso');
    expect((await ctx.http('POST', `/produccion/ordenes/${ordenId}/terminar`, { token: t, cuerpo: { cantidadProducida: 0, consumos: [] } })).estado).toBe(400);
    expect((await ctx.http('POST', `/produccion/ordenes/${ordenId}/terminar`, { token: t, cuerpo: { cantidadProducida: 1, consumos: [{ productoId: tomate, cantidadReal: -1 }] } })).estado).toBe(400);

    // Se usó más tomate (2,5 kg) y salieron 4,5 kg. La cebolla, sin indicar, se toma con la teórica.
    const fin = await ok('POST', `/produccion/ordenes/${ordenId}/terminar`, { cantidadProducida: 4.5, consumos: [{ productoId: tomate, cantidadReal: 2.5 }] });
    expect(fin).toMatchObject({
      estado: 'terminada', cantidadProducida: 4.5, costoReal: 5500, costoEstandarProducido: 4500, variacion: 1000, costoRealUnitario: 1222.22,
      variaciones: { consumo: 500, precio: 0, rendimiento: 500 }, advertencias: [],
    });
    expect(fin.consumos[0]).toMatchObject({ cantidadReal: 2.5, costoUnitario: 1800, costoReal: 4500, variacionConsumo: 500 });
    expect(await stock(tomate)).toBeCloseTo(7.4, 3);
    expect(await stock(cebolla)).toBe(9);
    expect(await stock(pebre)).toBe(4.5);
    expect((await get(`/productos/${pebre}`)).costoPromedio).toBeCloseTo(1222.2222, 3);
    expect((await kardex(pebre))[0]).toMatchObject({ tipo: 'produccion_ingreso', cantidad: 4.5 });
    expect((await kardex(tomate))[0]).toMatchObject({ tipo: 'produccion_consumo', cantidad: -2.5 });

    // Asiento: Debe inventario de mercaderías (Elaborados) / Haber inventario de insumos, por el costo real; cuadra.
    const a = await get(`/contabilidad/asientos/${fin.asientoId}`);
    expect(a.lineas).toEqual([
      expect.objectContaining({ debe: 5500, haber: 0, cuenta: expect.objectContaining({ nombre: 'Inventario de mercaderías' }) }),
      expect.objectContaining({ debe: 0, haber: 5500, cuenta: expect.objectContaining({ nombre: 'Inventario de insumos' }) }),
    ]);
    // Terminada, no se anula ni se vuelve a terminar.
    expect((await ctx.http('POST', `/produccion/ordenes/${ordenId}/anular`, { token: t, cuerpo: {} })).estado).toBe(409);
    expect((await ctx.http('POST', `/produccion/ordenes/${ordenId}/terminar`, { token: t, cuerpo: { cantidadProducida: 1 } })).estado).toBe(409);

    const v = await get(`/produccion/variaciones?desde=${hoy}&hasta=${hoy}`);
    expect(v.filas).toEqual([
      expect.objectContaining({ producto: expect.objectContaining({ id: pebre }), ordenes: 1, costoEstandar: 4500, costoReal: 5500, variacion: 1000, variacionPct: 22.2, consumo: 500, precio: 0, rendimiento: 500, rendimientoPct: 90, sentido: 'desfavorable' }),
    ]);
    expect(v.totales).toMatchObject({ variacion: 1000, sentido: 'desfavorable' });

    // Una orden planificada se anula sin efectos.
    const otra = await ok('POST', '/produccion/ordenes', { productoId: pebre, sucursalId, cantidad: 1 });
    expect((await ok('POST', `/produccion/ordenes/${otra.id}/anular`, { motivo: 'No hubo tomate' })).estado).toBe('anulada');
    expect((await get('/produccion/ordenes?estado=terminada')).map((x: any) => x.id)).toEqual([ordenId]);
  });

  it('versiones: el completo pasa a usar pebre (versión 2) y descuenta el pebre al venderlo; lo pasado no cambia', async () => {
    const antes = (await get(`/reportes/margen-productos?desde=${hoy}&hasta=${hoy}`)).datos.find((x: any) => x.productoId === completo).costo;
    const r = await ok('PUT', `/recetas/${completo}`, {
      modo: 'venta', rendimiento: 1,
      insumos: [{ productoId: pan, cantidad: 1 }, { productoId: vienesa, cantidad: 1 }, { productoId: palta, cantidad: 0.05 }, { productoId: tomate, cantidad: 0.04, mermaPct: 20 }, { productoId: pebre, cantidad: 0.02 }],
    });
    // 840 + 0,02 × 1.222,22 = 864,44.
    expect(r.receta).toMatchObject({ version: 2, costoEstandar: 864.44 });
    expect(r.versiones.map((x: any) => [x.version, x.vigente, x.costoEstandar])).toEqual([[2, true, 864.44], [1, false, 840]]);
    expect(r.versiones[1].desactivadaEn).not.toBeNull();
    expect(r.arbol.find((n: any) => n.producto.id === pebre).hijos.map((h: any) => h.producto.id)).toEqual([tomate, cebolla]);
    // Lo ya vendido conserva su costo.
    expect((await get(`/reportes/margen-productos?desde=${hoy}&hasta=${hoy}`)).datos.find((x: any) => x.productoId === completo).costo).toBe(antes);

    const turno = (await ok('POST', `/cajas/${cajaId}/turnos`, { fondoInicial: 0 })).id;
    await ok('POST', '/ventas', { id: randomUUID(), cajaId, lineas: [{ productoId: completo, cantidad: 1 }], pagos: [{ medio: 'debito', monto: 3570 }] });
    expect(await stock(pebre)).toBeCloseTo(4.48, 3);
    expect((await kardex(pebre))[0]).toMatchObject({ tipo: 'venta', cantidad: -0.02, productoVenta: { id: completo } });
    const informe = await get(`/turnos/${turno}/informe`);
    await ok('POST', `/turnos/${turno}/cerrar`, { declarado: Object.fromEntries(informe.porMedio.map((m: any) => [m.medio, m.esperado])) });

    // Recalcular congela el estándar con los costos de hoy (sin cambios: ya estaba al día).
    const rc = await ok('POST', '/recetas/recalcular');
    expect(rc.actualizadas).toBe(2);
    expect(rc.recetas.find((x: any) => x.producto.id === completo)).toMatchObject({ anterior: 864.44, nuevo: 864.44, variacion: 0 });

    // Desactivar la receta: el producto vuelve a descontar su propio stock.
    expect((await ctx.http('DELETE', `/recetas/${completo}`, { token: t })).estado).toBe(204);
    expect((await get(`/recetas/${completo}`)).receta).toBeNull();
    expect((await ctx.http('DELETE', `/recetas/${completo}`, { token: t })).estado).toBe(404);
  });

  it('permisos: el contador ve recetas pero no las edita; el cajero no las ve; bodega opera la producción', async () => {
    const contador = (await invitar(ctx, t, { rol: 'Contador' })).tokens.accessToken;
    const cajero = (await invitar(ctx, t, { rol: 'Cajero' })).tokens.accessToken;
    const bodega = (await invitar(ctx, t, { rol: 'Bodega' })).tokens.accessToken;
    expect((await ctx.http('GET', '/recetas', { token: contador })).estado).toBe(200);
    expect((await ctx.http('GET', '/produccion/ordenes', { token: contador })).estado).toBe(200);
    expect((await ctx.http('POST', '/recetas/recalcular', { token: contador })).estado).toBe(403);
    expect((await ctx.http('GET', '/recetas', { token: cajero })).estado).toBe(403);
    expect((await ctx.http('GET', '/produccion/ordenes', { token: cajero })).estado).toBe(403);
    expect((await ctx.http('POST', '/produccion/ordenes', { token: bodega, cuerpo: { productoId: pebre, sucursalId, cantidad: 1 } })).estado).toBe(201);
    expect((await ctx.http('GET', '/recetas', { token: bodega })).estado).toBe(403);
  });

  it('RLS: otra empresa no ve las recetas ni las órdenes', async () => {
    const otra = (await registrarEmpresa(ctx, { rubro: 'restaurante' })).tokens.accessToken;
    expect(await get('/recetas', otra)).toEqual([]);
    expect((await ctx.http('GET', `/recetas/${pebre}`, { token: otra })).estado).toBe(404);
    expect((await ctx.http('GET', `/produccion/ordenes/${ordenId}`, { token: otra })).estado).toBe(404);
    expect(await get('/produccion/ordenes', otra)).toEqual([]);
    expect((await ctx.http('PUT', `/recetas/${pebre}`, { token: otra, cuerpo: { modo: 'produccion', rendimiento: 1, insumos: [{ productoId: tomate, cantidad: 1 }] } })).estado).toBe(404);
  });

  /* ------------------------------------------------------------------ compras sugeridas */

  describe('compras sugeridas', () => {
    let tm: string;
    let suc: string;
    let molino: string;
    let granja: string;
    let harina: string;
    let huevo: string;

    beforeAll(async () => {
      const d = await registrarEmpresa(ctx, { razonSocial: 'Panadería Sugerida SpA', rubro: 'minimarket' });
      tm = d.tokens.accessToken;
      suc = (await get('/sucursales', tm))[0].id;
      molino = (await ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial: 'Molino del Sur Ltda.' }, tm)).id;
      granja = (await ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial: 'Granja Los Aromos' }, tm)).id;
      harina = (await ok('POST', '/productos', { nombre: 'Harina', tipo: 'pesable', unidad: 'KG', precio: 0, stockMinimo: 2 }, tm)).id;
      huevo = (await ok('POST', '/productos', { nombre: 'Huevo', precio: 0 }, tm)).id;
      const masa = (await ok('POST', '/productos', { nombre: 'Masa', unidad: 'KG', precio: 0 }, tm)).id;
      await ok('PUT', `/recetas/${masa}`, { modo: 'produccion', rendimiento: 1, insumos: [{ productoId: harina, cantidad: 2 }] }, tm);
      // 30 kg de harina del molino a $1.000; se botan 28 (1 kg al día en 28 días): quedan 2.
      const oc = await ok('POST', '/ordenes-compra', { proveedorId: molino, sucursalId: suc, lineas: [{ productoId: harina, cantidad: 30, costoUnitario: 1000 }] }, tm);
      await ok('POST', `/ordenes-compra/${oc.id}/recepciones`, { lineas: [{ productoId: harina, cantidad: 30 }] }, tm);
      await ok('POST', '/stock/movimientos', { productoId: harina, sucursalId: suc, tipo: 'merma', cantidad: 28, motivo: 'Humedad' }, tm);
      // En camino: 4 kg aprobados y no recibidos. Comprometido: una orden de 3 kg de masa (6 kg de harina).
      await ok('POST', '/ordenes-compra', { proveedorId: molino, sucursalId: suc, lineas: [{ productoId: harina, cantidad: 4, costoUnitario: 1000 }] }, tm);
      await ok('POST', '/produccion/ordenes', { productoId: masa, sucursalId: suc, cantidad: 3 }, tm);
      // Huevos: 10 ingresados sin proveedor, 9 botados (queda 1).
      await ok('POST', '/stock/movimientos', { productoId: huevo, sucursalId: suc, tipo: 'ingreso', cantidad: 10, costoUnitario: 200 }, tm);
      await ok('POST', '/stock/movimientos', { productoId: huevo, sucursalId: suc, tipo: 'merma', cantidad: 9, motivo: 'Quebrados' }, tm);
    });

    it('sugiere con el consumo histórico, lo comprometido en producción, lo que viene en camino y el mínimo, agrupado por proveedor', async () => {
      const r = await get(`/produccion/compras-sugeridas?sucursalId=${suc}&dias=14&historico=28`, tm);
      expect(r.grupos.map((g: any) => g.proveedor?.razonSocial ?? null)).toEqual(['Molino del Sur Ltda.', null]);
      // Harina: 1 × 14 + 6 + 2 − 2 − 4 = 16 kg.
      expect(r.grupos[0].filas).toEqual([
        expect.objectContaining({
          producto: expect.objectContaining({ id: harina }), stock: 2, stockMinimo: 2, consumoDiario: 1, diasCobertura: 2, comprometido: 6, enCamino: 4, necesidad: 16, sugerido: 16,
          costoUnitario: 1000, costoEstimado: 16_000,
        }),
      ]);
      // Huevo: 9 / 28 × 14 − 1 = 3,5 → 4 unidades.
      expect(r.grupos[1].filas[0]).toMatchObject({ producto: { id: huevo }, sugerido: 4, costoUnitario: 200, costoEstimado: 800, proveedor: null });
      expect(r.total).toBe(16_800);
      // La masa es un elaborado: no se compra.
      expect(r.grupos.flatMap((g: any) => g.filas).map((f: any) => f.producto.nombre)).not.toContain('Masa');
    });

    it('crear las órdenes las agrupa por proveedor y pasa por el presupuesto (C8.1)', async () => {
      const anio = Number(hoy.slice(0, 4));
      const mes = Number(hoy.slice(5, 7));
      const det = await get('/contabilidad/determinacion', tm);
      const inventario = det.find((f: any) => f.clave === 'inventario' && !f.referencia).cuenta.id;
      const p = await ok('POST', '/presupuestos', { anio, nombre: 'Original', origen: 'vacio', control: 'bloquear' }, tm);
      await ok('PUT', `/presupuestos/${p.id}/lineas`, [{ cuentaId: inventario, centroCostoId: null, meses: Array.from({ length: 12 }, (_, i) => (i + 1 === mes ? 1000 : 0)) }], tm);
      await ok('POST', `/presupuestos/${p.id}/aprobar`, undefined, tm);

      const r = await ctx.http('POST', '/produccion/compras-sugeridas/ordenes', {
        token: tm,
        cuerpo: {
          sucursalId: suc,
          lineas: [
            { productoId: harina, proveedorId: molino, cantidad: 16, costoUnitario: 1000 },
            { productoId: huevo, proveedorId: granja, cantidad: 4, costoUnitario: 200 },
          ],
        },
      });
      expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
      expect(r.cuerpo.ordenes.map((o: any) => [o.proveedor.id, o.neto, o.estado, o.excedePresupuesto, o.motivoPorAprobar])).toEqual([
        [molino, 16_000, 'por_aprobar', true, 'Excede el presupuesto'],
        [granja, 800, 'por_aprobar', true, 'Excede el presupuesto'],
      ]);
      // Un producto repetido para el mismo proveedor no se acepta, y nada se crea si una orden falla.
      const repetido = await ctx.http('POST', '/produccion/compras-sugeridas/ordenes', {
        token: tm,
        cuerpo: { sucursalId: suc, lineas: [{ productoId: huevo, proveedorId: granja, cantidad: 1, costoUnitario: 1 }, { productoId: huevo, proveedorId: granja, cantidad: 2, costoUnitario: 1 }] },
      });
      expect(repetido.estado).toBe(400);
      const antes = (await get('/ordenes-compra', tm)).length;
      const falla = await ctx.http('POST', '/produccion/compras-sugeridas/ordenes', {
        token: tm,
        cuerpo: { sucursalId: suc, lineas: [{ productoId: huevo, proveedorId: granja, cantidad: 1, costoUnitario: 1 }, { productoId: harina, proveedorId: randomUUID(), cantidad: 1, costoUnitario: 1 }] },
      });
      expect(falla.estado).toBe(404);
      expect((await get('/ordenes-compra', tm)).length).toBe(antes);
    });
  });
});
