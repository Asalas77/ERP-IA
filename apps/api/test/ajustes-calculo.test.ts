import { describe, expect, it } from 'vitest';
import { calcularDeterioro, saldosPorTramo, tasasAUsar, tasasHistoricas, tramoDeterioro, tramosEnCero } from '../src/ajustes/deterioro-deudores';
import { calcularImpuestosDiferidos } from '../src/ajustes/impuestos-diferidos';
import { calcularIngresosDiferidos, reconocidoAl } from '../src/ajustes/ingresos-diferidos';
import { calcularVacaciones, elegirBase } from '../src/ajustes/vacaciones';
import { calcularVnr, vnrUnitario } from '../src/ajustes/vnr';
import { ActivoNota, cuadroPpe, DatosNotas, generarNota } from '../src/contabilidad/notas';

const sinHistoricas = { al_dia: null, '1_30': null, '31_60': null, '61_90': null, mas_90: null, mas_180: null };

describe('ajustes IFRS (funciones puras, hito C5.2)', () => {
  describe('deterioro de deudores', () => {
    it('clasifica por días de atraso y suma por tramo', () => {
      expect([0, 1, 30, 31, 60, 61, 90, 91, 180, 181].map(tramoDeterioro)).toEqual(['al_dia', '1_30', '1_30', '31_60', '31_60', '61_90', '61_90', 'mas_90', 'mas_90', 'mas_180']);
      expect(saldosPorTramo([{ saldo: 1000, diasAtraso: -5 }, { saldo: 500, diasAtraso: 100 }, { saldo: 300, diasAtraso: 120 }, { saldo: 0, diasAtraso: 400 }])).toEqual({
        ...tramosEnCero(), al_dia: 1000, mas_90: 800,
      });
    });

    it('sin 6 meses de historia usa las tasas por defecto, con advertencia', () => {
      const { tasas, advertencias } = tasasAUsar({ historiaMeses: 3, mesesMinimos: 6, historicas: { ...sinHistoricas, al_dia: 1 }, manuales: {} });
      expect(tasas.map((t) => t.tasaPct)).toEqual([0.5, 2, 5, 15, 40, 100]);
      expect(tasas.every((t) => t.origen === 'defecto' && t.tasaHistoricaPct === null)).toBe(true);
      expect(advertencias).toEqual(['Tasas por defecto: valídalas con tu contador']);
      const r = calcularDeterioro({ ...tramosEnCero(), al_dia: 1_000_000, mas_90: 119_000, mas_180: 50_000 }, tasas);
      expect(r.objetivo).toBe(5000 + 47_600 + 50_000);
      expect(r.totalSaldo).toBe(1_169_000);
      expect(r.tramos.find((t) => t.tramo === 'mas_90')).toMatchObject({ nombre: '91 a 180 días', estimacion: 47_600 });
    });

    it('con historia, la tasa histórica es lo castigado desde el tramo o uno posterior sobre el saldo promedio; la manual manda', () => {
      const mes = { ...tramosEnCero(), al_dia: 1_000_000, '61_90': 200_000, mas_90: 100_000 };
      const historicas = tasasHistoricas({
        saldosMensuales: Array.from({ length: 12 }, () => mes),
        // 20.000 castigados con 100 días de atraso: pasaron por todos los tramos hasta 91-180.
        castigos: [{ monto: 20_000, diasAtraso: 100 }, { monto: 10_000, diasAtraso: 75 }],
      });
      expect(historicas).toEqual({ al_dia: 3, '1_30': null, '31_60': null, '61_90': 15, mas_90: 20, mas_180: null });
      const { tasas, advertencias } = tasasAUsar({ historiaMeses: 12, mesesMinimos: 6, historicas, manuales: { al_dia: 1.5 } });
      expect(tasas.map((t) => [t.tramo, t.tasaPct, t.origen])).toEqual([
        ['al_dia', 1.5, 'manual'], ['1_30', 2, 'defecto'], ['31_60', 5, 'defecto'], ['61_90', 15, 'historica'], ['mas_90', 20, 'historica'], ['mas_180', 100, 'defecto'],
      ]);
      expect(advertencias).toHaveLength(1);
      // Tope de 100 %.
      expect(tasasHistoricas({ saldosMensuales: [{ ...tramosEnCero(), mas_180: 10 }], castigos: [{ monto: 50, diasAtraso: 400 }] }).mas_180).toBe(100);
    });
  });

  describe('valor neto realizable', () => {
    it('VNR = precio neto de IVA menos el gasto de venta; ajusta solo cuando el costo es mayor', () => {
      expect(vnrUnitario(11900, false, 0, 19)).toEqual({ precioNeto: 10000, vnr: 10000 });
      expect(vnrUnitario(11900, false, 10, 19)).toEqual({ precioNeto: 10000, vnr: 9000 });
      expect(vnrUnitario(5000, true, 0, 19)).toEqual({ precioNeto: 5000, vnr: 5000 });
      const base = { sku: 'X', nombre: 'X', exento: false, sinRotacion: false, manual: null };
      const r = calcularVnr(
        [
          { ...base, productoId: 'caro', stock: 5, costo: 12000, precio: 11900 },
          { ...base, productoId: 'barato', stock: 10, costo: 5000, precio: 11900 },
          { ...base, productoId: 'quieto', stock: 2, costo: 20000, precio: 11900, sinRotacion: true, manual: { monto: 7000, motivo: 'Obsoleto' } },
          { ...base, productoId: 'agotado', stock: 0, costo: 20000, precio: 11900 },
        ],
        0,
        19,
      );
      expect(r).toMatchObject({ totalAutomatico: 10_000, totalManual: 7000, objetivo: 17_000, revisados: 3 });
      expect(r.productos.map((p) => [p.productoId, p.ajuste])).toEqual([['caro', 10_000], ['quieto', 0]]);
    });
  });

  describe('vacaciones', () => {
    it('por trabajador o monto total; sin base del mes usa la anterior con advertencia', () => {
      expect(calcularVacaciones(null)).toEqual({ objetivo: 0, trabajadores: null });
      const conTrabajadores = { periodo: '2026-10', trabajadores: [{ nombre: 'Ana', diasPendientes: 12.5, remuneracionDiaria: 30_000 }, { nombre: 'Luis', diasPendientes: 3, remuneracionDiaria: 25_000 }], montoTotal: null, nota: null };
      expect(calcularVacaciones(conTrabajadores).objetivo).toBe(375_000 + 75_000);
      const total = { periodo: '2026-12', trabajadores: null, montoTotal: 500_000, nota: null };
      expect(calcularVacaciones(total).objetivo).toBe(500_000);

      expect(elegirBase([conTrabajadores, total], '2026-12')).toEqual({ base: total, advertencias: [] });
      const anterior = elegirBase([conTrabajadores, total], '2026-11');
      expect(anterior.base).toBe(conTrabajadores);
      expect(anterior.advertencias[0]).toMatch(/2026-10/);
      expect(elegirBase([total], '2026-11').base).toBeNull();
      // En la transición, a falta de una anterior, una posterior de hasta 12 meses (con advertencia).
      const posterior = elegirBase([total], '2026-11', true);
      expect(posterior.base).toBe(total);
      expect(posterior.advertencias[0]).toMatch(/posterior a la transición/);
      expect(elegirBase([total], '2025-01', true).base).toBeNull();
    });
  });

  describe('ingresos diferidos', () => {
    it('lineal reconoce en partes iguales y el último mes completa el monto; por fecha, todo en su mes', () => {
      const lineal = { monto: 100_000, reconocimiento: { tipo: 'lineal' as const, desde: '2026-11', meses: 3 } };
      expect(['2026-10', '2026-11', '2026-12', '2027-01', '2027-02'].map((p) => reconocidoAl(lineal, p))).toEqual([0, 33_333, 66_667, 100_000, 100_000]);
      const fecha = { monto: 20_000, reconocimiento: { tipo: 'fecha' as const, fecha: '2027-01-15' } };
      expect([reconocidoAl(fecha, '2026-12'), reconocidoAl(fecha, '2027-01')]).toEqual([0, 20_000]);

      const r = calcularIngresosDiferidos([{ id: 'a', ...lineal, reconocido: 33_333 }, { id: 'b', ...fecha, reconocido: 0 }], '2026-12');
      expect(r.porIngreso).toEqual([{ id: 'a', reconocerHasta: 66_667, reconocerEnPeriodo: 33_334 }, { id: 'b', reconocerHasta: 0, reconocerEnPeriodo: 0 }]);
      expect(r).toMatchObject({ totalReconocer: 33_334, objetivo: 33_333 + 20_000 });
    });
  });

  describe('impuestos diferidos', () => {
    it('una estimación o provisión da activo; la depreciación instantánea da pasivo; sin diferencia no hay fila', () => {
      const r = calcularImpuestosDiferidos(
        [
          { cuentaId: 'est', codigo: '1.1.02.006', nombre: 'Estimación', tipo: 'activo', ifrs: -47_600, tributario: 0 },
          { cuentaId: 'dep', codigo: '1.2.01.002', nombre: 'Depreciación acumulada', tipo: 'activo', ifrs: 0, tributario: -840_000 },
          { cuentaId: 'vac', codigo: '2.1.03.004', nombre: 'Vacaciones', tipo: 'pasivo', ifrs: -300_000, tributario: 0 },
          { cuentaId: 'caja', codigo: '1.1.01.001', nombre: 'Caja', tipo: 'activo', ifrs: 50_000, tributario: 50_000 },
        ],
        25,
      );
      expect(r.diferencias.map((d) => [d.cuentaId, d.baseIfrs, d.baseTributaria, d.diferencia, d.activoPasivo, d.monto])).toEqual([
        ['est', -47_600, 0, -47_600, 'activo', 11_900],
        ['dep', 0, -840_000, 840_000, 'pasivo', 210_000],
        ['vac', 300_000, 0, 300_000, 'activo', 75_000],
      ]);
      expect(r).toMatchObject({ objetivoActivo: 86_900, objetivoPasivo: 210_000 });
      expect(calcularImpuestosDiferidos([{ cuentaId: 'x', codigo: 'x', nombre: 'x', tipo: 'activo', ifrs: 1, tributario: 0 }], 0).objetivoPasivo).toBe(0);
    });
  });
});

