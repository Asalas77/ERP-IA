import { describe, expect, it } from 'vitest';
import {
  alertaCaidaVentas, alertaCajaNegativa, alertaF29, alertaFacturasVencidas, alertaMargenNegativo, alertasGastoInusual, ordenarAlertas,
} from '../src/reportes/alertas';
import { gravedadEmpresa, ordenarEmpresas } from '../src/reportes/bandeja.service';
import { BaseIndicadores, calcularIndicadores, SEMAFOROS } from '../src/reportes/indicadores';
import { totalesPorProducto } from '../src/reportes/margen';
import { mismoPeriodoMesAnterior } from '../src/reportes/panel.service';

const base: BaseIndicadores = {
  dias: 73, activoCorriente: 1_800_000, activoTotal: 3_000_000, pasivoCorriente: 1_000_000, pasivoTotal: 1_200_000, patrimonio: 1_800_000,
  inventarios: 600_000, deudores: 400_000, acreedores: 300_000, ingresos: 2_000_000, costoVentas: 1_200_000, gastosOperacion: 300_000,
  resultadoOperacional: 300_000, resultado: 240_000,
};
const valor = (b: BaseIndicadores, clave: string) => calcularIndicadores(b, null).flatMap((g) => g.indicadores).find((i) => i.clave === clave)!;

describe('indicadores financieros (fórmulas puras)', () => {
  it('calcula los cuatro grupos con sus fórmulas y unidades', () => {
    const grupos = calcularIndicadores(base, { ...base, activoCorriente: 900_000 });
    expect(grupos.map((g) => g.clave)).toEqual(['liquidez', 'endeudamiento', 'rentabilidad', 'actividad']);
    expect(valor(base, 'razon_corriente')).toMatchObject({ valor: 1.8, unidad: 'veces', semaforo: 'bien' });
    expect(grupos[0].indicadores[0].anterior).toBe(0.9);
    expect(valor(base, 'prueba_acida')).toMatchObject({ valor: 1.2, semaforo: 'bien' });
    expect(valor(base, 'capital_trabajo')).toMatchObject({ valor: 800_000, unidad: 'pesos', semaforo: 'bien' });
    expect(valor(base, 'pasivo_patrimonio').valor).toBe(0.67);
    expect(valor(base, 'pasivo_activo')).toMatchObject({ valor: 40, unidad: '%', semaforo: 'bien' });
    expect(valor(base, 'margen_bruto')).toMatchObject({ valor: 40, semaforo: null });
    expect(valor(base, 'margen_operacional').valor).toBe(15);
    expect(valor(base, 'margen_neto').valor).toBe(12);
    // ROE anualizado: 240.000 × 365 / 73 = 1.200.000 sobre 1.800.000.
    expect(valor(base, 'roe').valor).toBe(66.7);
    expect(valor(base, 'roa').valor).toBe(40);
    expect(valor(base, 'dias_inventario')).toMatchObject({ valor: 37, unidad: 'dias', semaforo: null });
    expect(valor(base, 'dias_cobro').valor).toBe(15);
    expect(valor(base, 'dias_pago').valor).toBe(15);
    expect(valor(base, 'dias_pago').formula).toMatch(/Aproximado/);
  });

  it('con denominador 0 el valor es null y la interpretación lo explica', () => {
    const cero = { ...base, pasivoCorriente: 0, ingresos: 0, patrimonio: 0, costoVentas: 0, gastosOperacion: 0, activoTotal: 0 };
    for (const clave of ['razon_corriente', 'prueba_acida', 'margen_bruto', 'margen_neto', 'roe', 'roa', 'dias_inventario', 'dias_cobro', 'dias_pago', 'pasivo_patrimonio', 'pasivo_activo']) {
      const i = valor(cero, clave);
      expect(i.valor, clave).toBeNull();
      expect(i.semaforo, clave).toBeNull();
      expect(i.interpretacion, clave).toMatch(/^No se calcula/);
    }
    expect(calcularIndicadores(base, null)[0].indicadores[0].anterior).toBeNull();
  });

  it('semáforos orientativos', () => {
    expect([SEMAFOROS.razon_corriente(1.5), SEMAFOROS.razon_corriente(1.2), SEMAFOROS.razon_corriente(0.9)]).toEqual(['bien', 'atencion', 'mal']);
    expect([SEMAFOROS.pasivo_activo(50), SEMAFOROS.pasivo_activo(60), SEMAFOROS.pasivo_activo(71)]).toEqual(['bien', 'atencion', 'mal']);
    expect(SEMAFOROS.capital_trabajo(-1)).toBe('mal');
    expect(valor({ ...base, patrimonio: -100_000 }, 'pasivo_patrimonio').semaforo).toBe('mal');
  });
});

