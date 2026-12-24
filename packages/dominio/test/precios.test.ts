import { describe, expect, it } from 'vitest';
import {
  calcularTotales, ContextoPrecios, descuentoDevuelto, LineaPorPreciar, ListaPrecios, momentoEnChile, precioDeLista, preciar, Promocion, promocionVigente, resumenPromocion,
} from '../src';

const promo = (p: Partial<Promocion> & Pick<Promocion, 'id' | 'tipo'>): Promocion => ({
  nombre: `Promo ${p.id}`, porcentaje: null, precio: null, lleva: null, paga: null, combinable: false, alcance: 'todo', productoIds: [], categoriaIds: [],
  sucursalIds: [], listaId: null, desde: '2026-01-01', hasta: null, dias: [], horaDesde: null, horaHasta: null, ...p,
});
const lista = (l: Partial<ListaPrecios> = {}): ListaPrecios => ({ id: 'mayorista', nombre: 'Mayorista', ajustePorcentaje: 0, redondeo: 1, categorias: {}, productos: {}, ...l });
const contexto = (c: Partial<ContextoPrecios> = {}): ContextoPrecios => ({
  lista: null, tramos: [], promociones: [], sucursalId: 's1', momento: { fecha: '2026-12-22', hora: '12:00' }, ...c,
});
const linea = (l: Partial<LineaPorPreciar> & Pick<LineaPorPreciar, 'productoId' | 'precio'>): LineaPorPreciar => ({ categoriaId: null, cantidad: 1, porUnidad: true, ...l });

describe('listas de precios', () => {
  it('sin lista, el precio de góndola', () => {
    expect(preciar([linea({ productoId: 'a', precio: 1000 })], contexto())).toEqual([
      { precioBase: 1000, precioUnitario: 1000, listaId: null, promocion: null, descuentoPromocion: 0, descuentoPorcentaje: 0 },
    ]);
  });

  it('el precio propio gana al ajuste de la categoría, y este al general; redondea a lo pedido', () => {
    const l = lista({ ajustePorcentaje: -10, redondeo: 10, categorias: { bebidas: -20 }, productos: { b: 777 } });
    expect(precioDeLista({ id: 'a', categoriaId: null, precio: 1005 }, l)).toBe(900);
    expect(precioDeLista({ id: 'a', categoriaId: 'bebidas', precio: 1990 }, l)).toBe(1590);
    expect(precioDeLista({ id: 'b', categoriaId: 'bebidas', precio: 1990 }, l)).toBe(777);
  });

  it('el redondeo nunca deja gratis un producto barato', () => {
    expect(precioDeLista({ id: 'a', categoriaId: null, precio: 40 }, lista({ ajustePorcentaje: -10, redondeo: 100 }))).toBe(36);
    expect(precioDeLista({ id: 'a', categoriaId: null, precio: 0 }, lista({ ajustePorcentaje: -10, redondeo: 100 }))).toBe(0);
  });
});

describe('precio por cantidad', () => {
  const tramos = [
    { productoId: 'a', listaId: null, desde: 6, precio: 900 },
    { productoId: 'a', listaId: null, desde: 12, precio: 800 },
    { productoId: 'a', listaId: 'mayorista', desde: 6, precio: 700 },
  ];

  it('cuenta todas las unidades del producto aunque estén en dos líneas', () => {
    const r = preciar([linea({ productoId: 'a', precio: 1000, cantidad: 4 }), linea({ productoId: 'a', precio: 1000, cantidad: 2 })], contexto({ tramos }));
    expect(r.map((x) => x.precioUnitario)).toEqual([900, 900]);
    expect(preciar([linea({ productoId: 'a', precio: 1000, cantidad: 5 })], contexto({ tramos }))[0].precioUnitario).toBe(1000);
    expect(preciar([linea({ productoId: 'a', precio: 1000, cantidad: 12 })], contexto({ tramos }))[0].precioUnitario).toBe(800);
  });

  it('el tramo de una lista solo vale con esa lista, y se cobra el menor precio', () => {
    expect(preciar([linea({ productoId: 'a', precio: 1000, cantidad: 6 })], contexto({ tramos, lista: lista() }))[0].precioUnitario).toBe(700);
    // La lista ya vende más barato que el tramo.
    expect(preciar([linea({ productoId: 'a', precio: 1000, cantidad: 6 })], contexto({ tramos, lista: lista({ productos: { a: 650 } }) }))[0].precioUnitario).toBe(650);
  });
});

