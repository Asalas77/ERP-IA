import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Contexto, crearContexto, registrarEmpresa } from './harness';

describe('aislamiento entre empresas', () => {
  let ctx: Contexto;
  let a: Awaited<ReturnType<typeof registrarEmpresa>>;
  let b: Awaited<ReturnType<typeof registrarEmpresa>>;

  beforeAll(async () => {
    ctx = await crearContexto();
    a = await registrarEmpresa(ctx, { razonSocial: 'Empresa A SpA' });
    b = await registrarEmpresa(ctx, { razonSocial: 'Empresa B SpA' });
  });
  afterAll(() => ctx.cerrar());

  it('la API solo muestra y edita sucursales de la empresa de la sesión', async () => {
    const deA = await ctx.http('GET', '/sucursales', { token: a.tokens.accessToken });
    const deB = await ctx.http('GET', '/sucursales', { token: b.tokens.accessToken });
    expect(deA.cuerpo).toHaveLength(1);
    expect(deB.cuerpo).toHaveLength(1);
    expect(deA.cuerpo[0].id).not.toBe(deB.cuerpo[0].id);

    const sucursalDeB = deB.cuerpo[0].id;
    const editar = await ctx.http('PATCH', `/sucursales/${sucursalDeB}`, { token: a.tokens.accessToken, cuerpo: { nombre: 'Ajena' } });
    expect(editar.estado).toBe(404);
    const caja = await ctx.http('POST', `/sucursales/${sucursalDeB}/cajas`, {
      token: a.tokens.accessToken,
      cuerpo: { nombre: 'Caja ajena', modoPos: 'rapido' },
    });
    expect(caja.estado).toBe(404);
  });

  it('la RLS filtra en la base aunque la consulta no filtre por empresa', async () => {
    const [{ n }] = await ctx.db.tx(a.tenantId, (q) => q(`SELECT count(*)::int AS n FROM sucursales`));
    expect(n).toBe(1);
    expect(await ctx.db.tx(a.tenantId, (q) => q(`SELECT DISTINCT tenant_id FROM roles`))).toEqual([{ tenant_id: a.tenantId }]);
    const [sinEmpresa] = await ctx.db.query(`SELECT count(*)::int AS n FROM sucursales`);
    expect(sinEmpresa.n).toBe(0);
  });

  it('la RLS impide escribir filas de otra empresa', async () => {
    await expect(
      ctx.db.tx(a.tenantId, (q) => q(`INSERT INTO sucursales (tenant_id, nombre) VALUES ($1, 'Intrusa')`, [b.tenantId])),
    ).rejects.toThrow(/row-level security/);
  });

  it('una caja no puede apuntar a una sucursal de otra empresa', async () => {
    const [sucursalDeB] = await ctx.db.tx(b.tenantId, (q) => q<{ id: string }>(`SELECT id FROM sucursales`));
    await expect(
      ctx.db.tx(a.tenantId, (q) =>
        q(`INSERT INTO cajas (tenant_id, sucursal_id, nombre, modo_pos) VALUES ($1, $2, 'Cruzada', 'rapido')`, [a.tenantId, sucursalDeB.id]),
      ),
    ).rejects.toThrow(/foreign key/);
  });

  it('la auditoría no se puede modificar ni borrar', async () => {
    await expect(ctx.db.tx(a.tenantId, (q) => q(`UPDATE audit_logs SET accion = 'otra'`))).rejects.toThrow(/permission denied/);
    await expect(ctx.db.tx(a.tenantId, (q) => q(`DELETE FROM audit_logs`))).rejects.toThrow(/permission denied/);
  });

  it('cada empresa ve solo su auditoría', async () => {
    const r = await ctx.http('GET', '/auditoria', { token: a.tokens.accessToken });
    expect(r.estado).toBe(200);
    expect(r.cuerpo.datos.map((x: { accion: string }) => x.accion)).toContain('crear');
    expect(await ctx.db.tx(a.tenantId, (q) => q(`SELECT DISTINCT tenant_id FROM audit_logs`))).toEqual([{ tenant_id: a.tenantId }]);
  });
});