describe('notas a los estados (generadores puros, hito C5.2)', () => {
  const activo = (a: Partial<ActivoNota>): ActivoNota => ({ clase: 'Equipos', valor: 0, fechaAlta: '2025-03-01', fechaBaja: null, depAntes: 0, depEjercicio: 0, ...a });

  it('cuadro de PPE: saldo inicial, adiciones, bajas y depreciación por clase', () => {
    const { filas, total } = cuadroPpe(
      [
        activo({ valor: 1_200_000, depAntes: 150_000, depEjercicio: 200_000 }),
        activo({ valor: 600_000, fechaAlta: '2026-04-10', depEjercicio: 50_000 }),
        activo({ valor: 300_000, depAntes: 100_000, depEjercicio: 20_000, fechaBaja: '2026-06-30' }),
        activo({ clase: 'Muebles', valor: 840_000, fechaAlta: '2026-02-05', depEjercicio: 70_000 }),
        activo({ valor: 999, fechaBaja: '2025-12-01' }),
        activo({ valor: 999, fechaAlta: '2027-01-01' }),
      ],
      '2026-01-01',
      '2026-12-31',
    );
    expect(filas.map((f) => f.clase)).toEqual(['Equipos', 'Muebles']);
    expect(filas[0]).toEqual({
      clase: 'Equipos', inicialBruto: 1_500_000, adiciones: 600_000, bajas: 300_000, finalBruto: 1_800_000,
      depInicial: 250_000, depEjercicio: 270_000, depBajas: 120_000, depFinal: 400_000, valorLibro: 1_400_000,
    });
    expect(total).toMatchObject({ clase: 'Total', adiciones: 1_440_000, finalBruto: 2_640_000, depFinal: 470_000, valorLibro: 2_170_000 });
  });

  it('deudores: antigüedad por tramo y movimiento de la estimación', () => {
    const datos = {
      hasta: '2026-12-31', desde: '2026-01-01', finAnterior: '2025-12-31',
      deudores: {
        tramos: [{ nombre: 'Al día', saldo: 500_000 }, { nombre: '91 a 180 días', saldo: 119_000 }],
        bruto: 619_000,
        estimacion: { nombre: 'Estimación', inicial: 10_000, cargos: 47_600, usos: 5_000, final: 52_600 },
      },
    } as unknown as DatosNotas;
    const n = generarNota('deudores', datos);
    expect(n).toMatchObject({ clave: 'deudores', orden: 5, titulo: 'Deudores comerciales y otras cuentas por cobrar' });
    expect(n.datos.tablas[0]).toEqual({ titulo: 'Antigüedad de los deudores', columnas: ['Tramo', 'Saldo'], filas: [['Al día', 500_000], ['91 a 180 días', 119_000]], total: ['Total', 619_000] });
    expect(n.datos.tablas[1].filas).toEqual([['Saldo inicial', 10_000], ['Cargos a resultados', 47_600], ['Castigos y liberaciones', -5_000], ['Saldo final', 52_600]]);
    expect(n.texto).toMatch(/31-12-2026/);
    expect(n.texto).toMatch(/566\.400/);
  });
});
