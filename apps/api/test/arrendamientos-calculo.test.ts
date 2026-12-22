import { describe, expect, it } from 'vitest';
import {
  acumuladoAl, ContratoArriendo, diferenciaMontos, lineasArriendo, montosEnCero, pasivoDe, periodoMas, tablaArrendamiento, tasaMensual, tratamientoPorDefecto,
} from '../src/ajustes/arrendamientos';

/** Hito C9.3: tabla de amortización y movimientos de los arrendamientos (funciones puras). */
describe('arrendamientos (NIIF 16, funciones puras)', () => {
  // 3 cuotas de $100.000 al 12 % anual: i = 1,12^(1/12) − 1 = 0,00948879.
  const base: ContratoArriendo = {
    fechaInicio: '2026-01-01', plazoMeses: 3, moneda: 'CLP', cuota: 100_000, pagoAlInicio: false, tasaAnual: 12, costosDirectos: 6_000, fechaReconocimiento: '2026-01-01',
  };
  const i = 1.12 ** (1 / 12) - 1;

  it('tasa mensual equivalente y períodos', () => {
    expect(tasaMensual(12)).toBeCloseTo(0.0094887929, 9);
    expect(periodoMas('2026-11', 3)).toBe('2027-02');
    expect(periodoMas('2026-01', -1)).toBe('2025-12');
  });

  it('cuotas vencidas: valor presente, interés sobre el saldo, el último mes cierra en 0 y el derecho de uso suma los costos directos', () => {
    const t = tablaArrendamiento(base, 1, () => 1);
    // VP = 100.000 × (1 − (1 + i)^−3) / i
    const vp = Math.round((100_000 * (1 - (1 + i) ** -3)) / i);
    expect(t.pasivoInicial).toBe(vp);
    expect(t.pasivoInicial).toBe(294_395);
    expect(t.derechoUsoInicial).toBe(294_395 + 6_000);
    expect(t.filas.map((f) => [f.periodo, f.saldoInicial, f.interes, f.saldoFinal])).toEqual([
      ['2026-01', 294_395, Math.round(294_395 * i), 197_188],
      ['2026-02', 197_188, Math.round(197_188 * i), 99_059],
      ['2026-03', 99_059, 941, 0],
    ]);
    // Las cuotas pagan el pasivo y sus intereses; la depreciación lineal suma el derecho de uso.
    expect(t.totales).toEqual({ cuotas: 300_000, intereses: 300_000 - 294_395, depreciacion: 300_395 });
    expect(t.filas.map((f) => f.depreciacion)).toEqual([100_132, 100_131, 100_132]);
  });

  it('cuotas anticipadas: el VP incluye la primera cuota y el interés se calcula tras el pago', () => {
    const t = tablaArrendamiento({ ...base, pagoAlInicio: true }, 1, () => 1);
    expect(t.pasivoInicial).toBe(Math.round(((100_000 * (1 - (1 + i) ** -3)) / i) * (1 + i)));
    expect(t.filas[0]).toMatchObject({ saldoInicial: 297_189, interes: Math.round((297_189 - 100_000) * i), saldoFinal: 199_060 });
    expect(t.filas[2]).toMatchObject({ saldoInicial: 100_000, interes: 0, saldoFinal: 0 });
  });

  it('contrato que venía de antes: solo las cuotas desde la fecha de reconocimiento', () => {
    const t = tablaArrendamiento({ ...base, plazoMeses: 12, fechaReconocimiento: '2026-10-01' }, 1, () => 1);
    expect(t.mesesReconocidos).toBe(3);
    expect(t.pasivoInicial).toBe(294_395);
    expect(t.filas[0].periodo).toBe('2026-10');
  });

  describe('en UF: pasivo en UF, convertido al fin de cada mes', () => {
    const uf: ContratoArriendo = { ...base, moneda: 'UF', cuota: 10, plazoMeses: 24, costosDirectos: 0 };
    const valores: Record<string, number> = { '2026-01': 39_000, '2026-02': 39_100 };
    const t = tablaArrendamiento(uf, 38_900, (p) => valores[p] ?? null);

    it('tabla con 4 decimales y valores en pesos cuando se conocen', () => {
      // VP = 10 × (1 − 1,12^−2) / i = 213,7323 UF; al reconocer (UF 38.900) = $8.314.186.
      expect(t.pasivoInicial).toBe(213.7323);
      expect(t.pasivoInicialPesos).toBe(8_314_186);
      expect(t.filas[0]).toMatchObject({ interes: 2.0281, saldoFinal: 205.7604, valorMoneda: 39_000, saldoFinalPesos: Math.round(205.7604 * 39_000) });
      expect(t.filas[2]).toMatchObject({ valorMoneda: null, saldoFinalPesos: null });
    });

    it('acumulado a dos meses: intereses y cuotas al valor de cada mes, reajuste que cuadra el pasivo y porción corriente', () => {
      const a = acumuladoAl(uf, t, 38_900, '2026-02');
      if (!a.ok) throw new Error(a.falta);
      const interes = Math.round(2.0281 * 39_000) + Math.round(1.9524 * 39_100);
      const cuota = 10 * 39_000 + 10 * 39_100;
      const pasivo = Math.round(197.7128 * 39_100);
      expect(a.montos).toMatchObject({ derechoUso: 8_314_186, pasivoInicial: 8_314_186, interes, cuota, reajuste: pasivo - 8_314_186 - interes + cuota });
      expect(a.pasivoFinal).toBe(pasivo);
      expect(pasivoDe(a.montos)).toBe(pasivo);
      // Corriente: el capital que vence en los 12 meses siguientes (saldo del mes 2 menos el del mes 14).
      expect(a.montos.corriente).toBe(Math.round((197.7128 - t.filas[13].saldoFinal) * 39_100));
      // Sin el valor del mes 3 no se calcula.
      expect(acumuladoAl(uf, t, 38_900, '2026-03')).toMatchObject({ ok: false, falta: expect.stringMatching(/UF al fin de 03-2026/) });
    });

    it('término anticipado: baja el derecho de uso neto y el pasivo; la diferencia es el resultado', () => {
      const c = { ...uf, fechaTermino: '2026-02-15' };
      const a = acumuladoAl(c, t, 38_900, '2026-05');
      if (!a.ok) throw new Error(a.falta);
      const pasivo = Math.round(197.7128 * 39_100);
      expect(a.pasivoFinal).toBe(0);
      expect(a.montos).toMatchObject({ bajaDerechoUso: 8_314_186, bajaDepreciacion: a.montos.depreciacion, bajaPasivo: pasivo, corriente: 0 });
      expect(a.montos.termino).toBe(8_314_186 - a.montos.depreciacion - pasivo);
      expect(pasivoDe(a.montos)).toBe(0);
    });
  });

  it('las líneas de cada mes cuadran y la cuota sale del gasto del contrato', () => {
    const t = tablaArrendamiento(base, 1, () => 1);
    const enero = acumuladoAl(base, t, 1, '2026-01');
    const febrero = acumuladoAl(base, t, 1, '2026-02');
    if (!enero.ok || !febrero.ok) throw new Error('sin valores');
    const l1 = lineasArriendo(diferenciaMontos(enero.montos, montosEnCero()), 'CLP');
    expect(l1.reduce((s, l) => s + l.monto, 0)).toBe(0);
    expect(l1).toEqual(expect.arrayContaining([
      { cuenta: 'activo_derecho_uso', monto: 300_395 },
      { cuenta: 'gasto_contrato', monto: -6_000 - 100_000 },
      { cuenta: 'intereses_pagados', monto: 2_793 },
      { cuenta: 'depreciacion_derecho_uso', monto: 100_132 },
    ]));
    // Febrero: solo la diferencia contra lo registrado en enero.
    const l2 = lineasArriendo(diferenciaMontos(febrero.montos, enero.montos), 'CLP');
    expect(l2.find((l) => l.cuenta === 'activo_derecho_uso')).toBeUndefined();
    expect(l2.find((l) => l.cuenta === 'gasto_contrato')?.monto).toBe(-100_000);
    expect(l2.reduce((s, l) => s + l.monto, 0)).toBe(0);
  });

  it('tratamiento por defecto según la norma y la exención de corto plazo', () => {
    expect(tratamientoPorDefecto('niif_completas', 36)).toBe('derecho_uso');
    expect(tratamientoPorDefecto('niif_pymes', 36)).toBe('gasto');
    expect(tratamientoPorDefecto('niif_completas', 12)).toBe('gasto');
  });
});
