import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { sugerirCompra } from '../src/produccion/calculo';
import {
  cuandoPedir, demandaDelDia, diasSinStock, extraPronostico, Pronostico, pronosticosDe, redondearPedido, seAgotaEl, Segmento, unAnioDespues, ventaDiaria,
} from '../src/reposicion/calculo';
import { Contexto, crearContexto, invitar, rutDePrueba } from './harness';
import { Bodegas, dia, empresaConBodegas } from './inventario-apoyo';

const pron = (o: Partial<Pronostico>): Pronostico => ({
  productoId: 'p', categoriaId: null, sucursalId: null, desde: '2026-09-17', hasta: '2026-09-19', tipo: 'porcentaje', valor: 80, ...o,
});
const uno: Segmento[] = [{ sucursalId: 'a', base: 10, peso: 1 }];

describe('cálculo de reposición', () => {
  it('respeta mínimo y múltiplo, redondeando hacia arriba', () => {
    expect(redondearPedido(0, 'UN', 12, 6)).toBe(0);
    expect(redondearPedido(-3, 'UN', 12, 6)).toBe(0);
    expect(redondearPedido(1, 'UN', 12, null)).toBe(12);
    expect(redondearPedido(13, 'UN', null, 6)).toBe(18);
    expect(redondearPedido(12, 'UN', null, 6)).toBe(12);
    expect(redondearPedido(13, 'UN', 30, 12)).toBe(36);
    expect(redondearPedido(1.2, 'KG', null, 0.5)).toBe(1.5);
    expect(redondearPedido(0.3, 'KG', null, 0.1)).toBe(0.3);
    expect(redondearPedido(2.1, 'UN', null, null)).toBe(3);
  });

  it('sin nada nuevo sugiere lo mismo que antes; con plazo cubre más días', () => {
    const d = { unidad: 'UN', stock: 3, stockMinimo: 2, salidas: 28, comprometido: 0, enCamino: 0, costoUnitario: 100 };
    expect(sugerirCompra(d, 14, 28).sugerido).toBe(13);
    expect(sugerirCompra(d, 14 + 7, 28).sugerido).toBe(20);
    expect(sugerirCompra({ ...d, diasSinStock: 14 }, 14, 28)).toMatchObject({ consumoDiario: 2, sugerido: 27 });
    expect(sugerirCompra({ ...d, salidas: 0, stock: 0, stockMinimo: 0 }, 1, 28)).toMatchObject({ sugerido: 0, diasCobertura: null });
  });

  it('cuenta los días sin stock sin castigar los anteriores al primer movimiento', () => {
    const dias = new Map([
      ['2026-03-03', { maximo: 5, cierre: 0, salida: true }],
      ['2026-03-06', { maximo: 4, cierre: 4, salida: false }],
    ]);
    expect(diasSinStock(null, dias, '2026-03-01', '2026-03-07')).toBe(2);
    expect(diasSinStock(0, dias, '2026-03-01', '2026-03-07')).toBe(4);
    expect(diasSinStock(9, new Map(), '2026-03-01', '2026-03-07')).toBe(0);
    expect(ventaDiaria(10, 7, 2)).toBe(2);
    expect(ventaDiaria(0, 7, 7)).toBe(0);
    expect(ventaDiaria(-4, 7, 0)).toBe(0);
  });

  it('el pronóstico más específico manda y solo cuenta los días que cruza', () => {
    const lista = [
      pron({ productoId: null, categoriaId: 'padre', valor: 10 }),
      pron({ productoId: null, categoriaId: 'hija', valor: 20 }),
      pron({ valor: 80 }),
      pron({ sucursalId: 'a', valor: 50 }),
    ];
    expect(pronosticosDe(lista, 'p', ['hija', 'padre']).map((x) => x.valor)).toEqual([50, 80, 20, 10]);
    expect(demandaDelDia('2026-09-18', uno, pronosticosDe(lista, 'p', ['hija']))).toBe(15);
    expect(demandaDelDia('2026-09-20', uno, lista)).toBe(10);
    // Desde el 15, tres días normales y dos de pronóstico.
    expect(extraPronostico('2026-09-15', 4, 10, uno, [pron({})])).toBe(16);
    expect(extraPronostico('2026-09-19', 1, 10, uno, [pron({})])).toBe(8);
    expect(extraPronostico('2026-09-20', 5, 10, uno, [pron({})])).toBe(0);
    // Cantidad fija: 30 en 3 días; la de todas las sucursales, según su peso.
    expect(demandaDelDia('2026-09-17', uno, [pron({ tipo: 'cantidad', valor: 30 })])).toBe(10);
    expect(demandaDelDia('2026-09-17', [{ sucursalId: 'a', base: 0, peso: 0.5 }], [pron({ tipo: 'cantidad', valor: 30 })])).toBe(5);
  });

  it('dice cuándo se agota y hasta cuándo pedir', () => {
    expect(seAgotaEl('2026-12-30', 20, () => 10)).toBe('2026-12-31');
    expect(seAgotaEl('2026-12-30', 0, () => 1)).toBe('2026-12-30');
    expect(seAgotaEl('2026-12-30', 0, () => 0)).toBeNull();
    expect(cuandoPedir('2026-12-30', '2027-01-09', 7)).toEqual({ pedirAntesDe: '2027-01-02', aviso: null });
    expect(cuandoPedir('2026-12-30', '2027-01-02', 7)).toMatchObject({ pedirAntesDe: '2026-12-30', aviso: expect.stringContaining('antes de que llegue') });
    expect(cuandoPedir('2026-12-30', null, 7)).toEqual({ pedirAntesDe: null, aviso: null });
    expect(unAnioDespues('2028-02-29')).toBe('2029-02-28');
    // La fecha es la de Chile: a las 02:00 UTC todavía es el día anterior.
    expect(hoyEnChile(new Date('2026-09-18T02:00:00Z'))).toBe('2026-09-17');
  });
});

