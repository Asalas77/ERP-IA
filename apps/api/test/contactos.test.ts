import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';
import { Bodegas, empresaConBodegas } from './inventario-apoyo';

describe('contactos y direcciones', () => {
  let ctx: Contexto;
  let e: Bodegas;
  let cliente: string;

  beforeAll(async () => {
    ctx = await crearContexto();
    e = await empresaConBodegas(ctx, 'Contactos SpA');
    cliente = (await e.ok('POST', '/clientes', { rut: rutDePrueba(), razonSocial: 'Cliente SpA', email: 'ficha@cliente.cl' })).id;
  });
  afterAll(() => ctx.cerrar());

  it('el PUT reemplaza la lista y conserva los id conocidos', async () => {
    const ruta = `/clientes/${cliente}/contactos`;
    const [ana, luis] = await e.ok('PUT', ruta, { contactos: [{ nombre: 'Ana', correo: 'ana@cliente.cl', usos: ['cobranza'] }, { nombre: 'Luis' }] });
    const despues = await e.ok('PUT', ruta, { contactos: [{ ...ana, cargo: 'Tesorera' }] });
    expect(despues).toMatchObject([{ id: ana.id, cargo: 'Tesorera', usos: ['cobranza'] }]);
    // Un id que ya no está, o de otra ficha, no se acepta.
    expect((await e.llamar('PUT', ruta, { contactos: [luis] })).estado).toBe(400);
    expect((await e.llamar('PUT', ruta, { contactos: Array.from({ length: 31 }, (_, i) => ({ nombre: `C${i}` })) })).estado).toBe(400);
  });

  it('las direcciones tienen una sola principal y sueltan el contacto que se borra', async () => {
    const ruta = `/clientes/${cliente}/direcciones`;
    const [contacto] = await e.ok('PUT', `/clientes/${cliente}/contactos`, { contactos: [{ nombre: 'Bodeguero' }] });
    const dos = [{ nombre: 'Obra Maipú', direccion: 'Calle 2', principal: true }, { nombre: 'Bodega', direccion: 'Calle 3', principal: true }];
    expect((await e.llamar('PUT', ruta, { direcciones: dos })).estado).toBe(400);
    const [d] = await e.ok('PUT', ruta, { direcciones: [{ ...dos[0], contactoId: contacto.id }] });
    await e.ok('PUT', `/clientes/${cliente}/contactos`, { contactos: [] });
    expect(await e.ok('GET', ruta)).toMatchObject([{ id: d.id, contactoId: null }]);
  });

  it('el borrador de un correo propone los contactos de su tipo', async () => {
    const borrador = () => e.ok('GET', `/correos/borrador?tipo=estado_cuenta&id=${cliente}`);
    await e.ok('PUT', `/clientes/${cliente}/contactos`, { contactos: [] });
    expect((await borrador()).para).toEqual(['ficha@cliente.cl']);
    await e.ok('PUT', `/clientes/${cliente}/contactos`, { contactos: [{ nombre: 'Ana', correo: 'ana@cliente.cl', usos: ['cobranza'] }, { nombre: 'Luis', correo: 'luis@cliente.cl', usos: ['ventas'] }] });
    expect((await borrador()).para).toEqual(['ana@cliente.cl']);
  });

  it('los permisos son los de cada ficha y otra empresa no la ve', async () => {
    const { id: proveedor } = await e.ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial: 'Proveedor SpA' });
    await e.ok('PUT', `/proveedores/${proveedor}/contactos`, { contactos: [{ nombre: 'Vendedor', usos: ['compras'] }] });
    const mozo = await invitar(ctx, e.t, { rol: 'Cajero' });
    const t = mozo.tokens.accessToken;
    expect((await e.llamar('GET', `/proveedores/${proveedor}/contactos`, undefined, t)).estado).toBe(403);
    expect((await e.llamar('PUT', `/proveedores/${proveedor}/contactos`, { contactos: [] }, t)).estado).toBe(403);
    const otra = await registrarEmpresa(ctx);
    expect((await ctx.http('GET', `/clientes/${cliente}/contactos`, { token: otra.tokens.accessToken })).estado).toBe(404);
  });
});
