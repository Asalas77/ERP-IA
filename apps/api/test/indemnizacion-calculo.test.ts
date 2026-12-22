import { describe, expect, it } from 'vitest';
import {
  calcularIndemnizacion, calcularTrabajador, repartirIndemnizacion, SUPUESTOS_POR_DEFECTO, SupuestosIndemnizacion, supuestosVigentes, TrabajadorIndemnizacion,
} from '../src/ajustes/indemnizacion';

/** Hito C9.3: indemnización por años de servicio (unidad de crédito proyectada simplificada). */
describe('indemnización por años de servicio (funciones puras)', () => {
  const fecha = '2026-12-31';
  const s: SupuestosIndemnizacion = { vigenteDesde: '2026-01-01', tasaDescuento: 5, rotacion: 10, crecimientoSalarial: 2, edadRetiro: 65, porDefecto: false };
  const base: TrabajadorIndemnizacion = {
    id: 'a', nombre: 'Ana', fechaIngreso: '2016-12-31', fechaNacimiento: null, remuneracion: 1_000_000, tipo: 'todo_evento', probabilidad: 100, topeAnios: null, topeUf: 90,
    fechaRetiro: null,
  };
  // 3.652 días de servicio = 9,9986 años; sin fecha de nacimiento, n = 100 / 10 = 10 años.
  const servicio = 3_652 / 365.25;

  it('a todo evento sin tope de años: proyecta la remuneración y descuenta', () => {
    const c = calcularTrabajador(base, s, fecha, 40_000)!;
    const proyectada = Math.round(1_000_000 * 1.02 ** 10);
    const beneficio = Math.round(proyectada * servicio);
    expect(c).toEqual({
      aniosServicio: 10, aniosHastaPago: 10, remuneracionTopada: 1_000_000, remuneracionProyectada: proyectada, beneficioAtribuido: beneficio,
      obligacion: Math.round(beneficio / 1.05 ** 10),
    });
  });

  it('tope de años (11 en la legal), tope de la remuneración en UF y probabilidad', () => {
    const legal = { ...base, tipo: 'legal' as const, probabilidad: 50, topeAnios: 11, fechaIngreso: '2011-12-31', remuneracion: 5_000_000 };
    const c = calcularTrabajador(legal, s, fecha, 40_000)!;
    // 90 UF × $40.000 = $3.600.000; 15 años de servicio, topados en 11.
    expect(c.remuneracionTopada).toBe(3_600_000);
    expect(c.aniosServicio).toBeCloseTo(15, 2);
    const proyectada = Math.round(3_600_000 * 1.02 ** 10);
    expect(c.beneficioAtribuido).toBe(proyectada * 11);
    expect(c.obligacion).toBe(Math.round((proyectada * 11 * 0.5) / 1.05 ** 10));
    // Sin UF: sin tope.
    expect(calcularTrabajador(legal, s, fecha, null)!.remuneracionTopada).toBe(5_000_000);
  });

  it('los años hasta el pago son el menor entre 100 / rotación y los que faltan para la edad de retiro', () => {
    const mayor = { ...base, fechaNacimiento: '1966-12-31' }; // 60 años: faltan 5 para los 65
    expect(calcularTrabajador(mayor, s, fecha, 40_000)!.aniosHastaPago).toBeCloseTo(5, 2);
    const joven = { ...base, fechaNacimiento: '1996-12-31' }; // 30 años: manda la rotación
    expect(calcularTrabajador(joven, s, fecha, 40_000)!.aniosHastaPago).toBe(10);
    expect(calcularTrabajador(base, { ...s, rotacion: 20 }, fecha, 40_000)!.aniosHastaPago).toBe(5);
  });

  it('retirado: desde el mes del retiro sale del cálculo', () => {
    expect(calcularTrabajador({ ...base, fechaRetiro: '2026-12-05' }, s, fecha, 40_000)).toBeNull();
    expect(calcularTrabajador({ ...base, fechaRetiro: '2027-01-05' }, s, fecha, 40_000)).not.toBeNull();
    const r = calcularIndemnizacion([base, { ...base, id: 'b', fechaRetiro: '2026-06-30' }], s, fecha, 40_000);
    expect(r.total).toBe(calcularTrabajador(base, s, fecha, 40_000)!.obligacion);
  });

  it('supuestos vigentes por fecha, o los por defecto', () => {
    const otros = { ...s, vigenteDesde: '2026-12-15', tasaDescuento: 4 };
    expect(supuestosVigentes([s, otros], '2026-11-30')).toBe(s);
    expect(supuestosVigentes([s, otros], '2026-12-31')).toBe(otros);
    expect(supuestosVigentes([otros], '2026-11-30')).toBe(SUPUESTOS_POR_DEFECTO);
  });

  it('el cambio de supuestos se separa como ganancia o pérdida actuarial; sin provisión previa todo es gasto', () => {
    expect(repartirIndemnizacion({ obligacion: 1_300_000, obligacionSupuestosAnteriores: 1_150_000, saldoAnterior: 1_000_000, cambioSupuestos: true })).toEqual({
      ajuste: 300_000, actuarial: 150_000, gasto: 150_000,
    });
    expect(repartirIndemnizacion({ obligacion: 1_300_000, obligacionSupuestosAnteriores: 1_150_000, saldoAnterior: 1_000_000, cambioSupuestos: false })).toMatchObject({
      actuarial: 0, gasto: 300_000,
    });
    expect(repartirIndemnizacion({ obligacion: 1_300_000, obligacionSupuestosAnteriores: 1_150_000, saldoAnterior: 0, cambioSupuestos: true })).toMatchObject({
      actuarial: 0, gasto: 1_300_000,
    });
  });
});