describe('vigencia de una promoción', () => {
  const donde = { sucursalId: 's1', listaId: null };

  it('por fecha, día de la semana, sucursal y lista', () => {
    const p = promo({ id: 'p', tipo: 'porcentaje', porcentaje: 10, desde: '2026-12-01', hasta: '2026-12-31', dias: [2], sucursalIds: ['s1'] });
    // 22-12-2026 es martes.
    expect(promocionVigente(p, { fecha: '2026-12-22', hora: '12:00' }, donde)).toBe(true);
    expect(promocionVigente(p, { fecha: '2026-12-23', hora: '12:00' }, donde)).toBe(false);
    expect(promocionVigente(p, { fecha: '2027-01-05', hora: '12:00' }, donde)).toBe(false);
    expect(promocionVigente(p, { fecha: '2026-12-22', hora: '12:00' }, { sucursalId: 's2', listaId: null })).toBe(false);
    const conLista = promo({ id: 'q', tipo: 'porcentaje', porcentaje: 10, listaId: 'mayorista' });
    expect(promocionVigente(conLista, { fecha: '2026-12-22', hora: '12:00' }, donde)).toBe(false);
    expect(promocionVigente(conLista, { fecha: '2026-12-22', hora: '12:00' }, { sucursalId: 's1', listaId: 'mayorista' })).toBe(true);
  });

  it('una franja que cruza la medianoche pertenece al día en que empezó', () => {
    // Viernes 25-12-2026 de 22:00 a 02:00, último día de la promoción.
    const p = promo({ id: 'p', tipo: 'porcentaje', porcentaje: 10, desde: '2026-12-25', hasta: '2026-12-25', dias: [5], horaDesde: '22:00', horaHasta: '02:00' });
    expect(promocionVigente(p, { fecha: '2026-12-25', hora: '21:59' }, donde)).toBe(false);
    expect(promocionVigente(p, { fecha: '2026-12-25', hora: '23:30' }, donde)).toBe(true);
    expect(promocionVigente(p, { fecha: '2026-12-26', hora: '01:59' }, donde)).toBe(true);
    expect(promocionVigente(p, { fecha: '2026-12-26', hora: '02:00' }, donde)).toBe(false);
    expect(promocionVigente(p, { fecha: '2026-12-25', hora: '01:00' }, donde)).toBe(false);
  });

  it('usa la hora de Chile', () => {
    expect(momentoEnChile(new Date('2026-12-22T02:30:00Z'))).toEqual({ fecha: '2026-12-21', hora: '23:30' });
    expect(momentoEnChile(new Date('2026-07-01T04:05:00Z'))).toEqual({ fecha: '2026-07-01', hora: '00:05' });
  });

  it('se resume como se anuncia', () => {
    expect(resumenPromocion(promo({ id: 'p', tipo: 'porcentaje', porcentaje: 12.5 }))).toBe('12,5 % menos');
    expect(resumenPromocion(promo({ id: 'p', tipo: 'precio_fijo', precio: 12990 }))).toBe('a $12.990');
    expect(resumenPromocion(promo({ id: 'p', tipo: 'lleva_paga', lleva: 3, paga: 2 }))).toBe('3x2');
  });
});

