import { describe, expect, it } from 'vitest';
import { ActivoDepreciable, depreciacionDelPeriodo, finDeMes, tablaDepreciacion, vidaTributaria } from '../src/activos/depreciacion';
import { mapeoPorDefecto, revisarLinea } from '../src/contabilidad/eeff-lineas';

const activo = (extra: Partial<ActivoDepreciable> = {}): ActivoDepreciable => ({
  fechaAlta: '2026-01-15', fechaBaja: null, valor: 1_000_000, vidaTributariaMeses: 72, metodoTributario: 'normal',
  componentes: [{ id: 'c1', valor: 1_000_000, vidaUtilMeses: 72, valorResidual: 0 }],
  ...extra,
});
const nada = { ifrs: {}, tributario: 0 };

describe('depreciación (función pura)', () => {
  it('empieza el mes siguiente al alta, con cuota lineal redondeada', () => {
    expect(depreciacionDelPeriodo(activo(), '2026-01', nada)).toEqual({ ifrs: [{ componenteId: 'c1', monto: 0 }], tributario: 0 });
    expect(depreciacionDelPeriodo(activo(), '2026-02', nada)).toEqual({ ifrs: [{ componenteId: 'c1', monto: 13889 }], tributario: 13889 });
  });

  it('la última cuota ajusta lo pendiente y después no deprecia más', () => {
    const ya = { ifrs: { c1: 13889 * 71 }, tributario: 13889 * 71 };
    // Mes 72 desde el alta: la última cuota es lo que falta (1.000.000 − 71 × 13.889 = 13.881).
    expect(depreciacionDelPeriodo(activo(), '2032-01', ya)).toEqual({ ifrs: [{ componenteId: 'c1', monto: 13881 }], tributario: 13881 });
    const todo = { ifrs: { c1: 1_000_000 }, tributario: 1_000_000 };
    expect(depreciacionDelPeriodo(activo(), '2032-02', todo)).toEqual({ ifrs: [{ componenteId: 'c1', monto: 0 }], tributario: 0 });
    const tabla = tablaDepreciacion(activo(), new Map());
    expect(tabla).toHaveLength(72);
    expect(tabla.at(-1)).toMatchObject({ periodo: '2032-01', acumuladoIfrs: 1_000_000, acumuladoTributario: 1_000_000, proyeccion: true });
  });

  it('cada componente deprecia su valor menos el residual en su vida útil; el tributario, el activo completo', () => {
    const a = activo({
      valor: 1_200_000,
      componentes: [
        { id: 'motor', valor: 900_000, vidaUtilMeses: 60, valorResidual: 300_000 },
        { id: 'carro', valor: 300_000, vidaUtilMeses: 24, valorResidual: 0 },
      ],
    });
    expect(depreciacionDelPeriodo(a, '2026-02', nada)).toEqual({
      ifrs: [{ componenteId: 'motor', monto: 10000 }, { componenteId: 'carro', monto: 12500 }],
      tributario: 16667,
    });
    const tabla = tablaDepreciacion(a, new Map());
    expect(tabla.at(-1)!.acumuladoIfrs).toBe(900_000);
    expect(tabla.at(-1)!.acumuladoTributario).toBe(1_200_000);
  });

  it('acelerada: un tercio de la vida (mínimo 12 meses); instantánea: todo el mes del alta, solo en el tributario', () => {
    expect(vidaTributaria(72, 'acelerada')).toBe(24);
    expect(vidaTributaria(24, 'acelerada')).toBe(12);
    expect(vidaTributaria(72, 'instantanea')).toBe(1);
    expect(depreciacionDelPeriodo(activo({ metodoTributario: 'acelerada' }), '2026-02', nada).tributario).toBe(41667);
    const inst = activo({ metodoTributario: 'instantanea' });
    expect(depreciacionDelPeriodo(inst, '2026-01', nada)).toEqual({ ifrs: [{ componenteId: 'c1', monto: 0 }], tributario: 1_000_000 });
    expect(depreciacionDelPeriodo(inst, '2026-02', { ifrs: {}, tributario: 1_000_000 })).toEqual({ ifrs: [{ componenteId: 'c1', monto: 13889 }], tributario: 0 });
  });

  it('la baja corta la depreciación desde su mes', () => {
    const a = activo({ fechaBaja: '2026-05-10' });
    expect(depreciacionDelPeriodo(a, '2026-04', nada).tributario).toBe(13889);
    expect(depreciacionDelPeriodo(a, '2026-05', nada)).toEqual({ ifrs: [{ componenteId: 'c1', monto: 0 }], tributario: 0 });
    expect(tablaDepreciacion(a, new Map()).map((f) => f.periodo)).toEqual(['2026-02', '2026-03', '2026-04']);
  });

  it('la tabla usa lo generado y marca la proyección', () => {
    const tabla = tablaDepreciacion(activo(), new Map([['2026-02', { ifrs: { c1: 13889 }, tributario: 13889 }]]));
    expect(tabla[0]).toMatchObject({ periodo: '2026-02', proyeccion: false });
    expect(tabla[1]).toMatchObject({ periodo: '2026-03', proyeccion: true, acumuladoIfrs: 27778 });
    expect(finDeMes('2028-02')).toBe('2028-02-29');
    expect(finDeMes('2026-12')).toBe('2026-12-31');
  });
});

