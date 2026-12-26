import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('Fotos de productos', () => {
  let ctx: Contexto;
  beforeAll(async () => {
    ctx = await crearContexto();
  });
  afterAll(() => ctx.cerrar());

  it('se sube, se ve sin sesión, se cambia y se quita', async () => {
    const [a, b] = [await registrarEmpresa(ctx), await registrarEmpresa(ctx)];
    const t = a.tokens.accessToken;
    const producto = (await ctx.http('POST', '/productos', { token: t, cuerpo: { nombre: 'Pan', precio: 100, tipo: 'servicio' } })).cuerpo.id;
    const subir = (archivoBase64: string, token = t) => ctx.http('PUT', `/productos/${producto}/foto`, { token, cuerpo: { archivoBase64 } });
    const listado = async () => (await ctx.http('GET', '/productos', { token: t })).cuerpo.datos[0].foto;
    expect(await listado()).toBeNull();

    const primera = (await subir(PNG)).cuerpo.foto;
    expect(await listado()).toBe(primera);
    const r = await fetch(`${await ctx.app.getUrl()}/api/fotos/${primera}`);
    expect([r.status, r.headers.get('content-type'), r.headers.get('cache-control')]).toEqual([200, 'image/png', 'public, max-age=31536000, immutable']);
    expect(Buffer.from(await r.arrayBuffer()).toString('base64')).toBe(PNG);
    const segunda = (await subir(PNG)).cuerpo.foto;
    expect(segunda).not.toBe(primera);
    expect((await ctx.http('GET', `/fotos/${primera}`)).estado).toBe(404);

    // Lo que no es una imagen no entra, aunque diga serlo; ni desde otra empresa o sin permiso.
    expect((await subir(Buffer.from('<svg onload="alert(1)"/>').toString('base64'))).estado).toBe(400);
    expect((await subir('no es base64')).estado).toBe(400);
    expect((await subir(PNG, b.tokens.accessToken)).estado).toBe(404);
    const cajero = await invitar(ctx, t, { rol: 'Cajero' });
    expect((await subir(PNG, cajero.tokens.accessToken)).estado).toBe(403);
    expect(await listado()).toBe(segunda);

    expect((await ctx.http('DELETE', `/productos/${producto}/foto`, { token: t })).cuerpo.foto).toBeNull();
    expect(await listado()).toBeNull();
    expect((await ctx.http('GET', `/fotos/${segunda}`)).estado).toBe(404);
  });
});