describe('promociones', () => {
  const pct = promo({ id: 'pct', tipo: 'porcentaje', porcentaje: 10 });
  const fijo = promo({ id: 'fijo', tipo: 'precio_fijo', precio: 700, alcance: 'productos', productoIds: ['a'] });
  const x32 = promo({ id: 'x32', tipo: 'lleva_paga', lleva: 3, paga: 2 });

  it('no se suman: queda la que más conviene al cliente', () => {
    const [r] = preciar([linea({ productoId: 'a', precio: 1000, cantidad: 2 })], contexto({ promociones: [pct, fijo] }));
    expect(r).toMatchObject({ precioUnitario: 1000, promocion: { id: 'fijo' }, descuentoPromocion: 600, descuentoPorcentaje: 0 });
  });

  it('un precio fijo más caro que el normal no se aplica', () => {
    const [r] = preciar([linea({ productoId: 'a', precio: 600 })], contexto({ promociones: [fijo] }));
    expect(r).toMatchObject({ promocion: null, descuentoPromocion: 0 });
  });

  it('el descuento manual la reemplaza solo si rebaja más', () => {
    const con = (descuentoPorcentaje: number) => preciar([linea({ productoId: 'b', precio: 1000, descuentoPorcentaje })], contexto({ promociones: [pct] }))[0];
    expect(con(5)).toMatchObject({ promocion: { id: 'pct' }, descuentoPromocion: 100, descuentoPorcentaje: 0 });
    expect(con(10)).toMatchObject({ promocion: { id: 'pct' }, descuentoPorcentaje: 0 });
    expect(con(15)).toMatchObject({ promocion: null, descuentoPromocion: 0, descuentoPorcentaje: 15 });
  });

  it('los extras se cobran siempre', () => {
    const [r] = preciar([linea({ productoId: 'b', precio: 1000, extras: 500, cantidad: 2 })], contexto({ promociones: [pct], lista: lista({ ajustePorcentaje: -50 }) }));
    expect(r).toMatchObject({ precioBase: 1500, precioUnitario: 1000, descuentoPromocion: 100 });
  });

  it('3x2 en el mismo producto, también repartido en dos líneas', () => {
    expect(preciar([linea({ productoId: 'a', precio: 1000, cantidad: 7 })], contexto({ promociones: [x32] }))[0].descuentoPromocion).toBe(2000);
    expect(preciar([linea({ productoId: 'a', precio: 1000, cantidad: 2 })], contexto({ promociones: [x32] }))[0]).toMatchObject({ promocion: null, descuentoPromocion: 0 });
    const dos = preciar([linea({ productoId: 'a', precio: 1000, cantidad: 2 }), linea({ productoId: 'a', precio: 1000, cantidad: 1 })], contexto({ promociones: [x32] }));
    expect(dos.map((x) => x.descuentoPromocion)).toEqual([667, 333]);
  });

  it('sin combinar, no junta productos distintos; combinable, gratis la más barata de cada grupo', () => {
    const lineas = [10, 9, 8, 3, 2, 1].map((p, i) => linea({ productoId: `p${i}`, precio: p * 100 }));
    expect(preciar(lineas, contexto({ promociones: [x32] })).every((x) => x.promocion === null)).toBe(true);
    const r = preciar(lineas, contexto({ promociones: [{ ...x32, combinable: true }] }));
    // Grupos [1000, 900, 800] y [300, 200, 100]: gratis 800 + 100.
    expect(r.reduce((t, x) => t + x.descuentoPromocion, 0)).toBe(900);
    expect(r.every((x, i) => x.promocion?.id === 'x32' && x.descuentoPromocion < lineas[i].precio)).toBe(true);
  });

  it('una unidad que no alcanza a completar el grupo conserva su propia promoción', () => {
    const r = preciar([1000, 900, 800, 100].map((p, i) => linea({ productoId: `p${i}`, precio: p })), contexto({ promociones: [{ ...x32, combinable: true }, pct] }));
    expect(r.map((x) => x.promocion?.id)).toEqual(['x32', 'x32', 'x32', 'pct']);
    expect(r[3].descuentoPromocion).toBe(10);
  });

  it('elige entre "lleva y paga" y un porcentaje mayor según lo que más rebaja', () => {
    const mitad = promo({ id: 'mitad', tipo: 'porcentaje', porcentaje: 50 });
    expect(preciar([linea({ productoId: 'a', precio: 1000, cantidad: 3 })], contexto({ promociones: [x32, mitad] }))[0]).toMatchObject({ promocion: { id: 'mitad' }, descuentoPromocion: 1500 });
    expect(preciar([linea({ productoId: 'a', precio: 1000, cantidad: 3 })], contexto({ promociones: [x32, pct] }))[0]).toMatchObject({ promocion: { id: 'x32' }, descuentoPromocion: 1000 });
  });

  it('lo que se vende por peso no entra en un "lleva y paga"', () => {
    expect(preciar([linea({ productoId: 'a', precio: 1000, cantidad: 3, porUnidad: false })], contexto({ promociones: [x32] }))[0].promocion).toBeNull();
  });

  it('con cantidades grandes no arma la lista unidad por unidad', () => {
    const inicio = Date.now();
    const r = preciar([linea({ productoId: 'a', precio: 3, cantidad: 999_999 }), linea({ productoId: 'b', precio: 2, cantidad: 1_000_000 })], contexto({ promociones: [{ ...x32, combinable: true }] }));
    // 333.333 grupos completos de 'a' (3 c/u) y 333.333 de 'b' (2 c/u), y sobra una unidad de 'b'.
    expect(r.reduce((t, x) => t + x.descuentoPromocion, 0)).toBe(333_333 * 3 + 333_333 * 2);
    expect(Date.now() - inicio).toBeLessThan(500);
  });
});

