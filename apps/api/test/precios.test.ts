import { randomUUID } from 'node:crypto';
import { calcularCobro, calcularTotales, ContextoPrecios, momentoEnChile, netoDesdeBruto, preciar } from '@erpia/dominio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile, sumarDias } from '../src/comun/fechas';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

/** Listas de precios, precios por cantidad, promociones y cambio masivo por la API (hito M1). La venta está en precios-venta.test.ts. */
describe('precios', () => {
  let ctx: Contexto;
  let t: string;
  let cajero: string;
  /** Edita precios, pero no ve costos. */
  let preciador: string;
  let tenantId: string;
  let sucursalId: string;
  let cajaId: string;
  const hoy = hoyEnChile();
  const cat: Record<string, string> = {};
  const p: Record<string, string> = {};

  const sql = async <T = any>(texto: string, params: unknown[] = []) => (await ctx.db.pg.query<T>(texto, params)).rows;
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown, token = t) => {
    const r = await ctx.http(metodo, ruta, { token, cuerpo });
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const falla = async (estado: number, metodo: string, ruta: string, cuerpo?: unknown, token = t) => {
    const r = await ctx.http(metodo, ruta, { token, cuerpo });
    expect(r.estado, `${metodo} ${ruta} ${JSON.stringify(r.cuerpo)}`).toBe(estado);
    return r.cuerpo as { mensaje: string; errores?: Record<string, string[]> };
  };
  const auditoria = async (entidad: string, accion: string) =>
    sql(`SELECT entidad_id, cambios FROM audit_logs WHERE tenant_id = $1 AND entidad = $2 AND accion = $3 ORDER BY id DESC`, [tenantId, entidad, accion]);
  const vender = async (lineas: Record<string, unknown>[], total: number, extra: Record<string, unknown> = {}) => {
    const { efectivoACobrar } = calcularCobro(total, 0);
    return ok('POST', '/ventas', { id: randomUUID(), cajaId, lineas, pagos: efectivoACobrar ? [{ medio: 'efectivo', monto: efectivoACobrar }] : [], totalMostrado: total, ...extra });
  };
  const devolver = (ventaId: string, lineas: { linea: number; cantidad: number }[], reingresaStock = true) =>
    ok('POST', `/ventas/${ventaId}/devoluciones`, { id: randomUUID(), cajaId, motivo: 'Cambio de opinión', medio: 'transferencia', reingresaStock, lineas });
  const promocion = (o: Record<string, unknown>) => ok('POST', '/precios/promociones', { nombre: 'Promoción', alcance: 'todo', desde: hoy, ...o });

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { rubro: 'minimarket' });
    t = d.tokens.accessToken;
    tenantId = d.tenantId;
    cajero = (await invitar(ctx, t, { rol: 'Cajero' })).tokens.accessToken;
    await ok('POST', '/roles', { nombre: 'Precios', permisos: ['precios.editar'] });
    preciador = (await invitar(ctx, t, { rol: 'Precios' })).tokens.accessToken;
    const [sucursal] = await ok('GET', '/sucursales');
    sucursalId = sucursal.id;
    cajaId = sucursal.cajas[0].id;
    cat.bebidas = (await ok('POST', '/categorias', { nombre: 'Bebestibles M1' })).id;
    cat.jugos = (await ok('POST', '/categorias', { nombre: 'Jugos M1', padreId: cat.bebidas })).id;
    cat.quesos = (await ok('POST', '/categorias', { nombre: 'Quesos M1' })).id;
    const producto = async (nombre: string, precio: number, categoriaId: string, costo: number, extra: Record<string, unknown> = {}) => {
      p[nombre] = (await ok('POST', '/productos', { nombre, precio, categoriaId, ...extra })).id;
      if (costo) await ok('POST', '/stock/movimientos', { productoId: p[nombre], sucursalId, tipo: 'ingreso', cantidad: 200, costoUnitario: costo });
    };
    await producto('Cola', 1000, cat.bebidas, 500);
    await producto('Néctar', 1190, cat.jugos, 700);
    await producto('Gauda', 11_900, cat.quesos, 6000, { tipo: 'pesable', unidad: 'KG' });
    await producto('Vino', 5950, cat.bebidas, 2000);
    await producto('Sin costo', 990, cat.quesos, 0);
    await ok('POST', `/cajas/${cajaId}/turnos`, { fondoInicial: 0 });
  });
  afterAll(async () => {
    await ctx?.cerrar();
  });

  /* ------------------------------------------------------------------ listas */

  describe('listas', () => {
    let mayorista: string;

    it('se crean con ajustes por categoría, sin repetir nombre, y crear dos veces con el mismo id no duplica', async () => {
      const id = randomUUID();
      const cuerpo = { id, nombre: 'Mayorista', ajustePorcentaje: -10, redondeo: 10, categorias: [{ categoriaId: cat.bebidas, ajustePorcentaje: -20 }] };
      const lista = await ok('POST', '/precios/listas', cuerpo);
      expect(lista).toMatchObject({ id, nombre: 'Mayorista', ajustePorcentaje: -10, redondeo: 10, activa: true, clientes: 0, sucursales: 0, preciosPropios: 0 });
      expect(lista.categorias).toEqual([{ categoriaId: cat.bebidas, nombre: 'Bebestibles M1', ajustePorcentaje: -20 }]);
      expect(await ok('POST', '/precios/listas', cuerpo)).toEqual(lista);
      // Varias veces: en PostgreSQL las peticiones se cruzan en puntos distintos.
      for (let i = 0; i < 15; i++) {
        const doble = { id: randomUUID(), nombre: 'Doble clic' };
        const [uno, ...otros] = await Promise.all([1, 2, 3].map(() => ok('POST', '/precios/listas', doble)));
        for (const otro of otros) expect(otro).toEqual(uno);
        await ok('DELETE', `/precios/listas/${doble.id}`);
      }
      mayorista = id;

      expect((await falla(409, 'POST', '/precios/listas', { nombre: 'MAYORISTA' })).mensaje).toContain('Ya tienes una lista');
      expect((await falla(400, 'POST', '/precios/listas', { nombre: 'X1', ajustePorcentaje: -100 })).errores).toHaveProperty('ajustePorcentaje');
      expect((await falla(400, 'POST', '/precios/listas', { nombre: 'X1', redondeo: 7 })).errores).toHaveProperty('redondeo');
      const repetida = { categoriaId: cat.jugos, ajustePorcentaje: 5 };
      await falla(400, 'POST', '/precios/listas', { nombre: 'X1', categorias: [repetida, repetida] });
      await falla(400, 'POST', '/precios/listas', { nombre: 'X1', categorias: [{ ...repetida, categoriaId: randomUUID() }] });
      expect(await ok('GET', '/precios/listas')).toHaveLength(1);
    });

    it('el precio sale del precio propio, del ajuste de la categoría (o una superior) o del general', async () => {
      const puestos = await ok('PUT', `/precios/listas/${mayorista}/productos`, { productos: [{ productoId: p.Vino, precio: 4500 }, { productoId: p['Sin costo'], precio: null }] });
      expect(puestos).toEqual({ cambiados: 1, version: expect.any(String) });
      const { datos, total } = await ok('GET', `/precios/listas/${mayorista}/productos`);
      expect(total).toBe(5);
      const de = (nombre: string) => datos.find((x: any) => x.nombre === nombre);
      expect(de('Cola')).toMatchObject({ precio: 1000, precioLista: 800, precioPropio: null, costo: 500, categoria: 'Bebestibles M1' });
      // Néctar está en una subcategoría: 1.190 - 20 % = 952, al $10 más cercano.
      expect(de('Néctar')).toMatchObject({ precio: 1190, precioLista: 950 });
      expect(de('Gauda')).toMatchObject({ precio: 11_900, precioLista: 10_710 });
      // Neto 4.500 / 1,19 = 3.782; menos 2.000 de costo: 47,1 %.
      expect(de('Vino')).toMatchObject({ precioLista: 4500, precioPropio: 4500, costo: 2000, margenPct: 47.1 });
      // Sin costo conocido no hay margen que mostrar.
      expect(de('Sin costo')).toMatchObject({ precioLista: 890, costo: null, margenPct: null });

      expect((await ok('GET', `/precios/listas/${mayorista}/productos?soloPropios=true`)).datos.map((x: any) => x.nombre)).toEqual(['Vino']);
      expect((await ok('GET', `/precios/listas/${mayorista}/productos?categoriaId=${cat.bebidas}`)).total).toBe(3);
      expect((await ok('GET', `/precios/listas/${mayorista}/productos?buscar=nectar`)).datos.map((x: any) => x.id)).toEqual([p['Néctar']]);
      expect(await ok('GET', `/precios/listas/${mayorista}/productos?limite=2&desde=4`)).toMatchObject({ total: 5, datos: [{ nombre: 'Vino' }] });
      expect(datos[0]).toHaveProperty('costo');
      expect((await ok('GET', `/precios/listas/${mayorista}/productos`, undefined, preciador)).datos[0]).not.toHaveProperty('costo');
    });

    it('guardar precios valida todo antes de escribir y audita solo lo que cambió', async () => {
      const ruta = `/precios/listas/${mayorista}/productos`;
      await falla(400, 'PUT', ruta, { productos: [{ productoId: p.Cola, precio: 700 }, { productoId: randomUUID(), precio: 1 }] });
      await falla(400, 'PUT', ruta, { productos: [{ productoId: p.Cola, precio: 700 }, { productoId: p.Cola, precio: 800 }] });
      await falla(400, 'PUT', ruta, { productos: [{ productoId: p.Cola, precio: -1 }] });
      expect((await ok('GET', `/precios/listas/${mayorista}`)).preciosPropios).toBe(1);
      expect(await ok('PUT', ruta, { productos: [{ productoId: p.Cola, precio: 700 }, { productoId: p.Vino, precio: 4500 }] })).toEqual({ cambiados: 1, version: expect.any(String) });
      const [ultima] = await auditoria('lista_precios', 'cambiar_precios');
      expect(ultima.cambios).toMatchObject({ lista: 'Mayorista', productos: 1 });
      expect(Object.entries(ultima.cambios).find(([k]) => k.endsWith('Cola'))![1]).toEqual({ antes: null, despues: 700 });
      expect(await ok('PUT', ruta, { productos: [{ productoId: p.Cola, precio: null }] })).toEqual({ cambiados: 1, version: expect.any(String) });
      expect(await ok('PUT', ruta, { productos: [{ productoId: p.Cola, precio: null }] })).toEqual({ cambiados: 0, version: expect.any(String) });
    });

    it('editar cambia solo lo que se envía', async () => {
      const editada = await ok('PATCH', `/precios/listas/${mayorista}`, { ajustePorcentaje: -5 });
      expect(editada).toMatchObject({ nombre: 'Mayorista', ajustePorcentaje: -5, redondeo: 10, categorias: [{ categoriaId: cat.bebidas }] });
      expect((await ok('PATCH', `/precios/listas/${mayorista}`, { categorias: [] })).categorias).toEqual([]);
      const [cambio] = await auditoria('lista_precios', 'editar');
      expect(cambio.cambios).toEqual({ categorias: { antes: ['Bebestibles M1: -20 %'], despues: [] } });
      await ok('PATCH', `/precios/listas/${mayorista}`, { ajustePorcentaje: -10, categorias: [{ categoriaId: cat.bebidas, ajustePorcentaje: -20 }] });
      await falla(404, 'PATCH', `/precios/listas/${randomUUID()}`, { nombre: 'Otra' });
    });

    it('asignarla a un cliente o a una sucursal exige editar precios', async () => {
      const nuevo = { rut: '76.086.428-5', razonSocial: 'Almacén Don Pepe' };
      await falla(403, 'POST', '/clientes', { ...nuevo, listaPrecioId: mayorista }, cajero);
      const cliente = await ok('POST', '/clientes', nuevo, cajero);
      expect(cliente.listaPrecioId).toBeNull();
      await falla(403, 'PATCH', `/clientes/${cliente.id}`, { listaPrecioId: mayorista }, cajero);
      expect((await ok('PATCH', `/clientes/${cliente.id}`, { listaPrecioId: mayorista })).listaPrecioId).toBe(mayorista);
      expect((await auditoria('cliente', 'editar'))[0].cambios).toEqual({ listaPrecios: { antes: null, despues: 'Mayorista' } });
      // El cajero sigue editando los demás datos, aunque su formulario devuelva la misma lista.
      expect((await ok('PATCH', `/clientes/${cliente.id}`, { telefono: '+56 9 1234 5678', listaPrecioId: mayorista }, cajero)).listaPrecioId).toBe(mayorista);
      await falla(403, 'PATCH', `/clientes/${cliente.id}`, { listaPrecioId: null }, cajero);
      expect((await ok('GET', `/clientes/${cliente.id}`, undefined, cajero)).listaPrecioId).toBe(mayorista);

      const inactiva = await ok('POST', '/precios/listas', { nombre: 'Vieja', activa: false });
      await falla(400, 'PATCH', `/clientes/${cliente.id}`, { listaPrecioId: inactiva.id });
      await falla(400, 'PATCH', `/clientes/${cliente.id}`, { listaPrecioId: randomUUID() });

      await ok('POST', '/roles', { nombre: 'Configura', permisos: ['configuracion.editar'] });
      const configura = (await invitar(ctx, t, { rol: 'Configura' })).tokens.accessToken;
      await falla(403, 'PATCH', `/sucursales/${sucursalId}`, { listaPrecioId: mayorista }, configura);
      expect(await ok('PATCH', `/sucursales/${sucursalId}`, { comuna: 'Ñuñoa' }, configura)).toMatchObject({ comuna: 'Ñuñoa', listaPrecioId: null });
      expect(await ok('PATCH', `/sucursales/${sucursalId}`, { listaPrecioId: mayorista })).toMatchObject({ listaPrecioId: mayorista });
      expect((await ok('GET', '/sucursales'))[0].listaPrecioId).toBe(mayorista);
      expect(await ok('GET', `/precios/listas/${mayorista}`)).toMatchObject({ clientes: 1, sucursales: 1 });
      await ok('PATCH', `/sucursales/${sucursalId}`, { listaPrecioId: null });

      // Ya la usa un cliente: no se elimina. La que nadie usó, sí.
      expect((await falla(409, 'DELETE', `/precios/listas/${mayorista}`)).mensaje).toMatch(/1 cliente.*desactivarla/);
      await ok('DELETE', `/precios/listas/${inactiva.id}`);
      await falla(404, 'GET', `/precios/listas/${inactiva.id}`);
    });

    it('sin precios.editar no se administran', async () => {
      await falla(403, 'GET', '/precios/listas', undefined, cajero);
      await falla(403, 'POST', '/precios/listas', { nombre: 'Del cajero' }, cajero);
      await falla(403, 'PATCH', `/precios/listas/${mayorista}`, { ajustePorcentaje: -50 }, cajero);
      await falla(403, 'PUT', `/precios/listas/${mayorista}/productos`, { productos: [{ productoId: p.Cola, precio: 1 }] }, cajero);
      await falla(403, 'DELETE', `/precios/listas/${mayorista}`, undefined, cajero);
    });
  });

  /* ------------------------------------------------------------------ precios por cantidad y ficha */

  describe('precios por cantidad', () => {
    it('se reemplazan completos; cada tramo debe rebajar el anterior y no repetirse', async () => {
      const [lista] = await ok('GET', '/precios/listas');
      const ruta = `/precios/productos/${p.Cola}/tramos`;
      const guardar = (tramos: unknown[]) => ctx.http('PUT', ruta, { token: t, cuerpo: { tramos } });
      const ficha = await guardar([{ desde: 12, precio: 800 }, { desde: 6, precio: 900 }, { listaId: lista.id, desde: 6, precio: 750 }]);
      expect(ficha.estado, JSON.stringify(ficha.cuerpo)).toBe(200);
      expect(ficha.cuerpo.tramos).toMatchObject([
        { listaId: null, lista: null, desde: 6, precio: 900 }, { listaId: null, desde: 12, precio: 800 }, { listaId: lista.id, lista: 'Mayorista', desde: 6, precio: 750 },
      ]);
      expect((await auditoria('producto', 'editar'))[0].cambios).toEqual({
        preciosPorCantidad: { antes: [], despues: ['desde 6: $900', 'desde 12: $800', 'Mayorista, desde 6: $750'] },
      });

      const malos: [unknown[], RegExp][] = [
        [[{ desde: 6, precio: 900 }, { desde: 6, precio: 800 }], /dos precios desde 6/],
        [[{ desde: 6, precio: 900 }, { desde: 12, precio: 900 }], /\$900 no rebaja el precio de \$900 que ya tiene desde 6/],
        [[{ desde: 6, precio: 1000 }], /\$1\.000 no rebaja el precio de \$1\.000/],
        // En la lista, el precio de una unidad ya es $800.
        [[{ listaId: lista.id, desde: 6, precio: 850 }], /en la lista Mayorista.*\$800/],
        [[{ desde: 1, precio: 900 }], /desde 2 unidades/],
        [[{ desde: 2.5, precio: 900 }], /entera/],
        [[{ listaId: randomUUID(), desde: 6, precio: 100 }], /no existe/],
      ];
      for (const [tramos, mensaje] of malos) {
        const r = await guardar(tramos);
        expect(r.estado, JSON.stringify(tramos)).toBe(400);
        expect(r.cuerpo.mensaje).toMatch(mensaje);
      }
      expect((await ok('GET', `/precios/productos/${p.Cola}`)).tramos).toHaveLength(3);
      await falla(403, 'PUT', ruta, { tramos: [] }, cajero);

      // Por kilo admite decimales.
      expect((await ok('PUT', `/precios/productos/${p.Gauda}/tramos`, { tramos: [{ desde: 2.5, precio: 10_000 }] })).tramos).toMatchObject([{ desde: 2.5, precio: 10_000 }]);
    });

    it('la ficha reúne listas, tramos y promociones; el margen, solo para quien ve costos', async () => {
      const jugos = await promocion({ nombre: 'Bebestibles', tipo: 'porcentaje', porcentaje: 10, alcance: 'categorias', categoriaIds: [cat.bebidas] });
      const futura = await promocion({ nombre: 'Néctar mañana', tipo: 'precio_fijo', precio: 990, alcance: 'productos', productoIds: [p['Néctar']], desde: sumarDias(hoy, 1) });
      const nxm = await promocion({ nombre: '2x1 en todo', tipo: 'lleva_paga', lleva: 2, paga: 1 });
      const otra = await promocion({ nombre: 'Solo cola', tipo: 'porcentaje', porcentaje: 5, alcance: 'productos', productoIds: [p.Cola] });
      const ficha = await ok('GET', `/precios/productos/${p['Néctar']}`);
      // 1.190 = 1.000 netos, con costo 700.
      expect(ficha).toMatchObject({ precio: 1190, margenPct: 30, listas: [{ nombre: 'Mayorista', precio: 950, precioPropio: null }] });
      expect(ficha.promociones.map((x: any) => [x.nombre, x.estado])).toEqual([['2x1 en todo', 'vigente'], ['Bebestibles', 'vigente'], ['Néctar mañana', 'programada']]);
      // Lo que se vende por peso no entra en un 2x1.
      expect((await ok('GET', `/precios/productos/${p.Gauda}`)).promociones).toEqual([]);
      const delCajero = await ok('GET', `/precios/productos/${p['Néctar']}`, undefined, cajero);
      expect(delCajero).toMatchObject({ precio: 1190, listas: [{ precio: 950 }] });
      expect(JSON.stringify(delCajero)).not.toContain('margen');
      await falla(404, 'GET', `/precios/productos/${randomUUID()}`);
      for (const x of [jugos, futura, nxm, otra]) await ok('DELETE', `/precios/promociones/${x.id}`);
    });
  });

  /* ------------------------------------------------------------------ promociones */

  describe('promociones', () => {
    it('valida cada tipo con un mensaje en su campo', async () => {
      const base = { nombre: 'Promo', alcance: 'todo', desde: hoy };
      const malas: [Record<string, unknown>, string][] = [
        [{ tipo: 'porcentaje' }, 'porcentaje'],
        [{ tipo: 'porcentaje', porcentaje: 120 }, 'porcentaje'],
        [{ tipo: 'precio_fijo' }, 'precio'],
        [{ tipo: 'precio_fijo', precio: 0 }, 'precio'],
        [{ tipo: 'lleva_paga', lleva: 3 }, 'paga'],
        [{ tipo: 'lleva_paga', lleva: 2, paga: 2 }, 'paga'],
        [{ tipo: 'porcentaje', porcentaje: 10, alcance: 'productos' }, 'productoIds'],
        [{ tipo: 'porcentaje', porcentaje: 10, alcance: 'categorias' }, 'categoriaIds'],
        [{ tipo: 'porcentaje', porcentaje: 10, hasta: sumarDias(hoy, -1) }, 'hasta'],
        [{ tipo: 'porcentaje', porcentaje: 10, desde: '2027-02-30' }, 'desde'],
        [{ tipo: 'porcentaje', porcentaje: 10, horaDesde: '14:00' }, 'horaHasta'],
        [{ tipo: 'porcentaje', porcentaje: 10, horaDesde: '14:00', horaHasta: '14:00' }, 'horaHasta'],
        // 2027-01-04 es lunes: no hay un domingo entre el lunes y el miércoles.
        [{ tipo: 'porcentaje', porcentaje: 10, desde: '2027-01-04', hasta: '2027-01-06', dias: [7] }, 'dias'],
      ];
      for (const [cambio, campo] of malas) {
        const r = await falla(400, 'POST', '/precios/promociones', { ...base, ...cambio });
        expect(Object.keys(r.errores ?? {}), JSON.stringify(cambio)).toEqual([campo]);
      }
      expect((await falla(400, 'POST', '/precios/promociones', { ...base, tipo: 'porcentaje', porcentaje: 10, desde: sumarDias(hoy, -1) })).mensaje).toContain('antes de hoy');
      await falla(400, 'POST', '/precios/promociones', { ...base, tipo: 'porcentaje', porcentaje: 10, alcance: 'productos', productoIds: [randomUUID()] });
      await falla(400, 'POST', '/precios/promociones', { ...base, tipo: 'porcentaje', porcentaje: 10, sucursalIds: [randomUUID()] });
      await falla(400, 'POST', '/precios/promociones', { ...base, tipo: 'porcentaje', porcentaje: 10, listaId: randomUUID() });
      await falla(403, 'POST', '/precios/promociones', { ...base, tipo: 'porcentaje', porcentaje: 10 }, cajero);
      expect((await sql(`SELECT count(*)::int AS n FROM promociones`))[0].n).toBe(0);
    });

    it('se listan por estado y se activan, editan y eliminan', async () => {
      const id = randomUUID();
      const cuerpo = {
        id, nombre: 'Happy hour', tipo: 'precio_fijo', precio: 990, porcentaje: 50, alcance: 'productos', productoIds: [p.Cola, p.Vino, p.Cola], categoriaIds: [cat.jugos],
        dias: [5, 1, 5], horaDesde: '22:00', horaHasta: '02:00', desde: hoy, sucursalIds: [sucursalId],
      };
      const creada = await ok('POST', '/precios/promociones', cuerpo);
      // Lo que no corresponde al tipo ni al alcance elegidos no se guarda.
      expect(creada).toMatchObject({ id, precio: 990, porcentaje: null, dias: [1, 5], horaDesde: '22:00', categorias: [], estado: 'vigente', activa: true, usada: false, sucursales: [{ id: sucursalId }] });
      expect(creada.productos.map((x: any) => x.nombre)).toEqual(['Cola', 'Vino']);
      expect(await ok('POST', '/precios/promociones', cuerpo)).toEqual(creada);
      const programada = await promocion({ nombre: 'Verano', tipo: 'porcentaje', porcentaje: 15, desde: sumarDias(hoy, 5) });
      const terminada = await promocion({ nombre: 'Primavera', tipo: 'porcentaje', porcentaje: 15 });
      await sql(`UPDATE promociones SET desde = $2, hasta = $3 WHERE id = $1`, [terminada.id, sumarDias(hoy, -9), sumarDias(hoy, -2)]);

      const nombres = async (estado: string) => (await ok('GET', `/precios/promociones?estado=${estado}`)).datos.map((x: any) => x.nombre);
      expect(await nombres('vigentes')).toEqual(['Happy hour']);
      expect(await nombres('programadas')).toEqual(['Verano']);
      expect(await nombres('terminadas')).toEqual(['Primavera']);
      expect(await nombres('inactivas')).toEqual([]);
      expect((await ok('GET', '/precios/promociones?buscar=HAPPY')).datos[0].incluye).toEqual({ total: 2, nombres: ['Cola', 'Vino'] });
      expect((await ok('GET', '/precios/promociones?buscar=verano')).total).toBe(0);

      expect(await ok('PATCH', `/precios/promociones/${id}`, { activa: false })).toMatchObject({ activa: false, estado: 'inactiva' });
      expect(await nombres('inactivas')).toEqual(['Happy hour']);
      const editada = await ok('PUT', `/precios/promociones/${id}`, { ...cuerpo, nombre: 'Noche', activa: true, productoIds: [p.Cola, p['Néctar']] });
      expect(editada).toMatchObject({ nombre: 'Noche', estado: 'vigente' });
      expect((await auditoria('promocion', 'editar'))[0].cambios).toMatchObject({
        nombre: { antes: 'Happy hour', despues: 'Noche' }, activa: { antes: false, despues: true }, agrega: ['Néctar'], quita: ['Vino'],
      });
      // Una terminada se puede corregir sin mover su inicio, pero no partir de nuevo en el pasado.
      const vieja = { nombre: 'Primavera 2026', tipo: 'porcentaje', porcentaje: 15, alcance: 'todo', desde: sumarDias(hoy, -9), hasta: sumarDias(hoy, -2) };
      expect(await ok('PUT', `/precios/promociones/${terminada.id}`, vieja)).toMatchObject({ nombre: 'Primavera 2026', estado: 'terminada' });
      await falla(400, 'PUT', `/precios/promociones/${terminada.id}`, { ...vieja, desde: sumarDias(hoy, -8) });
      for (const x of [id, programada.id, terminada.id]) await ok('DELETE', `/precios/promociones/${x}`);
      await falla(404, 'GET', `/precios/promociones/${id}`);
    });

    it('un "lleva 3, paga 2" ignora lo que se vende por peso, y avisa', async () => {
      const cuerpo = { nombre: '3x2', tipo: 'lleva_paga', lleva: 3, paga: 2, alcance: 'productos', desde: hoy };
      expect((await falla(400, 'POST', '/precios/promociones', { ...cuerpo, productoIds: [p.Gauda] })).mensaje).toMatch(/por unidad/);
      const mixta = await ok('POST', '/precios/promociones', { ...cuerpo, productoIds: [p.Gauda, p.Cola] });
      expect(mixta.ignorados).toEqual({ total: 1, nombres: ['Gauda'] });
      await ok('DELETE', `/precios/promociones/${mixta.id}`);
      const { ignorados, productos } = await ok('POST', '/precios/promociones/simular', { ...cuerpo, alcance: 'todo' });
      expect(ignorados).toEqual({ total: 1, nombres: ['Gauda'] });
      expect(productos).toBe(4);
    });

    it('la simulación muestra un ejemplo y lo que se vendería bajo el costo', async () => {
      const simular = (o: Record<string, unknown>, token = t) => ok('POST', '/precios/promociones/simular', { alcance: 'productos', productoIds: [p.Cola, p['Néctar']], desde: hoy, ...o }, token);
      // 3 Cola por 2.000: neto 1.681 / 3 = 560 por unidad, sobre los 500 de costo. Néctar: 2.380 / 3 = 667 netos, bajo los 700.
      const nxm = await simular({ tipo: 'lleva_paga', lleva: 3, paga: 2 });
      expect(nxm).toMatchObject({ resumen: '3x2', productos: 2, sinRebaja: 0, ejemplo: '3 Cola por $2.000 (antes $3.000)', sinCosto: 0 });
      expect(nxm.bajoCosto).toEqual({
        total: 1, datos: [{ id: p['Néctar'], sku: expect.any(String), nombre: 'Néctar', precio: 1190, precioPromocion: 793, netoPorUnidad: 666.67, costo: 700 }],
      });
      // El precio fijo no baja la Cola, que ya cuesta menos.
      const fijo = await simular({ tipo: 'precio_fijo', precio: 1100 });
      expect(fijo).toMatchObject({ productos: 1, sinRebaja: 1, ejemplo: 'Néctar a $1.100 (antes $1.190)', bajoCosto: { total: 0 } });
      const kilo = await simular({ tipo: 'porcentaje', porcentaje: 50, productoIds: [p.Gauda, p['Sin costo']] });
      expect(kilo).toMatchObject({ ejemplo: 'Gauda a $5.950 el kilo (antes $11.900)', bajoCosto: { total: 1, datos: [{ nombre: 'Gauda', netoPorUnidad: 5000 }] }, sinCosto: 1 });
      const ciego = await simular({ tipo: 'porcentaje', porcentaje: 90 }, preciador);
      expect(ciego.productos).toBe(2);
      expect(ciego).not.toHaveProperty('bajoCosto');
      await falla(403, 'POST', '/precios/promociones/simular', { tipo: 'porcentaje', porcentaje: 10, alcance: 'todo', desde: hoy }, cajero);
      expect((await sql(`SELECT count(*)::int AS n FROM promociones`))[0].n).toBe(0);
    });
  });

  /* ------------------------------------------------------------------ vigentes */

  it('con /precios/vigentes el POS calcula lo mismo que cobra la venta', async () => {
    const [cliente] = await ok('GET', '/clientes?buscar=Pepe');
    const creadas = [
      await promocion({ nombre: '3x2', tipo: 'lleva_paga', lleva: 3, paga: 2, combinable: true, alcance: 'categorias', categoriaIds: [cat.bebidas] }),
      await promocion({ nombre: 'Queso', tipo: 'porcentaje', porcentaje: 12.5, alcance: 'productos', productoIds: [p.Gauda] }),
      await promocion({ nombre: 'Mayoristas', tipo: 'precio_fijo', precio: 700, alcance: 'productos', productoIds: [p['Sin costo']], listaId: cliente.listaPrecioId }),
    ];
    const productos = new Map((await ok('GET', '/productos?limite=200')).datos.map((x: any) => [x.id, x]));
    const lineas = [
      { productoId: p.Cola, cantidad: 7 }, { productoId: p['Néctar'], cantidad: 2 }, { productoId: p.Gauda, cantidad: 0.735 }, { productoId: p.Vino, cantidad: 1 },
      { productoId: p['Sin costo'], cantidad: 3 },
    ];
    const totales: number[] = [];
    for (const clienteId of [undefined, cliente.id]) {
      const { contexto, ahora } = (await ok('GET', `/precios/vigentes?sucursalId=${sucursalId}${clienteId ? `&clienteId=${clienteId}` : ''}`, undefined, cajero)) as { contexto: ContextoPrecios; ahora: string };
      expect(Math.abs(Date.parse(ahora) - Date.now())).toBeLessThan(60_000);
      expect(contexto.momento).toEqual(momentoEnChile(new Date(ahora)));
      const precios = preciar(
        lineas.map((l) => {
          const x = productos.get(l.productoId) as any;
          return { ...l, categoriaId: x.categoria.id, precio: x.precio, porUnidad: x.unidad !== 'KG' };
        }),
        contexto,
      );
      const total = calcularTotales(lineas.map((l, i) => ({ cantidad: l.cantidad, precioUnitario: precios[i].precioUnitario, descuentoMonto: precios[i].descuentoPromocion })), 'boleta', 19).total;
      const venta = await vender(lineas, total, { clienteId });
      expect(venta.lineas.map((l: any) => [l.precioUnitario, l.descuentoPromocion, l.promocion?.nombre ?? null])).toEqual(
        precios.map((x) => [x.precioUnitario, x.descuentoPromocion, x.promocion?.nombre ?? null]),
      );
      totales.push(total);
    }
    expect(totales[1]).toBeLessThan(totales[0]);
    await falla(404, 'GET', `/precios/vigentes?sucursalId=${randomUUID()}`);
    await falla(400, 'GET', '/precios/vigentes');

    // Con ventas ya no se elimina: se desactiva, y deja de aplicarse.
    expect((await falla(409, 'DELETE', `/precios/promociones/${creadas[0].id}`)).mensaje).toContain('desactivarla');
    expect((await ok('GET', `/precios/promociones/${creadas[0].id}`)).usada).toBe(true);
    for (const x of creadas) await ok('PATCH', `/precios/promociones/${x.id}`, { activa: false });
    expect((await ok('GET', `/precios/vigentes?sucursalId=${sucursalId}`)).contexto.promociones).toEqual([]);
    expect((await falla(409, 'DELETE', `/precios/listas/${cliente.listaPrecioId}`)).mensaje).toContain('ventas o cotizaciones');
  });

  /* ------------------------------------------------------------------ cambio masivo */

  describe('cambio masivo', () => {
    const precio = async (nombre: string) => (await ok('GET', `/productos/${p[nombre]}`)).precio as number;

    it('la vista previa no escribe; aplicar cambia todo junto, con una auditoría y un aviso por producto a los sistemas conectados', async () => {
      const cuerpo = { alcance: 'categorias', ids: [cat.bebidas], porcentaje: 5, redondeo: 50 };
      const previa = await ok('POST', '/precios/cambio-masivo', cuerpo);
      expect(previa).toMatchObject({ aplicado: false, total: 3, sinCambio: 0, bajoCosto: 0 });
      // Néctar está en una subcategoría: 1.190 + 5 % = 1.249,5 → 1.250.
      expect(previa.datos.map((x: any) => [x.nombre, x.precio, x.precioNuevo])).toEqual([['Cola', 1000, 1050], ['Néctar', 1190, 1250], ['Vino', 5950, 6250]]);
      expect(previa.datos[0]).toMatchObject({ costo: 500, margenPct: 43.3 });
      expect((await ok('POST', '/precios/cambio-masivo', cuerpo, preciador)).datos[0]).not.toHaveProperty('margenPct');
      expect(await precio('Cola')).toBe(1000);
      expect(await auditoria('producto', 'cambio_masivo_precios')).toEqual([]);

      await ok('PUT', '/integraciones/conexiones/inventario', { activa: true, urlBase: 'https://inventario.prueba.test/api' });
      await sql(`DELETE FROM outbox_eventos`);
      expect(await ok('POST', '/precios/cambio-masivo', { ...cuerpo, aplicar: true })).toEqual({ aplicado: true, total: 3 });
      expect([await precio('Cola'), await precio('Néctar'), await precio('Vino'), await precio('Gauda')]).toEqual([1050, 1250, 6250, 11_900]);
      expect((await auditoria('producto', 'cambio_masivo_precios')).map((a) => a.cambios)).toEqual([{ porcentaje: 5, redondeo: 50, productos: 3, alcance: ['Bebestibles M1'] }]);
      const eventos = await sql(`SELECT id, evento, sistema_destino, recurso_id, cuerpo, idempotencia, tenant_id FROM outbox_eventos ORDER BY cuerpo->>'nombre'`);
      expect(eventos.map((e) => [e.evento, e.sistema_destino, e.recurso_id, e.cuerpo.nombre, e.cuerpo.precio])).toEqual([
        ['producto.guardado', 'inventario', p.Cola, 'Cola', 1050], ['producto.guardado', 'inventario', p['Néctar'], 'Néctar', 1250], ['producto.guardado', 'inventario', p.Vino, 'Vino', 6250],
      ]);
      expect(eventos[0].idempotencia).toBe(`erpia:${tenantId}:${eventos[0].id}`);
      expect((await sql(`SELECT count(*)::int AS n FROM jobs WHERE tipo = 'integraciones.entregar' AND estado = 'pendiente'`))[0].n).toBe(1);
      await ok('PUT', '/integraciones/conexiones/inventario', { activa: false, urlBase: 'https://inventario.prueba.test/api' });
    });

    it('muestra primero lo que quedaría bajo el costo y no deja aplicar un cambio que no cambia nada', async () => {
      const baja = await ok('POST', '/precios/cambio-masivo', { alcance: 'todo', porcentaje: -40 });
      // Neto de 750 = 630 < 700; el resto sigue sobre su costo.
      expect(baja).toMatchObject({ total: 5, bajoCosto: 1, datos: [{ nombre: 'Néctar', precioNuevo: 750 }, {}, {}, {}, {}] });
      expect(await ok('POST', '/precios/cambio-masivo', { alcance: 'productos', ids: [p.Cola], porcentaje: 1, redondeo: 100 })).toMatchObject({ total: 1 });
      const nada = { alcance: 'productos', ids: [p.Vino], porcentaje: 0.01, redondeo: 50 };
      expect(await ok('POST', '/precios/cambio-masivo', nada)).toMatchObject({ total: 0, sinCambio: 1, datos: [] });
      await falla(400, 'POST', '/precios/cambio-masivo', { ...nada, aplicar: true });
      await falla(400, 'POST', '/precios/cambio-masivo', { alcance: 'todo', porcentaje: 0 });
      await falla(400, 'POST', '/precios/cambio-masivo', { alcance: 'productos', porcentaje: 5 });
      await falla(403, 'POST', '/precios/cambio-masivo', { alcance: 'todo', porcentaje: 5 }, cajero);
      // Volver a los precios de antes, para las pruebas que siguen.
      for (const [nombre, valor] of [['Cola', 1000], ['Néctar', 1190], ['Vino', 5950]] as const) await ok('PATCH', `/productos/${p[nombre]}`, { precio: valor });
    });
  });

  /* ------------------------------------------------------------------ resultados */

  describe('resultados', () => {
    const resultados = (id: string, token = t) => ok('GET', `/precios/promociones/${id}/resultados`, undefined, token);

    it('cuadran con las ventas, menos lo devuelto', async () => {
      const promo = await promocion({ nombre: '3x2', tipo: 'lleva_paga', lleva: 3, paga: 2, alcance: 'productos', productoIds: [p.Cola, p.Vino] });
      expect(await resultados(promo.id)).toMatchObject({ ventas: 0, unidades: 0, neto: 0, descuento: 0, costo: 0, margen: 0, margenPct: null, productos: [] });

      // Dos boletas y una línea sin promoción entre medio: 3 Cola por 2.000 y 6 Vino por 23.800.
      const a = await vender([{ productoId: p['Néctar'], cantidad: 1 }, { productoId: p.Cola, cantidad: 3 }], 3190);
      const b = await vender([{ productoId: p.Vino, cantidad: 6 }], 23_800);
      const netoA = Number(a.totales.neto) * (2000 / 3190);
      expect(await resultados(promo.id)).toMatchObject({
        ventas: 2, unidades: 9, neto: Math.round(netoA + b.totales.neto), descuento: 1000 + 11_900, costo: 3 * 500 + 6 * 2000, totalProductos: 2,
        productos: [{ nombre: 'Vino', unidades: 6, neto: b.totales.neto, descuento: 11_900, costo: 12_000 }, { nombre: 'Cola', unidades: 3, descuento: 1000, costo: 1500 }],
      });

      // Vuelve un Vino: se devuelve lo que de verdad pagó (23.800 / 6 = 3.967) y su costo reingresa.
      const dev = await devolver(b.id, [{ linea: 1, cantidad: 1 }]);
      const r = await resultados(promo.id);
      const vino = r.productos.find((x: any) => x.nombre === 'Vino');
      expect(vino).toMatchObject({ unidades: 5, neto: b.totales.neto - netoDesdeBruto(dev.total, 19), descuento: 11_900 - 1983, costo: 10_000 });
      expect(r).toMatchObject({ ventas: 2, unidades: 8, costo: 11_500 });
      expect(r.margen).toBe(r.neto - r.costo);
      // Sin reingresar al stock, el costo no se recupera: la pérdida es de la promoción.
      await devolver(b.id, [{ linea: 1, cantidad: 1 }], false);
      expect((await resultados(promo.id)).productos.find((x: any) => x.nombre === 'Vino')).toMatchObject({ unidades: 4, costo: 10_000 });

      const sinCostos = await resultados(promo.id, preciador);
      expect(sinCostos).toMatchObject({ ventas: 2, unidades: 7 });
      expect(JSON.stringify(sinCostos)).not.toMatch(/costo|margen/);
      await falla(403, 'GET', `/precios/promociones/${promo.id}/resultados`, undefined, cajero);
      await ok('PATCH', `/precios/promociones/${promo.id}`, { activa: false });
    });

    it('incluyen lo vendido desde una cotización y lo entregado con guía, con el costo de la guía', async () => {
      const promo = await promocion({ nombre: 'Vino a 4.760', tipo: 'precio_fijo', precio: 4760, alcance: 'productos', productoIds: [p.Vino] });
      const cotizacion = await ok('POST', '/cotizaciones', { cajaId, lineas: [{ productoId: p.Vino, cantidad: 2 }] });
      expect(cotizacion.lineas[0]).toMatchObject({ precioUnitario: 4760, promocion: { id: promo.id } });
      await ok('PATCH', `/precios/promociones/${promo.id}`, { activa: false });
      const v = await vender([{ productoId: p.Vino, cantidad: 2 }], 9520, { cotizacionId: cotizacion.id });
      // La promoción venía dentro del precio: el descuento es lo que bajó del de góndola (5.950 - 4.760 = 1.190 c/u).
      const esperado = { ventas: 1, unidades: 2, neto: 8000, descuento: 2380, costo: 4000, margen: 4000, margenPct: 50 };
      expect(await resultados(promo.id)).toMatchObject(esperado);

      // La misma venta como factura de una guía: el kardex quedó a nombre del despacho.
      const [cliente] = await ok('GET', '/clientes?buscar=Pepe');
      const guia = randomUUID();
      const [{ usuario }] = await sql(`SELECT vendedor_id AS usuario FROM ventas WHERE id = $1`, [v.id]);
      await sql(
        `INSERT INTO despachos (id, tenant_id, numero, tipo, sucursal_id, cliente_id, estado, fecha, destino_direccion, destino_comuna, venta_id, creado_por)
         VALUES ($1, $2, 1, 'venta', $3, $4, 'facturado', $5, 'Calle 1', 'Ñuñoa', $6, $7)`,
        [guia, tenantId, sucursalId, cliente.id, hoy, v.id, usuario],
      );
      await sql(`INSERT INTO despacho_lineas (tenant_id, despacho_id, linea, producto_id, descripcion, cantidad) VALUES ($1, $2, 1, $3, 'Vino', 2)`, [tenantId, guia, p.Vino]);
      await sql(`UPDATE venta_lineas SET despacho_id = $2, despacho_linea = 1 WHERE venta_id = $1`, [v.id, guia]);
      await sql(`UPDATE movimientos_stock SET origen_tipo = 'despacho', origen_id = $2 WHERE origen_id = $1`, [v.id, guia]);
      expect(await resultados(promo.id)).toMatchObject(esperado);

      // La devolución de una línea cotizada rebaja su descuento en proporción.
      await devolver(v.id, [{ linea: 1, cantidad: 1 }]);
      expect(await resultados(promo.id)).toMatchObject({ unidades: 1, neto: 4000, descuento: 1190, costo: 2000 });
    });

    it('un pack cuesta lo que su base y un plato con receta, lo que sus insumos', async () => {
      const pack = (await ok('POST', '/productos', { nombre: 'Six pack', precio: 5400, tipo: 'pack', packDe: p.Cola, packCantidad: 6 })).id;
      const tabla = (await ok('POST', '/productos', { nombre: 'Tabla', precio: 11_900 })).id;
      await ok('PUT', `/recetas/${tabla}`, { modo: 'venta', rendimiento: 1, insumos: [{ productoId: p.Gauda, cantidad: 0.25 }, { productoId: p.Vino, cantidad: 1 }] });
      const promo = await promocion({ nombre: 'Diez', tipo: 'porcentaje', porcentaje: 10, alcance: 'productos', productoIds: [pack, tabla] });
      // La Cola suelta y el pack salen del mismo stock: 6 + 6 unidades a $500 se reparten a la mitad.
      await vender([{ productoId: pack, cantidad: 1 }, { productoId: p.Cola, cantidad: 6 }, { productoId: tabla, cantidad: 2 }], 4860 + 5400 + 21_420);
      const r = await resultados(promo.id);
      expect(r.productos).toMatchObject([
        // 2 × (0,25 kg de Gauda a 6.000 + 1 Vino a 2.000) = 7.000.
        { nombre: 'Tabla', unidades: 2, neto: 18_000, descuento: 2380, costo: 7000 },
        { nombre: 'Six pack', unidades: 1, neto: 4084, descuento: 540, costo: 3000 },
      ]);
      await ok('PATCH', `/precios/promociones/${promo.id}`, { activa: false });
    });

    it('compara las unidades por día con las de los mismos días de antes', async () => {
      const agua = (await ok('POST', '/productos', { nombre: 'Agua', precio: 500 })).id;
      const promo = await promocion({ nombre: 'Agua a 400', tipo: 'precio_fijo', precio: 400, alcance: 'productos', productoIds: [agua] });
      const vendida = async (dia: string, cantidad: number, hora = '12:00') => {
        const v = await vender([{ productoId: agua, cantidad }], cantidad * 400);
        await sql(`UPDATE ventas SET creada_en = ($2::text || ' ' || $3::text)::timestamp AT TIME ZONE 'America/Santiago' WHERE id = $1`, [v.id, dia, hora]);
        return v.id as string;
      };
      // Corre hace 10 días; antes hubo ventas desde 20 días antes de empezar.
      const desde = sumarDias(hoy, -10);
      await sql(`UPDATE promociones SET desde = $2 WHERE id = $1`, [promo.id, desde]);
      await vendida(sumarDias(desde, -20), 8);
      const devuelta = await vendida(sumarDias(desde, -1), 4);
      await devolver(devuelta, [{ linea: 1, cantidad: 2 }]);
      await vendida(desde, 25);
      await vendida(sumarDias(desde, 1), 3, '01:00');
      const ultimas = [await vendida(sumarDias(hoy, -1), 2)];
      // La de hoy todavía no cuenta: el día no ha terminado.
      ultimas.push(await vendida(hoy, 9));
      const r = await resultados(promo.id);
      expect(r.comparacion).toEqual({
        antes: { desde: sumarDias(desde, -20), hasta: sumarDias(desde, -1), dias: 20, unidades: 10, porDia: 0.5 },
        durante: { desde, hasta: sumarDias(hoy, -1), dias: 10, unidades: 30, porDia: 3 },
      });
      expect(r.productos[0]).toMatchObject({ nombre: 'Agua', antesPorDia: 0.5, durantePorDia: 3 });

      // Si es solo un día de la semana, se compara con ese día. El de `desde` se repite una vez en los 10 días siguientes.
      const dia = new Date(`${desde}T00:00:00Z`).getUTCDay() || 7;
      await sql(`UPDATE promociones SET dias = ARRAY[$2]::smallint[] WHERE id = $1`, [promo.id, dia]);
      const semanal = (await resultados(promo.id)).comparacion;
      expect(semanal.durante).toMatchObject({ dias: 2, unidades: 25, porDia: 12.5 });
      expect(semanal.antes).toMatchObject({ dias: 2, unidades: 0, porDia: 0 });

      // Una franja que cruza la medianoche: lo de la 01:00 es del día en que empezó.
      await sql(`UPDATE promociones SET hora_desde = '22:00', hora_hasta = '02:00' WHERE id = $1`, [promo.id]);
      expect((await resultados(promo.id)).comparacion.durante).toMatchObject({ dias: 2, unidades: 28 });

      // Desactivada antes de terminar: llega hasta su última venta.
      await sql(`UPDATE promociones SET dias = '{}', hora_desde = NULL, hora_hasta = NULL, activa = false WHERE id = $1`, [promo.id]);
      await sql(`UPDATE ventas SET creada_en = creada_en - interval '6 days' WHERE id = ANY($1::uuid[])`, [ultimas]);
      expect((await resultados(promo.id)).comparacion.durante).toMatchObject({ hasta: sumarDias(hoy, -6), dias: 5, unidades: 39 });
      // Una que todavía no empieza no tiene con qué compararse.
      const futura = await promocion({ nombre: 'Después', tipo: 'porcentaje', porcentaje: 5, desde: sumarDias(hoy, 3) });
      expect((await resultados(futura.id)).comparacion).toEqual({ antes: null, durante: null });
    });
  });

  /* ------------------------------------------------------------------ aislamiento */

  it('una empresa no ve ni usa los precios de otra', async () => {
    const otra = (await registrarEmpresa(ctx, { rubro: 'minimarket' })).tokens.accessToken;
    const [lista] = await ok('GET', '/precios/listas');
    const promo = await promocion({ nombre: 'Ajena', tipo: 'porcentaje', porcentaje: 10 });
    expect(await ok('GET', '/precios/listas', undefined, otra)).toEqual([]);
    expect((await ok('GET', '/precios/promociones', undefined, otra)).total).toBe(0);
    for (const [metodo, ruta, cuerpo] of [
      ['GET', `/precios/listas/${lista.id}`], ['PATCH', `/precios/listas/${lista.id}`, { nombre: 'Robada' }], ['DELETE', `/precios/listas/${lista.id}`],
      ['GET', `/precios/listas/${lista.id}/productos`], ['PUT', `/precios/listas/${lista.id}/productos`, { productos: [{ productoId: p.Cola, precio: 1 }] }],
      ['GET', `/precios/promociones/${promo.id}`], ['PATCH', `/precios/promociones/${promo.id}`, { activa: false }], ['DELETE', `/precios/promociones/${promo.id}`],
      ['GET', `/precios/promociones/${promo.id}/resultados`], ['GET', `/precios/productos/${p.Cola}`], ['PUT', `/precios/productos/${p.Cola}/tramos`, { tramos: [] }],
      ['GET', `/precios/vigentes?sucursalId=${sucursalId}`],
    ] as const) await falla(404, metodo, ruta, cuerpo, otra);
    // Ni puede apuntar a ellos desde lo suyo.
    const base = { nombre: 'Mía', tipo: 'porcentaje', porcentaje: 10, desde: hoy };
    await falla(400, 'POST', '/precios/promociones', { ...base, alcance: 'productos', productoIds: [p.Cola] }, otra);
    await falla(400, 'POST', '/precios/promociones', { ...base, alcance: 'categorias', categoriaIds: [cat.bebidas] }, otra);
    await falla(400, 'POST', '/precios/promociones', { ...base, alcance: 'todo', listaId: lista.id }, otra);
    await falla(400, 'POST', '/clientes', { rut: '76.086.428-5', razonSocial: 'Cliente', listaPrecioId: lista.id }, otra);
    const suya = await ok('POST', '/precios/listas', { nombre: 'Mayorista' }, otra);
    await falla(400, 'PUT', `/precios/listas/${suya.id}/productos`, { productos: [{ productoId: p.Cola, precio: 1 }] }, otra);
    await falla(400, 'PATCH', `/precios/listas/${suya.id}`, { categorias: [{ categoriaId: cat.bebidas, ajustePorcentaje: -5 }] }, otra);
    expect((await ok('POST', '/precios/cambio-masivo', { alcance: 'productos', ids: [p.Cola], porcentaje: 5 }, otra)).total).toBe(0);
    expect((await ok('GET', `/productos/${p.Cola}`)).precio).toBe(1000);
  });
});
