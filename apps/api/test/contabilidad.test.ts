import { randomUUID } from 'node:crypto';
import { calcularCobro } from '@erpia/dominio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

/** AAAA-MM de hace `n` meses. */
function mesMenos(n: number): string {
  const hoy = hoyEnChile();
  let anio = Number(hoy.slice(0, 4));
  let mes = Number(hoy.slice(5, 7)) - n;
  while (mes < 1) {
    mes += 12;
    anio--;
  }
  return `${anio}-${String(mes).padStart(2, '0')}`;
}

describe('contabilidad (hito C2)', () => {
  let ctx: Contexto;
  let t: string;
  let tenantId: string;
  let sucursalId: string;
  let cajaId: string;
  let bebida: string;
  let galletas: string;
  let categoriasGasto: { id: string; nombre: string }[];
  let cuentas: Record<string, string>;
  const hoy = hoyEnChile();
  const m2 = mesMenos(2);

  const get = async (ruta: string) => {
    const r = await ctx.http('GET', ruta, { token: t });
    if (r.estado !== 200) throw new Error(`${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  /** Asientos vigentes (no reversas) de un hecho, con su detalle. */
  const asientosDe = async (origen: string, origenId?: string) => {
    const lista = (await get(`/contabilidad/asientos?origen=${origen}&limite=200`)).datos as any[];
    const filtrados = lista.filter((a) => (!origenId || a.origenId === origenId) && a.tipo !== 'reversa' && a.vigente);
    return Promise.all(filtrados.map((a) => get(`/contabilidad/asientos/${a.id}`)));
  };
  /** Suma debe - haber de una cuenta (por código) en las líneas de un asiento. */
  const neto = (a: any, codigo: string) => a.lineas.filter((l: any) => l.cuenta.codigo === codigo).reduce((s: number, l: any) => s + l.debe - l.haber, 0);
  const cuadra = (a: any) => a.lineas.reduce((s: number, l: any) => s + l.debe, 0) === a.lineas.reduce((s: number, l: any) => s + l.haber, 0);

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Minimarket Contable SpA', rubro: 'minimarket' });
    t = d.tokens.accessToken;
    tenantId = d.tenantId;
    const sucursales = (await ctx.http('GET', '/sucursales', { token: t })).cuerpo;
    sucursalId = sucursales[0].id;
    cajaId = sucursales[0].cajas[0].id;
    const cats = (await ctx.http('GET', '/categorias', { token: t })).cuerpo as { id: string; nombre: string }[];
    const bebidas = cats.find((c) => c.nombre === 'Bebidas')!.id;
    bebida = (await ctx.http('POST', '/productos', { token: t, cuerpo: { nombre: 'Bebida 1,5 L', precio: 1190, categoriaId: bebidas } })).cuerpo.id;
    galletas = (await ctx.http('POST', '/productos', { token: t, cuerpo: { nombre: 'Galletas', precio: 1195 } })).cuerpo.id;
    for (const [id, cantidad, costo] of [[bebida, 100, 500], [galletas, 50, 600]] as const) {
      const r = await ctx.http('POST', '/stock/movimientos', { token: t, cuerpo: { productoId: id, sucursalId, tipo: 'ingreso', cantidad, costoUnitario: costo } });
      expect(r.estado).toBe(201);
    }
    categoriasGasto = (await ctx.http('GET', '/categorias-gasto', { token: t })).cuerpo;
    cuentas = Object.fromEntries(((await ctx.http('GET', '/contabilidad/cuentas', { token: t })).cuerpo as any[]).map((c) => [c.codigo, c.id]));
  });
  afterAll(() => ctx.cerrar());

  it('la empresa nace con su plan de cuentas, la determinación y un centro de costo por sucursal', async () => {
    const plan = (await get('/contabilidad/cuentas')) as any[];
    expect(plan.find((c) => c.codigo === '1.1.01.001')).toMatchObject({ nombre: 'Caja', tipo: 'activo', imputable: true, nivel: 4 });
    expect(plan.find((c) => c.codigo === '1.1')).toMatchObject({ imputable: false, nivel: 2 });
    expect(plan.find((c) => c.codigo === '2.1.01.001')).toMatchObject({ nombre: 'Proveedores', exigeAuxiliar: 'proveedor' });
    // Ordenadas por código, y los padres enlazados.
    expect(plan.map((c) => c.codigo)).toEqual([...plan.map((c) => c.codigo)].sort());
    expect(plan.find((c) => c.codigo === '1.1.01.001').padreId).toBe(plan.find((c) => c.codigo === '1.1.01').id);
    // Cualquier rubro puede venderles bebidas a otros comerciantes.
    expect(plan.find((c) => c.codigo === '2.1.02.004')).toMatchObject({ nombre: 'ILA por pagar' });

    const det = (await get('/contabilidad/determinacion')) as any[];
    const porDefecto = det.filter((f) => !f.referencia);
    expect(porDefecto.find((f) => f.clave === 'caja').cuenta.codigo).toBe('1.1.01.001');
    expect(porDefecto.filter((f) => f.cuenta === null).map((f) => f.clave).sort()).toEqual(['garantias_envases']);
    const gastos = det.filter((f) => f.clave === 'gasto' && f.referencia);
    expect(gastos).toHaveLength(10);
    expect(gastos.every((f) => f.referencia.tipo === 'categoria_gasto' && f.cuenta)).toBe(true);
    expect(gastos.find((f) => f.referencia.nombre === 'Arriendo').cuenta.nombre).toBe('Arriendo');
    // Filas posibles por categoría de producto (sin cuenta propia: usan la por defecto).
    expect(det.some((f) => f.clave === 'venta.afecta' && f.referencia?.tipo === 'categoria' && f.cuenta === null)).toBe(true);

    const centros = (await get('/contabilidad/centros-costo')) as any[];
    expect(centros).toEqual([expect.objectContaining({ codigo: 'CC01', sucursalId, activo: true })]);

    // Una sucursal nueva nace con su centro de costo.
    await ctx.http('POST', '/sucursales', { token: t, cuerpo: { nombre: 'Sucursal Norte' } });
    expect(((await get('/contabilidad/centros-costo')) as any[]).map((c) => c.codigo)).toEqual(['CC01', 'CC02']);

    // Botillería: garantías; restaurante: inventario de insumos.
    const boti = await registrarEmpresa(ctx, { razonSocial: 'Botillería SpA', rubro: 'botilleria' });
    const detBoti = (await ctx.http('GET', '/contabilidad/determinacion', { token: boti.tokens.accessToken })).cuerpo as any[];
    expect(detBoti.find((f) => f.clave === 'garantias_envases' && !f.referencia).cuenta).not.toBeNull();
    const resto = await registrarEmpresa(ctx, { razonSocial: 'Restaurante SpA', rubro: 'restaurante' });
    const detResto = (await ctx.http('GET', '/contabilidad/determinacion', { token: resto.tokens.accessToken })).cuerpo as any[];
    expect(detResto.find((f) => f.clave === 'inventario' && f.referencia?.nombre === 'Insumos').cuenta.nombre).toBe('Inventario de insumos');
  });

  it('una empresa anterior a la contabilidad recibe su plan la primera vez que la consulta', async () => {
    const vieja = await registrarEmpresa(ctx, { razonSocial: 'Empresa Antigua SpA' });
    // Simula una empresa registrada antes del hito C2: sin plan, determinación ni centros de costo.
    for (const tabla of ['determinacion_cuentas', 'centros_costo', 'cuentas']) {
      await ctx.db.pg.query(`DELETE FROM ${tabla} WHERE tenant_id = $1`, [vieja.tenantId]);
    }
    const tv = vieja.tokens.accessToken;
    const [{ n }] = (await ctx.db.pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM cuentas WHERE tenant_id = $1`, [vieja.tenantId])).rows;
    expect(n).toBe(0);
    const plan = (await ctx.http('GET', '/contabilidad/cuentas', { token: tv })).cuerpo as any[];
    expect(plan.length).toBeGreaterThan(50);
    expect((await ctx.http('GET', '/contabilidad/centros-costo', { token: tv })).cuerpo).toHaveLength(1);
  });

  describe('POS', () => {
    let turnoId: string;
    let venta1: any;
    let ventaFactura: any;
    let clienteId: string;

    it('una venta con boleta no genera asiento hasta cerrar el turno; la factura tiene el suyo con el cliente', async () => {
      expect((await ctx.http('POST', `/cajas/${cajaId}/turnos`, { token: t, cuerpo: { fondoInicial: 10000 } })).estado).toBe(201);
      turnoId = (await get(`/cajas/${cajaId}/turno`)).turno.id;
      // 2 bebidas + 1 galleta = $3.575; en efectivo se cobran $3.570 (redondeo).
      const cobro = calcularCobro(3575, 0);
      venta1 = (
        await ctx.http('POST', '/ventas', {
          token: t,
          cuerpo: {
            id: randomUUID(), cajaId, lineas: [{ productoId: bebida, cantidad: 2 }, { productoId: galletas, cantidad: 1 }],
            pagos: [{ medio: 'efectivo', monto: cobro.efectivoACobrar, recibido: 5000 }],
          },
        })
      ).cuerpo;
      expect(venta1.totales).toMatchObject({ total: 3575, neto: 3004, iva: 571 });
      const v2 = await ctx.http('POST', '/ventas', {
        token: t, cuerpo: { id: randomUUID(), cajaId, lineas: [{ productoId: bebida, cantidad: 1 }], pagos: [{ medio: 'debito', monto: 1190 }] },
      });
      expect(v2.estado).toBe(201);
      expect(await asientosDe('venta')).toHaveLength(0);
      expect(await asientosDe('turno')).toHaveLength(0);

      clienteId = (
        await ctx.http('POST', '/clientes', {
          token: t, cuerpo: { rut: '76.086.428-5', razonSocial: 'Cliente Empresa SpA', giro: 'Comercio', direccion: 'Calle 1', comuna: 'Talca', ciudad: 'Talca' },
        })
      ).cuerpo.id;
      ventaFactura = (
        await ctx.http('POST', '/ventas', {
          token: t,
          cuerpo: { id: randomUUID(), cajaId, tipoDocumento: 'factura', clienteId, lineas: [{ productoId: bebida, cantidad: 5 }], pagos: [{ medio: 'transferencia', monto: 5950 }] },
        })
      ).cuerpo;
      const [a] = await asientosDe('venta', ventaFactura.id);
      expect(a).toMatchObject({ tipo: 'automatico', origen: 'venta', enlace: { ruta: '/documentos' } });
      expect(cuadra(a)).toBe(true);
      expect(neto(a, '4.1.01.001')).toBe(-5000);
      expect(neto(a, '2.1.02.001')).toBe(-950);
      expect(neto(a, '1.1.01.003')).toBe(5950);
      // El total pasa por Clientes con el cliente como auxiliar.
      const clientes = a.lineas.filter((l: any) => l.cuenta.codigo === '1.1.02.001');
      expect(clientes).toHaveLength(2);
      expect(clientes[0].auxiliar).toMatchObject({ tipo: 'cliente', id: clienteId, nombre: 'Cliente Empresa SpA', rut: '76086428-5' });
      // Costo de ventas: 5 bebidas a $500, con el centro de costo de la sucursal.
      expect(neto(a, '5.1.01.001')).toBe(2500);
      expect(neto(a, '1.1.04.001')).toBe(-2500);
      expect(a.lineas.find((l: any) => l.cuenta.codigo === '5.1.01.001').centroCosto).toMatchObject({ codigo: 'CC01' });
    });

    it('un retiro de caja y una devolución en efectivo tienen sus asientos', async () => {
      expect((await ctx.http('POST', `/turnos/${turnoId}/movimientos`, { token: t, cuerpo: { tipo: 'retiro', monto: 1000, motivo: 'Depósito' } })).estado).toBe(201);
      const [retiro] = await asientosDe('movimiento_caja');
      expect(neto(retiro, '1.1.01.004')).toBe(1000);
      expect(neto(retiro, '1.1.01.001')).toBe(-1000);

      const dev = await ctx.http('POST', `/ventas/${venta1.id}/devoluciones`, {
        token: t, cuerpo: { id: randomUUID(), cajaId, motivo: 'Producto dañado', lineas: [{ linea: 1, cantidad: 1 }] },
      });
      expect(dev.estado).toBe(201);
      const [a] = await asientosDe('devolucion', dev.cuerpo.id);
      expect(cuadra(a)).toBe(true);
      expect(neto(a, '4.1.01.001')).toBe(1000);
      expect(neto(a, '2.1.02.001')).toBe(190);
      expect(neto(a, '1.1.01.001')).toBe(-1190);
      // Reverso del costo: la bebida vuelve al inventario.
      expect(neto(a, '1.1.04.001')).toBe(500);
      expect(neto(a, '5.1.01.001')).toBe(-500);
      // El retiro de efectivo de la devolución no se contabiliza dos veces.
      expect(await asientosDe('movimiento_caja')).toHaveLength(1);
    });

    it('al cerrar el turno, un asiento resumido con ventas, IVA, medios de pago, costo y la diferencia de caja', async () => {
      const informe = await get(`/turnos/${turnoId}/informe`);
      const esperado = Object.fromEntries(informe.porMedio.map((m: any) => [m.medio, m.esperado]));
      const declarado = { ...esperado, efectivo: esperado.efectivo - 100 };
      const r = await ctx.http('POST', `/turnos/${turnoId}/cerrar`, { token: t, cuerpo: { declarado } });
      expect(r.estado).toBe(200);
      const [a] = await asientosDe('turno', turnoId);
      expect(a.glosa).toMatch(/2 ventas sin factura, faltante de \$100/);
      expect(cuadra(a)).toBe(true);
      // Solo las boletas: 3.004 + 1.000 de neto, 571 + 190 de IVA.
      expect(neto(a, '4.1.01.001')).toBe(-4004);
      expect(neto(a, '2.1.02.001')).toBe(-761);
      // Caja: 3.570 cobrados menos los 100 que faltaron; débito 1.190.
      expect(neto(a, '1.1.01.001')).toBe(3470);
      expect(neto(a, '1.1.02.002')).toBe(1190);
      // Faltantes: 5 de redondeo del efectivo + 100 del cierre.
      expect(neto(a, '6.1.02.002')).toBe(105);
      // Costo: 3 bebidas a $500 y 1 galleta a $600.
      expect(neto(a, '5.1.01.001')).toBe(2100);
      expect(neto(a, '1.1.04.001')).toBe(-2100);
      expect(await asientosDe('venta')).toHaveLength(1);
    });
  });

  it('una merma va a Mermas contra el inventario', async () => {
    const r = await ctx.http('POST', '/stock/movimientos', { token: t, cuerpo: { productoId: galletas, sucursalId, tipo: 'merma', cantidad: 2, motivo: 'Vencidas' } });
    expect(r.estado).toBe(201);
    const mermas = (await asientosDe('movimiento_stock')).filter((a) => a.glosa.startsWith('Merma'));
    expect(mermas).toHaveLength(1);
    expect(neto(mermas[0], '5.1.01.002')).toBe(1200);
    expect(neto(mermas[0], '1.1.04.001')).toBe(-1200);
    expect(mermas[0].enlace).toEqual({ ruta: `/productos/${galletas}`, texto: 'Kardex de Galletas' });
  });

  it('un ingreso manual de stock no es ganancia: queda en mercadería sin documento por regularizar', async () => {
    const ingresos = (await asientosDe('movimiento_stock')).filter((a) => a.glosa.startsWith('Ingreso manual'));
    // El stock inicial de la prueba: 100 × 500 + 50 × 600.
    expect(ingresos).toHaveLength(2);
    const total = (codigo: string) => ingresos.reduce((s, a) => s + neto(a, codigo), 0);
    expect(total('1.1.04.001')).toBe(80000);
    expect(total('2.1.01.004')).toBe(-80000);
    expect(total('5.1.01.003')).toBe(0);
  });

  it('un plan creado antes de una clave nueva la recibe sin tocar lo que el contador cambió', async () => {
    await ctx.db.tx(tenantId, async (q) => {
      await q(`DELETE FROM determinacion_cuentas WHERE clave = 'ingreso_sin_documento'`);
      await q(`UPDATE cuentas SET nombre = 'Proveedores nacionales' WHERE codigo = '2.1.01.001'`);
    });
    const det = (await ctx.http('GET', '/contabilidad/determinacion', { token: t })).cuerpo as any[];
    expect(det.find((d) => d.clave === 'ingreso_sin_documento' && !d.referencia)?.cuenta?.codigo).toBe('2.1.01.004');
    const plan = (await ctx.http('GET', '/contabilidad/cuentas', { token: t })).cuerpo as any[];
    expect(plan.find((c) => c.codigo === '2.1.01.001').nombre).toBe('Proveedores nacionales');
  });

  describe('compras', () => {
    let proveedorId: string;
    let facturaGasto: any;

    beforeAll(async () => {
      proveedorId = (await ctx.http('POST', '/proveedores', { token: t, cuerpo: { rut: '96.509.660-4', razonSocial: 'Distribuidora Central S.A.' } })).cuerpo.id;
    });

    it('la recepción de una OC va a recepciones por facturar y su factura la salda con la diferencia de precio', async () => {
      const oc = await ctx.http('POST', '/ordenes-compra', { token: t, cuerpo: { proveedorId, sucursalId, lineas: [{ productoId: bebida, cantidad: 10, costoUnitario: 600 }] } });
      expect(oc.cuerpo.estado).toBe('aprobada');
      const rec = await ctx.http('POST', `/ordenes-compra/${oc.cuerpo.id}/recepciones`, { token: t, cuerpo: { lineas: [{ productoId: bebida, cantidad: 10 }] } });
      expect(rec.estado).toBe(200);
      const [r] = await asientosDe('recepcion');
      expect(neto(r, '1.1.04.001')).toBe(6000);
      expect(neto(r, '2.1.01.002')).toBe(-6000);
      expect(r.enlace.ruta).toBe(`/ordenes-compra/${oc.cuerpo.id}`);

      const f = await ctx.http('POST', '/compras', {
        token: t,
        cuerpo: {
          proveedorId, tipo: 'factura', folio: 501, fechaEmision: hoy, sucursalId, ordenCompraId: oc.cuerpo.id,
          lineas: [{ descripcion: 'Bebida', productoId: bebida, cantidad: 10, costoUnitario: 650 }],
        },
      });
      expect(f.cuerpo).toMatchObject({ neto: 6500, iva: 1235, total: 7735 });
      // Por revisar no se contabiliza; al aceptarla, sí.
      expect(await asientosDe('compra', f.cuerpo.id)).toHaveLength(0);
      expect((await ctx.http('POST', `/compras/${f.cuerpo.id}/aceptar`, { token: t, cuerpo: {} })).estado).toBe(200);
      const [a] = await asientosDe('compra', f.cuerpo.id);
      expect(cuadra(a)).toBe(true);
      expect(neto(a, '2.1.01.002')).toBe(6000);
      expect(neto(a, '5.1.01.004')).toBe(500);
      expect(neto(a, '1.1.03.001')).toBe(1235);
      expect(neto(a, '2.1.01.001')).toBe(-7735);
      expect(a.lineas.find((l: any) => l.cuenta.codigo === '2.1.01.001').auxiliar).toMatchObject({ tipo: 'proveedor', id: proveedorId });
      expect(a.enlace.ruta).toBe(`/compras/${f.cuerpo.id}`);
      // Recepciones por facturar queda en cero.
      const mayor = await get(`/contabilidad/mayor?cuentaId=${cuentas['2.1.01.002']}`);
      expect(mayor.saldoFinal).toBe(0);
    });

    it('una compra de gasto va a la cuenta de su categoría con IVA crédito y el centro de costo de la sucursal', async () => {
      const arriendo = categoriasGasto.find((c) => c.nombre === 'Arriendo')!.id;
      const f = await ctx.http('POST', '/compras', {
        token: t,
        cuerpo: { proveedorId, tipo: 'factura', folio: 777, fechaEmision: hoy, sucursalId, lineas: [{ descripcion: 'Arriendo local', categoriaGastoId: arriendo, cantidad: 1, costoUnitario: 100000 }] },
      });
      facturaGasto = (await ctx.http('POST', `/compras/${f.cuerpo.id}/aceptar`, { token: t, cuerpo: {} })).cuerpo;
      const [a] = await asientosDe('compra', f.cuerpo.id);
      expect(neto(a, '6.1.01.001')).toBe(100000);
      expect(a.lineas.find((l: any) => l.cuenta.codigo === '6.1.01.001').centroCosto.codigo).toBe('CC01');
      expect(neto(a, '1.1.03.001')).toBe(19000);
      expect(neto(a, '2.1.01.001')).toBe(-119000);
    });

    it('una boleta de honorarios registra el gasto, la retención y el líquido por pagar', async () => {
      const prof = (await ctx.http('POST', '/proveedores', { token: t, cuerpo: { rut: '11.111.111-1', razonSocial: 'Contadora Independiente' } })).cuerpo.id;
      const honorarios = categoriasGasto.find((c) => c.nombre === 'Honorarios')!.id;
      const b = await ctx.http('POST', '/compras', {
        token: t,
        cuerpo: { proveedorId: prof, tipo: 'boleta_honorarios', folio: 12, fechaEmision: hoy, sucursalId, lineas: [{ descripcion: 'Asesoría', categoriaGastoId: honorarios, cantidad: 1, costoUnitario: 200000 }] },
      });
      const aceptada = (await ctx.http('POST', `/compras/${b.cuerpo.id}/aceptar`, { token: t, cuerpo: {} })).cuerpo;
      const [a] = await asientosDe('compra', b.cuerpo.id);
      expect(cuadra(a)).toBe(true);
      expect(neto(a, '6.1.01.006')).toBe(200000);
      expect(neto(a, '2.1.02.003')).toBe(-aceptada.retencion);
      expect(neto(a, '2.1.01.003')).toBe(-(200000 - aceptada.retencion));
      expect(neto(a, '2.1.01.001')).toBe(0);
    });

    it('un pago a proveedor y su anulación (reversa)', async () => {
      const pago = await ctx.http('POST', '/pagos-proveedores', {
        token: t, cuerpo: { proveedorId, fecha: hoy, medio: 'transferencia', aplicaciones: [{ compraId: facturaGasto.id, monto: 119000 }] },
      });
      expect(pago.estado).toBe(201);
      const [a] = await asientosDe('pago_proveedor', pago.cuerpo.id);
      expect(neto(a, '2.1.01.001')).toBe(119000);
      expect(neto(a, '1.1.01.003')).toBe(-119000);
      expect(a.enlace).toEqual({ ruta: '/cuentas-por-pagar', texto: `Pago N° ${pago.cuerpo.numero}` });

      await ctx.http('POST', `/pagos-proveedores/${pago.cuerpo.id}/anular`, { token: t, cuerpo: { motivo: 'Transferencia rechazada' } });
      const original = await get(`/contabilidad/asientos/${a.id}`);
      expect(original.vigente).toBe(false);
      const reversa = await get(`/contabilidad/asientos/${original.reversadoPor}`);
      expect(reversa).toMatchObject({ tipo: 'reversa', reversaDe: a.id, origen: 'pago_proveedor', origenId: pago.cuerpo.id });
      expect(neto(reversa, '2.1.01.001')).toBe(-119000);
      expect(neto(reversa, '1.1.01.003')).toBe(119000);
      expect(await asientosDe('pago_proveedor', pago.cuerpo.id)).toHaveLength(0);
    });
  });

  describe('asientos manuales y reglas del libro', () => {
    let manual: any;

    it('un asiento que no cuadra se rechaza y uno que cuadra se registra', async () => {
      const cuerpo = (debe: number) => ({
        fecha: hoy, glosa: 'Aporte de capital',
        lineas: [{ cuentaId: cuentas['1.1.01.003'], debe }, { cuentaId: cuentas['3.1.01.001'], haber: 500000 }],
      });
      const malo = await ctx.http('POST', '/contabilidad/asientos', { token: t, cuerpo: cuerpo(400000) });
      expect(malo.estado).toBe(400);
      expect(malo.cuerpo.mensaje).toMatch(/no cuadra/);
      // Una cuenta de agrupación no recibe movimientos; la cuenta de clientes exige su auxiliar.
      const grupo = await ctx.http('POST', '/contabilidad/asientos', {
        token: t, cuerpo: { fecha: hoy, glosa: 'Prueba', lineas: [{ cuentaId: cuentas['1.1'], debe: 1 }, { cuentaId: cuentas['3.1.01.001'], haber: 1 }] },
      });
      expect(grupo.estado).toBe(400);
      const sinAux = await ctx.http('POST', '/contabilidad/asientos', {
        token: t, cuerpo: { fecha: hoy, glosa: 'Prueba', lineas: [{ cuentaId: cuentas['1.1.02.001'], debe: 1 }, { cuentaId: cuentas['3.1.01.001'], haber: 1 }] },
      });
      expect(sinAux.estado).toBe(400);
      expect(sinAux.cuerpo.mensaje).toMatch(/exige indicar el cliente/);

      const ok = await ctx.http('POST', '/contabilidad/asientos', { token: t, cuerpo: cuerpo(500000) });
      expect(ok.estado).toBe(201);
      manual = ok.cuerpo;
      expect(manual).toMatchObject({ tipo: 'manual', total: 500000, vigente: true, origen: null, creadoPor: 'Dueño de Prueba' });
      expect(manual.lineas).toHaveLength(2);
    });

    it('se reversa un asiento manual, y no dos veces', async () => {
      const r = await ctx.http('POST', `/contabilidad/asientos/${manual.id}/reversar`, { token: t, cuerpo: { motivo: 'Error de digitación' } });
      expect(r.estado).toBe(201);
      expect(r.cuerpo).toMatchObject({ tipo: 'reversa', reversaDe: manual.id, total: 500000 });
      expect(neto(r.cuerpo, '1.1.01.003')).toBe(-500000);
      expect((await get(`/contabilidad/asientos/${manual.id}`)).reversadoPor).toBe(r.cuerpo.id);
      expect((await ctx.http('POST', `/contabilidad/asientos/${manual.id}/reversar`, { token: t, cuerpo: { motivo: 'Otra vez' } })).estado).toBe(409);
    });

    it('la base de datos rechaza un asiento descuadrado y cualquier cambio o borrado de líneas', async () => {
      const descuadrado = ctx.db.tx(tenantId, async (q) => {
        const [a] = await q(`INSERT INTO asientos (tenant_id, anio, numero, fecha, tipo, glosa, total) VALUES ($1, 2026, 99999, '2026-12-01', 'manual', 'x', 10) RETURNING id`, [tenantId]);
        await q(`INSERT INTO asiento_lineas (tenant_id, asiento_id, linea, cuenta_id, debe) VALUES ($1,$2,1,$3,10)`, [tenantId, a.id, cuentas['1.1.01.001']]);
        await q(`INSERT INTO asiento_lineas (tenant_id, asiento_id, linea, cuenta_id, haber) VALUES ($1,$2,2,$3,9)`, [tenantId, a.id, cuentas['3.1.01.001']]);
      });
      await expect(descuadrado).rejects.toThrow(/no cuadra/);
      // La API no tiene permiso para cambiar líneas, y aunque lo tuviera (superusuario), el trigger lo impide.
      await expect(ctx.db.tx(tenantId, (q) => q(`UPDATE asiento_lineas SET debe = debe + 1 WHERE asiento_id = $1`, [manual.id]))).rejects.toThrow();
      await expect(ctx.db.pg.query(`UPDATE asiento_lineas SET debe = debe + 1 WHERE asiento_id = $1 AND debe > 0`, [manual.id])).rejects.toThrow(/no se modifican/);
      await expect(ctx.db.pg.query(`DELETE FROM asiento_lineas WHERE asiento_id = $1`, [manual.id])).rejects.toThrow(/no se borran/);
      await expect(ctx.db.pg.query(`DELETE FROM asientos WHERE id = $1`, [manual.id])).rejects.toThrow(/no se borran/);
      await expect(ctx.db.tx(tenantId, (q) => q(`UPDATE asientos SET glosa = 'otra' WHERE id = $1`, [manual.id]))).rejects.toThrow(/no se modifica/);
    });

    it('cerrar un período bloquea los asientos con esa fecha; reabrirlo exige su permiso', async () => {
      const fecha = `${m2}-15`;
      const asiento = (f: string) =>
        ctx.http('POST', '/contabilidad/asientos', {
          token: t, cuerpo: { fecha: f, glosa: 'Ajuste', tipo: 'ajuste', lineas: [{ cuentaId: cuentas['6.1.01.010'], debe: 1000 }, { cuentaId: cuentas['1.1.01.001'], haber: 1000 }] },
        });
      expect((await asiento(fecha)).estado).toBe(201);
      const [anio, mes] = m2.split('-').map(Number);
      const cerrado = await ctx.http('POST', `/contabilidad/periodos/${anio}/${mes}/cerrar`, { token: t });
      expect(cerrado.estado).toBe(200);
      expect(cerrado.cuerpo).toMatchObject({ anio, mes, estado: 'cerrado', cerradoPor: 'Dueño de Prueba', asientos: 1 });
      expect((await ctx.http('POST', `/contabilidad/periodos/${anio}/${mes}/cerrar`, { token: t })).estado).toBe(409);

      const bloqueado = await asiento(`${m2}-20`);
      expect(bloqueado.estado).toBe(409);
      expect(bloqueado.cuerpo.mensaje).toMatch(/está cerrado/);
      // Un hecho automático con fecha en el período cerrado tampoco entra: la compra no se acepta.
      const prov = (await ctx.http('POST', '/proveedores', { token: t, cuerpo: { rut: '77.777.777-7', razonSocial: 'Proveedor Atrasado' } })).cuerpo.id;
      const otros = categoriasGasto.find((c) => c.nombre === 'Otros gastos')!.id;
      const c = await ctx.http('POST', '/compras', {
        token: t, cuerpo: { proveedorId: prov, tipo: 'factura', folio: 9, fechaEmision: `${m2}-10`, sucursalId, lineas: [{ descripcion: 'Varios', categoriaGastoId: otros, cantidad: 1, costoUnitario: 1000 }] },
      });
      const aceptar = await ctx.http('POST', `/compras/${c.cuerpo.id}/aceptar`, { token: t, cuerpo: {} });
      expect(aceptar.estado).toBe(409);
      expect((await get(`/compras/${c.cuerpo.id}`)).estado).toBe('por_revisar');

      const periodos = (await get(`/contabilidad/periodos?anio=${anio}`)) as any[];
      expect(periodos).toHaveLength(12);
      expect(periodos[mes - 1].estado).toBe('cerrado');

      // El contador cierra pero no reabre.
      const contador = await invitar(ctx, t, { rol: 'Contador' });
      const tc = contador.tokens.accessToken;
      expect((await ctx.http('GET', '/contabilidad/resumen', { token: tc })).estado).toBe(200);
      expect((await ctx.http('POST', `/contabilidad/periodos/${anio}/${mes}/reabrir`, { token: tc, cuerpo: { motivo: 'Ajuste' } })).estado).toBe(403);
      const encargado = await invitar(ctx, t, { rol: 'Encargado' });
      expect((await ctx.http('GET', '/contabilidad/resumen', { token: encargado.tokens.accessToken })).estado).toBe(403);

      const reabierto = await ctx.http('POST', `/contabilidad/periodos/${anio}/${mes}/reabrir`, { token: t, cuerpo: { motivo: 'Falta un ajuste' } });
      expect(reabierto.cuerpo).toMatchObject({ estado: 'abierto', cerradoPor: null });
      expect((await asiento(`${m2}-20`)).estado).toBe(201);
      expect((await ctx.http('POST', `/compras/${c.cuerpo.id}/aceptar`, { token: t, cuerpo: {} })).estado).toBe(200);
      const auditoria = (await get('/auditoria')).datos as any[];
      expect(auditoria.find((x) => x.entidad === 'periodo' && x.accion === 'reabrir').cambios).toMatchObject({ motivo: 'Falta un ajuste' });
    });

    it('libro IFRS y tributario: cada uno cuadra por separado y el diario filtra sus líneas', async () => {
      const r = await ctx.http('POST', '/contabilidad/asientos', {
        token: t,
        cuerpo: {
          fecha: hoy, glosa: 'Diferencia de libros',
          lineas: [
            { cuentaId: cuentas['6.1.01.010'], debe: 300, libro: 'ifrs' },
            { cuentaId: cuentas['2.1.03.003'], haber: 300, libro: 'ifrs' },
            { cuentaId: cuentas['6.1.01.010'], debe: 200, libro: 'tributario' },
            { cuentaId: cuentas['2.1.03.003'], haber: 200, libro: 'tributario' },
          ],
        },
      });
      expect(r.estado).toBe(201);
      const tributario = await get(`/contabilidad/diario?desde=${hoy}&hasta=${hoy}&libro=tributario`);
      const a = tributario.asientos.find((x: any) => x.id === r.cuerpo.id);
      expect(a.lineas.map((l: any) => l.debe + l.haber)).toEqual([200, 200]);
      expect(tributario.totalDebe).toBe(tributario.totalHaber);
      const ifrs = await get(`/contabilidad/diario?desde=${hoy}&hasta=${hoy}`);
      expect(ifrs.asientos.find((x: any) => x.id === r.cuerpo.id).lineas.map((l: any) => l.debe + l.haber)).toEqual([300, 300]);
      expect(ifrs.truncado).toBe(false);
      // Que cuadre en un libro no basta.
      const malo = await ctx.http('POST', '/contabilidad/asientos', {
        token: t, cuerpo: { fecha: hoy, glosa: 'Prueba', lineas: [{ cuentaId: cuentas['6.1.01.010'], debe: 300, libro: 'ifrs' }, { cuentaId: cuentas['2.1.03.003'], haber: 300 }] },
      });
      expect(malo.estado).toBe(400);
      expect(malo.cuerpo.mensaje).toMatch(/libro tributario/);
    });
  });

  describe('recontabilización', () => {
    it('todo lo registrado en vivo ya está contabilizado', async () => {
      expect((await get('/contabilidad/resumen')).sinContabilizar).toBe(0);
    });

    it('lleva al libro los hechos sin asiento, informa los de períodos cerrados y rehace los automáticos', async () => {
      // Hechos registrados "antes de la contabilidad": mermas escritas directo en el kardex, sin asiento.
      const insertar = (fecha: string) =>
        ctx.db.pg.query(
          `INSERT INTO movimientos_stock (tenant_id, producto_id, sucursal_id, tipo, cantidad, saldo, costo_unitario, motivo, creado_en)
           VALUES ($1,$2,$3,'merma',-1,0,500,'Antigua',$4::date + time '12:00' AT TIME ZONE 'America/Santiago') RETURNING id`,
          [tenantId, bebida, sucursalId, fecha],
        );
      await insertar(hoy);
      const enCerrado = (await insertar(`${m2}-03`)).rows[0] as { id: string };
      const resumen = await get('/contabilidad/resumen');
      expect(resumen.sinContabilizar).toBe(2);
      expect(resumen.periodoActual).toMatchObject({ anio: Number(hoy.slice(0, 4)), mes: Number(hoy.slice(5, 7)), estado: 'abierto' });
      expect(resumen.ultimoAsiento).not.toBeNull();

      const [anio, mes] = m2.split('-').map(Number);
      expect((await ctx.http('POST', `/contabilidad/periodos/${anio}/${mes}/cerrar`, { token: t })).estado).toBe(200);
      const r1 = await ctx.http('POST', '/contabilidad/recontabilizar', { token: t, cuerpo: { desde: `${m2}-01`, hasta: hoy } });
      expect(r1.estado).toBe(200);
      expect(r1.cuerpo).toMatchObject({ creados: 1, rehechos: 0, omitidos: 0 });
      expect(r1.cuerpo.errores).toEqual([{ origen: 'movimiento_stock', origenId: String(enCerrado.id), mensaje: expect.stringMatching(/cerrado/) }]);
      await ctx.http('POST', `/contabilidad/periodos/${anio}/${mes}/reabrir`, { token: t, cuerpo: { motivo: 'Recontabilizar' } });
      const r2 = await ctx.http('POST', '/contabilidad/recontabilizar', { token: t, cuerpo: { desde: `${m2}-01`, hasta: hoy } });
      expect(r2.cuerpo).toMatchObject({ creados: 1, errores: [] });
      expect((await get('/contabilidad/resumen')).sinContabilizar).toBe(0);

      // Rehacer: con una determinación nueva para las mermas, los asientos automáticos se reversan y se generan de nuevo.
      const put = await ctx.http('PUT', '/contabilidad/determinacion', { token: t, cuerpo: { clave: 'merma', cuentaId: cuentas['5.1.01.003'] } });
      expect(put.estado).toBe(200);
      expect(put.cuerpo).toMatchObject({ clave: 'merma', referencia: null, cuenta: { codigo: '5.1.01.003' } });
      const [{ n }] = await ctx.db.tx(tenantId, (q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM asientos WHERE tipo = 'automatico' AND vigente AND fecha BETWEEN $1 AND $2`, [`${m2}-01`, hoy]));
      const r3 = await ctx.http('POST', '/contabilidad/recontabilizar', { token: t, cuerpo: { desde: `${m2}-01`, hasta: hoy, rehacer: true } });
      expect(r3.cuerpo).toMatchObject({ creados: 0, rehechos: n, omitidos: 0, errores: [] });
      const mermas = (await asientosDe('movimiento_stock')).filter((a) => a.glosa.startsWith('Merma'));
      expect(mermas).toHaveLength(3);
      expect(mermas.every((a) => neto(a, '5.1.01.003') > 0 && neto(a, '5.1.01.002') === 0)).toBe(true);
      expect((await get('/contabilidad/resumen')).sinContabilizar).toBe(0);
      await ctx.http('PUT', '/contabilidad/determinacion', { token: t, cuerpo: { clave: 'merma', cuentaId: cuentas['5.1.01.002'] } });
    });

    it('un asiento automático reversado a mano vuelve a quedar pendiente', async () => {
      const [a] = (await asientosDe('movimiento_stock')).filter((x) => x.glosa.startsWith('Merma'));
      await ctx.http('POST', `/contabilidad/asientos/${a.id}/reversar`, { token: t, cuerpo: { motivo: 'Prueba' } });
      expect((await get('/contabilidad/resumen')).sinContabilizar).toBe(1);
      const r = await ctx.http('POST', '/contabilidad/recontabilizar', { token: t, cuerpo: { desde: `${m2}-01`, hasta: hoy } });
      expect(r.cuerpo.creados).toBe(1);
    });
  });

  it('recurrentes: el trabajo de la cola genera los asientos de cada mes', async () => {
    const r = await ctx.http('POST', '/contabilidad/recurrentes', {
      token: t,
      cuerpo: { glosa: 'Arriendo mensual', diaMes: 5, desde: `${m2}-01`, lineas: [{ cuentaId: cuentas['6.1.01.001'], debe: 300000 }, { cuentaId: cuentas['2.1.03.003'], haber: 300000 }] },
    });
    expect(r.estado).toBe(201);
    expect(r.cuerpo).toMatchObject({ diaMes: 5, proximo: `${m2}-05`, activo: true, total: 300000, hasta: null });
    const esperados = [2, 1, 0].map((n) => `${mesMenos(n)}-05`).filter((f) => f <= hoy);
    await ctx.worker.procesarPendientes();
    const generados = (await get('/contabilidad/asientos?tipo=recurrente')).datos as any[];
    expect(generados.map((a) => a.fecha).sort()).toEqual(esperados);
    const [lista] = (await get('/contabilidad/recurrentes')) as any[];
    expect(lista.proximo > hoy).toBe(true);
    // Volver a correrlo no duplica.
    await ctx.db.query(`UPDATE jobs SET ejecutar_en = now() WHERE tipo = 'contabilidad.recurrentes'`);
    await ctx.worker.procesarPendientes();
    expect((await get('/contabilidad/asientos?tipo=recurrente')).total).toBe(esperados.length);
    const des = await ctx.http('POST', `/contabilidad/recurrentes/${r.cuerpo.id}/desactivar`, { token: t });
    expect(des.cuerpo.activo).toBe(false);
  });

  it('libro mayor: saldo inicial, saldos acumulados y saldo final', async () => {
    const desde = `${mesMenos(1)}-01`;
    const m = await get(`/contabilidad/mayor?cuentaId=${cuentas['1.1.01.001']}&desde=${desde}&hasta=${hoy}`);
    expect(m.cuenta).toMatchObject({ codigo: '1.1.01.001', conMovimientos: true });
    // Los dos ajustes de hace dos meses rebajaron la caja antes del rango.
    expect(m.saldoInicial).toBe(-2000);
    let saldo = m.saldoInicial;
    for (const x of m.movimientos) {
      saldo += x.debe - x.haber;
      expect(x.saldo).toBe(saldo);
    }
    expect(m.saldoFinal).toBe(m.saldoInicial + m.totalDebe - m.totalHaber);
    expect(m.saldoFinal).toBe(saldo);
    // Mayor de una cuenta de agrupación: suma sus subcuentas.
    const grupo = await get(`/contabilidad/mayor?cuentaId=${cuentas['1.1.01']}&desde=${desde}&hasta=${hoy}`);
    expect(grupo.movimientos.length).toBeGreaterThan(m.movimientos.length);
    // Con auxiliar: solo el proveedor de honorarios.
    const honorarios = await get(`/contabilidad/mayor?cuentaId=${cuentas['2.1.01.003']}`);
    expect(honorarios.movimientos.every((x: any) => x.auxiliar === 'Contadora Independiente')).toBe(true);
  });

  it('balance de 8 columnas: cuadra, y el resultado es ingresos menos costos y gastos', async () => {
    const b = await get(`/contabilidad/balance?desde=${mesMenos(3)}-01&hasta=${hoy}`);
    expect(b.cuadra).toBe(true);
    expect(b.totales.debitos).toBe(b.totales.creditos);
    expect(b.totales.activo).toBe(b.totales.pasivo);
    expect(b.totales.perdida).toBe(b.totales.ganancia);
    const suma = (tipo: string, f: (x: any) => number) => b.filas.filter((x: any) => x.cuenta.tipo === tipo).reduce((s: number, x: any) => s + f(x), 0);
    const ingresos = suma('ingreso', (x) => x.creditos - x.debitos);
    const costos = suma('costo', (x) => x.debitos - x.creditos);
    const gastos = suma('gasto', (x) => x.debitos - x.creditos);
    expect(b.resultado).toBe(ingresos - costos - gastos);
    expect(ingresos).toBe(4004 + 5000 - 1000);
    const caja = b.filas.find((x: any) => x.cuenta.codigo === '1.1.01.001');
    const mayor = await get(`/contabilidad/mayor?cuentaId=${cuentas['1.1.01.001']}&desde=${mesMenos(3)}-01&hasta=${hoy}`);
    expect(caja.deudor - caja.acreedor).toBe(mayor.saldoFinal);
  });

  it('saldos de apertura: por código de cuenta y RUT; si no cuadra, no se fuerza', async () => {
    const lineas = [
      { cuentaCodigo: '1.1.01.003', debe: 1000000, haber: 0 },
      { cuentaCodigo: '2.1.01.001', debe: 0, haber: 400000, auxiliarRut: '96.509.660-4' },
      { cuentaCodigo: '3.1.01.001', debe: 0, haber: 600000 },
    ];
    const fecha = `${mesMenos(3)}-01`;
    const malo = await ctx.http('POST', '/contabilidad/apertura', { token: t, cuerpo: { fecha, lineas: lineas.slice(0, 2) } });
    expect(malo.estado).toBe(400);
    const ok = await ctx.http('POST', '/contabilidad/apertura', { token: t, cuerpo: { fecha, lineas } });
    expect(ok.estado).toBe(201);
    expect(ok.cuerpo).toMatchObject({ tipo: 'apertura', total: 1000000 });
    expect(ok.cuerpo.lineas[1].auxiliar).toMatchObject({ tipo: 'proveedor', rut: '96509660-4' });
    const desconocida = await ctx.http('POST', '/contabilidad/apertura', { token: t, cuerpo: { fecha, lineas: [{ cuentaCodigo: '9.9', debe: 1, haber: 0 }, { cuentaCodigo: '3.1.01.001', debe: 0, haber: 1 }] } });
    expect(desconocida.cuerpo.mensaje).toMatch(/no existe/);
  });

  it('plan de cuentas, centros de costo y dimensiones se editan con sus reglas', async () => {
    const nueva = await ctx.http('POST', '/contabilidad/cuentas', { token: t, cuerpo: { codigo: '1.1.01.010', nombre: 'Banco Estado', tipo: 'activo', imputable: true, exigeAuxiliar: null } });
    expect(nueva.estado).toBe(201);
    expect(nueva.cuerpo).toMatchObject({ padreId: cuentas['1.1.01'], nivel: 4, conMovimientos: false });
    expect((await ctx.http('POST', '/contabilidad/cuentas', { token: t, cuerpo: { codigo: '1.1.01.010', nombre: 'Otra', tipo: 'activo', imputable: true } })).estado).toBe(409);
    expect((await ctx.http('PATCH', `/contabilidad/cuentas/${cuentas['1.1.01.001']}`, { token: t, cuerpo: { codigo: '1.1.01.099' } })).estado).toBe(409);
    expect((await ctx.http('PATCH', `/contabilidad/cuentas/${cuentas['1.1.01.001']}`, { token: t, cuerpo: { activa: false } })).estado).toBe(409);
    expect((await ctx.http('PATCH', `/contabilidad/cuentas/${nueva.cuerpo.id}`, { token: t, cuerpo: { codigo: '1.1.01.011', nombre: 'Banco Estado CC' } })).cuerpo).toMatchObject({ codigo: '1.1.01.011' });

    const dim = await ctx.http('POST', '/contabilidad/dimensiones', { token: t, cuerpo: { nombre: 'Proyecto' } });
    expect(dim.estado).toBe(201);
    const conValor = await ctx.http('POST', `/contabilidad/dimensiones/${dim.cuerpo.id}/valores`, { token: t, cuerpo: { codigo: 'P1', nombre: 'Remodelación' } });
    expect(conValor.cuerpo.valores).toEqual([expect.objectContaining({ codigo: 'P1', activo: true })]);
    const valorId = conValor.cuerpo.valores[0].id;
    const cc = await ctx.http('POST', '/contabilidad/centros-costo', { token: t, cuerpo: { codigo: 'ADM', nombre: 'Administración' } });
    expect(cc.cuerpo).toMatchObject({ codigo: 'ADM', sucursalId: null, activo: true });
    // Un asiento con centro de costo y dimensión los muestra con su nombre.
    const a = await ctx.http('POST', '/contabilidad/asientos', {
      token: t,
      cuerpo: {
        fecha: hoy, glosa: 'Gasto del proyecto',
        lineas: [
          { cuentaId: cuentas['6.1.01.003'], debe: 5000, centroCostoId: cc.cuerpo.id, dimensiones: { [dim.cuerpo.id]: valorId } },
          { cuentaId: cuentas['1.1.01.001'], haber: 5000 },
        ],
      },
    });
    expect(a.cuerpo.lineas[0]).toMatchObject({ centroCosto: { codigo: 'ADM' }, dimensiones: [{ dimension: 'Proyecto', valor: 'Remodelación' }] });
    await ctx.http('PATCH', `/contabilidad/centros-costo/${cc.cuerpo.id}`, { token: t, cuerpo: { activo: false } });
    const inactivo = await ctx.http('POST', '/contabilidad/asientos', {
      token: t, cuerpo: { fecha: hoy, glosa: 'Prueba', lineas: [{ cuentaId: cuentas['6.1.01.003'], debe: 1, centroCostoId: cc.cuerpo.id }, { cuentaId: cuentas['1.1.01.001'], haber: 1 }] },
    });
    expect(inactivo.cuerpo.mensaje).toMatch(/inactivo/);
    expect((await ctx.http('PATCH', `/contabilidad/dimension-valores/${valorId}`, { token: t, cuerpo: { activo: false } })).cuerpo.valores[0].activo).toBe(false);
  });

  it('cada empresa ve solo su contabilidad', async () => {
    const otra = await registrarEmpresa(ctx, { razonSocial: 'Otra Empresa SpA' });
    const to = otra.tokens.accessToken;
    expect((await ctx.http('GET', '/contabilidad/asientos', { token: to })).cuerpo).toEqual({ datos: [], total: 0 });
    const [mio] = (await get('/contabilidad/asientos?limite=1')).datos;
    expect((await ctx.http('GET', `/contabilidad/asientos/${mio.id}`, { token: to })).estado).toBe(404);
    expect((await ctx.http('POST', `/contabilidad/asientos/${mio.id}/reversar`, { token: to, cuerpo: { motivo: 'Intento' } })).estado).toBe(404);
    const [{ n }] = await ctx.db.tx(otra.tenantId, (q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM asiento_lineas WHERE tenant_id = $1`, [tenantId]));
    expect(n).toBe(0);
    // Una cuenta de otra empresa no se puede usar.
    const cuentasOtra = (await ctx.http('GET', '/contabilidad/cuentas', { token: to })).cuerpo as any[];
    const ajena = await ctx.http('POST', '/contabilidad/asientos', {
      token: t, cuerpo: { fecha: hoy, glosa: 'Prueba', lineas: [{ cuentaId: cuentasOtra[3].id, debe: 1 }, { cuentaId: cuentas['1.1.01.001'], haber: 1 }] },
    });
    expect(ajena.estado).toBe(400);
  });
});
