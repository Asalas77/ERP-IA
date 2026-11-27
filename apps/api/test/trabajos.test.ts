import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TrabajosService } from '../src/trabajos/trabajos.service';
import { esperaReintento } from '../src/trabajos/trabajos.worker';
import { Contexto, crearContexto, registrarEmpresa } from './harness';

describe('cola de trabajos', () => {
  let ctx: Contexto;
  let servicio: TrabajosService;
  let empresa: Awaited<ReturnType<typeof registrarEmpresa>>;
  let otra: Awaited<ReturnType<typeof registrarEmpresa>>;

  beforeAll(async () => {
    ctx = await crearContexto();
    servicio = ctx.app.get(TrabajosService);
    empresa = await registrarEmpresa(ctx);
    otra = await registrarEmpresa(ctx);
  });
  afterAll(() => ctx.cerrar());

  it('ejecuta cada trabajo dentro de la transacción de su empresa', async () => {
    const vistos: unknown[] = [];
    ctx.worker.registrar('prueba.contar', async ({ q, tenantId, payload, intento }) => {
      const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM sucursales`);
      vistos.push({ tenantId, payload, intento, sucursales: n });
    });
    await ctx.db.tx(empresa.tenantId, (q) => servicio.encolar(q, empresa.tenantId, { tipo: 'prueba.contar', payload: { hola: 'mundo' } }));

    expect(await ctx.worker.procesarPendientes()).toBe(1);
    expect(vistos).toEqual([{ tenantId: empresa.tenantId, payload: { hola: 'mundo' }, intento: 1, sucursales: 1 }]);
    const [trabajo] = await ctx.db.query(`SELECT estado, terminado_en FROM jobs WHERE tipo = 'prueba.contar'`);
    expect(trabajo.estado).toBe('hecho');
    expect(trabajo.terminado_en).not.toBeNull();
  });

  it('si falla, deshace lo que hizo, espera y reintenta; al agotar los intentos queda fallido', async () => {
    ctx.worker.registrar('prueba.falla', async ({ q }) => {
      await q(`INSERT INTO sucursales (tenant_id, nombre) VALUES (current_setting('app.tenant_id')::uuid, 'No debe quedar')`);
      throw new Error('el SII no responde');
    });
    await ctx.db.tx(empresa.tenantId, (q) => servicio.encolar(q, empresa.tenantId, { tipo: 'prueba.falla', maxIntentos: 2 }));

    expect(await ctx.worker.procesarPendientes()).toBe(1);
    let [trabajo] = await ctx.db.query(`SELECT * FROM jobs WHERE tipo = 'prueba.falla'`);
    expect(trabajo).toMatchObject({ estado: 'pendiente', intentos: 1, ultimo_error: 'el SII no responde' });
    expect(new Date(trabajo.ejecutar_en).getTime()).toBeGreaterThan(Date.now() + 20_000);
    const nombres = await ctx.db.tx(empresa.tenantId, (q) => q<{ nombre: string }>(`SELECT nombre FROM sucursales`));
    expect(nombres.map((s) => s.nombre)).not.toContain('No debe quedar');

    // Todavía no vence la espera: no lo toma.
    expect(await ctx.worker.procesarPendientes()).toBe(0);
    await ctx.db.pg.query(`UPDATE jobs SET ejecutar_en = now() WHERE id = $1`, [trabajo.id]);
    expect(await ctx.worker.procesarPendientes()).toBe(1);
    [trabajo] = await ctx.db.query(`SELECT * FROM jobs WHERE tipo = 'prueba.falla'`);
    expect(trabajo).toMatchObject({ estado: 'fallido', intentos: 2 });
  });

  it('no encola dos veces la misma clave mientras siga pendiente, pero sí en otra empresa', async () => {
    const despues = new Date(Date.now() + 60_000);
    const encolar = (tenantId: string) =>
      ctx.db.tx(tenantId, (q) => servicio.encolar(q, tenantId, { tipo: 'prueba.contar', claveUnica: 'envio-boletas', ejecutarEn: despues }));
    expect(await encolar(empresa.tenantId)).not.toBeNull();
    expect(await encolar(empresa.tenantId)).toBeNull();
    expect(await encolar(otra.tenantId)).not.toBeNull();
  });

  it('espera cada vez el doble, hasta 30 minutos', () => {
    expect([1, 2, 3, 4].map(esperaReintento)).toEqual([30, 60, 120, 240]);
    expect(esperaReintento(20)).toBe(1800);
  });
});
