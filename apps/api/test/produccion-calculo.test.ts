import { describe, expect, it } from 'vitest';
import {
  agruparPorProveedor, buscarCiclo, consumoPorUnidad, costoInsumo, costoReceta, FuentesCosto, Grafo, margen, niveles, precioNeto, RecetaGrafo, redondearCompra,
  separarVariacion, sugerirCompra,
} from '../src/produccion/calculo';

describe('producción: cálculo (hito C8.2)', () => {
  it('consumo por unidad = cantidad ÷ (1 − merma) ÷ rendimiento', () => {
    expect(consumoPorUnidad(0.2, 0, 1)).toBeCloseTo(0.2, 10);
    // 1 kg de papas con 20 % de cáscara rinde 0,8 kg útiles: para 0,8 kg hay que comprar 1 kg.
    expect(consumoPorUnidad(0.8, 20, 1)).toBeCloseTo(1, 10);
    // 5 kg de pebre con 2 kg de tomate al 10 % de merma: 2 / 0,9 / 5 = 0,4444 kg por kilo de pebre.
    expect(consumoPorUnidad(2, 10, 5)).toBeCloseTo(0.444444, 6);
    expect(() => consumoPorUnidad(1, 0, 0)).toThrow();
    expect(() => consumoPorUnidad(1, 100, 1)).toThrow();
  });

  it('costo recursivo: el elaborado sin costo promedio vale el costo de su receta; con costo promedio, ese', () => {
    const pebre: RecetaGrafo = { productoId: 'pebre', rendimiento: 5, insumos: [{ productoId: 'tomate', cantidad: 2, mermaPct: 10 }, { productoId: 'cebolla', cantidad: 1, mermaPct: 0 }] };
    const completo: RecetaGrafo = { productoId: 'completo', rendimiento: 1, insumos: [{ productoId: 'pan', cantidad: 1, mermaPct: 0 }, { productoId: 'pebre', cantidad: 0.05, mermaPct: 0 }] };
    const f: FuentesCosto = { produccion: new Map([['pebre', pebre]]), costos: new Map([['tomate', 1800], ['cebolla', 1000], ['pan', 150], ['pebre', 0]]) };
    // Pebre: (2 / 0,9 × 1.800 + 1 × 1.000) / 5 = (4.000 + 1.000) / 5 = 1.000 por kilo.
    expect(costoInsumo('pebre', f)).toEqual({ costo: 1000, origen: 'receta' });
    const c = costoReceta(completo, f);
    expect(c.costo).toBeCloseTo(150 + 0.05 * 1000, 6);
    expect(c.lineas.map((l) => l.origen)).toEqual(['promedio', 'receta']);
    // Ya producido, el pebre tiene costo promedio y se usa ese.
    f.costos.set('pebre', 1200);
    expect(costoReceta(completo, f).costo).toBeCloseTo(150 + 60, 6);
    // Sin costo ni receta: 0.
    expect(costoInsumo('sal', f)).toEqual({ costo: 0, origen: 'sin_costo' });
  });

  it('ciclos, aunque sean indirectos, y niveles de subrecetas', () => {
    const grafo: Grafo = new Map([
      ['salsa', ['pebre', 'aceite']],
      ['pebre', ['tomate']],
    ]);
    expect(buscarCiclo('pebre', ['tomate', 'salsa'], grafo)).toEqual(['pebre', 'salsa', 'pebre']);
    expect(buscarCiclo('pebre', ['pebre'], grafo)).toEqual(['pebre', 'pebre']);
    expect(buscarCiclo('pebre', ['tomate', 'cebolla'], grafo)).toBeNull();
    expect(buscarCiclo('plato', ['salsa'], grafo)).toBeNull();
    const n = niveles(new Map([...grafo, ['plato', ['salsa', 'pan']]]));
    expect(n.get('pebre')).toBe(1);
    expect(n.get('salsa')).toBe(2);
    expect(n.get('plato')).toBe(3);
  });

  it('separa la variación en consumo, precio y rendimiento, que suman la variación total', () => {
    // Planificado 5 kg a $1.000 estándar ($5.000). Se usó más tomate (2,5 en vez de 2,222) y salieron 4,5 kg.
    const v = separarVariacion({
      costoEstandarUnitario: 1000, cantidadPlanificada: 5, cantidadProducida: 4.5,
      consumos: [
        { cantidadTeorica: 2.222, cantidadReal: 2.5, costoUnitario: 1800 },
        { cantidadTeorica: 1, cantidadReal: 1, costoUnitario: 1100 },
      ],
    });
    expect(v.costoReal).toBe(5600);
    expect(v.costoEstandarProducido).toBe(4500);
    expect(v.variacion).toBe(1100);
    expect(v.consumo).toBe(Math.round(0.278 * 1800));
    expect(v.rendimiento).toBe(500);
    expect(v.consumo + v.precio + v.rendimiento).toBe(v.variacion);
    // Precio: 2,222 × 1.800 + 1 × 1.100 − 5.000 = 99,6: la cebolla subió y el redondeo del tomate.
    expect(v.precio).toBe(100);
    // Sin desvíos, la variación es cero.
    expect(separarVariacion({ costoEstandarUnitario: 1000, cantidadPlanificada: 2, cantidadProducida: 2, consumos: [{ cantidadTeorica: 2, cantidadReal: 2, costoUnitario: 1000 }] })).toMatchObject({
      variacion: 0, consumo: 0, precio: 0, rendimiento: 0,
    });
  });

  it('precio neto y margen', () => {
    expect(precioNeto(11_900, false, 19)).toBe(10_000);
    expect(precioNeto(5_000, true, 19)).toBe(5_000);
    expect(margen(10_000, 3_500)).toEqual({ margen: 6_500, margenPct: 65 });
    expect(margen(0, 100)).toEqual({ margen: -100, margenPct: null });
  });

  it('compras sugeridas: consumo diario, comprometido, en camino, stock mínimo y redondeo por unidad', () => {
    // 56 kg de salidas en 28 días = 2 kg/día; 14 días = 28 kg + 3 comprometidos + 5 de mínimo − 10 en stock − 6 en camino = 20.
    const kg = sugerirCompra({ unidad: 'KG', stock: 10, stockMinimo: 5, salidas: 56, comprometido: 3, enCamino: 6, costoUnitario: 1000 }, 14, 28);
    expect(kg).toEqual({ consumoDiario: 2, diasCobertura: 5, necesidad: 20, sugerido: 20, costoEstimado: 20_000 });
    // En unidades se redondea hacia arriba al entero; con decimales, al gramo.
    expect(sugerirCompra({ unidad: 'UN', stock: 0, stockMinimo: 0, salidas: 10, comprometido: 0, enCamino: 0, costoUnitario: 150 }, 7, 28).sugerido).toBe(3);
    expect(redondearCompra(2.0001, 'KG')).toBe(2.001);
    expect(redondearCompra(2.0000000001, 'UN')).toBe(2);
    expect(redondearCompra(-3, 'UN')).toBe(0);
    // Con stock de sobra, nada; sin consumo, la cobertura no se calcula.
    const sobra = sugerirCompra({ unidad: 'UN', stock: 100, stockMinimo: 0, salidas: 0, comprometido: 0, enCamino: 0, costoUnitario: 10 }, 14, 28);
    expect(sobra).toMatchObject({ sugerido: 0, diasCobertura: null, costoEstimado: 0 });
    // Stock negativo: cobertura 0 y se repone lo que falta.
    expect(sugerirCompra({ unidad: 'UN', stock: -4, stockMinimo: 0, salidas: 28, comprometido: 0, enCamino: 0, costoUnitario: 10 }, 1, 28)).toMatchObject({ diasCobertura: 0, sugerido: 5 });
  });

  it('agrupa por proveedor, con «sin proveedor» al final', () => {
    const fila = (nombre: string, proveedor: { id: string; razonSocial: string } | null, costoEstimado: number) => ({ nombre, proveedor, costoEstimado });
    const verduleria = { id: 'v', razonSocial: 'Verdulería Sur' };
    const carnes = { id: 'c', razonSocial: 'Carnes Andes' };
    const g = agruparPorProveedor([fila('Tomate', verduleria, 100), fila('Sal', null, 5), fila('Lomo', carnes, 900), fila('Cebolla', verduleria, 50)]);
    expect(g.map((x) => x.proveedor?.razonSocial ?? null)).toEqual(['Carnes Andes', 'Verdulería Sur', null]);
    expect(g[1].filas.map((f) => f.nombre)).toEqual(['Cebolla', 'Tomate']);
    expect(g[1].total).toBe(150);
  });
});
