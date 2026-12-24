import { describe, expect, it } from 'vitest';
import {
  AVISO_POR_VALIDAR, calcularCm, calcularRegistros, calcularRenta, EntradaRenta, factorInicial, factorMovimiento, factorPpm, impuestoDe, imputarPerdida,
  imputarRetiros, mesAnterior, tasaCredito,
} from '../src/renta/calculo';

// IPC de prueba: noviembre de 2025 = 100, cada mes de 2026 sube 0,5 y noviembre de 2026 = 105,5.
const IPC: Record<string, number> = { '2025-11': 100, '2025-12': 100.5 };
for (let m = 1; m <= 12; m++) IPC[`2026-${String(m).padStart(2, '0')}`] = 100.5 + m * 0.5;

describe('renta anual: factores de IPC (hito C9.1)', () => {
  it('mes anterior cruza el año', () => {
    expect(mesAnterior('2026-01')).toBe('2025-12');
    expect(mesAnterior('2026-07')).toBe('2026-06');
  });

  it('factor inicial: noviembre del año ÷ noviembre anterior − 1, a 4 decimales', () => {
    expect(IPC['2026-11']).toBe(106);
    expect(factorInicial(IPC, 2026)).toBe(0.06);
  });

  it('enero usa diciembre del año anterior; diciembre es 0; noviembre usa octubre', () => {
    expect(factorMovimiento(IPC, '2026-01', 2026)).toBe(Math.round((106 / 100.5 - 1) * 10_000) / 10_000);
    expect(factorMovimiento(IPC, '2026-01', 2026)).toBe(0.0547);
    expect(factorMovimiento(IPC, '2026-12', 2026)).toBe(0);
    expect(factorMovimiento(IPC, '2026-11', 2026)).toBe(Math.round((106 / 105.5 - 1) * 10_000) / 10_000);
  });

  it('PPM: el de cada mes desde su propio mes; el de noviembre y el de diciembre, 0', () => {
    expect(factorPpm(IPC, '2026-03', 2026)).toBe(Math.round((106 / 102 - 1) * 10_000) / 10_000);
    expect(factorPpm(IPC, '2026-11', 2026)).toBe(0);
    expect(factorPpm(IPC, '2026-12', 2026)).toBe(0);
  });

  it('si falta un IPC el factor es 0 y se anota el mes faltante', () => {
    const faltantes = new Set<string>();
    const sinNov = { ...IPC };
    delete sinNov['2026-11'];
    expect(factorInicial(sinNov, 2026, faltantes)).toBe(0);
    expect(factorMovimiento({ '2026-11': 106 }, '2026-04', 2026, faltantes)).toBe(0);
    expect([...faltantes].sort()).toEqual(['2026-03', '2026-11']);
  });
});

describe('renta anual: pérdida, impuesto y resultado', () => {
  it('pérdida de arrastre: imputación total, parcial y año con pérdida', () => {
    expect(imputarPerdida(1_000_000, 0)).toEqual({ perdidaImputada: 0, perdidaArrastreFinal: 0, rli: 1_000_000 });
    expect(imputarPerdida(1_000_000, 300_000)).toEqual({ perdidaImputada: 300_000, perdidaArrastreFinal: 0, rli: 700_000 });
    expect(imputarPerdida(200_000, 500_000)).toEqual({ perdidaImputada: 200_000, perdidaArrastreFinal: 300_000, rli: 0 });
    expect(imputarPerdida(-400_000, 100_000)).toEqual({ perdidaImputada: 0, perdidaArrastreFinal: 500_000, rli: 0 });
    expect(imputarPerdida(0, 0)).toEqual({ perdidaImputada: 0, perdidaArrastreFinal: 0, rli: 0 });
  });

  it('impuesto al peso y tasa del crédito SAC', () => {
    expect(impuestoDe(1_234_567, 25)).toBe(308_642);
    expect(impuestoDe(1_000_001, 27)).toBe(270_000);
    expect(impuestoDe(0, 25)).toBe(0);
    expect(tasaCredito(12.5)).toBe(0.142857);
    expect(tasaCredito(27)).toBe(0.369863);
  });

  it('imputación de retiros: RAI, luego REX, el resto sin imputar', () => {
    expect(imputarRetiros(100, 300, 50)).toEqual({ aRai: 100, aRex: 0, sinImputar: 0 });
    expect(imputarRetiros(400, 300, 50)).toEqual({ aRai: 300, aRex: 50, sinImputar: 50 });
    expect(imputarRetiros(0, 300, 50)).toEqual({ aRai: 0, aRex: 0, sinImputar: 0 });
  });
});

