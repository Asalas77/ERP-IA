import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { resumenDe, versionesPedidas } from '../src/comun/version';
import { Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';

describe('dos personas editando la misma ficha', () => {
  let ctx: Contexto;
  let base: string;
  /** Quien abre la ficha primero, y quien guarda antes que ella. */
  let ana: string;
  let beto: string;
  let nombreBeto: string;
  let sucursalId: string;
  const hoy = hoyEnChile();

  const pedir = async (metodo: string, ruta: string, cuerpo?: unknown, token = ana, version?: string) => {
    const r = await fetch(`${base}${ruta}`, {
      method: metodo,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(version === undefined ? {} : { 'if-match': version }) },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : undefined };
  };
  const ok = async (...a: Parameters<typeof pedir>): Promise<any> => {
    const r = await pedir(...a);
    expect(r.estado, `${a[0]} ${a[1]}: ${JSON.stringify(r.cuerpo)}`).toBeLessThan(300);
    return r.cuerpo;
  };
  const producto = async (o: Record<string, unknown> = {}) => (await ok('POST', '/productos', { nombre: `Producto ${randomUUID().slice(0, 8)}`, precio: 1000, ...o })).id as string;
  const cliente = async (o: Record<string, unknown> = {}) =>
    (await ok('POST', '/clientes', { rut: rutDePrueba(), razonSocial: 'Cliente Ltda', giro: 'Obras', direccion: 'Uno 1', comuna: 'Maipú', limiteCredito: 10_000_000, ...o })).id as string;

  interface Caso {
    leer(): Promise<any>;
    metodo: string;
    ruta: string;
    /** Lo que guarda Beto y lo que intenta guardar Ana. */
    deBeto: object;
    deAna: object;
    /** Cómo se ve en la ficha lo de cada uno. */
    quedo: object;
    quedaria: object;
  }
  /**
   * Beto guarda mientras Ana tiene la ficha abierta: a ella se le dice quién, cuándo y cómo quedó, y no se guarda nada suyo.
   * Con la versión nueva guarda; sin encabezado, como siempre.
   */
  const probar = async (c: Caso) => {
    const abierta = await c.leer();
    expect(abierta.version, c.ruta).toMatch(/^\S{10,}$/);
    expect((await c.leer()).version).toBe(abierta.version);
    const deBeto = await ok(c.metodo, c.ruta, c.deBeto, beto, abierta.version);
    const vigente = await c.leer();
    expect(vigente).toMatchObject(c.quedo);
    expect(vigente.version).not.toBe(abierta.version);
    // Lo que responde al guardar trae la versión nueva: se puede seguir editando sin volver a leer.
    expect(deBeto.version, `${c.metodo} ${c.ruta} no devuelve la versión`).toBe(vigente.version);

    const choque = await pedir(c.metodo, c.ruta, c.deAna, ana, abierta.version);
    expect(choque.estado, `${c.ruta}: ${JSON.stringify(choque.cuerpo)}`).toBe(409);
    expect(choque.cuerpo).toMatchObject({ codigo: 'editado_por_otro', por: nombreBeto, mensaje: `${nombreBeto} cambió esto mientras lo editabas`, en: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/) });
    expect(Math.abs(Date.now() - Date.parse(choque.cuerpo.en))).toBeLessThan(60_000);
    // `actual` es la ficha entera, con la forma del GET, para mostrar qué cambió y guardar encima.
    expect(choque.cuerpo.actual).toMatchObject(c.quedo);
    expect(Object.keys(choque.cuerpo.actual)).toEqual(expect.arrayContaining(Object.keys(vigente)));
    expect(choque.cuerpo.actual.version).toBe(vigente.version);
    expect((await c.leer()).version).toBe(vigente.version);

    await ok(c.metodo, c.ruta, c.deAna, ana, choque.cuerpo.actual.version);
    expect(await c.leer()).toMatchObject(c.quedaria);
    await ok(c.metodo, c.ruta, c.deBeto, beto);
    expect(await c.leer()).toMatchObject(c.quedo);
  };

  beforeAll(async () => {
    ctx = await crearContexto();
    base = `${await ctx.app.getUrl()}/api`;
    const e = await registrarEmpresa(ctx);
    ana = e.tokens.accessToken;
    const catalogo = await ok('GET', '/roles');
    const socio = catalogo.find((r: any) => r.nombre === 'Dueño') ?? catalogo.find((r: any) => r.esDueno);
    const b = await invitar(ctx, ana, { rol: socio.nombre });
    beto = b.tokens.accessToken;
    nombreBeto = (await ok('GET', '/auth/yo', undefined, beto)).usuario.nombre;
    sucursalId = (await ok('GET', '/sucursales'))[0].id;
  });
  afterAll(() => ctx?.cerrar());

  it('la versión no depende del orden de las claves, y se lee con o sin comillas', () => {
    expect(resumenDe({ a: 1, b: [2, null] })).toBe(resumenDe({ b: [2, null], a: 1 }));
    expect(resumenDe({ a: 1 })).not.toBe(resumenDe({ a: '1' }));
    expect(versionesPedidas('"abc", W/"def",ghi')).toEqual(['abc', 'def', 'ghi']);
    expect([versionesPedidas(undefined), versionesPedidas(' ')]).toEqual([null, null]);
  });

  it('un producto; el stock, el costo y la foto no son ediciones de la ficha', async () => {
    const id = await producto();
    const leer = () => ok('GET', `/productos/${id}`);
    await probar({
      leer, metodo: 'PATCH', ruta: `/productos/${id}`, deBeto: { precio: 1500, codigosBarra: ['770001'] }, deAna: { nombre: 'De Ana' },
      quedo: { precio: 1500, codigosBarra: ['770001'] }, quedaria: { nombre: 'De Ana', precio: 1500 },
    });
    const { version } = await leer();
    await ok('POST', '/stock/movimientos', { productoId: id, sucursalId, tipo: 'ingreso', cantidad: 5, costoUnitario: 700 }, beto);
    await ok('PUT', `/productos/${id}/foto`, { archivoBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' }, beto);
    expect(await ok('PATCH', `/productos/${id}`, { ubicacion: 'A-1' }, ana, version)).toMatchObject({ ok: true, version: (await leer()).version });
    // En el listado viene la misma versión que en la ficha.
    expect((await ok('GET', '/productos')).datos.find((p: any) => p.id === id).version).toBe((await leer()).version);
  });

  it('un cliente; sus deudas no cuentan', async () => {
    const id = await cliente();
    const leer = () => ok('GET', `/clientes/${id}`);
    await probar({ leer, metodo: 'PATCH', ruta: `/clientes/${id}`, deBeto: { telefono: '+56 9 1111 1111' }, deAna: { email: 'ana@cliente.cl' }, quedo: { telefono: '+56 9 1111 1111' }, quedaria: { email: 'ana@cliente.cl', telefono: '+56 9 1111 1111' } });
    const { version } = await leer();
    await ok('POST', '/cobros', { clienteId: id, fecha: hoy, medio: 'efectivo', monto: 1000, saldoAFavor: true }, beto);
    await ok('PATCH', `/clientes/${id}`, { giro: 'Otro' }, ana, version);
  });

  it('un proveedor', async () => {
    const { id } = await ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial: 'Proveedor Ltda' });
    const leer = async () => (await ok('GET', '/proveedores')).find((p: any) => p.id === id);
    await probar({ leer, metodo: 'PATCH', ruta: `/proveedores/${id}`, deBeto: { diasCredito: 45 }, deAna: { giro: 'De Ana' }, quedo: { diasCredito: 45 }, quedaria: { diasCredito: 45, giro: 'De Ana' } });
  });

  it('una categoría; agregarle productos no cuenta', async () => {
    const { id } = await ok('POST', '/categorias', { nombre: 'Pinturas' });
    const leer = async () => (await ok('GET', '/categorias')).find((c: any) => c.id === id);
    await probar({ leer, metodo: 'PATCH', ruta: `/categorias/${id}`, deBeto: { orden: 7 }, deAna: { nombre: 'Barnices' }, quedo: { orden: 7 }, quedaria: { orden: 7, nombre: 'Barnices' } });
    const { version } = await leer();
    await producto({ categoriaId: id });
    await ok('PATCH', `/categorias/${id}`, { orden: 8 }, ana, version);
  });

  it('una lista de precios; sus datos y sus precios propios no chocan entre sí', async () => {
    const { id } = await ok('POST', '/precios/listas', { nombre: 'Mayorista', ajustePorcentaje: 0 });
    const [p1, p2] = [await producto(), await producto()];
    const leer = () => ok('GET', `/precios/listas/${id}`);
    await probar({ leer, metodo: 'PATCH', ruta: `/precios/listas/${id}`, deBeto: { ajustePorcentaje: -5 }, deAna: { nombre: 'De Ana' }, quedo: { ajustePorcentaje: -5 }, quedaria: { ajustePorcentaje: -5, nombre: 'De Ana' } });

    const abierta = await leer();
    expect((await ok('GET', `/precios/listas/${id}/productos`)).version).toBe(abierta.version);
    const guardado = await ok('PUT', `/precios/listas/${id}/productos`, { productos: [{ productoId: p1, precio: 900 }] }, beto, abierta.version);
    expect(guardado).toMatchObject({ cambiados: 1, version: (await leer()).version });
    await ok('PATCH', `/precios/listas/${id}`, { nombre: 'Con otro nombre' }, ana, abierta.version);
    const choque = await pedir('PUT', `/precios/listas/${id}/productos`, { productos: [{ productoId: p1, precio: 800 }, { productoId: p2, precio: 700 }] }, ana, abierta.version);
    expect(choque.estado).toBe(409);
    expect(choque.cuerpo).toMatchObject({ codigo: 'editado_por_otro', por: nombreBeto, actual: { nombre: 'Con otro nombre', version: (await leer()).version } });
    expect(choque.cuerpo.actual.productos.map((p: any) => [p.productoId, p.precio])).toEqual(expect.arrayContaining([[p1, 900], [p2, null]]));
    await ok('PUT', `/precios/listas/${id}/productos`, { productos: [{ productoId: p1, precio: 800 }] }, ana, choque.cuerpo.actual.version);
  });

  it('una promoción, también al activarla', async () => {
    const p = await producto();
    const datos = (nombre: string, porcentaje: number) => ({ nombre, tipo: 'porcentaje', porcentaje, alcance: 'productos', productoIds: [p], desde: hoy, activa: true });
    const { id } = await ok('POST', '/precios/promociones', datos('Oferta', 10));
    const leer = () => ok('GET', `/precios/promociones/${id}`);
    await probar({ leer, metodo: 'PUT', ruta: `/precios/promociones/${id}`, deBeto: datos('Oferta', 20), deAna: datos('De Ana', 20), quedo: { porcentaje: 20, nombre: 'Oferta' }, quedaria: { nombre: 'De Ana' } });
    await probar({ leer, metodo: 'PATCH', ruta: `/precios/promociones/${id}`, deBeto: { activa: false }, deAna: { activa: true }, quedo: { activa: false }, quedaria: { activa: true } });
  });

  it('un pedido en borrador; si ya lo confirmaron, se dice quién antes de decir que no se puede', async () => {
    const [p, c] = [await producto(), await cliente()];
    const id = randomUUID();
    const datos = (cantidad: number, nota: string | null = null) => ({ sucursalId, clienteId: c, nota, lineas: [{ productoId: p, cantidad }] });
    await ok('POST', '/pedidos', { id, ...datos(1) });
    const leer = () => ok('GET', `/pedidos/${id}`);
    await probar({ leer, metodo: 'PUT', ruta: `/pedidos/${id}`, deBeto: datos(3), deAna: datos(3, 'De Ana'), quedo: { lineas: [{ cantidad: 3 }], nota: null }, quedaria: { nota: 'De Ana' } });

    const abierta = await leer();
    await ok('POST', `/pedidos/${id}/confirmar`, {}, beto);
    const choque = await pedir('PUT', `/pedidos/${id}`, datos(9), ana, abierta.version);
    expect([choque.estado, choque.cuerpo.codigo, choque.cuerpo.por, choque.cuerpo.actual.estado]).toEqual([409, 'editado_por_otro', nombreBeto, 'confirmado']);
    // Con la versión al día, el motivo es el de siempre.
    const cerrado = await pedir('PUT', `/pedidos/${id}`, datos(9), ana, choque.cuerpo.actual.version);
    expect([cerrado.estado, cerrado.cuerpo.codigo]).toEqual([409, undefined]);
  });

  it('confirmar un pedido que otra persona cambió no lo confirma', async () => {
    const [p, c] = [await producto(), await cliente()];
    const nuevo = async () => {
      const id = randomUUID();
      await ok('POST', '/pedidos', { id, sucursalId, clienteId: c, lineas: [{ productoId: p, cantidad: 1 }] });
      return id;
    };
    const id = await nuevo();
    const abierto = await ok('GET', `/pedidos/${id}`);
    await ok('PUT', `/pedidos/${id}`, { sucursalId, clienteId: c, lineas: [{ productoId: p, cantidad: 50 }] }, beto);
    const choque = await pedir('POST', `/pedidos/${id}/confirmar`, {}, ana, abierto.version);
    expect(choque.estado).toBe(409);
    expect(choque.cuerpo).toMatchObject({ codigo: 'editado_por_otro', por: nombreBeto, en: expect.any(String), actual: { estado: 'borrador', lineas: [{ cantidad: 50 }] } });
    expect((await ok('GET', `/pedidos/${id}`)).estado).toBe('borrador');
    await ok('POST', `/pedidos/${id}/confirmar`, {}, ana, choque.cuerpo.actual.version);
    expect((await ok('GET', `/pedidos/${id}`)).estado).toBe('confirmado');
    // Sin encabezado, como siempre.
    const otro = await nuevo();
    await ok('PUT', `/pedidos/${otro}`, { sucursalId, clienteId: c, lineas: [{ productoId: p, cantidad: 2 }] }, beto);
    await ok('POST', `/pedidos/${otro}/confirmar`, {}, ana);
  });

  it('una receta: la primera también cuenta', async () => {
    const [plato, insumo] = [await producto(), await producto({ precio: 0 })];
    await ok('POST', '/stock/movimientos', { productoId: insumo, sucursalId, tipo: 'ingreso', cantidad: 10, costoUnitario: 100 });
    const receta = (cantidad: number, nota?: string) => ({ modo: 'venta', rendimiento: 1, nota, insumos: [{ productoId: insumo, cantidad }] });
    await probar({ leer: () => ok('GET', `/recetas/${plato}`), metodo: 'PUT', ruta: `/recetas/${plato}`, deBeto: receta(1), deAna: receta(2, 'De Ana'), quedo: { receta: { nota: null } }, quedaria: { receta: { nota: 'De Ana' } } });
  });

  it('un rol y una sucursal', async () => {
    const { id } = await ok('POST', '/roles', { nombre: 'Ayudante', permisos: ['pedidos.ver'] });
    await probar({
      leer: async () => (await ok('GET', '/roles')).find((r: any) => r.id === id), metodo: 'PATCH', ruta: `/roles/${id}`,
      deBeto: { permisos: ['pedidos.ver', 'pedidos.crear'] }, deAna: { nombre: 'De Ana' }, quedo: { permisos: expect.arrayContaining(['pedidos.crear']) }, quedaria: { nombre: 'De Ana', permisos: expect.arrayContaining(['pedidos.crear']) },
    });
    const sucursal = (await ok('POST', '/sucursales', { nombre: 'Centro' })).id;
    const leer = async () => (await ok('GET', '/sucursales')).find((x: any) => x.id === sucursal);
    await probar({ leer, metodo: 'PATCH', ruta: `/sucursales/${sucursal}`, deBeto: { comuna: 'Ñuñoa' }, deAna: { direccion: 'De Ana 1' }, quedo: { comuna: 'Ñuñoa' }, quedaria: { direccion: 'De Ana 1', comuna: 'Ñuñoa' } });
  });

  it('guardar solo lo que una persona cambió no toca lo demás', async () => {
    const categoria = (await ok('POST', '/categorias', { nombre: 'Con todo', orden: 4 })).id;
    const id = await producto({ descripcion: 'Larga', categoriaId: categoria, codigosBarra: ['770100'], stockMinimo: 3, ubicacion: 'B-2', esAlcohol: true, garantiaMeses: 6 });
    const soloCambia = async (leer: () => Promise<any>, ruta: string, cuerpo: Record<string, unknown>) => {
      const { version: v1, ...antes } = await leer();
      await ok('PATCH', ruta, cuerpo, ana, v1);
      const { version: v2, ...despues } = await leer();
      expect(v2).not.toBe(v1);
      expect(despues, ruta).toEqual({ ...antes, ...cuerpo });
    };
    await soloCambia(() => ok('GET', `/productos/${id}`), `/productos/${id}`, { nombre: 'Solo el nombre' });
    await soloCambia(async () => (await ok('GET', '/categorias')).find((x: any) => x.id === categoria), `/categorias/${categoria}`, { nombre: 'Solo el nombre' });
    const c = await cliente({ email: 'a@b.cl', telefono: '2 2222 2222', diasCredito: 45 });
    await soloCambia(() => ok('GET', `/clientes/${c}`), `/clientes/${c}`, { giro: 'Solo el giro' });
    const { id: prov } = await ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial: 'Con todo', giro: 'Uno', email: 'p@b.cl', diasCredito: 60 });
    await soloCambia(async () => (await ok('GET', '/proveedores')).find((x: any) => x.id === prov), `/proveedores/${prov}`, { razonSocial: 'Solo el nombre' });
    const { id: lista } = await ok('POST', '/precios/listas', { nombre: 'Con todo', ajustePorcentaje: -3, redondeo: 10, categorias: [{ categoriaId: categoria, ajustePorcentaje: -8 }] });
    await soloCambia(() => ok('GET', `/precios/listas/${lista}`), `/precios/listas/${lista}`, { nombre: 'Solo el nombre' });
    const { id: suc } = await ok('POST', '/sucursales', { nombre: 'Con todo', direccion: 'Uno 1', comuna: 'Maipú' });
    await soloCambia(async () => (await ok('GET', '/sucursales')).find((x: any) => x.id === suc), `/sucursales/${suc}`, { nombre: 'Solo el nombre' });
  });

  it('dos que guardan a la vez con la misma versión: uno guarda y al otro se le avisa', async () => {
    const id = await producto();
    const { version } = await ok('GET', `/productos/${id}`);
    const rs = await Promise.all([pedir('PATCH', `/productos/${id}`, { precio: 1 }, ana, version), pedir('PATCH', `/productos/${id}`, { precio: 2 }, beto, version)]);
    expect(rs.map((r) => r.estado).sort()).toEqual([200, 409]);
  });

  it('un cambio que llega por la API lo firma la persona responsable de la llave', async () => {
    const id = await producto({ sku: 'DE-LLAVE' });
    const { version } = await ok('GET', `/productos/${id}`);
    const { llave } = await ok('POST', '/integraciones/llaves', { nombre: 'Tienda web', sistema: 'otro', permisos: ['productos.escribir'] }, beto);
    const r = await fetch(`${base}/integracion/v1/productos/por-sku/de-llave`, { method: 'PUT', headers: { authorization: `Bearer ${llave}`, 'content-type': 'application/json', 'idempotency-key': 'k1' }, body: JSON.stringify({ precio: 5 }) });
    expect(r.status).toBe(200);
    const choque = await pedir('PATCH', `/productos/${id}`, { nombre: 'De Ana' }, ana, version);
    expect([choque.estado, choque.cuerpo.por, choque.cuerpo.actual.precio]).toEqual([409, nombreBeto, 5]);
  });
});