describe('mapeo de cuentas a los estados financieros', () => {
  it('asigna la línea por defecto según el código y el tipo', () => {
    const m = (codigo: string, tipo: any, nombre = 'Cuenta') => mapeoPorDefecto({ codigo, nombre, tipo });
    expect(m('1.1.01.001', 'activo')).toEqual({ situacion: 'sf_efectivo', funcion: null, naturaleza: null });
    expect(m('1.1.02.001', 'activo').situacion).toBe('sf_deudores');
    expect(m('1.1.03.001', 'activo').situacion).toBe('sf_impuestos_corrientes_activo');
    expect(m('1.1.04.001', 'activo').situacion).toBe('sf_inventarios');
    expect(m('1.2.01.002', 'activo', 'Depreciación acumulada').situacion).toBe('sf_ppe');
    expect(m('1.2.02.001', 'activo').situacion).toBe('sf_otros_activos_no_corrientes');
    expect(m('2.1.01.001', 'pasivo').situacion).toBe('sf_acreedores');
    expect(m('2.1.01.009', 'pasivo', 'Remuneraciones por pagar').situacion).toBe('sf_beneficios_empleados');
    expect(m('2.1.02.001', 'pasivo').situacion).toBe('sf_impuestos_corrientes_pasivo');
    expect(m('3.1.01.001', 'patrimonio').situacion).toBe('sf_capital');
    expect(m('3.1.02.001', 'patrimonio').situacion).toBe('sf_resultados_acumulados');
    expect(m('4.1.01.001', 'ingreso')).toEqual({ situacion: null, funcion: 'rf_ingresos', naturaleza: 'rn_ingresos' });
    expect(m('5.1.01.001', 'costo')).toEqual({ situacion: null, funcion: 'rf_costo_ventas', naturaleza: 'rn_materias_primas' });
    expect(m('6.1.01.001', 'gasto', 'Remuneraciones')).toEqual({ situacion: null, funcion: 'rf_administracion', naturaleza: 'rn_beneficios_empleados' });
    expect(m('6.1.03.001', 'gasto').funcion).toBe('rf_costos_financieros');
    expect(m('6.1.04.001', 'gasto')).toEqual({ situacion: null, funcion: 'rf_administracion', naturaleza: 'rn_depreciacion' });
    // Cuentas de los ajustes IFRS (hito C5.2).
    expect(m('1.1.02.006', 'activo', 'Estimación de deudores incobrables').situacion).toBe('sf_deudores');
    expect(m('1.1.04.003', 'activo', 'Estimación de valor neto realizable').situacion).toBe('sf_inventarios');
    expect(m('1.2.03.001', 'activo').situacion).toBe('sf_impuestos_diferidos_activo');
    expect(m('2.1.03.004', 'pasivo', 'Provisión de vacaciones').situacion).toBe('sf_beneficios_empleados');
    expect(m('2.1.03.005', 'pasivo', 'Ingresos diferidos').situacion).toBe('sf_otros_pasivos_corrientes');
    expect(m('2.2.01.001', 'pasivo').situacion).toBe('sf_impuestos_diferidos_pasivo');
    expect(m('6.1.05.001', 'gasto', 'Vacaciones')).toEqual({ situacion: null, funcion: 'rf_administracion', naturaleza: 'rn_beneficios_empleados' });
    expect(m('6.2.01.001', 'gasto')).toEqual({ situacion: null, funcion: 'rf_impuesto', naturaleza: 'rn_impuesto' });
  });

  it('rechaza las líneas incompatibles con el tipo de la cuenta', () => {
    const caja = { codigo: '1.1.01.001', nombre: 'Caja', tipo: 'activo' as const, complementaria: false };
    expect(revisarLinea(caja, 'situacion', 'sf_deudores')).toBeNull();
    expect(revisarLinea(caja, 'situacion', 'sf_capital')).not.toBeNull();
    expect(revisarLinea(caja, 'situacion', 'sf_acreedores')).not.toBeNull();
    expect(revisarLinea(caja, 'funcion', 'rf_ingresos')).not.toBeNull();
    expect(revisarLinea(caja, 'situacion', 'no_existe')).not.toBeNull();
    // Una complementaria puede cruzar entre activo y pasivo, nunca a patrimonio.
    expect(revisarLinea({ ...caja, complementaria: true }, 'situacion', 'sf_acreedores')).toBeNull();
    expect(revisarLinea({ ...caja, complementaria: true }, 'situacion', 'sf_capital')).not.toBeNull();
  });
});
