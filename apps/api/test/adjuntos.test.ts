import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { limpiarNombre, tipoDeArchivo } from '../src/adjuntos/tipos-archivo';
import { Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';

const pdf = (texto: string) => Buffer.from(`%PDF-1.4\n${texto}\n%%EOF`);

describe('archivos adjuntos', () => {
  let ctx: Contexto;
  let t: string;
  let tenantId: string;
  let proveedorId: string;
  let base: string;

  const subir = (token: string, contenido: Buffer, nombre = 'factura.pdf', entidad = 'proveedor', entidadId = proveedorId) =>
    ctx.http('POST', '/adjuntos', { token, cuerpo: { entidad, entidadId, nombre, archivoBase64: contenido.toString('base64') } });
  const listar = (token: string, entidad = 'proveedor', entidadId = proveedorId) => ctx.http('GET', `/adjuntos?entidad=${entidad}&entidadId=${entidadId}`, { token });
  const bajar = (token: string, id: string) => fetch(`${base}/adjuntos/${id}/archivo`, { headers: { authorization: `Bearer ${token}` } });

  beforeAll(async () => {
    ctx = await crearContexto();
    base = `${(await ctx.app.getUrl()).replace('[::1]', 'localhost')}/api`;
    const d = await registrarEmpresa(ctx);
    t = d.tokens.accessToken;
    tenantId = d.tenantId;
    proveedorId = (await ctx.http('POST', '/proveedores', { token: t, cuerpo: { rut: rutDePrueba(), razonSocial: 'Proveedor con Contrato' } })).cuerpo.id;
  });
  afterAll(() => ctx.cerrar());

  it('se sube, se lista sin el contenido, se descarga igual y se elimina; todo queda en la auditoría', async () => {
    const contenido = Buffer.concat([pdf('contrato'), Buffer.from([0, 255, 10, 13, 128])]);
    const r = await subir(t, contenido, 'C:\\fotos\\Contrato año 2026 (ñandú).pdf');
    expect(r).toMatchObject({ estado: 201, cuerpo: { nombre: 'Contrato año 2026 (ñandú).pdf', tipo: 'application/pdf', tamano: contenido.length, subidoPor: 'Dueño de Prueba' } });
    expect((await listar(t)).cuerpo).toEqual([r.cuerpo]);

    const archivo = await bajar(t, r.cuerpo.id);
    expect(archivo.status).toBe(200);
    expect(Buffer.from(await archivo.arrayBuffer()).equals(contenido)).toBe(true);
    expect(archivo.headers.get('content-type')).toBe('application/pdf');
    expect(archivo.headers.get('content-disposition')).toBe(`attachment; filename*=UTF-8''Contrato%20a%C3%B1o%202026%20%28%C3%B1and%C3%BA%29.pdf`);
    expect(archivo.headers.get('x-content-type-options')).toBe('nosniff');

    // El mismo archivo no entra dos veces, ni a la vez.
    expect((await subir(t, contenido, 'otro nombre.pdf')).estado).toBe(409);
    const dos = await Promise.all([subir(t, pdf('b')), subir(t, pdf('b'))]);
    expect(dos.map((x) => x.estado).sort()).toEqual([201, 409]);

    expect((await ctx.http('DELETE', `/adjuntos/${r.cuerpo.id}`, { token: t })).estado).toBe(200);
    expect((await bajar(t, r.cuerpo.id)).status).toBe(404);
    expect((await ctx.http('DELETE', `/adjuntos/${r.cuerpo.id}`, { token: t })).estado).toBe(404);
    const log = await ctx.db.tx(tenantId, (q) => q<any>(`SELECT accion, cambios FROM audit_logs WHERE entidad = 'proveedor' AND entidad_id = $1 AND accion LIKE '%adjunt%' ORDER BY id`, [proveedorId]));
    expect(log.map((l) => l.accion)).toEqual(['adjuntar', 'adjuntar', 'quitar_adjunto']);
    expect(log[2].cambios).toMatchObject({ archivo: r.cuerpo.nombre, sha256: log[0].cambios.sha256 });
  });

  it('rechaza lo que no es lo que dice, lo peligroso, lo dañado y lo muy grande; acepta 10 MB', async () => {
    expect((await subir(t, Buffer.from('<script>alert(1)</script>'), 'factura.pdf')).estado).toBe(400);
    for (const n of ['pagina.html', 'dibujo.svg', 'programa.exe', 'sin-extension', 'x.constructor']) expect((await subir(t, pdf(n), n)).estado).toBe(400);
    const cuerpo = { entidad: 'proveedor', entidadId: proveedorId, nombre: 'a.pdf' };
    expect((await ctx.http('POST', '/adjuntos', { token: t, cuerpo: { ...cuerpo, archivoBase64: 'data:application/pdf;base64,JVBERi0=' } })).estado).toBe(400);
    expect((await ctx.http('POST', '/adjuntos', { token: t, cuerpo: { ...cuerpo, entidad: 'usuario', archivoBase64: 'JVBERi0=' } })).estado).toBe(400);
    expect((await subir(t, pdf('x'), 'a.pdf', 'proveedor', randomUUID())).estado).toBe(404);

    const grande = Buffer.alloc(10 * 1024 * 1024, 7);
    pdf('grande').copy(grande);
    const ok = await subir(t, grande, 'grande.pdf');
    expect(ok.estado).toBe(201);
    expect(Buffer.from(await (await bajar(t, ok.cuerpo.id)).arrayBuffer()).equals(grande)).toBe(true);
    expect((await subir(t, Buffer.concat([grande, Buffer.from('x')]), 'mas.pdf')).estado).toBe(400);

    // Límite por empresa: ya hay algo más de 10 MB.
    process.env.ADJUNTOS_MAX_MB = '10';
    try {
      expect((await subir(t, pdf('sin cupo'))).cuerpo.mensaje).toContain('límite de 10 MB');
    } finally {
      delete process.env.ADJUNTOS_MAX_MB;
    }
  });

  it('hasta 20 por registro', async () => {
    const id = (await ctx.http('POST', '/proveedores', { token: t, cuerpo: { rut: rutDePrueba(), razonSocial: 'Con Muchos' } })).cuerpo.id;
    for (let i = 0; i < 20; i++) expect((await subir(t, pdf(`n${i}`), `n${i}.pdf`, 'proveedor', id)).estado).toBe(201);
    expect((await subir(t, pdf('n20'), 'n20.pdf', 'proveedor', id)).estado).toBe(409);
  });

  it('los permisos son los del registro, y otra empresa no ve nada', async () => {
    const cliente = (await ctx.http('POST', '/clientes', { token: t, cuerpo: { rut: rutDePrueba(), razonSocial: 'Cliente con Ficha' } })).cuerpo.id;
    const [adjunto] = (await listar(t)).cuerpo;
    const cajero = (await invitar(ctx, t, { rol: 'Cajero' })).tokens.accessToken;
    // El cajero edita clientes, pero no ve compras.
    expect((await subir(cajero, pdf('ficha'), 'ficha.pdf', 'cliente', cliente)).estado).toBe(201);
    expect((await listar(cajero)).estado).toBe(403);
    expect((await bajar(cajero, adjunto.id)).status).toBe(403);
    expect((await subir(cajero, pdf('z'))).estado).toBe(403);
    // Bodega ve compras, pero no las cambia.
    const bodega = (await invitar(ctx, t, { rol: 'Bodega' })).tokens.accessToken;
    expect((await bajar(bodega, adjunto.id)).status).toBe(200);
    expect((await subir(bodega, pdf('z'))).estado).toBe(403);
    expect((await ctx.http('DELETE', `/adjuntos/${adjunto.id}`, { token: bodega })).estado).toBe(403);

    const otra = (await registrarEmpresa(ctx, { razonSocial: 'Otra SpA' })).tokens.accessToken;
    expect((await listar(otra)).cuerpo).toEqual([]);
    expect((await bajar(otra, adjunto.id)).status).toBe(404);
    expect((await ctx.http('DELETE', `/adjuntos/${adjunto.id}`, { token: otra })).estado).toBe(404);
    expect((await subir(otra, pdf('z'))).estado).toBe(404);
  });

  it('nombres y tipos', () => {
    expect(limpiarNombre('../../etc/pass\u202Ewd\n.txt')).toBe('passwd.txt');
    const largo = limpiarNombre(`${'ñ'.repeat(200)}.pdf`);
    expect(largo.length).toBeLessThanOrEqual(160);
    expect(largo.endsWith('.pdf')).toBe(true);
    expect(tipoDeArchivo('FOTO.JPG', Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(tipoDeArchivo('datos.csv', Buffer.from('a;b\n1;2'))).toBe('text/csv');
    expect(tipoDeArchivo('datos.csv', Buffer.from([0x4d, 0x5a, 0, 1]))).toBeNull();
  });
});