describe('renta anual: corrección monetaria y registros', () => {
  it('corrección monetaria: capital propio, aumentos, retiros, activos y existencias', () => {
    const cm = calcularCm(
      {
        anio: 2026, cptInicial: 10_000_000, capital: [{ periodo: '2026-03', monto: 1_000_000 }], retiros: [{ periodo: '2026-12', monto: 500_000 }],
        activos: [
          { activoId: 'a', codigo: 'A1', descripcion: 'Antiguo', base: 2_000_000, periodoAlta: null },
          { activoId: 'b', codigo: 'B1', descripcion: 'Nuevo', base: 1_000_000, periodoAlta: '2026-06' },
          { activoId: 'c', codigo: 'C1', descripcion: 'Depreciado', base: 0, periodoAlta: null },
        ],
        existencias: 15_000,
      },
      IPC,
    );
    const fMarzo = factorMovimiento(IPC, '2026-03', 2026);
    const fJunio = factorMovimiento(IPC, '2026-06', 2026);
    expect(cm.factorInicial).toBe(0.06);
    expect(cm.cmCpt).toBe(600_000);
    expect(cm.aumentos).toEqual([{ periodo: '2026-03', monto: 1_000_000, factor: fMarzo, correccion: Math.round(1_000_000 * fMarzo) }]);
    expect(cm.disminuciones).toEqual([{ periodo: '2026-12', monto: 500_000, factor: 0, correccion: 0 }]);
    expect(cm.activos.map((a) => a.codigo)).toEqual(['A1', 'B1']);
    expect(cm.activos[0].correccion).toBe(120_000);
    expect(cm.activos[1].correccion).toBe(Math.round(1_000_000 * fJunio));
    expect(cm.total).toBe(-(600_000 + Math.round(1_000_000 * fMarzo)) + 120_000 + Math.round(1_000_000 * fJunio) + 15_000);
  });

  it('registros: RAI con retiros imputados, REX, SAC con su crédito (25 % → 33,33 %) y retiros en exceso', () => {
    const base = {
      anio: 2026, regimen: 'pro_pyme_general' as const, iniciales: { rai: 0, rex: 100_000, sac: 50_000, ddan: 0 }, desdeAnterior: false,
      provisionContabilizada: false, capitalInicial: 1_000_000, capital: [], deducciones: 20_000, impuesto: 250_000, ppmNominal: 100_000, tasa: 25, restitucionCredito: 35, ddanMovimiento: 0,
    };
    // Sin IPC: factores 0.
    const r = calcularRegistros({ ...base, patrimonioFinal: 3_000_000, retiros: [{ periodo: '2026-06', monto: 300_000 }] }, {});
    expect(r.registros.cptFinal).toBe(3_000_000 - 150_000);
    expect(r.registros.capitalReajustado).toBe(1_000_000);
    expect(r.registros.retirosReajustados).toBe(300_000);
    const reg = Object.fromEntries(r.registros.registros.map((x) => [x.registro, x]));
    // RAI antes = 2.850.000 + 300.000 − 1.000.000 − 120.000 = 2.030.000; retiros al RAI 300.000.
    expect(reg.RAI.saldoFinal).toBe(1_730_000);
    expect(reg.REX.saldoFinal).toBe(120_000);
    expect(reg.SAC.saldoFinal).toBe(50_000 + 250_000 - Math.round(300_000 * 0.333333));
    expect(reg.DDAN).toBeUndefined();
    for (const x of r.registros.registros) expect(x.saldoInicial + x.reajuste + x.movimientos.reduce((t, m) => t + m.monto, 0)).toBe(x.saldoFinal);
    expect(r.registros.sinImputar).toBe(0);

    // Retiros mayores que RAI + REX.
    const exceso = calcularRegistros({ ...base, patrimonioFinal: 1_200_000, retiros: [{ periodo: '2026-06', monto: 500_000 }] }, {});
    // CPT 1.050.000 + 500.000 − 1.000.000 − 120.000 = 430.000 al RAI; 70.000 al REX? No: REX 120.000, quedan 70.000 → todo imputado.
    expect(exceso.registros.sinImputar).toBe(0);
    const masExceso = calcularRegistros({ ...base, patrimonioFinal: 1_000_000, retiros: [{ periodo: '2026-06', monto: 900_000 }] }, {});
    // CPT 850.000 + 900.000 − 1.000.000 − 120.000 = 630.000 al RAI; 120.000 al REX; 150.000 sin imputar.
    expect(masExceso.registros.sinImputar).toBe(150_000);
    expect(masExceso.advertencias.join(' ')).toMatch(/retiros en exceso/);

    // Semi integrado: DDAN y advertencia del 35 %; transparente: no aplica.
    const semi = calcularRegistros({ ...base, regimen: 'semi_integrado', patrimonioFinal: 3_000_000, retiros: [], ddanMovimiento: 5_000 }, {});
    expect(semi.registros.registros.map((x) => x.registro)).toEqual(['RAI', 'REX', 'SAC', 'DDAN']);
    expect(semi.advertencias.join(' ')).toMatch(/35 %/);
    // Desde 2029 ya no hay restitución que revisar.
    expect(calcularRegistros({ ...base, regimen: 'semi_integrado', patrimonioFinal: 3_000_000, retiros: [], restitucionCredito: 0 }, {}).advertencias.join(' ')).not.toMatch(/restitución/);
    expect(calcularRegistros({ ...base, regimen: 'pro_pyme_transparente', patrimonioFinal: 0, retiros: [] }, {}).registros.aplica).toBe(false);
  });
});

