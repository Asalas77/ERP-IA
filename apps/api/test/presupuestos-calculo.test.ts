import { describe, expect, it } from 'vitest';
import {
  aFilas, BaseControl, Celda, controlarOrden, CuentaInfo, disponibilidad, disponible, parsearTextoPresupuesto, proyectar, realContraPresupuesto, semaforo,
  textoSemaforo,
} from '../src/presupuestos/calculo';

const meses = (mes: number, monto: number): Celda[] => [{ cuentaId: 'c', centroCostoId: null, mes, monto }];
/** Una fila de 12 meses (todas las celdas, como las guarda la base). */
const fila = (cuentaId: string, centroCostoId: string | null, montos: Record<number, number>): Celda[] =>
  Array.from({ length: 12 }, (_, i) => ({ cuentaId, centroCostoId, mes: i + 1, monto: montos[i + 1] ?? 0 }));

describe('presupuestos: cálculo (hito C8.1)', () => {
  it('disponible = presupuesto × (1 + tolerancia) − real − compromisos, redondeado al peso', () => {
    expect(disponible({ presupuesto: 100_000, toleranciaPct: 0, real: 30_000, compromisos: 20_000 })).toBe(50_000);
    expect(disponible({ presupuesto: 100_000, toleranciaPct: 10, real: 30_000, compromisos: 20_000 })).toBe(60_000);
    expect(disponible({ presupuesto: 33_333, toleranciaPct: 2.5, real: 0, compromisos: 0 })).toBe(34_166);
    expect(disponible({ presupuesto: 10_000, toleranciaPct: 0, real: 12_000, compromisos: 0 })).toBe(-2_000);
  });

  it('controla con la línea del centro y, si no hay, con la de toda la empresa (con el real y los compromisos de toda la empresa)', () => {
    const base: BaseControl = {
      toleranciaPct: 10,
      presupuesto: [...fila('inv', 'cc1', { 3: 100_000 }), ...fila('inv', null, { 3: 300_000 })],
      real: [
        { cuentaId: 'inv', centroCostoId: 'cc1', mes: 3, monto: 40_000 },
        { cuentaId: 'inv', centroCostoId: 'cc2', mes: 3, monto: 70_000 },
        { cuentaId: 'inv', centroCostoId: 'cc1', mes: 4, monto: 999_999 },
      ],
      compromisos: [{ cuentaId: 'inv', centroCostoId: 'cc2', mes: 3, monto: 30_000 }],
    };
    // Centro con línea propia: solo su real y sus compromisos.
    expect(disponibilidad(base, 'inv', 'cc1', 3)).toMatchObject({ ambito: 'centro', centroCostoId: 'cc1', presupuesto: 100_000, presupuestoConTolerancia: 110_000, real: 40_000, compromisos: 0, disponible: 70_000 });
    // Centro sin línea: respaldo de toda la empresa, con todo el real y los compromisos de la empresa.
    expect(disponibilidad(base, 'inv', 'cc2', 3)).toMatchObject({ ambito: 'empresa', centroCostoId: null, presupuesto: 300_000, real: 110_000, compromisos: 30_000, disponible: 190_000 });
    // Sin centro (sucursal sin centro de costo): la de toda la empresa.
    expect(disponibilidad(base, 'inv', null, 3)?.ambito).toBe('empresa');
    // Cuenta sin línea: no se controla.
    expect(disponibilidad(base, 'otra', 'cc1', 3)).toBeNull();
    // Un mes sin monto presupuestado (la fila existe con 0) sí se controla.
    expect(disponibilidad(base, 'inv', 'cc1', 5)).toMatchObject({ presupuesto: 0, disponible: 0 });
  });

  it('una orden excede si su monto en una cuenta, centro y mes supera lo disponible; lo no presupuestado pasa sin control', () => {
    const base: BaseControl = { toleranciaPct: 0, presupuesto: fila('inv', 'cc1', { 3: 100_000 }), real: [{ cuentaId: 'inv', centroCostoId: 'cc1', mes: 3, monto: 20_000 }], compromisos: [] };
    const dentro = controlarOrden(base, [
      { cuentaId: 'inv', centroCostoId: 'cc1', mes: 3, monto: 50_000 },
      { cuentaId: 'inv', centroCostoId: 'cc1', mes: 3, monto: 30_000 },
      { cuentaId: 'gasto', centroCostoId: 'cc1', mes: 3, monto: 1_000_000 },
    ]);
    expect(dentro.excede).toBe(false);
    expect(dentro.detalle).toEqual([expect.objectContaining({ cuentaId: 'inv', monto: 80_000, disponible: 80_000, exceso: 0, excede: false })]);
    expect(dentro.sinPresupuesto).toEqual(['gasto']);
    const fuera = controlarOrden(base, [{ cuentaId: 'inv', centroCostoId: 'cc1', mes: 3, monto: 80_001 }]);
    expect(fuera).toMatchObject({ excede: true, detalle: [{ exceso: 1, excede: true }] });
    // Con tolerancia de 5 % caben 5.000 más.
    expect(controlarOrden({ ...base, toleranciaPct: 5 }, [{ cuentaId: 'inv', centroCostoId: 'cc1', mes: 3, monto: 85_000 }]).excede).toBe(false);
  });

  it('semáforo de gasto y de ingreso, con su texto', () => {
    expect(semaforo('gasto', 100, 90, 90)).toBe('bien');
    expect(semaforo('gasto', 100, 91, 90)).toBe('atencion');
    expect(semaforo('gasto', 100, 100, 90)).toBe('atencion');
    expect(semaforo('gasto', 100, 101, 90)).toBe('mal');
    expect(semaforo('costo', 0, 1, 90)).toBe('mal');
    expect(semaforo('activo', 0, 0, 90)).toBe('bien');
    expect(semaforo('ingreso', 100, 100, 90)).toBe('bien');
    expect(semaforo('ingreso', 100, 95, 90)).toBe('atencion');
    expect(semaforo('ingreso', 100, 89, 90)).toBe('mal');
    expect(semaforo('ingreso', 0, 0, 90)).toBe('bien');
    expect(textoSemaforo('gasto', 'mal')).toBe('Sobre el presupuesto');
    expect(textoSemaforo('ingreso', 'mal')).toBe('Bajo el presupuesto');
  });

  it('real contra presupuesto: filas por cuenta y centro, cuentas sin presupuesto y totales con el real de toda la empresa', () => {
    const cuentas = new Map<string, CuentaInfo>([
      ['ven', { id: 'ven', codigo: '4.1.01.001', nombre: 'Ventas', tipo: 'ingreso' }],
      ['arr', { id: 'arr', codigo: '5.2.01.001', nombre: 'Arriendo', tipo: 'gasto' }],
      ['luz', { id: 'luz', codigo: '5.2.01.002', nombre: 'Luz', tipo: 'gasto' }],
      ['inv', { id: 'inv', codigo: '1.1.04.001', nombre: 'Mercaderías', tipo: 'activo' }],
    ]);
    const r = realContraPresupuesto({
      cuentas, mes: 2, toleranciaPct: 0, atencionPct: 90, centroCostoId: null,
      presupuesto: [...fila('ven', null, { 1: 1000, 2: 1000 }), ...fila('arr', 'cc1', { 1: 100, 2: 100 }), ...fila('inv', null, { 2: 500 })],
      real: [
        { cuentaId: 'ven', centroCostoId: 'cc1', mes: 1, monto: 900 },
        { cuentaId: 'ven', centroCostoId: 'cc2', mes: 2, monto: 1200 },
        { cuentaId: 'arr', centroCostoId: 'cc1', mes: 2, monto: 150 },
        { cuentaId: 'arr', centroCostoId: 'cc2', mes: 2, monto: 999 },
        { cuentaId: 'luz', centroCostoId: null, mes: 1, monto: 40 },
        { cuentaId: 'inv', centroCostoId: 'cc1', mes: 2, monto: 200 },
      ],
      compromisos: [{ cuentaId: 'inv', centroCostoId: 'cc1', mes: 3, monto: 250 }],
    });
    expect(r.filas.map((f) => [f.cuentaId, f.centroCostoId, f.enPresupuesto])).toEqual([
      ['inv', null, true], ['ven', null, true], ['arr', 'cc1', true], ['luz', null, false],
    ]);
    const [inv, ven, arr, luz] = r.filas;
    expect(ven).toMatchObject({ presupuestoMes: 1000, realMes: 1200, presupuestoAcumulado: 2000, realAcumulado: 2100, variacion: 100, variacionPct: 5, semaforo: 'bien', sobrePresupuestoMes: false });
    // La fila del centro cc1 solo cuenta su real.
    expect(arr).toMatchObject({ realMes: 150, realAcumulado: 150, presupuestoAcumulado: 200, ejecucionPct: 75, semaforo: 'bien', sobrePresupuestoMes: true });
    expect(luz).toMatchObject({ presupuestoAcumulado: 0, realAcumulado: 40, semaforo: 'mal', sobrePresupuestoMes: false });
    expect(inv).toMatchObject({ realMes: 200, compromisos: 250, presupuestoAnual: 500, disponibleAnual: 50 });
    // Totales: el real de gastos incluye lo de cc2 y la cuenta sin presupuesto.
    expect(r.totales.gastos).toMatchObject({ presupuestoAcumulado: 200, realAcumulado: 1189 });
    expect(r.totales.resultado).toMatchObject({ presupuestoAcumulado: 1800, realAcumulado: 2100 - 1189 });
    expect(r.totales.activos).toMatchObject({ realAcumulado: 200, presupuestoAnual: 500 });
    expect(r.resumen).toEqual({ gastoEjecutadoPct: 594.5, compromisos: 250, cuentasSobrePresupuesto: 1 });
  });

  it('versión desde el real anterior: ajuste, redondeo al peso, negativos en 0 y filas en cero fuera', () => {
    const filas = aFilas([
      ...meses(1, 1000), ...meses(2, 333), ...meses(3, -50),
      { cuentaId: 'cero', centroCostoId: 'cc1', mes: 1, monto: -10 },
      { cuentaId: 'c', centroCostoId: 'cc1', mes: 12, monto: 1 },
    ]);
    const r = proyectar(filas, 10);
    expect(r).toEqual([
      { cuentaId: 'c', centroCostoId: null, meses: [1100, 366, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
      { cuentaId: 'c', centroCostoId: 'cc1', meses: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1] },
    ]);
    // 333 × 1,1 = 366,3 → 366; 5 × 1,5 = 7,5 → 8 (medio hacia arriba).
    expect(proyectar(aFilas(meses(1, 5)), 50)[0].meses[0]).toBe(8);
    expect(proyectar(aFilas(meses(1, 5)), -100)).toEqual([]);
  });

  it('lee el texto pegado: con o sin centro, coma o punto decimal, celdas vacías y errores por fila', () => {
    const doce = (x: string) => Array.from({ length: 12 }, () => x).join(';');
    const texto = [
      `Cuenta;Centro;${doce('Mes')}`,
      `5.2.01.001;CC01;${doce('1.000')}`,
      `4.1.01.001\t${Array.from({ length: 12 }, (_, i) => (i === 0 ? '1234,6' : i === 1 ? '' : '10.5')).join('\t')}`,
      '',
      'abc;1;2',
      `5.2.01.002;${doce('1')}`.replace(/;1$/, ';-5'),
      '5.2.01.003;CC01;1;2;3',
    ].join('\r\n');
    const r = parsearTextoPresupuesto(texto);
    expect(r.validos).toEqual([
      expect.objectContaining({ linea: 2, codigoCuenta: '5.2.01.001', centro: 'CC01', meses: Array(12).fill(1000) }),
      expect.objectContaining({ linea: 3, codigoCuenta: '4.1.01.001', centro: null, meses: [1235, 0, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11] }),
    ]);
    expect(r.errores.map((e) => [e.linea, e.mensaje])).toEqual([
      [5, 'El código de la cuenta no es válido: usa el código del plan, como 5.1.01.001'],
      [6, 'El monto del mes 12 no es un número mayor o igual a 0'],
      [7, 'Se esperaban 13 o 14 columnas (cuenta, centro opcional y 12 meses) y hay 5'],
    ]);
  });
});