describe('reposición en la API', () => {
  let ctx: Contexto;
  let e: Bodegas;
  let proveedor: string;
  let otro: string;
  let leche: string;
  let limitado: string;

  const sugerida = async (id: string, extra = '') => {
    const r = await e.ok('GET', `/produccion/compras-sugeridas?sucursalId=${e.a}&dias=10&historico=10${extra}`);
    return r.grupos.flatMap((g: any) => g.filas.map((f: any) => ({ ...f, proveedorDelGrupo: g.proveedor?.razonSocial }))).find((f: any) => f.producto.id === id);
  };
  const atrasar = (productoId: string, tipo: string, dias: number) =>
    e.sql(`UPDATE movimientos_stock SET creado_en = now() - make_interval(days => $3) WHERE producto_id = $1 AND tipo = $2`, [productoId, tipo, dias]);

  beforeAll(async () => {
    ctx = await crearContexto();
    e = await empresaConBodegas(ctx);
    proveedor = (await e.ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial: 'Lácteos Uno', plazoDias: 2 })).id;
    otro = (await e.ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial: 'Lácteos Dos' })).id;
    leche = await e.producto('Leche', { controlLotes: false });
    // Entraron 10 hace 9 días y se botaron todos hace 5: desde entonces no hay.
    await e.ingresar(leche, 10);
    await e.ok('POST', '/stock/movimientos', { productoId: leche, sucursalId: e.a, tipo: 'merma', cantidad: 10, motivo: 'Vencida' });
    await atrasar(leche, 'ingreso', 9);
    await atrasar(leche, 'merma', 5);
    const persona = await invitar(ctx, e.t, { rol: 'Encargado' });
    await e.ok('PATCH', `/usuarios/${persona.usuarioId}`, { sucursalIds: [e.a] });
    limitado = persona.tokens.accessToken;
  });
  afterAll(() => ctx.cerrar());

  it('los días sin stock no bajan la venta diaria, y el parámetro lo apaga', async () => {
    // 10 en los 5 días con stock.
    expect(await sugerida(leche)).toMatchObject({ consumoDiario: 2, sugerido: 20, plazoDias: 0, pronostico: 0, preferido: false });
    await e.ok('PUT', '/parametros', { valores: { reposicionIgnorarQuiebres: 0 } });
    expect(await sugerida(leche)).toMatchObject({ consumoDiario: 1, sugerido: 10, aviso: null });
  });

  it('usa el preferido, su plazo, el mínimo, el múltiplo y el costo pactado', async () => {
    const r = await e.ok('PUT', `/productos/${leche}/reposicion`, {
      proveedores: [{ proveedorId: proveedor, preferido: true, compraMinima: 20, multiplo: 12, costoPactado: 450 }, { proveedorId: otro, plazoDias: 9 }],
    });
    expect(r.proveedores[0]).toMatchObject({ proveedor: { id: proveedor, plazoDias: 2 }, preferido: true, multiplo: 12 });
    expect(await sugerida(leche)).toMatchObject({
      plazoDias: 2, minimo: 20, multiplo: 12, preferido: true, sugerido: 24, costoUnitario: 450, proveedorDelGrupo: 'Lácteos Uno', seAgotaEl: hoyEnChile(),
      pedirAntesDe: hoyEnChile(), aviso: expect.stringContaining('antes de que llegue'),
    });
    const dos = { proveedores: [{ proveedorId: proveedor, preferido: true }, { proveedorId: otro, preferido: true }] };
    expect((await e.llamar('PUT', `/productos/${leche}/reposicion`, dos)).estado).toBe(400);
    expect((await e.llamar('PUT', `/productos/${leche}/reposicion`, { proveedores: [{ proveedorId: proveedor, multiplo: 1.5 }] })).estado).toBe(400);
  });

  it('suma el pronóstico, no deja cruzar dos iguales y lo copia al año siguiente', async () => {
    const base = { nombre: 'Fiestas', productoId: leche, desde: dia(0), hasta: dia(1), tipo: 'porcentaje', valor: 100 };
    const p = await e.ok('POST', '/pronosticos', base);
    // Venta 1 al día, dos días al doble: 12 días + 2.
    expect(await sugerida(leche)).toMatchObject({ pronostico: 2 });
    expect((await e.llamar('POST', '/pronosticos', { ...base, desde: dia(1), hasta: dia(3) })).estado).toBe(409);
    const propio = await e.ok('POST', '/pronosticos', { ...base, sucursalId: e.a, tipo: 'cantidad', valor: 20 });
    expect(await sugerida(leche)).toMatchObject({ pronostico: 18 });
    const copia = await e.ok('POST', `/pronosticos/${p.id}/copiar`);
    expect(copia.desde.slice(0, 4)).toBe(String(Number(p.desde.slice(0, 4)) + 1));
    // Quien está limitado no cambia lo de toda la empresa ni ve lo de otra sucursal.
    expect((await e.llamar('PATCH', `/pronosticos/${p.id}`, { valor: 5 }, limitado)).estado).toBe(403);
    expect((await e.llamar('PATCH', `/pronosticos/${propio.id}`, { valor: 30 }, limitado)).estado).toBe(200);
    const norte = await e.ok('POST', '/pronosticos', { ...base, sucursalId: e.b });
    expect((await e.llamar('DELETE', `/pronosticos/${norte.id}`, undefined, limitado)).estado).toBe(404);
    expect((await e.llamar('GET', '/pronosticos', undefined, limitado)).cuerpo.datos.map((x: any) => x.id)).not.toContain(norte.id);
    await e.ok('DELETE', `/pronosticos/${propio.id}`);
  });

  it('ofrece los alternativos con stock disponible y su precio, sin el mismo producto', async () => {
    const soya = await e.producto('Soya', { controlLotes: false, precio: 1500 });
    const avena = await e.producto('Avena', { controlLotes: false });
    const caja = await e.producto('Pack de leche', { controlLotes: false, tipo: 'pack', packDe: leche, packCantidad: 6 });
    await e.ingresar(soya, 5);
    for (const id of [leche, caja]) expect((await e.llamar('PUT', `/productos/${leche}/alternativos`, { alternativos: [{ productoId: id }] })).estado).toBe(400);
    await e.ok('PUT', `/productos/${leche}/alternativos`, { alternativos: [{ productoId: avena }, { productoId: soya, ambosSentidos: true }] });
    const r = await e.ok('GET', `/productos/${leche}/alternativos/disponibles?sucursalId=${e.a}`);
    expect(r.datos).toEqual([expect.objectContaining({ producto: expect.objectContaining({ id: soya }), disponible: 5, precio: 1500 })]);
    expect((await e.ok('GET', `/productos/${soya}/alternativos`)).desdeOtros.map((x: any) => x.producto.id)).toEqual([leche]);
    expect((await e.ok('GET', `/productos/${avena}/alternativos`)).desdeOtros).toEqual([]);
    expect((await e.llamar('GET', `/productos/${leche}/alternativos/disponibles?sucursalId=${e.b}`, undefined, limitado)).estado).toBe(404);
    const ajena = await empresaConBodegas(ctx, 'Otra SpA');
    expect((await ajena.llamar('GET', `/productos/${leche}/alternativos`)).estado).toBe(404);
    expect((await ajena.ok('GET', '/pronosticos')).datos).toEqual([]);
  });
});
