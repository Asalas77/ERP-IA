import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claveDeCampo } from '../src/campos-propios/en-reportes';
import { Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';

describe('campos propios', () => {
  let ctx: Contexto;
  let t: string;
  let tenantId: string;
  let sucursalId: string;
  let ana: string;
  let beto: string;

  const pedir = (metodo: string, ruta: string, cuerpo?: unknown, token = t) => ctx.http(metodo as 'POST', ruta, { token, cuerpo });
  const crear = async (campo: Record<string, unknown>) => {
    const r = await pedir('POST', '/campos-propios', { entidad: 'cliente', tipo: 'texto', ...campo });
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
    return r.cuerpo as { id: string };
  };
  const leer = async (entidad: string, id: string, token = t) => (await pedir('GET', `/campos-propios/valores?entidad=${entidad}&entidadId=${id}`, undefined, token)).cuerpo;
  const guardar = (entidad: string, entidadId: string, valores: Record<string, unknown>, token = t) => pedir('PUT', '/campos-propios/valores', { entidad, entidadId, valores }, token);
  const correr = (d: Record<string, unknown>, token = t) => pedir('POST', '/reportes/medida/ejecutar', { conjunto: 'pedidos', medidas: ['unidades'], periodo: { tipo: 'este_mes' }, ...d }, token);

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx);
    t = d.tokens.accessToken;
    tenantId = d.tenantId;
    sucursalId = (await pedir('GET', '/sucursales')).cuerpo[0].id;
    ana = (await pedir('POST', '/clientes', { rut: rutDePrueba(), razonSocial: 'Ana SpA' })).cuerpo.id;
    beto = (await pedir('POST', '/clientes', { rut: rutDePrueba(), razonSocial: 'Beto Ltda' })).cuerpo.id;
  });
  afterAll(() => ctx.cerrar());

  it('guarda cada tipo, conserva lo que no se envía, explica lo que no calza y lo anota en la auditoría', async () => {
    const texto = await crear({ nombre: 'Contacto', ayuda: 'Con quién hablar' });
    const numero = await crear({ nombre: 'Metros', tipo: 'numero' });
    const fecha = await crear({ nombre: 'Aniversario', tipo: 'fecha' });
    const siNo = await crear({ nombre: 'Paga con OC', tipo: 'si_no' });
    const lista = await crear({ nombre: 'Tamaño', tipo: 'lista', opciones: ['Chico', 'Grande'] });

    const r = await guardar('cliente', ana, { [texto.id]: '  Marta  ', [numero.id]: -0.25, [fecha.id]: '2026-02-28', [siNo.id]: false, [lista.id]: 'Grande' });
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(200);
    expect(r.cuerpo.map((c: any) => [c.nombre, c.valor])).toEqual([['Contacto', 'Marta'], ['Metros', -0.25], ['Aniversario', '2026-02-28'], ['Paga con OC', false], ['Tamaño', 'Grande']]);
    // Solo cambia lo que se envía; vacío o null lo borra.
    await guardar('cliente', ana, { [texto.id]: ' ', [numero.id]: 1000 });
    expect((await leer('cliente', ana)).map((c: any) => c.valor)).toEqual([null, 1000, '2026-02-28', false, 'Grande']);
    expect((await leer('cliente', beto)).every((c: any) => c.valor === null)).toBe(true);

    const malos: [string, unknown][] = [[numero.id, '12'], [numero.id, 1e12], [numero.id, 0.12345678], [fecha.id, '2026-02-30'], [siNo.id, 'true'], [lista.id, 'chico'], [texto.id, 'x'.repeat(201)], [texto.id, 5]];
    for (const [id, valor] of malos) {
      const mal = await guardar('cliente', ana, { [id]: valor });
      expect(mal.estado, String(valor)).toBe(400);
      expect(mal.cuerpo.errores[id], String(valor)).toHaveLength(1);
    }
    expect((await guardar('cliente', randomUUID(), { [texto.id]: 'x' })).estado).toBe(404);
    expect((await guardar('proveedor', ana, { [texto.id]: 'x' })).estado).toBe(404);
    expect((await guardar('cliente', ana, { [randomUUID()]: 'x' })).estado).toBe(409);

    const log = await ctx.db.tx(tenantId, (q) => q<any>(`SELECT cambios FROM audit_logs WHERE entidad = 'cliente' AND entidad_id = $1 AND accion = 'editar' ORDER BY id`, [ana]));
    expect(log).toHaveLength(2);
    expect(log[1].cambios).toEqual({ Contacto: { antes: 'Marta', despues: null }, Metros: { antes: '-0.25', despues: '1000' } });
  });

  it('cuida lo escrito: no repite nombres, no quita opciones en uso, y lo usado se archiva en vez de borrarse', async () => {
    const c = await crear({ nombre: 'Ruta', tipo: 'lista', opciones: ['A', 'B'] });
    expect((await pedir('POST', '/campos-propios', { entidad: 'cliente', nombre: 'RUTA', tipo: 'texto' })).estado).toBe(409);
    await crear({ nombre: 'Ruta', entidad: 'producto' });
    for (const mal of [{ tipo: 'lista' }, { tipo: 'texto', opciones: ['x'] }, { tipo: 'lista', opciones: ['a', 'A'] }, { nombre: 'dos\nlíneas' }, { nombre: '' }, { entidad: 'usuario' }]) {
      expect((await pedir('POST', '/campos-propios', { entidad: 'cliente', nombre: 'Otro', tipo: 'texto', ...mal })).estado, JSON.stringify(mal)).toBe(400);
    }
    await guardar('cliente', ana, { [c.id]: 'A' });
    expect((await pedir('PATCH', `/campos-propios/${c.id}`, { opciones: ['B'] })).cuerpo.mensaje).toContain('«A»');
    expect((await pedir('PATCH', `/campos-propios/${c.id}`, { opciones: [] })).estado).toBe(400);
    expect((await pedir('PATCH', `/campos-propios/${c.id}`, { opciones: ['C', 'A'] })).cuerpo).toMatchObject({ nombre: 'Ruta', opciones: ['C', 'A'], activo: true, usos: 1 });
    expect((await pedir('DELETE', `/campos-propios/${c.id}`)).estado).toBe(409);

    await pedir('PATCH', `/campos-propios/${c.id}`, { activo: false });
    expect((await leer('cliente', ana)).some((x: any) => x.id === c.id)).toBe(false);
    expect((await guardar('cliente', ana, { [c.id]: 'C' })).estado).toBe(409);
    await pedir('PATCH', `/campos-propios/${c.id}`, { activo: true });
    expect((await leer('cliente', ana)).find((x: any) => x.id === c.id).valor).toBe('A');
    await guardar('cliente', ana, { [c.id]: null });
    expect((await pedir('DELETE', `/campos-propios/${c.id}`)).estado).toBe(200);
  });

  it('respeta los permisos de cada ficha y no se cruza entre empresas', async () => {
    const c = await crear({ nombre: 'Secreto' });
    await guardar('cliente', ana, { [c.id]: 'solo de aquí' });
    const cajero = (await invitar(ctx, t, { rol: 'Cajero' })).tokens.accessToken;
    expect((await pedir('GET', '/campos-propios', undefined, cajero)).estado).toBe(403);
    expect((await pedir('POST', '/campos-propios', { entidad: 'cliente', nombre: 'X', tipo: 'texto' }, cajero)).estado).toBe(403);
    expect((await guardar('producto', randomUUID(), {}, cajero)).estado).toBe(403);
    expect((await pedir('GET', `/campos-propios/valores?entidad=activo&entidadId=${ana}`, undefined, cajero)).estado).toBe(403);
    expect((await pedir('GET', `/campos-propios/valores?entidad=producto&entidadId=${ana}`, undefined, cajero)).estado).toBe(200);

    const otra = (await registrarEmpresa(ctx)).tokens.accessToken;
    expect((await pedir('GET', '/campos-propios', undefined, otra)).cuerpo).toEqual([]);
    expect(await leer('cliente', ana, otra)).toEqual([]);
    expect((await pedir('PATCH', `/campos-propios/${c.id}`, { nombre: 'Robado' }, otra)).estado).toBe(404);
    expect((await guardar('cliente', ana, { [c.id]: 'x' }, otra)).estado).toBe(404);
  });

  it('agrupan y filtran en los reportes a medida, también archivados, y con el permiso de la ficha', async () => {
    const producto = (await pedir('POST', '/productos', { nombre: 'Clavos', precio: 1190 })).cuerpo.id;
    const zona = await crear({ nombre: 'Zona', tipo: 'lista', opciones: ['Sur', 'Norte'] });
    const metros = await crear({ nombre: 'Superficie', tipo: 'numero' });
    const vip = await crear({ nombre: 'VIP', tipo: 'si_no' });
    const desde = await crear({ nombre: 'Cliente desde', tipo: 'fecha' });
    const contrato = await crear({ nombre: 'Contrato', entidad: 'pedido' });
    const marca = await crear({ nombre: 'Marca', entidad: 'producto' });
    const deOrden = await crear({ nombre: 'Obra', entidad: 'orden_compra' });
    await guardar('cliente', ana, { [zona.id]: 'Norte', [metros.id]: 100, [vip.id]: true, [desde.id]: '2020-05-01' });
    await guardar('cliente', beto, { [zona.id]: 'Sur', [metros.id]: 20 });
    await guardar('producto', producto, { [marca.id]: `D'Oro` });
    const sinZona = (await pedir('POST', '/clientes', { rut: rutDePrueba(), razonSocial: 'Carla EIRL' })).cuerpo.id;
    for (const [clienteId, cantidad] of [[ana, 3], [beto, 5], [sinZona, 1]] as const) {
      const p = await pedir('POST', '/pedidos', { id: randomUUID(), clienteId, sucursalId, lineas: [{ productoId: producto, cantidad }] });
      expect(p.estado, JSON.stringify(p.cuerpo)).toBe(201);
      if (clienteId === ana) expect((await guardar('pedido', p.cuerpo.id, { [contrato.id]: 'C-77' })).estado).toBe(200);
    }
    const [kZona, kMetros, kVip, kDesde, kContrato, kMarca] = [zona, metros, vip, desde, contrato, marca].map((c) => claveDeCampo(c.id));

    // En el orden de las opciones, y lo vacío al final.
    const porZona = await correr({ dimensiones: [kZona], orden: { campo: kZona, direccion: 'asc' } });
    expect(porZona.estado, JSON.stringify(porZona.cuerpo)).toBe(200);
    expect(porZona.cuerpo.filas).toEqual([{ [kZona]: 'Sur', unidades: 5 }, { [kZona]: 'Norte', unidades: 3 }, { [kZona]: 'Sin dato', unidades: 1 }]);
    expect(porZona.cuerpo.columnas[0].nombre).toBe('Zona (cliente)');
    expect((await correr({ dimensiones: [kContrato, kMarca, kVip] })).cuerpo.filas).toContainEqual({ [kContrato]: 'C-77', [kMarca]: `D'Oro`, [kVip]: 'Sí', unidades: 3 });
    expect((await correr({ dimensiones: [kDesde] })).cuerpo.filas).toContainEqual({ [kDesde]: '2020-05-01', unidades: 3 });

    const total = async (campo: string, operador: string, valor?: unknown) => {
      const r = await correr({ filtros: [{ campo, operador, ...(valor === undefined ? {} : { valor }) }] });
      expect(r.estado, JSON.stringify(r.cuerpo)).toBe(200);
      return r.cuerpo.totales.unidades;
    };
    expect(await total(kZona, 'en', ['sur', 'norte'])).toBe(8);
    expect(await total(kZona, 'distinto', 'Sur')).toBe(4);
    expect(await total(kMetros, 'mayor', 50)).toBe(3);
    expect(await total(kMetros, 'entre', [10, 100])).toBe(8);
    expect(await total(kVip, 'igual', true)).toBe(3);
    expect(await total(kDesde, 'menor', '2021-01-01')).toBe(3);
    expect(await total(kMarca, 'contiene', `d'o`)).toBe(9);
    expect(await total(kContrato, 'vacio')).toBe(6);

    // Los de una orden de compra no aparecen; los de cliente, solo en datos que tienen cliente; un número no agrupa.
    const catalogo = (await pedir('GET', '/reportes/medida/catalogo')).cuerpo as any[];
    const de = (clave: string, lista = 'dimensiones') => catalogo.find((c) => c.clave === clave)[lista].map((x: any) => x.clave);
    expect(de('ventas')).toEqual(expect.arrayContaining([kZona, kMarca]));
    expect(de('ventas')).not.toContain(kContrato);
    expect(de('stock')).not.toContain(kZona);
    expect(de('pedidos', 'filtros')).toContain(kMetros);
    expect(JSON.stringify(catalogo)).not.toContain(claveDeCampo(deOrden.id));
    expect((await correr({ dimensiones: [kMetros] })).estado).toBe(400);
    expect((await correr({ dimensiones: [claveDeCampo(deOrden.id)] })).estado).toBe(400);
    expect((await correr({ dimensiones: [claveDeCampo(randomUUID())] })).cuerpo.mensaje).toContain('ya no existe');

    // Uno que usa un reporte guardado no se borra, y archivado sigue funcionando.
    const reporte = await pedir('POST', '/reportes/medida', { id: randomUUID(), nombre: 'Por marca', definicion: { conjunto: 'pedidos', medidas: ['unidades'], dimensiones: [kMarca], periodo: { tipo: 'este_mes' } } });
    expect(reporte.estado, JSON.stringify(reporte.cuerpo)).toBe(201);
    await guardar('producto', producto, { [marca.id]: null });
    expect((await pedir('DELETE', `/campos-propios/${marca.id}`)).cuerpo.mensaje).toContain('lo usa 1 reporte');
    await pedir('PATCH', `/campos-propios/${zona.id}`, { activo: false });
    expect((await correr({ dimensiones: [kZona] })).cuerpo.columnas[0].nombre).toBe('Zona (cliente, archivado)');

    // Quien no puede abrir la ficha del cliente tampoco ve sus campos en un reporte.
    const rol = await pedir('POST', '/roles', { nombre: 'Analista de pedidos', permisos: ['pedidos.ver', 'reportes.disenar'] });
    expect(rol.estado, JSON.stringify(rol.cuerpo)).toBe(201);
    const analista = (await invitar(ctx, t, { rol: 'Analista de pedidos' })).tokens.accessToken;
    expect((await correr({ dimensiones: [kContrato] }, analista)).estado).toBe(200);
    expect((await correr({ dimensiones: [kZona] }, analista)).estado).toBe(403);
    expect((await correr({ filtros: [{ campo: kMetros, operador: 'mayor', valor: 1 }] }, analista)).estado).toBe(403);
    expect(JSON.stringify((await pedir('GET', '/reportes/medida/catalogo', undefined, analista)).cuerpo)).not.toContain(kZona);
  });
});
