import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { correoFalso, pedirArchivo, textoPdf } from './correos-apoyo';
import { Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';

describe('solicitudes y cotizaciones de compra', () => {
  let ctx: Contexto;
  let correo: ReturnType<typeof correoFalso>;
  let dueno: string;
  let bodega: string;
  let sucursalId: string;
  let productoId: string;
  let a: string;
  let b: string;
  const pedir = (metodo: string, ruta: string, cuerpo?: unknown, t = dueno) => ctx.http(metodo as 'POST', ruta, { token: t, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown, t = dueno): Promise<any> => {
    const r = await pedir(metodo, ruta, cuerpo, t);
    expect(r.estado, `${metodo} ${ruta}: ${JSON.stringify(r.cuerpo)}`).toBeLessThan(300);
    return r.cuerpo;
  };
  const solicitar = (lineas: unknown[] = [{ productoId, cantidad: 10 }]) => ok('POST', '/solicitudes-compra', { sucursalId, motivo: 'Se acabó', lineas }, bodega);
  const cotizar = (lineas: unknown[]) => ok('POST', '/cotizaciones-compra', { sucursalId, proveedorIds: [a, b], lineas });
  const responder = (id: string, proveedor: string, lineas: unknown[]) => ok('PUT', `/cotizaciones-compra/${id}/respuestas/${proveedor}`, { lineas });
  const ordenes = async () => (await ok('GET', '/ordenes-compra?limite=200')).length;

  beforeAll(async () => {
    ctx = await crearContexto();
    correo = correoFalso(ctx);
    dueno = (await registrarEmpresa(ctx)).tokens.accessToken;
    bodega = (await invitar(ctx, dueno, { rol: 'Bodega' })).tokens.accessToken;
    sucursalId = (await ok('GET', '/sucursales'))[0].id;
    a = (await ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial: 'Alfa Distribuciones', email: 'ventas@alfa.test' })).id;
    b = (await ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial: 'Beta Mayorista', email: 'ventas@beta.test' })).id;
    productoId = (await ok('POST', '/productos', { nombre: 'Harina', precio: 2000 })).id;
  }, 180_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await ctx?.cerrar();
  });

  it('la pide bodega y la cotiza quien compra; el PDF y el correo no nombran a los demás', async () => {
    const x = await solicitar([{ productoId, cantidad: 10 }, { descripcion: 'Bolsas grandes', cantidad: 100 }]);
    expect(x.estado).toBe('enviada');
    expect((await pedir('POST', '/cotizaciones-compra', {}, bodega)).estado).toBe(403);
    const c = await cotizar(x.lineas.map((l: any) => ({ productoId: l.producto?.id ?? null, descripcion: l.descripcion, cantidad: l.cantidad, solicitudId: x.id })));
    expect((await ok('GET', `/solicitudes-compra/${x.id}`)).estado).toBe('en_cotizacion');
    expect((await ok('POST', `/cotizaciones-compra/${c.id}/enviar`)).estado).toBe('enviada');
    await correo.correr();
    expect(correo.enviados.map((m) => m.para)).toEqual(expect.arrayContaining([['ventas@alfa.test'], ['ventas@beta.test']]));
    for (const m of correo.enviados) {
      const [suyo, ajeno] = m.para[0] === 'ventas@alfa.test' ? ['Alfa', 'Beta'] : ['Beta', 'Alfa'];
      const texto = m.texto + textoPdf(m.adjuntos[0].contenido as Buffer).join('\n');
      expect(texto).toContain(suyo);
      expect(texto).not.toContain(ajeno);
    }
    const hoja = await pedirArchivo(ctx, `/cotizaciones-compra/${c.id}/pdf?proveedorId=${a}`, dueno);
    expect(hoja.estado).toBe(200);
    expect(textoPdf(hoja.contenido).join('\n')).not.toContain('Beta');

    await responder(c.id, a, [{ linea: 1, precio: 900, cantidad: 10, plazoDias: 3 }]);
    const r = await responder(c.id, b, [{ linea: 1, precio: 950, cantidad: 10 }, { linea: 2, precio: 50, cantidad: 100 }]);
    expect(r.proveedores.find((p: any) => p.id === b).total).toBe(14500);

    const antes = await ordenes();
    // La línea escrita a mano exige un producto: no se crea ninguna orden.
    const mal = await pedir('POST', `/cotizaciones-compra/${c.id}/adjudicar`, { adjudicaciones: [{ linea: 1, proveedorId: a, cantidad: 10 }, { linea: 2, proveedorId: b, cantidad: 100 }] });
    expect(mal.estado).toBe(400);
    expect(await ordenes()).toBe(antes);

    const bolsas = (await ok('POST', '/productos', { nombre: 'Bolsa', precio: 100 })).id;
    const cuerpo = { adjudicaciones: [{ linea: 1, proveedorId: a, cantidad: 6 }, { linea: 1, proveedorId: b, cantidad: 4 }, { linea: 2, proveedorId: b, cantidad: 100 }], productos: [{ linea: 2, productoId: bolsas }] };
    const dos = await Promise.all([pedir('POST', `/cotizaciones-compra/${c.id}/adjudicar`, cuerpo), pedir('POST', `/cotizaciones-compra/${c.id}/adjudicar`, cuerpo)]);
    expect(dos.map((d) => d.estado).sort()).toEqual([200, 409]);
    expect(await ordenes()).toBe(antes + 2);
    const ficha = await ok('GET', `/solicitudes-compra/${x.id}`);
    expect(ficha.estado).toBe('atendida');
    expect(ficha.ordenes).toHaveLength(2);
    const avisos = await ok('GET', '/notificaciones', undefined, bodega);
    expect(JSON.stringify(avisos)).toContain('ya tiene orden de compra');
    const rel = await ok('GET', `/relacionados/${x.id}?tipo=solicitud_compra`);
    expect(new Set(rel.documentos.map((d: any) => d.tipo))).toEqual(new Set(['solicitud_compra', 'cotizacion_compra', 'orden_compra']));
  });

  it('rechazar, anular y lo que ve cada uno', async () => {
    const x = await solicitar();
    expect((await pedir('POST', `/solicitudes-compra/${x.id}/rechazar`, { motivo: 'No va' }, bodega)).estado).toBe(403);
    expect((await ok('POST', `/solicitudes-compra/${x.id}/rechazar`, { motivo: 'No va' })).estado).toBe('rechazada');
    const y = await solicitar();
    expect((await ok('POST', `/solicitudes-compra/${y.id}/anular`, undefined, bodega)).estado).toBe('anulada');
    const otra = (await registrarEmpresa(ctx)).tokens.accessToken;
    expect((await pedir('GET', `/solicitudes-compra/${y.id}`, undefined, otra)).estado).toBe(404);
    const c = await cotizar([{ productoId, cantidad: 1 }]);
    expect((await ok('POST', `/cotizaciones-compra/${c.id}/anular`)).estado).toBe('anulada');
    expect((await pedir('POST', `/cotizaciones-compra/${c.id}/enviar`)).estado).toBe(409);
  });

  it('pasa por las reglas de aprobación: la solicitud espera y las órdenes adjudicadas quedan por aprobar', async () => {
    const roles = await ok('GET', '/roles');
    const rol = (n: string) => roles.find((r: any) => r.nombre === n).id;
    await ok('POST', '/aprobaciones/flujos', { nombre: 'Pedidos de bodega', tipo: 'solicitud_compra', etapas: [{ nombre: 'Dueño', roles: [rol('Dueño')], usuarios: [], minimo: 1 }] });
    const x = await solicitar();
    const c = { sucursalId, proveedorIds: [a], lineas: [{ productoId, cantidad: 10, solicitudId: x.id }] };
    expect((await pedir('POST', '/cotizaciones-compra', c)).estado).toBe(409);
    const [pendiente] = (await ok('GET', '/aprobaciones')).datos;
    expect((await ok('POST', `/aprobaciones/${pendiente.id}/aprobar`, {})).estado).toBe('aprobada');
    await ok('POST', '/aprobaciones/flujos', { nombre: 'Órdenes', tipo: 'orden_compra', etapas: [{ nombre: 'Dueño', roles: [rol('Dueño')], usuarios: [], minimo: 1 }], duenoSeAprueba: true });
    const cot = await ok('POST', '/cotizaciones-compra', c);
    await ok('POST', `/cotizaciones-compra/${cot.id}/enviar`);
    await responder(cot.id, a, [{ linea: 1, precio: 800, cantidad: 10 }]);
    const r = await ok('POST', `/cotizaciones-compra/${cot.id}/adjudicar`, { adjudicaciones: [{ linea: 1, proveedorId: a, cantidad: 10 }] });
    expect((await ok('GET', `/ordenes-compra/${r.ordenes[0].id}`)).estado).toBe('por_aprobar');
  });
});
