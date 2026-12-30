import { Controller, Get } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLAVE, Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

/** Ruta que olvida declarar sus permisos: el guard debe rechazarla siempre. */
@Controller('prueba-sin-permisos')
class RutaSinDeclarar {
  @Get()
  hola() {
    return { hola: true };
  }
}

describe('permisos', () => {
  let ctx: Contexto;
  let dueno: Awaited<ReturnType<typeof registrarEmpresa>>;

  beforeAll(async () => {
    ctx = await crearContexto({ controladores: [RutaSinDeclarar] });
    dueno = await registrarEmpresa(ctx);
  });
  afterAll(() => ctx.cerrar());

  it('una ruta que no declara permisos se rechaza siempre, incluso al dueño', async () => {
    expect((await ctx.http('GET', '/prueba-sin-permisos')).estado).toBe(403);
    expect((await ctx.http('GET', '/prueba-sin-permisos', { token: dueno.tokens.accessToken })).estado).toBe(403);
  });

  it('el cajero ve las sucursales pero no administra la empresa', async () => {
    const cajero = await invitar(ctx, dueno.tokens.accessToken, { rol: 'Cajero' });
    const t = cajero.tokens.accessToken;
    expect((await ctx.http('GET', '/sucursales', { token: t })).estado).toBe(200);
    expect((await ctx.http('POST', '/sucursales', { token: t, cuerpo: { nombre: 'Nueva' } })).estado).toBe(403);
    expect((await ctx.http('PATCH', '/empresa', { token: t, cuerpo: { giro: 'Otro giro' } })).estado).toBe(403);
    expect((await ctx.http('GET', '/usuarios', { token: t })).estado).toBe(403);
    expect((await ctx.http('GET', '/auditoria', { token: t })).estado).toBe(403);

    const yo = await ctx.http('GET', '/auth/yo', { token: t });
    expect(yo.cuerpo.rol).toMatchObject({ nombre: 'Cajero', esDueno: false });
    expect(yo.cuerpo.rol.permisos).toEqual(['ventas.crear', 'descuentos.aplicar', 'caja.abrir', 'caja.cerrar', 'clientes.editar', 'cobranza.ver']);
  });

  it('desactivar a una persona le quita el acceso al instante', async () => {
    const bodega = await invitar(ctx, dueno.tokens.accessToken, { rol: 'Bodega' });
    expect((await ctx.http('GET', '/sucursales', { token: bodega.tokens.accessToken })).estado).toBe(200);
    const r = await ctx.http('PATCH', `/usuarios/${bodega.usuarioId}`, { token: dueno.tokens.accessToken, cuerpo: { activa: false } });
    expect(r.estado).toBe(200);
    expect((await ctx.http('GET', '/sucursales', { token: bodega.tokens.accessToken })).estado).toBe(401);
  });

  it('el dueño no puede cambiar su propio rol', async () => {
    const roles = await ctx.http('GET', '/roles', { token: dueno.tokens.accessToken });
    const cajero = roles.cuerpo.find((r: { nombre: string }) => r.nombre === 'Cajero');
    const r = await ctx.http('PATCH', `/usuarios/${dueno.yo.usuario.id}`, { token: dueno.tokens.accessToken, cuerpo: { rolId: cajero.id } });
    expect(r.estado).toBe(400);
  });

  it('quien administra usuarios sin ser dueño no puede darse más poder del que tiene', async () => {
    const rol = await ctx.http('POST', '/roles', {
      token: dueno.tokens.accessToken,
      cuerpo: {
        nombre: 'Administrativo',
        permisos: [
          'usuarios.gestionar', 'documentos.leer', 'reportes.ver', 'compras.ver', 'compras.editar',
          'contabilidad.ver', 'contabilidad.asientos', 'contabilidad.configurar', 'contabilidad.cerrar',
          'tesoreria.ver', 'tesoreria.conciliar', 'cobranza.ver', 'impuestos.ver', 'impuestos.gestionar',
          'contabilidad.politicas', 'activos.gestionar', 'contabilidad.ajustes', 'presupuestos.ver', 'presupuestos.editar',
          'recetas.ver', 'produccion.ver', 'consolidacion.ver', 'consolidacion.gestionar',
          'pedidos.ver', 'reportes.disenar', 'asistente.usar', 'sueldos.gestionar',
        ],
      },
    });
    expect(rol.estado).toBe(201);
    const admin = await invitar(ctx, dueno.tokens.accessToken, { rol: 'Administrativo' });
    const t = admin.tokens.accessToken;

    const roles = (await ctx.http('GET', '/roles', { token: t })).cuerpo as { id: string; nombre: string; esDueno: boolean; editable: boolean }[];
    const porNombre = (n: string) => roles.find((r) => r.nombre === n)!;
    expect(porNombre('Contador').editable).toBe(true);
    expect(porNombre('Encargado').editable).toBe(false);
    expect(porNombre('Dueño').editable).toBe(false);

    const invitarCon = (rolId: string) =>
      ctx.http('POST', '/usuarios', { token: t, cuerpo: { nombre: 'Cómplice', email: 'complice@prueba.test', password: CLAVE, rolId } });
    expect((await invitarCon(porNombre('Dueño').id)).estado).toBe(403);
    expect((await invitarCon(porNombre('Encargado').id)).estado).toBe(403);
    expect((await invitarCon(porNombre('Contador').id)).estado).toBe(201);

    expect((await ctx.http('POST', '/roles', { token: t, cuerpo: { nombre: 'Súper', permisos: ['configuracion.editar'] } })).estado).toBe(403);
    const ampliar = await ctx.http('PATCH', `/roles/${rol.cuerpo.id}`, {
      token: t,
      cuerpo: { permisos: ['usuarios.gestionar', 'documentos.leer', 'reportes.ver', 'auditoria.ver'] },
    });
    expect(ampliar.estado).toBe(403);
    expect((await ctx.http('PATCH', `/usuarios/${dueno.yo.usuario.id}`, { token: t, cuerpo: { activa: false } })).estado).toBe(403);
  });

  it('un rol con usuarios no se puede eliminar, y uno sin usuarios sí', async () => {
    const t = dueno.tokens.accessToken;
    const roles = (await ctx.http('GET', '/roles', { token: t })).cuerpo as { id: string; nombre: string }[];
    const cajero = roles.find((r) => r.nombre === 'Cajero')!;
    expect((await ctx.http('DELETE', `/roles/${cajero.id}`, { token: t })).estado).toBe(409);
    const temporal = await ctx.http('POST', '/roles', { token: t, cuerpo: { nombre: 'Temporal', permisos: ['reportes.ver'] } });
    expect((await ctx.http('DELETE', `/roles/${temporal.cuerpo.id}`, { token: t })).estado).toBe(204);
    expect((await ctx.http('DELETE', '/roles/no-es-un-id', { token: t })).estado).toBe(400);
  });
});