describe('renta anual: determinación completa', () => {
  const entrada = (o: Partial<EntradaRenta> = {}): EntradaRenta => ({
    anio: 2026, regimen: 'pro_pyme_general', tasa: 25, tasaIva: 19, restitucionCredito: 35, ipc: IPC, resultadoTributario: 1_000_000,
    tratamientos: [
      { cuentaId: 'm', codigo: '6.1.03.004', nombre: 'Multas e intereses fiscales', saldo: 50_000, tratamiento: 'agregado' },
      { cuentaId: 'x', codigo: '4.2.01.001', nombre: 'Otros ingresos', saldo: -30_000, tratamiento: 'deduccion' },
    ],
    percibido: { clientes: [0, 119_000], proveedores: [0, -59_500], inventario: [10_000, 30_000] },
    cm: { cptInicial: 0, capital: [], retiros: [], activos: [] },
    perdidaInicial: 0,
    ppm: { fuente: 'f29', meses: [{ periodo: '2026-03', nominal: 10_000 }, { periodo: '2026-12', nominal: 5_000 }] },
    socios: [],
    registros: { iniciales: { rai: 0, rex: 0, sac: 0, ddan: 0 }, desdeAnterior: false, patrimonioFinal: 0, provisionContabilizada: false, capitalInicial: 0 },
    conciliacion: { resultadoIfrs: 1_100_000, diferencias: [], impuestoDiferido: 10_000 },
    ajustes: [],
    ...o,
  });

  it('Pro Pyme general: agregados, deducciones, percibido y pagado, impuesto y PPM reajustado', () => {
    const r = calcularRenta(entrada());
    expect(r.lineas.map((l) => [l.clave, l.monto])).toEqual([
      ['base', 1_000_000], ['cuenta:m', 50_000], ['cuenta:x', -30_000], ['percibido_clientes', -100_000], ['pagado_proveedores', 50_000], ['existencias', -20_000],
    ]);
    expect(r.subtotal).toBe(950_000);
    expect(r.rli).toBe(950_000);
    expect(r.impuesto).toBe(237_500);
    const fMarzo = factorPpm(IPC, '2026-03', 2026);
    expect(r.ppm).toMatchObject({ fuente: 'f29', nominal: 15_000, reajustado: Math.round(10_000 * (1 + fMarzo)) + 5_000 });
    expect(r.resultado).toBe(237_500 - r.ppm.reajustado);
    expect(r.advertencias[0]).toBe(AVISO_POR_VALIDAR);
    expect(r.ipcFaltantes).toEqual([]);
    expect(r.correccionMonetaria.aplica).toBe(false);
    expect(r.conciliacion.tasaEfectiva).toBe(Math.round(((237_500 + 10_000) / 1_100_000) * 10_000) / 10_000);
    expect(r.factores).toHaveLength(12);
  });

  it('ajustes: una línea manual y un reemplazo; la base no se reemplaza', () => {
    const ajustes = [
      { id: 'a1', tipo: 'linea' as const, clave: null, seccion: 'deduccion' as const, glosa: 'Ingreso exento', monto: 40_000, motivo: 'Certificado del fondo', usuario: null, fecha: '' },
      { id: 'a2', tipo: 'reemplazo' as const, clave: 'existencias', seccion: null, glosa: null, monto: -5_000, motivo: 'Conteo físico', usuario: null, fecha: '' },
      { id: 'a3', tipo: 'reemplazo' as const, clave: 'base', seccion: null, glosa: null, monto: 0, motivo: 'No debe aplicar', usuario: null, fecha: '' },
    ];
    const r = calcularRenta(entrada({ ajustes }));
    expect(r.lineas.find((l) => l.clave === 'base')!.monto).toBe(1_000_000);
    expect(r.lineas.find((l) => l.clave === 'existencias')).toMatchObject({ monto: -5_000, montoCalculado: -20_000, motivo: 'Conteo físico', ajusteId: 'a2' });
    expect(r.lineas.find((l) => l.clave === 'manual:a1')).toMatchObject({ seccion: 'deduccion', monto: -40_000, origen: 'manual' });
    // La línea manual va al final de las deducciones.
    expect(r.lineas.map((l) => l.clave).indexOf('manual:a1')).toBe(3);
    expect(r.subtotal).toBe(950_000 + 15_000 - 40_000);
  });

  it('semi integrado: corrección monetaria en la RLI, pérdida de arrastre y advertencias', () => {
    const r = calcularRenta(entrada({ regimen: 'semi_integrado', tasa: 27, cm: { cptInicial: 1_000_000, capital: [], retiros: [], activos: [] }, perdidaInicial: 200_000 }));
    expect(r.lineas.some((l) => l.seccion === 'percibido')).toBe(false);
    expect(r.lineas.find((l) => l.clave === 'cm')!.monto).toBe(-60_000);
    expect(r.subtotal).toBe(1_000_000 + 50_000 - 30_000 - 60_000);
    expect(r.perdidaImputada).toBe(200_000);
    expect(r.rli).toBe(760_000);
    expect(r.impuesto).toBe(205_200);
    expect(r.advertencias).toEqual(expect.arrayContaining([expect.stringMatching(/art\. 31 N° 3/), expect.stringMatching(/reajustarse por IPC/), expect.stringMatching(/capital propio tributario/)]));
  });

  it('transparente: sin impuesto, atribución a los socios y aviso si no suman 100 %', () => {
    const r = calcularRenta(entrada({
      regimen: 'pro_pyme_transparente', tasa: 0,
      socios: [{ id: 's1', rut: '11111111-1', nombre: 'Ana', porcentaje: 60 }, { id: 's2', rut: '22222222-2', nombre: 'Luis', porcentaje: 30 }],
    }));
    expect(r.impuesto).toBe(0);
    expect(r.atribucion).toEqual([
      { socioId: 's1', rut: '11111111-1', nombre: 'Ana', porcentaje: 60, monto: 570_000 },
      { socioId: 's2', rut: '22222222-2', nombre: 'Luis', porcentaje: 30, monto: 285_000 },
    ]);
    expect(r.advertencias.join(' ')).toMatch(/suman 90 %/);
    expect(r.registros.aplica).toBe(false);
  });

  it('sin F29 el PPM sale de la cuenta sin reajuste; sin IPC se avisa qué meses faltan', () => {
    const r = calcularRenta(entrada({ ipc: {}, ppm: { fuente: 'cuenta', meses: [{ periodo: '2026-12', nominal: 30_000 }] } }));
    expect(r.ppm).toEqual({ nominal: 30_000, reajustado: 30_000, fuente: 'cuenta', meses: [] });
    expect(r.ipcFaltantes).toContain('2026-11');
    expect(r.factores.every((f) => f.factor === 0)).toBe(true);
    expect(r.advertencias.join(' ')).toMatch(/Falta el IPC de/);
    expect(r.advertencias.join(' ')).toMatch(/cuenta PPM/);
  });
});
