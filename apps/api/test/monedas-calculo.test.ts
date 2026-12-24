import { describe, expect, it } from 'vitest';
import { armarPartidas, Saldo } from '../src/monedas/diferencias';
import { partePesos } from '../src/monedas/saldos';
import { leerRespuestaCmf, parsearTexto, seleccionarVigente, urlCmf, Vigente } from '../src/monedas/tipos-cambio';
import { tablaFrancesa } from '../src/tesoreria/operaciones.service';

describe('tipos de cambio (funciones puras, hito C7.1)', () => {
  const valores = [
    { fecha: '2026-11-28', valor: 950, fuente: 'manual' as const },
    { fecha: '2026-12-01', valor: 955.5, fuente: 'cmf' as const },
  ];

  it('el vigente es el último valor hasta la fecha, con advertencia si es antiguo', () => {
    expect(seleccionarVigente('CLP', [], '2026-12-10', 5)).toMatchObject({ valor: 1, advertencia: null });
    expect(seleccionarVigente('USD', valores, '2026-12-03', 5)).toMatchObject({ fecha: '2026-12-01', valor: 955.5, advertencia: null });
    expect(seleccionarVigente('USD', valores, '2026-11-30', 5)).toMatchObject({ fecha: '2026-11-28', valor: 950 });
    expect(seleccionarVigente('USD', valores, '2026-11-01', 5)).toBeNull();
    expect(seleccionarVigente('USD', valores, '2026-12-10', 5)?.advertencia).toBe('El último valor del USD es del 01-12-2026 (9 días antes)');
  });

  it('lee texto pegado con fechas y números chilenos, informa los errores y se queda con el último repetido', () => {
    const r = parsearTexto('Fecha;Valor\n01-12-2026;38.123,4567\n02/12/2026\t38.130,1\n2026-12-03;0\nayer;1\n02.12.2026;38.131');
    expect(r.validos).toEqual([
      expect.objectContaining({ fecha: '2026-12-01', valor: 38123.4567 }),
      expect.objectContaining({ fecha: '2026-12-02', valor: 38131 }),
    ]);
    expect(r.errores.map((e) => e.linea)).toEqual([4, 5]);
  });

  it('lee la respuesta de la CMF y arma la URL sin datos de la empresa', () => {
    expect(leerRespuestaCmf('CLF', { UFs: [{ Fecha: '2026-12-01', Valor: '39.727,13' }, { Fecha: 'x', Valor: '1' }] })).toEqual([{ fecha: '2026-12-01', valor: 39727.13 }]);
    expect(leerRespuestaCmf('USD', { error: 'sin datos' })).toEqual([]);
    const url = urlCmf('EUR', 2026, 12, 'k');
    expect(url).toContain('api.cmfchile.cl');
    expect(url).toContain('euro');
    expect(url).toContain('apikey=k');
  });
});

describe('diferencias de cambio (funciones puras, hito C7.1)', () => {
  const v = (valor: number, advertencia: string | null = null): Vigente => ({ moneda: 'USD', fecha: '2026-11-30', valor, fuente: 'manual', advertencia });

  it('arma las partidas: un activo que sube gana, un pasivo que sube pierde, la UF aparte y sin valor queda fuera', () => {
    const saldos: Saldo[] = [
      { tipo: 'tesoreria', referencia: 'b', nombre: 'Banco en dólares', moneda: 'USD', saldoOrigen: 500, saldoPesos: 475000 },
      { tipo: 'proveedor', referencia: 'c', nombre: 'Factura extranjera N° 1 de ACME', moneda: 'USD', saldoOrigen: 1000, saldoPesos: 950000 },
      { tipo: 'credito', referencia: 'k', nombre: 'Crédito de BancoEstado', moneda: 'CLF', saldoOrigen: 100, saldoPesos: 3_800_000 },
      { tipo: 'proveedor', referencia: 'e', nombre: 'Factura en euros', moneda: 'EUR', saldoOrigen: 10, saldoPesos: 10000 },
      { tipo: 'proveedor', referencia: 'z', nombre: 'Pagada', moneda: 'USD', saldoOrigen: 0, saldoPesos: 0 },
    ];
    const cierre = new Map<any, Vigente | null>([['USD', v(960)], ['CLF', { ...v(38100), moneda: 'CLF' }], ['EUR', null]]);
    const r = armarPartidas(saldos, cierre, '2026-11-30');
    expect(r.partidas.map((p) => [p.referencia, p.objetivoPesos, p.ajuste, p.resultado])).toEqual([
      ['b', 480000, 5000, 5000],
      ['c', 960000, 10000, -10000],
      ['k', 3_810_000, 10000, -10000],
    ]);
    expect(r.total).toBe(-15000);
    expect(r.advertencias).toEqual(['Falta el tipo de cambio del EUR al 30-11-2026: ingrésalo en Monedas. Sus partidas quedan fuera del ajuste.']);
  });

  it('un valor antiguo se usa con advertencia', () => {
    const saldos: Saldo[] = [{ tipo: 'tesoreria', referencia: 'b', nombre: 'Banco', moneda: 'USD', saldoOrigen: 1, saldoPesos: 900 }];
    const r = armarPartidas(saldos, new Map([['USD', v(950, 'El último valor del USD es del 20-11-2026 (10 días antes)')]]), '2026-11-30');
    expect(r.partidas[0].ajuste).toBe(50);
    expect(r.advertencias).toHaveLength(1);
  });

  it('la parte en pesos de un pago es proporcional y el último pago se lleva el resto', () => {
    expect(partePesos(960000, 1000, 333.33)).toBe(319997);
    expect(partePesos(960000, 1000, 1000)).toBe(960000);
    expect(partePesos(0, 0, 10)).toBe(0);
  });

  it('la tabla francesa en UF tiene decimales y en pesos es la de siempre', () => {
    const uf = tablaFrancesa(100, 1, 3, 4);
    expect(uf.reduce((t, c) => Math.round((t + c.capital) * 10_000) / 10_000, 0)).toBe(100);
    expect(uf[0]).toEqual({ numero: 1, capital: 33.0022, interes: 1, cuota: 34.0022 });
    expect(tablaFrancesa(1_000_000, 1.5, 12)[0]).toEqual({ numero: 1, capital: 76680, interes: 15000, cuota: 91680 });
  });
});
