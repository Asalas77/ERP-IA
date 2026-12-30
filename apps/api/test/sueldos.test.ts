import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { type Contexto, crearContexto, registrarEmpresa } from './harness';

const HOY = hoyEnChile();
const MES = HOY.slice(0, 7);

describe('sueldos del mes', () => {
  let ctx: Contexto;
  let t: string;
  const pedir = (metodo: string, ruta: string, cuerpo?: unknown, token = t) => ctx.http(metodo as 'GET', ruta, { token, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown) => {
    const r = await pedir(metodo, ruta, cuerpo);
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const saldo = async (codigo: string) => {
    const { rows } = await ctx.db.pg.query<{ s: string }>(
      `SELECT COALESCE(sum(l.debe - l.haber), 0) AS s FROM asiento_lineas l JOIN cuentas c ON c.id = l.cuenta_id JOIN tenants e ON e.id = c.tenant_id WHERE c.codigo = $1 AND e.razon_social = 'Almacén Sueldos SpA'`, [codigo]);
    return Number(rows[0].s);
  };
  const [GASTO, LIQUIDO, IMPOSICIONES, IMPUESTO] = ['6.1.05.003', '2.1.03.003', '2.1.03.007', '2.1.02.006'];
  const id = randomUUID();
  const sueldos = { id, periodo: MES, haberes: 1_000_000, liquido: 790_000, impuestoUnico: 10_000, aportes: 50_000 };

  beforeAll(async () => {
    ctx = await crearContexto();
    t = (await registrarEmpresa(ctx, { razonSocial: 'Almacén Sueldos SpA' })).tokens.accessToken;
  });
  afterAll(async () => { await ctx.cerrar(); });

  it('se contabilizan una sola vez: gasto, líquido, imposiciones e impuesto', async () => {
    await ok('POST', '/sueldos', sueldos);
    const r = await ok('POST', '/sueldos', sueldos);
    expect(r).toMatchObject({ costo: 1_050_000, porPagar: 1_040_000, datos: [{ imposiciones: 250_000, porPagar: { liquido: 790_000, imposiciones: 250_000 } }] });
    expect(await Promise.all([GASTO, LIQUIDO, IMPOSICIONES, IMPUESTO].map(saldo))).toEqual([1_050_000, -790_000, -250_000, -10_000]);
    expect((await ok('GET', '/reportes/meses')).meses.at(-1)).toMatchObject({ gastos: 1_050_000, resultado: -1_050_000 });
    // El impuesto único llega solo al F29.
    const f29 = await ok('POST', `/impuestos/f29/${MES}/calcular`);
    expect(f29.lineas.find((l: any) => l.codigo === 48).monto).toBe(10_000);
  });

  it('no acepta un líquido mayor que los haberes ni un mes que no empieza', async () => {
    expect((await pedir('POST', '/sueldos', { ...sueldos, id: randomUUID(), liquido: 995_000 })).estado).toBe(400);
    expect((await pedir('POST', '/sueldos', { ...sueldos, id: randomUUID(), periodo: '2099-01' })).estado).toBe(400);
  });

  it('se pagan por partes, el banco los reconoce y un pago conciliado no se anula', async () => {
    const pago = { id: randomUUID(), tipo: 'liquido', aQuien: 'Rosa', fecha: HOY, monto: 500_000 };
    await ok('POST', `/sueldos/${id}/pagos`, pago);
    await ok('POST', `/sueldos/${id}/pagos`, pago);
    expect((await pedir('POST', `/sueldos/${id}/pagos`, { ...pago, id: randomUUID() })).estado).toBe(409);
    await ok('POST', `/sueldos/${id}/pagos`, { ...pago, id: randomUUID(), aQuien: 'Pedro', monto: 290_000 });
    const imposiciones = randomUUID();
    expect(await ok('POST', `/sueldos/${id}/pagos`, { id: imposiciones, tipo: 'imposiciones', fecha: HOY, monto: 250_000 })).toMatchObject({ porPagar: 0 });
    expect(await Promise.all([LIQUIDO, IMPOSICIONES, '1.1.01.003'].map(saldo))).toEqual([0, 0, -1_040_000]);

    const [banco] = (await ok('GET', '/tesoreria/cuentas')).datos.filter((c: any) => c.tipo === 'banco');
    for (const monto of [-500_000, -250_000]) await ok('POST', `/tesoreria/cuentas/${banco.id}/movimientos`, { fecha: HOY, glosa: 'Transferencia', monto });
    await ok('POST', `/tesoreria/cuentas/${banco.id}/calzar`);
    const movs = (await ok('GET', `/tesoreria/cuentas/${banco.id}/movimientos`)).datos;
    expect(movs.map((m: any) => m.conciliacion?.referencia.texto).sort()).toEqual([expect.stringMatching(/^Imposiciones de/), expect.stringMatching(/^Sueldo de Rosa/)]);
    const rosa = movs.find((m: any) => m.monto === -500_000);
    await ok('POST', '/tesoreria/conciliaciones/confirmar', { ids: [rosa.conciliacion.id] });
    expect((await ok('GET', `/tesoreria/cuentas/${banco.id}/conciliacion`)).libroNoConciliado.map((x: any) => x.monto).sort()).toEqual([-250_000, -290_000]);
    expect((await pedir('POST', `/sueldos/pagos/${pago.id}/anular`, { motivo: 'Equivocado' })).estado).toBe(409);

    // El propuesto sí: deja de estar propuesto y vuelve a deberse.
    expect(await ok('POST', `/sueldos/pagos/${imposiciones}/anular`, { motivo: 'Equivocado' })).toMatchObject({ porPagar: 250_000 });
    expect(await saldo(IMPOSICIONES)).toBe(-250_000);
    expect((await ok('GET', `/tesoreria/cuentas/${banco.id}/movimientos`)).datos.find((m: any) => m.monto === -250_000).estado).toBe('pendiente');
    expect((await pedir('POST', `/sueldos/${id}/anular`, { motivo: 'Equivocado' })).estado).toBe(409);
  });

  it('sin pagos se anulan y salen del resultado; otra empresa no los ve', async () => {
    const otro = randomUUID();
    await ok('POST', '/sueldos', { ...sueldos, id: otro, detalle: 'Bono' });
    await ok('POST', `/sueldos/${otro}/anular`, { motivo: 'Repetido' });
    expect(await saldo(GASTO)).toBe(1_050_000);
    const ajena = (await registrarEmpresa(ctx, { razonSocial: 'Otra SpA', rubro: 'restaurante' })).tokens.accessToken;
    expect((await pedir('GET', '/sueldos', undefined, ajena)).cuerpo.datos).toEqual([]);
    expect((await pedir('POST', `/sueldos/${id}/anular`, { motivo: 'Ajeno' }, ajena)).estado).toBe(404);
  });

  it('las secciones usadas cambian con el uso, y el registro se puede cerrar', async () => {
    expect(await ok('GET', '/empresa/secciones-usadas')).toEqual([]);
    await ok('POST', '/precios/listas', { nombre: 'Mayorista' });
    expect(await ok('GET', '/empresa/secciones-usadas')).toEqual(['/precios/listas']);
    expect(await ok('GET', '/auth/opciones')).toEqual({ registro: true });
    process.env.REGISTRO = 'cerrado';
    try {
      expect(await ok('GET', '/auth/opciones')).toEqual({ registro: false });
      expect((await pedir('POST', '/auth/registro', {})).estado).toBe(403);
    } finally {
      delete process.env.REGISTRO;
    }
  });
});
