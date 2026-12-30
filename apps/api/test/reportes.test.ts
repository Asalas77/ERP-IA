import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { Sesion } from '../src/comun/decoradores';
import { PanelService } from '../src/reportes/panel.service';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

describe('reportes: indicadores, margen por producto, panel del dueño y bandeja del contador (hito C5.3)', () => {
  let ctx: Contexto;
  let t: string;
  let tenantId: string;
  let usuarioId: string;
  let cajaId: string;
  let turnoId: string;
  let tijera: string;
  let pegamento: string;
  const hoy = hoyEnChile();
  const desde = `${hoy.slice(0, 7)}-01`;

  const ok = async (metodo: string, ruta: string, cuerpo?: unknown, token = t) => {
    const r = await ctx.http(metodo, ruta, { token, cuerpo });
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const get = (ruta: string, token = t) => ok('GET', ruta, undefined, token);
  const vender = (productoId: string, cantidad: number, monto: number) =>
    ok('POST', '/ventas', { id: randomUUID(), cajaId, lineas: [{ productoId, cantidad }], pagos: [{ medio: 'debito', monto }] });

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Librería Reportes SpA' });
    t = d.tokens.accessToken;
    tenantId = d.tenantId;
    usuarioId = d.yo.usuario.id;
    const sucursales = await get('/sucursales');
    const sucursalId = sucursales[0].id;
    cajaId = sucursales[0].cajas[0].id;
    turnoId = (await ok('POST', `/cajas/${cajaId}/turnos`, { fondoInicial: 5000 })).id;

    // Tijera: $1.190 con IVA ($1.000 neto), cuesta $600. Pegamento: $595 ($500 neto), cuesta $700 (se vende bajo el costo).
    tijera = (await ok('POST', '/productos', { nombre: 'Tijera escolar', precio: 1190 })).id;
    pegamento = (await ok('POST', '/productos', { nombre: 'Pegamento en barra', precio: 595 })).id;
    await ok('POST', '/stock/movimientos', { productoId: tijera, sucursalId, tipo: 'ingreso', cantidad: 10, costoUnitario: 600 });
    await ok('POST', '/stock/movimientos', { productoId: pegamento, sucursalId, tipo: 'ingreso', cantidad: 10, costoUnitario: 700 });

    const venta = await vender(tijera, 3, 3570);
    await vender(pegamento, 2, 1190);
    // Devuelve una tijera, que vuelve al stock.
    await ok('POST', `/ventas/${venta.id}/devoluciones`, { id: randomUUID(), cajaId, motivo: 'Cambio de opinión', lineas: [{ linea: 1, cantidad: 1 }] });
    // Al cerrar el turno se contabilizan las boletas con su costo.
    const informe = await get(`/turnos/${turnoId}/informe`);
    const declarado = Object.fromEntries(informe.porMedio.map((m: any) => [m.medio, m.esperado]));
    await ok('POST', `/turnos/${turnoId}/cerrar`, { declarado });
  });

  afterAll(async () => {
    await ctx?.cerrar();
  });

  it('ventas por mes: la de un mes anterior queda en su mes, con su devolución descontada', async () => {
    const mesPasado = new Date(Date.UTC(Number(hoy.slice(0, 4)), Number(hoy.slice(5, 7)) - 2, 15, 15)).toISOString();
    const mover = async (a: string | null) => {
      if (a) await ctx.db.pg.query(`UPDATE ventas SET creada_en = $2 WHERE tenant_id = $1`, [tenantId, a]).then(() => ctx.db.pg.query(`UPDATE devoluciones SET creada_en = $2 WHERE tenant_id = $1`, [tenantId, a]));
    };
    const antes = new Date().toISOString();
    await mover(mesPasado);
    const { ventas } = await get('/reportes/panel');
    expect(ventas.meses[10]).toEqual({ periodo: mesPasado.slice(0, 7), venta: 3000 });
    expect(ventas.meses[11].venta).toBe(0);
    await mover(antes);
  });

  it('mes a mes: ventas, costo y resultado de cada mes, iguales a los estados financieros', async () => {
    const r = await get('/reportes/meses');
    expect(r.anio).toBe(Number(hoy.slice(0, 4)));
    expect(r.meses).toHaveLength(Number(hoy.slice(5, 7)));
    // Se vendieron 3 tijeras y 2 pegamentos, y volvió una tijera.
    expect(r.meses.at(-1)).toMatchObject({ periodo: hoy.slice(0, 7), ventas: 3000, costo: 2600, margen: 400, conDatos: true, cerrado: false });
    const p = await get('/reportes/panel');
    expect(r.meses.at(-1).resultado).toBe(p.resultado.mes);
    expect(r.total.resultado).toBe(p.resultado.anio);
    expect((await get('/reportes/meses?anio=2020')).total.resultado).toBe(0);
  });

  /* ------------------------------------------------------------------ margen por producto */

  it('margen por producto: la suma del costo es igual al costo de ventas del período en el libro', async () => {
    const m = await get(`/reportes/margen-productos?desde=${desde}&hasta=${hoy}`);
    const b = await get(`/contabilidad/balance?desde=${desde}&hasta=${hoy}`);
    const costoLibro = b.filas.filter((x: any) => x.cuenta.tipo === 'costo').reduce((s: number, x: any) => s + x.debitos - x.creditos, 0);
    expect(costoLibro).toBe(2600);
    expect(m.totales).toMatchObject({ venta: 3000, costo: costoLibro, margen: 400 });
    expect(m.datos.reduce((s: number, p: any) => s + p.costo, 0)).toBe(costoLibro);
    expect(m.total).toBe(2);
    expect(m.porCategoria.reduce((s: number, c: any) => s + c.costo, 0)).toBe(costoLibro);
  });

  it('margen con devolución: la devolución rebaja la venta, las unidades y el costo', async () => {
    const m = await get(`/reportes/margen-productos?orden=venta`);
    const p = m.datos.find((x: any) => x.productoId === tijera);
    // 3 vendidas y 1 devuelta: 2 × $1.000 de venta neta y 2 × $600 de costo.
    expect(p).toMatchObject({ unidades: 2, venta: 2000, costo: 1200, margen: 800, margenPct: 40, alerta: null });
    expect(m.datos[0].productoId).toBe(tijera);
  });

  it('margen negativo: el producto vendido bajo el costo aparece con su alerta; el CSV sale con ; y BOM', async () => {
    const m = await get(`/reportes/margen-productos?orden=margen&direccion=asc&limite=1`);
    expect(m.datos).toHaveLength(1);
    expect(m.datos[0]).toMatchObject({ productoId: pegamento, unidades: 2, venta: 1000, costo: 1400, margen: -400, margenPct: -40, alerta: 'margen_negativo' });
    expect(m.total).toBe(2);

    const res = await fetch(`${await ctx.app.getUrl()}/api/reportes/margen-productos.csv`, { headers: { authorization: `Bearer ${t}` } });
    expect(res.status).toBe(200);
    const bytes = Buffer.from(await res.arrayBuffer());
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const texto = bytes.toString('utf8');
    expect(texto).toContain('SKU;Producto;Categoría');
    expect(texto).toMatch(/Pegamento en barra;.*;-400;-40;.*Margen negativo/);

    expect((await ctx.http('GET', '/reportes/margen-productos?desde=2026-02-01&hasta=2026-01-01', { token: t })).estado).toBe(400);
  });

  /* ------------------------------------------------------------------ indicadores */

  it('indicadores: la razón corriente coincide con los totales de los estados', async () => {
    const i = await get(`/reportes/indicadores?hasta=${hoy}`);
    const e = await get(`/contabilidad/estados?hasta=${hoy}&comparativo=no`);
    const seccion = (clave: string) => e.situacion.secciones.find((x: any) => x.clave === clave).total.actual;
    const ind = (clave: string) => i.grupos.flatMap((g: any) => g.indicadores).find((x: any) => x.clave === clave);
    expect(i).toMatchObject({ hasta: hoy, libro: 'ifrs', desde: `${hoy.slice(0, 4)}-01-01` });
    expect(i.grupos.map((g: any) => g.clave)).toEqual(['liquidez', 'endeudamiento', 'rentabilidad', 'actividad']);
    expect(ind('razon_corriente').valor).toBe(Math.round((seccion('activo_corriente') / seccion('pasivo_corriente')) * 100) / 100);
    expect(ind('capital_trabajo').valor).toBe(seccion('activo_corriente') - seccion('pasivo_corriente'));
    // Sin asientos un año atrás no hay comparación.
    expect(ind('razon_corriente').anterior).toBeNull();
    // Ingresos 3.000 y costo 2.600: margen bruto 13,3 %.
    expect(ind('margen_bruto').valor).toBe(13.3);
    expect((await get('/reportes/indicadores?libro=tributario')).libro).toBe('tributario');
  });

  /* ------------------------------------------------------------------ panel */

  it('panel: responde con todos los bloques', async () => {
    const p = await get('/reportes/panel');
    expect(Object.keys(p)).toEqual(expect.arrayContaining(['caja', 'semana', 'ventas', 'margen', 'iva', 'resultado', 'alertas']));
    for (const bloque of ['caja', 'semana', 'ventas', 'margen', 'iva', 'resultado', 'alertas']) expect(p[bloque]?.error, bloque).toBeUndefined();
    expect(p.veCostos).toBe(true);
    expect(p.ventas).toMatchObject({ hoy: 3000, mes: 3000, numeroVentas: 2, ticketPromedio: 2000 });
    expect(p.ventas.serie).toHaveLength(30);
    expect(p.ventas.serie[29]).toEqual({ fecha: hoy, venta: 3000 });
    expect(p.ventas.meses).toHaveLength(12);
    expect(p.ventas.meses[11]).toEqual({ periodo: hoy.slice(0, 7), venta: 3000 });
    expect(p.margen).toMatchObject({ venta: 3000, costo: 2600, margen: 400 });
    expect(p.margen.peores[0]).toMatchObject({ productoId: pegamento, alerta: 'margen_negativo' });
    expect(p.semana.proyeccion.serie).toHaveLength(30);
    expect(p.semana.proyeccion.minimo).toEqual(expect.objectContaining({ fecha: expect.any(String), saldo: expect.any(Number) }));
    expect(p.iva).toMatchObject({ periodo: hoy.slice(0, 7) });
    expect(p.iva.debito).toBeGreaterThan(0);
    expect(p.resultado).toMatchObject({ libro: 'ifrs', anio: 400 });
    expect(p.alertas.map((a: any) => a.clave)).toContain('margen_negativo');
    expect(p.caja).toMatchObject({ turnos: [], totalTurnos: 0 });
  });

  it('panel: un bloque que falla se aísla', async () => {
    const panel = ctx.app.get(PanelService);
    const espia = vi.spyOn(panel, 'iva').mockRejectedValueOnce(new Error('falla simulada'));
    try {
      const p = await get('/reportes/panel');
      expect(p.iva).toEqual({ error: 'No se pudo calcular este bloque' });
      expect(p.ventas.error).toBeUndefined();
      expect(p.margen.error).toBeUndefined();
      expect(Array.isArray(p.alertas)).toBe(true);
    } finally {
      espia.mockRestore();
    }
  });

  it('panel: un cajero sin reportes.ver recibe 403', async () => {
    const cajero = await invitar(ctx, t, { rol: 'Cajero' });
    expect((await ctx.http('GET', '/reportes/panel', { token: cajero.tokens.accessToken })).estado).toBe(403);
    expect((await ctx.http('GET', '/reportes/margen-productos', { token: cajero.tokens.accessToken })).estado).toBe(403);
    expect((await ctx.http('GET', '/reportes/indicadores', { token: cajero.tokens.accessToken })).estado).toBe(403);
  });

  it('panel: un rol sin permiso de costos no recibe costos ni márgenes', async () => {
    // Por HTTP, reportes.ver ya da costos (la regla de productos); se prueba el servicio con una sesión sin ellos.
    const s: Sesion = { usuarioId, tenantId, rolId: randomUUID(), rolNombre: 'Sin costos', esDueno: false, permisos: [] };
    const p = await ctx.app.get(PanelService).panel(s);
    expect(p.veCostos).toBe(false);
    expect(p.margen).toBeNull();
    const alertas = p.alertas as { clave: string }[];
    expect(alertas.map((a) => a.clave)).not.toContain('margen_negativo');
    expect(JSON.stringify({ ventas: p.ventas, caja: p.caja, semana: p.semana })).not.toMatch(/costo|margen/i);
  });

  /* ------------------------------------------------------------------ bandeja del contador */

  it('bandeja del contador: recibe sus empresas con contabilidad.ver, no las otras, y los pendientes no se mezclan', async () => {
    const email = `contador-${randomUUID().slice(0, 8)}@prueba.test`;
    const otra = await registrarEmpresa(ctx, { razonSocial: 'Botillería Bandeja SpA', rubro: 'botilleria' });
    const tercera = await registrarEmpresa(ctx, { razonSocial: 'Ferretería Sin Acceso SpA', rubro: 'ferreteria' });
    const contador = await invitar(ctx, t, { rol: 'Contador', email });
    await invitar(ctx, otra.tokens.accessToken, { rol: 'Contador', email });
    await invitar(ctx, tercera.tokens.accessToken, { rol: 'Cajero', email });

    // Un movimiento bancario sin conciliar solo en la primera empresa.
    const cuentas = await get('/tesoreria/cuentas');
    const banco = cuentas.datos.find((c: any) => c.tipo === 'banco');
    await ok('POST', `/tesoreria/cuentas/${banco.id}/movimientos`, { fecha: hoy, glosa: 'Depósito sin identificar', monto: 50_000 });

    const r = await ctx.http('GET', '/reportes/bandeja-contador', { token: contador.tokens.accessToken });
    expect(r.estado).toBe(200);
    const nombres = r.cuerpo.empresas.map((e: any) => e.nombre).sort();
    expect(nombres).toEqual(['Botillería Bandeja SpA', 'Librería Reportes SpA']);
    const propia = r.cuerpo.empresas.find((e: any) => e.empresaId === tenantId);
    const ajena = r.cuerpo.empresas.find((e: any) => e.empresaId === otra.tenantId);
    expect(propia).toMatchObject({ rol: 'Contador', rubro: 'minimarket', f29: { periodo: expect.any(String) } });
    expect(propia.error).toBeUndefined();
    expect(propia.pendientes.find((p: any) => p.clave === 'bancos')).toMatchObject({ cantidad: 1, gravedad: 'baja' });
    expect(ajena.pendientes.find((p: any) => p.clave === 'bancos')).toBeUndefined();
    expect(r.cuerpo.advertencias).toEqual([]);
    // Una sola empresa activa: la de la sesión.
    expect(r.cuerpo.empresas.filter((e: any) => e.activa)).toHaveLength(1);

    // El cajero de la tercera empresa (sin contabilidad.ver en ninguna) recibe la bandeja vacía.
    const cajero = await invitar(ctx, tercera.tokens.accessToken, { rol: 'Cajero' });
    const vacia = await ctx.http('GET', '/reportes/bandeja-contador', { token: cajero.tokens.accessToken });
    expect(vacia.estado).toBe(200);
    expect(vacia.cuerpo.empresas).toEqual([]);
  });
});