describe('modo unitario (cotizaciones y pedidos)', () => {
  it('deja la promoción dentro del precio o del porcentaje, y no aplica "lleva y paga"', () => {
    const promociones = [
      promo({ id: 'pct', tipo: 'porcentaje', porcentaje: 10, alcance: 'productos', productoIds: ['a'] }),
      promo({ id: 'fijo', tipo: 'precio_fijo', precio: 700, alcance: 'productos', productoIds: ['b'] }),
      promo({ id: 'x32', tipo: 'lleva_paga', lleva: 3, paga: 2, alcance: 'productos', productoIds: ['c'] }),
    ];
    const r = preciar(['a', 'b', 'c'].map((productoId) => linea({ productoId, precio: 1000, cantidad: 3 })), contexto({ promociones }), 'unitario');
    expect(r).toMatchObject([
      { precioUnitario: 1000, descuentoPorcentaje: 10, descuentoPromocion: 0, promocion: { id: 'pct' } },
      { precioBase: 1000, precioUnitario: 700, descuentoPorcentaje: 0, promocion: { id: 'fijo' } },
      { precioUnitario: 1000, descuentoPorcentaje: 0, promocion: null },
    ]);
  });

  it('un precio ya ofrecido se respeta tal cual', () => {
    const [r] = preciar([linea({ productoId: 'a', precio: 1000, precioOfrecido: 850, descuentoPorcentaje: 3 })], contexto({ promociones: [promo({ id: 'p', tipo: 'porcentaje', porcentaje: 50 })], lista: lista({ ajustePorcentaje: -30 }) }));
    expect(r).toEqual({ precioBase: 1000, precioUnitario: 850, listaId: null, promocion: null, descuentoPromocion: 0, descuentoPorcentaje: 3 });
  });
});

describe('totales con el descuento de una promoción', () => {
  it('resta el monto de la línea, en boleta y en factura', () => {
    const lineas = [{ cantidad: 3, precioUnitario: 1190, descuentoMonto: 1190 }];
    expect(calcularTotales(lineas, 'boleta', 19)).toMatchObject({ total: 2380, neto: 2000, iva: 380, descuento: 1190 });
    expect(calcularTotales(lineas, 'factura', 19)).toMatchObject({ neto: 2000, iva: 380, total: 2380 });
  });

  it('rechaza los dos descuentos a la vez, montos con decimales o mayores que la línea', () => {
    expect(() => calcularTotales([{ cantidad: 1, precioUnitario: 100, descuentoMonto: 10, descuentoPorcentaje: 5 }], 'boleta', 19)).toThrow(RangeError);
    expect(() => calcularTotales([{ cantidad: 1, precioUnitario: 100, descuentoMonto: 10.5 }], 'boleta', 19)).toThrow(RangeError);
    expect(() => calcularTotales([{ cantidad: 1, precioUnitario: 100, descuentoMonto: 101 }], 'boleta', 19)).toThrow(RangeError);
  });

  it('las devoluciones parciales suman el descuento completo', () => {
    const partes = [0, 1, 2].map((previa) => descuentoDevuelto(1000, 3, previa, 1));
    expect(partes).toEqual([333, 334, 333]);
    expect(partes.reduce((a, b) => a + b)).toBe(1000);
    expect(descuentoDevuelto(1000, 3, 0, 3)).toBe(1000);
  });
});
