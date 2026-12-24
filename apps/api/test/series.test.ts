import { randomUUID } from 'node:crypto';
import { calcularCobro, leerSeries } from '@erpia/dominio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { crearApiSiiFalsa } from './api-sii-falsa';
import { Contexto, crearContexto, invitar } from './harness';
import { empresaConBodegas } from './inventario-apoyo';

describe('números de serie y garantía', () => {
  let ctx: Contexto;
  let e: Awaited<ReturnType<typeof empresaConBodegas>>;
  let t: string;
  let taladro: string;
  let tornillo: string;
  let duo: string;
  let falsa: Awaited<ReturnType<typeof crearApiSiiFalsa>>;

  const http = (metodo: string, ruta: string, cuerpo?: unknown, token = t) => ctx.http(metodo, ruta, { token, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown, token = t) => {
    const r = await http(metodo, ruta, cuerpo, token);
    expect(r.estado, `${metodo} ${ruta}: ${JSON.stringify(r.cuerpo)}`).toBeLessThan(300);
    return r.cuerpo;
  };
  const precio: Record<string, number> = {};
  const vender = (lineas: { p: string; n: number; series?: string[] }[], extra: object = {}) =>
    http('POST', '/ventas', {
      id: randomUUID(), cajaId: e.cajas[e.a], lineas: lineas.map((l) => ({ productoId: l.p, cantidad: l.n, ...(l.series ? { series: l.series } : {}) })),
      pagos: [{ medio: 'efectivo', monto: calcularCobro(lineas.reduce((x, l) => x + precio[l.p] * l.n, 0), 0).efectivoACobrar }], ...extra,
    });
  const devolver = (ventaId: string, linea: object, extra: object = {}) =>
    http('POST', `/ventas/${ventaId}/devoluciones`, { id: randomUUID(), motivo: 'Falla de fábrica', medio: 'transferencia', lineas: [{ linea: 1, ...linea }], ...extra });
  const serie = async (numero: string) => {
    const { datos } = await ok('GET', `/inventario/series?buscar=${numero}`);
    return datos.find((x: any) => x.numero === numero);
  };
  const stock = async () => Number((await e.sql(`SELECT cantidad FROM stock WHERE producto_id = $1 AND sucursal_id = $2`, [taladro, e.a]))[0].cantidad);

  beforeAll(async () => {
    falsa = await crearApiSiiFalsa();
    process.env.API_SII_URL = falsa.url;
    ctx = await crearContexto();
    e = await empresaConBodegas(ctx, 'Ferretería con Series SpA');
    t = e.t;
    const crear = async (cuerpo: { precio: number } & Record<string, unknown>) => {
      const { id } = await ok('POST', '/productos', cuerpo);
      precio[id] = cuerpo.precio;
      return id as string;
    };
    taladro = await crear({ nombre: 'Taladro', precio: 50_000, controlSeries: true, garantiaMeses: 6 });
    tornillo = await crear({ nombre: 'Tornillo', precio: 100 });
    duo = await crear({ nombre: 'Dúo de taladros', precio: 90_000, tipo: 'pack', packDe: taladro, packCantidad: 2 });
    for (const [productoId, sucursalId, cantidad] of [[taladro, e.a, 10], [taladro, e.b, 5], [tornillo, e.a, 100]] as const) {
      await ok('POST', '/stock/movimientos', { productoId, sucursalId, tipo: 'ingreso', cantidad, costoUnitario: 50 });
    }
  }, 120_000);
  afterAll(async () => {
    await ctx?.cerrar();
    await falsa?.cerrar();
    delete process.env.API_SII_URL;
  });

  it('lee números pegados o escaneados en cualquier formato', () => {
    expect(leerSeries(' ab-1\nAB-2, ab-1;x9\t')).toEqual(['AB-1', 'AB-2', 'X9']);
  });

  it('solo para productos por unidad; el pack usa los de su base', async () => {
    expect((await http('POST', '/productos', { nombre: 'Cable', precio: 500, unidad: 'MT', controlSeries: true })).estado).toBe(400);
    expect((await http('PATCH', `/productos/${duo}`, { controlSeries: true })).estado).toBe(400);
    expect(await ok('GET', `/productos/${taladro}`)).toMatchObject({ controlSeries: true, garantiaMeses: 6 });
    expect((await ok('GET', `/productos/${duo}`)).controlSeries).toBe(true);
    expect((await ok('GET', `/productos/${tornillo}`)).controlSeries).toBe(false);
  });

  it('anota los números de lo que hay en stock, sin pasarse ni repetir', async () => {
    const ingresar = (numeros: string[], extra: object = {}) => http('POST', '/inventario/series', { productoId: taladro, sucursalId: e.a, numeros, nota: 'Factura 123', ...extra });
    expect((await ingresar(['t-1', 'T-2', 'T-3', 'T-4'])).cuerpo).toEqual({ ingresadas: 4 });
    expect((await ingresar(['T-5', 'T-4'])).cuerpo.mensaje).toContain('T-4');
    expect(await serie('T-5')).toBeUndefined();
    expect((await ingresar(Array.from({ length: 7 }, (_, i) => `X-${i}`))).cuerpo.mensaje).toContain('hay 6 sin número');
    expect((await ingresar(['Z-1'], { productoId: tornillo })).estado).toBe(400);
    expect((await ingresar(['con espacio'])).estado).toBe(400);
    expect((await ok('GET', `/inventario/series/resumen?productoId=${taladro}`))[0]).toMatchObject({ stock: 10, disponibles: 4, sinNumero: 6 });
    expect(await serie('T-1')).toMatchObject({ estado: 'disponible', garantia: null, venta: null });
  });

  it('la venta exige un número por unidad y no deja vender dos veces el mismo', async () => {
    const antes = await stock();
    expect((await vender([{ p: taladro, n: 1 }])).cuerpo.mensaje).toContain('lleva un número de serie');
    expect((await vender([{ p: taladro, n: 2, series: ['T-1'] }])).estado).toBe(400);
    expect((await vender([{ p: taladro, n: 1, series: ['T-1'] }, { p: taladro, n: 1, series: ['T-1'] }])).cuerpo.mensaje).toContain('repetida');
    expect((await vender([{ p: tornillo, n: 1, series: ['T-1'] }])).estado).toBe(400);
    expect(await stock()).toBe(antes);

    const v = await vender([{ p: tornillo, n: 5 }, { p: taladro, n: 1, series: ['t-1'] }]);
    expect(v.estado, JSON.stringify(v.cuerpo)).toBe(201);
    expect(v.cuerpo.lineas[1]).toMatchObject({ series: ['T-1'], seriesVendidas: ['T-1'], seriesPorAnotar: 0 });
    const [{ hasta }] = await e.sql(`SELECT ($1::date + interval '6 months')::date::text AS hasta`, [hoyEnChile()]);
    const x = await serie('T-1');
    expect(x).toMatchObject({ estado: 'vendida', garantia: { hasta, vigente: true }, venta: { numero: v.cuerpo.numero, fecha: hoyEnChile() } });

    const otra = await vender([{ p: taladro, n: 1, series: ['T-1'] }]);
    expect(otra.estado).toBe(409);
    expect(otra.cuerpo.mensaje).toContain('ya se vendió');
    expect(await stock()).toBe(antes - 1);
    // Reenviar la misma venta no la duplica ni choca con sus propios números.
    const id = randomUUID();
    const cuerpo = [{ p: taladro, n: 1, series: ['T-2'] }];
    expect([(await vender(cuerpo, { id })).estado, (await vender(cuerpo, { id })).estado]).toEqual([201, 201]);
  });

  it('dos cajas que venden el mismo número a la vez: solo una lo logra', async () => {
    const r = await Promise.all([vender([{ p: taladro, n: 1, series: ['CARRERA'] }]), vender([{ p: taladro, n: 1, series: ['CARRERA'] }])]);
    expect(r.map((x) => x.estado).sort()).toEqual([201, 409]);
  });

  it('un número sin ingresar se crea al vender, y un pack pide los de todas sus unidades', async () => {
    const v = await vender([{ p: duo, n: 1, series: ['N-1', 'T-3'] }]);
    expect(v.estado, JSON.stringify(v.cuerpo)).toBe(201);
    expect(await serie('N-1')).toMatchObject({ estado: 'vendida', producto: { id: taladro } });
    expect((await vender([{ p: duo, n: 1, series: ['N-2'] }])).cuerpo.mensaje).toContain('2 números');
  });

  it('una devolución parcial dice qué número vuelve; el que no reingresa queda de baja', async () => {
    const v = (await vender([{ p: taladro, n: 2, series: ['D-1', 'D-2'] }])).cuerpo;
    expect((await devolver(v.id, { cantidad: 1 })).cuerpo.mensaje).toContain('número de serie que vuelve');
    expect((await devolver(v.id, { cantidad: 1, series: ['T-1'] })).estado).toBe(400);
    expect((await devolver(v.id, { cantidad: 1, series: ['D-2'] })).estado).toBeLessThan(300);
    expect(await serie('D-2')).toMatchObject({ estado: 'disponible', garantia: null });
    // Lo que queda vuelve completo: no hace falta decir cuál.
    expect((await devolver(v.id, { cantidad: 1 }, { reingresaStock: false })).estado).toBeLessThan(300);
    const baja = await serie('D-1');
    expect(baja.estado).toBe('baja');
    expect((await vender([{ p: taladro, n: 1, series: ['D-1'] }])).cuerpo.mensaje).toContain('dada de baja');
    const detalle = await ok('GET', `/inventario/series/${baja.id}`);
    expect(detalle.historia.map((h: any) => [h.tipo, h.ventaNumero])).toEqual([['devolucion', v.numero], ['venta', v.numero]]);
    // El comprobante conserva lo que se entregó.
    expect((await ok('GET', `/ventas/${v.id}`)).lineas[0]).toMatchObject({ series: ['D-1', 'D-2'], seriesVendidas: [], seriesPorAnotar: 0 });
  });

  it('se da de baja, se recupera o se cambia de sucursal con su motivo; uno vendido, no', async () => {
    const x = await serie('T-4');
    const cambiar = (id: string, cuerpo: object) => http('PATCH', `/inventario/series/${id}`, cuerpo);
    expect((await cambiar(x.id, { estado: 'baja' })).estado).toBe(400);
    expect((await cambiar(x.id, { estado: 'baja', motivo: 'Robado' })).estado).toBe(200);
    expect((await cambiar(x.id, { sucursalId: e.b, motivo: 'Traslado 1' })).estado).toBe(409);
    expect((await cambiar(x.id, { estado: 'disponible', motivo: 'Apareció' })).estado).toBe(200);
    expect((await cambiar(x.id, { sucursalId: e.b, motivo: 'Traslado 1' })).estado).toBe(200);
    expect((await serie('T-4')).sucursal.id).toBe(e.b);
    expect((await cambiar((await serie('T-1')).id, { estado: 'baja', motivo: 'Robado' })).estado).toBe(409);
  });

  it('sin conexión la venta entra igual y queda por revisar; después se anota el número correcto', async () => {
    const turno = (await ok('GET', `/cajas/${e.cajas[e.a]}/turno`)).turno.id;
    await ok('PATCH', `/cajas/${e.cajas[e.a]}`, { sinConexion: true });
    const yo = (await ok('GET', '/auth/yo')).usuario.id;
    const subir = async (series: string[]) => {
      const id = randomUUID();
      const r = await ok('POST', '/ventas/sin-conexion', {
        id, cajaId: e.cajas[e.a], turnoId: turno, vendedorId: yo, ocurridaEn: new Date().toISOString(), total: 50_000, pagos: [{ medio: 'efectivo', monto: 50_000 }],
        lineas: [{ productoId: taladro, descripcion: 'Taladro', cantidad: 1, precio: 50_000, precioBase: 50_000, exento: false, series }],
      });
      return { id, porRevisar: r.porRevisar };
    };
    expect((await subir(['OFF-1'])).porRevisar).toBe(false);
    const mala = await subir(['T-1']);
    expect(mala.porRevisar).toBe(true);
    expect((await e.sql(`SELECT motivos FROM ventas_sin_conexion WHERE venta_id = $1`, [mala.id]))[0].motivos).toEqual(['series']);
    expect((await ok('GET', `/ventas/${mala.id}`)).lineas[0]).toMatchObject({ series: ['T-1'], seriesVendidas: [], seriesPorAnotar: 1 });
    const anotar = (series: string[]) => http('POST', `/inventario/series/ventas/${mala.id}`, { linea: 1, series });
    expect((await anotar(['T-1'])).estado).toBe(409);
    expect((await anotar(['OFF-2', 'OFF-3'])).estado).toBe(400);
    expect((await anotar(['OFF-2'])).estado).toBe(200);
    expect((await anotar(['OFF-3'])).cuerpo.mensaje).toContain('ya tiene todos');
    expect((await serie('OFF-2')).garantia.vigente).toBe(true);
  });

  it('quien vende consulta, pero no ingresa; otra empresa no ve nada', async () => {
    const cajero = (await invitar(ctx, t, { rol: 'Cajero' })).tokens.accessToken;
    expect((await http('GET', '/inventario/series?buscar=T-', undefined, cajero)).cuerpo.total).toBeGreaterThan(0);
    expect((await http('POST', '/inventario/series', { productoId: taladro, sucursalId: e.a, numeros: ['C-1'] }, cajero)).estado).toBe(403);
    const otra = await empresaConBodegas(ctx, 'Otra SpA');
    expect((await http('GET', '/inventario/series', undefined, otra.t)).cuerpo).toEqual({ total: 0, datos: [] });
    expect((await http('GET', `/inventario/series/${(await serie('T-1')).id}`, undefined, otra.t)).estado).toBe(404);
  });

  it('la boleta lleva los números en la descripción de la línea', async () => {
    await ok('PATCH', '/empresa', { giro: 'Ferretería' });
    await ok('PUT', '/facturacion/datos', { direccion: 'Calle 1', comuna: 'Ñuñoa', ciudad: 'Santiago', actecos: [475201] });
    await ok('POST', '/facturacion/conectar');
    expect((await vender([{ p: taladro, n: 1, series: ['B-1'] }])).estado).toBe(201);
    expect((falsa.documentos.at(-1)!.cuerpo as any).detalle[0]).toMatchObject({ nombre: 'Taladro', descripcion: 'N° de serie: B-1' });
  });

  describe('traslados y mermas', () => {
    let sierra: string;
    const estados = async (...ns: string[]) => Promise.all(ns.map(async (n) => { const x = await serie(n); return [x.estado, x.sucursal.id === e.a ? 'a' : 'b']; }));
    const enviar = async (cantidad: number, cuerpo: object = {}) => {
      const { id } = await ok('POST', '/inventario/traslados', { origenId: e.a, destinoId: e.b, lineas: [{ productoId: sierra, cantidad }] });
      return { id: id as string, r: await http('POST', `/inventario/traslados/${id}/enviar`, cuerpo) };
    };
    const lleva = (...numeros: string[]) => ({ series: [{ productoId: sierra, numeros }] });
    beforeAll(async () => {
      ({ id: sierra } = await ok('POST', '/productos', { nombre: 'Sierra', precio: 30_000, controlSeries: true }));
      precio[sierra] = 30_000;
      await ok('POST', '/stock/movimientos', { productoId: sierra, sucursalId: e.a, tipo: 'ingreso', cantidad: 7, costoUnitario: 50 });
      // Siete en stock y seis con número: una puede salir sin él.
      await ok('POST', '/inventario/series', { productoId: sierra, sucursalId: e.a, numeros: ['S-1', 'S-2', 'S-3', 'S-4', 'S-5', 'S-6'] });
    });

    it('al enviar pide los números que no se explican por mercadería sin número, y en camino no se venden', async () => {
      const { id, r } = await enviar(3);
      expect(r.estado).toBe(409);
      expect(r.cuerpo).toMatchObject({ codigo: 'faltan_series', productos: [{ productoId: sierra, nombre: 'Sierra', minimo: 2, maximo: 3 }] });
      const intentar = (cuerpo: object) => http('POST', `/inventario/traslados/${id}/enviar`, cuerpo);
      expect((await intentar(lleva('S-1', 'NO-HAY'))).cuerpo.mensaje).toContain('no está ingresada');
      expect((await intentar(lleva('S-1', 'S-1'))).estado).toBe(400);
      expect((await intentar(lleva('S-1', 'S-2', 'S-3', 'S-4'))).estado).toBe(400);
      expect((await intentar({ series: [{ productoId: tornillo, numeros: ['S-1'] }] })).estado).toBe(400);
      expect(await estados('S-1')).toEqual([['disponible', 'a']]);

      const enviado = await intentar(lleva('S-1', 's-2'));
      expect(enviado.estado, JSON.stringify(enviado.cuerpo)).toBeLessThan(300);
      expect(enviado.cuerpo.lineas[0].series).toEqual([{ numero: 'S-1', llego: null }, { numero: 'S-2', llego: null }]);
      expect(await estados('S-1', 'S-2')).toEqual([['en_camino', 'a'], ['en_camino', 'a']]);
      expect((await vender([{ p: sierra, n: 1, series: ['S-1'] }])).cuerpo.mensaje).toContain('en camino');
      expect((await http('PATCH', `/inventario/series/${(await serie('S-1')).id}`, { estado: 'baja', motivo: 'Robado' })).estado).toBe(409);
      // No se cierra una sucursal que espera mercadería.
      expect((await http('PATCH', `/sucursales/${e.b}`, { activa: false })).cuerpo.mensaje).toContain('en camino');

      const recibir = (linea: object) => http('POST', `/inventario/traslados/${id}/recibir`, { lineas: [{ linea: 1, motivoDiferencia: 'Se cayó', ...linea }] });
      // Faltan dos y solo una iba sin número: hay que decir cuál de las otras no llegó.
      expect((await recibir({ recibida: 1 })).cuerpo.mensaje).toContain('qué número de serie no llegó');
      expect((await recibir({ recibida: 1, seriesFaltantes: ['S-3'] })).estado).toBe(400);
      expect((await recibir({ recibida: 3, seriesFaltantes: ['S-1'] })).estado).toBe(400);
      const llego = await recibir({ recibida: 1, seriesFaltantes: ['S-2'] });
      expect(llego.estado, JSON.stringify(llego.cuerpo)).toBeLessThan(300);
      expect(llego.cuerpo.lineas[0].series).toEqual([{ numero: 'S-1', llego: true }, { numero: 'S-2', llego: false }]);
      expect(await estados('S-1', 'S-2')).toEqual([['disponible', 'b'], ['baja', 'b']]);
      const resumen = await ok('GET', `/inventario/series/resumen?productoId=${sierra}`);
      expect(resumen.map((x: any) => x.sinNumero)).toEqual([0, 0]);
    });

    it('anular un traslado en camino devuelve sus números al origen', async () => {
      const { id, r } = await enviar(1, lleva('S-3'));
      expect(r.estado, JSON.stringify(r.cuerpo)).toBeLessThan(300);
      await ok('POST', `/inventario/traslados/${id}/anular`, { motivo: 'Se suspendió' });
      expect(await estados('S-3')).toEqual([['disponible', 'a']]);
      expect((await ok('GET', `/inventario/series/${(await serie('S-3')).id}`)).historia.map((h: any) => h.tipo)).toEqual(['traslado', 'traslado', 'ingreso']);
    });

    it('una merma o un ajuste que resta da de baja sus números', async () => {
      const mover = (cuerpo: object) => http('POST', '/stock/movimientos', { productoId: sierra, sucursalId: e.a, motivo: 'Se rompió', ...cuerpo });
      expect((await mover({ tipo: 'merma', cantidad: 1 })).cuerpo).toMatchObject({ codigo: 'faltan_series' });
      expect((await mover({ tipo: 'merma', cantidad: 1, series: ['S-1'] })).cuerpo.mensaje).toContain('otra sucursal');
      expect((await mover({ tipo: 'ajuste', cantidad: 1, series: ['S-4'] })).estado).toBe(400);
      expect((await mover({ tipo: 'merma', cantidad: 1, series: ['S-4'] })).estado).toBe(201);
      expect((await mover({ tipo: 'ajuste', cantidad: -1, series: ['S-5'] })).estado).toBe(201);
      expect(await estados('S-4', 'S-5')).toEqual([['baja', 'a'], ['baja', 'a']]);
      // El conteo no sabe cuál falta: queda a la vista en la ficha.
      expect((await mover({ tipo: 'conteo', cantidad: 1 })).estado).toBe(201);
      expect((await ok('GET', `/inventario/series/resumen?productoId=${sierra}`))[0].sinNumero).toBe(-1);
      expect((await http('POST', '/stock/movimientos', { productoId: tornillo, sucursalId: e.a, motivo: 'Se perdió', tipo: 'merma', cantidad: 1, series: ['S-6'] })).estado).toBe(400);
    });
  });
});