describe('margen por producto (agregación pura)', () => {
  it('suma por producto, resta devoluciones y redondea el costo como el asiento', () => {
    const t = totalesPorProducto([
      { fecha: '2026-12-01', productoId: 'a', unidades: 3, venta: 3000, costo: 1000.4, grupoCosto: 't:1:c' },
      { fecha: '2026-12-01', productoId: 'b', unidades: 1, venta: 500, costo: 200.4, grupoCosto: 't:1:c' },
      { fecha: '2026-12-02', productoId: 'a', unidades: -1, venta: -1000, costo: -333.5, grupoCosto: 'd:9:c' },
    ]);
    // Asiento del turno: round(1200,8) = 1201; devolución: -round(333,5) = -334.
    expect(t.reduce((s, p) => s + p.costo, 0)).toBe(867);
    expect(t.find((p) => p.productoId === 'a')).toMatchObject({ unidades: 2, venta: 2000 });
  });

  it('mismo período del mes anterior, recortado al último día', () => {
    expect(mismoPeriodoMesAnterior('2026-03-31')).toEqual({ desde: '2026-02-01', hasta: '2026-02-28' });
    expect(mismoPeriodoMesAnterior('2026-01-15')).toEqual({ desde: '2025-12-01', hasta: '2025-12-15' });
  });
});

describe('reglas de alertas del panel', () => {
  it('F29: sin presentar después del 12, o presentado sin pagar', () => {
    expect(alertaF29({ periodo: '2026-11', diaDelMes: 10, estado: null, totalAPagar: 0, diaAviso: 12 })).toEqual([]);
    expect(alertaF29({ periodo: '2026-11', diaDelMes: 13, estado: 'borrador', totalAPagar: 0, diaAviso: 12 })[0]).toMatchObject({ clave: 'f29_sin_presentar', gravedad: 'alta' });
    expect(alertaF29({ periodo: '2026-11', diaDelMes: 5, estado: 'presentada', totalAPagar: 1000, diaAviso: 12 })[0]).toMatchObject({ clave: 'f29_sin_pagar', gravedad: 'media' });
    expect(alertaF29({ periodo: '2026-11', diaDelMes: 25, estado: 'pagada', totalAPagar: 1000, diaAviso: 12 })).toEqual([]);
  });

  it('facturas vencidas hace más de 30 días, margen negativo, caja proyectada y caída de ventas', () => {
    expect(alertaFacturasVencidas([{ saldo: 100, diasVencida: 30 }], 30)).toEqual([]);
    expect(alertaFacturasVencidas([{ saldo: 100, diasVencida: 31 }, { saldo: 50, diasVencida: 90 }], 30)[0].texto).toMatch(/^2 facturas .* \$150$/);
    expect(alertaMargenNegativo([{ nombre: 'Pala', margen: -10 }, { nombre: 'Clavo', margen: 5 }])[0].texto).toMatch(/1 producto se vendió bajo su costo este mes: Pala/);
    expect(alertaCajaNegativa({ fecha: '2026-12-20', saldo: 0 })).toEqual([]);
    expect(alertaCajaNegativa({ fecha: '2026-12-20', saldo: -1 })[0].gravedad).toBe('alta');
    expect(alertaCaidaVentas(80, 100, 20)).toEqual([]);
    expect(alertaCaidaVentas(79, 100, 20)[0]).toMatchObject({ clave: 'caida_ventas', gravedad: 'media' });
    expect(alertaCaidaVentas(10, 0, 20)).toEqual([]);
  });

  it('gasto de un proveedor sobre 3 veces el promedio de sus 6 meses anteriores: señal para revisar', () => {
    const r = alertasGastoInusual([
      { proveedorId: 'p1', nombre: 'Ferretería Sur', mes: 700, anteriores: [600, 0, 0, 0, 0, 0] },
      { proveedorId: 'p2', nombre: 'Distribuidora', mes: 1800, anteriores: [600, 600, 600, 600, 600, 600] },
      { proveedorId: 'p3', nombre: 'Nuevo', mes: 999_999, anteriores: [0, 0, 0, 0, 0, 0] },
      { proveedorId: 'p4', nombre: 'Chico', mes: 699, anteriores: [6, 0, 0, 0, 0, 0] },
    ], 3, 700);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ gravedad: 'baja', enlace: '/compras?proveedorId=p1' });
    expect(r[0].texto).toMatch(/^Señal para revisar/);
  });

  it('ordena por gravedad y las empresas de la bandeja por sus pendientes', () => {
    const xs = ordenarAlertas([
      { clave: 'a', gravedad: 'baja' as const, texto: '', enlace: null },
      { clave: 'b', gravedad: 'alta' as const, texto: '', enlace: null },
      { clave: 'c', gravedad: 'media' as const, texto: '', enlace: null },
    ]);
    expect(xs.map((x) => x.clave)).toEqual(['b', 'c', 'a']);
    const p = (gravedad: 'alta' | 'media' | 'baja') => ({ clave: 'f29' as const, texto: '', gravedad, enlace: '' });
    const empresas = ordenarEmpresas([
      { nombre: 'B', pendientes: [p('baja')] },
      { nombre: 'A', pendientes: [p('media'), p('baja')] },
      { nombre: 'C', pendientes: [p('alta')] },
      { nombre: 'D', pendientes: [] },
    ]);
    expect(empresas.map((e) => e.nombre)).toEqual(['C', 'A', 'B', 'D']);
    expect(gravedadEmpresa({ pendientes: [p('baja'), p('media')] })).toBe('media');
    expect(gravedadEmpresa({ pendientes: [], error: 'x' })).toBe('alta');
    expect(gravedadEmpresa({ pendientes: [] })).toBeNull();
  });
});
