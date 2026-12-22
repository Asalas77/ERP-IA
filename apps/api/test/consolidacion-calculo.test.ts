import { describe, expect, it } from 'vitest';
import {
  ADVERTENCIA_VENTAS, consolidarCorte, convertirEmpresa, efectoLinea, EmpresaCorte, eliminarInversion, eliminarSaldos, eliminarVentas, metodoParticipacion,
  noControladoras, prorratearHaber, redondeador, revisarEliminacionManual, totalesSituacion,
} from '../src/consolidacion/calculo';

const clp = redondeador('CLP');
const usd = redondeador('USD');
const nombre = (id: string) => ({ a: 'Matriz', b: 'Filial' })[id] ?? id;
const cuadra = (lineas: { debe: number; haber: number }[]) => lineas.reduce((t, l) => t + l.debe, 0) === lineas.reduce((t, l) => t + l.haber, 0);

describe('consolidación: cálculo puro (hito C9.2)', () => {
  it('saldos entre empresas: elimina el menor de los dos lados e informa la diferencia', () => {
    const r = eliminarSaldos([{ acreedoraId: 'a', deudoraId: 'b', porCobrar: 119_000, porPagar: 100_000 }], nombre, clp, 'CLP');
    expect(r.detalle).toEqual([
      { acreedora: { empresaId: 'a', nombre: 'Matriz' }, deudora: { empresaId: 'b', nombre: 'Filial' }, porCobrar: 119_000, porPagar: 100_000, eliminado: 100_000, diferencia: 19_000 },
    ]);
    expect(r.ajustes[0].lineas).toEqual([{ linea: 'sf_acreedores', debe: 100_000, haber: 0 }, { linea: 'sf_deudores', debe: 0, haber: 100_000 }]);
    expect(r.advertencias[0]).toMatch(/documentos en tránsito o mal registrados/);
    // Sin saldos no hay ajuste ni detalle.
    expect(eliminarSaldos([{ acreedoraId: 'a', deudoraId: 'b', porCobrar: 0, porPagar: 0 }], nombre, clp, 'CLP').detalle).toEqual([]);
  });

  it('ventas entre empresas: elimina el monto de la venta contra el costo de ventas, con la advertencia fija', () => {
    const r = eliminarVentas([{ vendedoraId: 'a', compradoraId: 'b', ventas: 100_000, compras: 90_000 }], nombre, clp, 'CLP');
    expect(r.ajustes[0].lineas).toEqual([{ linea: 'rf_ingresos', debe: 100_000, haber: 0 }, { linea: 'rf_costo_ventas', debe: 0, haber: 100_000 }]);
    expect(r.detalle[0]).toMatchObject({ ventas: 100_000, compras: 90_000, eliminado: 100_000, diferencia: 10_000 });
    expect(r.advertencias).toContain(ADVERTENCIA_VENTAS);
    expect(r.advertencias.some((a) => a.includes('no coinciden con las compras'))).toBe(true);
    // El efecto en los resultados es neutro: baja los ingresos y el costo por lo mismo.
    expect(r.ajustes[0].lineas.reduce((t, l) => t + efectoLinea(l), 0)).toBe(0);
  });

  it('ventas entre empresas: el haber sigue dónde registró la compradora, prorrateado y con el resto a la línea mayor', () => {
    expect(prorratearHaber(100, { rf_administracion: 2, rf_costo_ventas: 1 }, clp)).toEqual([{ linea: 'rf_administracion', monto: 67 }, { linea: 'rf_costo_ventas', monto: 33 }]);
    expect(prorratearHaber(10, { rf_administracion: 1, rf_costo_ventas: 1, rf_distribucion: 1 }, usd)).toEqual([
      { linea: 'rf_administracion', monto: 3.34 }, { linea: 'rf_costo_ventas', monto: 3.33 }, { linea: 'rf_distribucion', monto: 3.33 },
    ]);
    // Sin pesos positivos (o líneas que no son de resultados), todo a costo de ventas.
    expect(prorratearHaber(50, { sf_inventarios: 10 }, clp)).toEqual([{ linea: 'rf_costo_ventas', monto: 50 }]);

    const r = eliminarVentas([{ vendedoraId: 'a', compradoraId: 'b', ventas: 1000, compras: 900, destino: { rf_administracion: 600, rf_costo_ventas: 300 } }], nombre, clp, 'CLP');
    expect(r.ajustes[0].lineas).toEqual([
      { linea: 'rf_ingresos', debe: 1000, haber: 0 },
      { linea: 'rf_administracion', debe: 0, haber: 667 },
      { linea: 'rf_costo_ventas', debe: 0, haber: 333 },
    ]);
    // Sin compras registradas por la compradora, a costo de ventas.
    const sin = eliminarVentas([{ vendedoraId: 'a', compradoraId: 'b', ventas: 1000, compras: 0, destino: { rf_administracion: 600 } }], nombre, clp, 'CLP');
    expect(sin.ajustes[0].lineas[1]).toEqual({ linea: 'rf_costo_ventas', debe: 0, haber: 1000 });
  });

  it('inversión contra patrimonio: plusvalía si se pagó más; ganancia a resultados acumulados si se pagó menos', () => {
    const patrimonio = { capital: 800_000, resultadosAcumulados: 200_000, otrasReservas: 0 };
    const con = eliminarInversion({ nombre: 'Filial', participacion: 80, saldoInversion: 1_000_000, patrimonio }, clp, 'CLP');
    expect(con.plusvalia).toBe(200_000);
    expect(con.ajuste.lineas).toEqual([
      { linea: 'sf_capital', debe: 640_000, haber: 0 },
      { linea: 'sf_resultados_acumulados', debe: 160_000, haber: 0 },
      { linea: 'sf_intangibles', debe: 200_000, haber: 0 },
      { linea: 'sf_otros_activos_no_corrientes', debe: 0, haber: 1_000_000 },
    ]);
    expect(con.advertencia).toMatch(/valor razonable/);
    expect(cuadra(con.ajuste.lineas)).toBe(true);

    const sin = eliminarInversion({ nombre: 'Filial', participacion: 80, saldoInversion: 600_000, patrimonio }, clp, 'CLP');
    expect(sin.plusvalia).toBe(-200_000);
    // Debe 160.000 de resultados acumulados menos la ganancia de 200.000: queda 40.000 al haber.
    expect(sin.ajuste.lineas).toEqual([
      { linea: 'sf_capital', debe: 640_000, haber: 0 },
      { linea: 'sf_resultados_acumulados', debe: 0, haber: 40_000 },
      { linea: 'sf_otros_activos_no_corrientes', debe: 0, haber: 600_000 },
    ]);
    expect(sin.advertencia).toMatch(/condiciones ventajosas/);
    expect(cuadra(sin.ajuste.lineas)).toBe(true);
  });

  it('no controladoras: (100 − p) % del patrimonio pasa a su línea y del resultado se atribuye aparte', () => {
    const valores = { sf_capital: 1_000_000, sf_resultados_acumulados: 0, sf_resultado_periodo: 500_000, rf_ingresos: 500_000 };
    const r = noControladoras({ nombre: 'Filial', participacion: 60, valores }, clp);
    expect(r.patrimonio).toBe(600_000);
    expect(r.resultado).toBe(200_000);
    expect(r.ajuste!.lineas).toEqual([
      { linea: 'sf_capital', debe: 400_000, haber: 0 },
      { linea: 'sf_resultado_periodo', debe: 200_000, haber: 0 },
      { linea: 'sf_no_controladoras', debe: 0, haber: 600_000 },
    ]);
    expect(noControladoras({ nombre: 'Filial', participacion: 100, valores }, clp).ajuste).toBeNull();
  });

  it('asociada: valor y resultado por participación; la inversión se ajusta desde el saldo de su cuenta', () => {
    const valores = { sf_efectivo: 1_000_000, sf_capital: 800_000, sf_resultado_periodo: 200_000, rf_ingresos: 200_000 };
    const r = metodoParticipacion({ nombre: 'Asociada', participacion: 30, valores, saldoInversion: 250_000 }, clp);
    expect(r).toMatchObject({ patrimonio: 1_000_000, valor: 300_000, resultado: 60_000 });
    expect(r.ajuste!.lineas).toEqual([
      { linea: 'sf_otros_activos_no_corrientes', debe: 50_000, haber: 0 },
      { linea: 'rf_asociadas', debe: 0, haber: 60_000 },
      { linea: 'sf_resultados_acumulados', debe: 10_000, haber: 0 },
    ]);
    expect(cuadra(r.ajuste!.lineas)).toBe(true);
  });

  it('conversión: activos al cierre, resultados al promedio, capital al histórico y la diferencia que cuadra', () => {
    const valores = { sf_efectivo: 10_000, sf_capital: 5_000, sf_resultados_acumulados: 3_000, sf_resultado_periodo: 2_000, rf_ingresos: 2_000 };
    const r = convertirEmpresa(valores, { cierre: 1_000, promedio: 800, historico: 500, cierreAnterior: 900 }, usd);
    expect(r.valores).toMatchObject({ sf_efectivo: 10, sf_capital: 10, sf_resultados_acumulados: 3.33, sf_resultado_periodo: 2.5, rf_ingresos: 2.5 });
    expect(r.diferencia).toBe(-5.83);
    expect(r.valores.sf_diferencia_conversion).toBe(-5.83);
    expect(totalesSituacion(r.valores, usd).diferencia).toBe(0);
  });

  it('eliminación manual: debe cuadrar, con líneas válidas y montos enteros en pesos', () => {
    expect(revisarEliminacionManual([{ linea: 'rf_ingresos', debe: 1000, haber: 0 }, { linea: 'rf_costo_ventas', debe: 0, haber: 900 }], 'CLP')).toMatch(/no cuadra/);
    expect(revisarEliminacionManual([{ linea: 'rf_resultado', debe: 1000, haber: 0 }, { linea: 'rf_costo_ventas', debe: 0, haber: 1000 }], 'CLP')).toMatch(/se calcula/);
    expect(revisarEliminacionManual([{ linea: 'sf_inventarios', debe: 0.5, haber: 0 }, { linea: 'rf_costo_ventas', debe: 0, haber: 0.5 }], 'CLP')).toMatch(/enteros/);
    expect(revisarEliminacionManual([{ linea: 'sf_inventarios', debe: 0.5, haber: 0 }, { linea: 'rf_costo_ventas', debe: 0, haber: 0.5 }], 'USD')).toBeNull();
    expect(revisarEliminacionManual([{ linea: 'rf_costo_ventas', debe: 5000, haber: 0 }, { linea: 'sf_inventarios', debe: 0, haber: 5000 }], 'CLP')).toBeNull();
  });

  it('un corte completo: sin la venta entre empresas, sin la cuenta por cobrar y pagar, y el resultado es la suma', () => {
    // A vendió 1.000 + IVA a crédito a B (costo 600); B lo revendió a terceros en 1.500 al contado.
    const a: EmpresaCorte = {
      empresaId: 'a', nombre: 'Matriz', rol: 'matriz', participacion: 100,
      valores: { sf_efectivo: 2000, sf_inventarios: 400, sf_deudores: 1190, sf_impuestos_corrientes_pasivo: 190, sf_capital: 3000, sf_resultado_periodo: 400, rf_ingresos: 1000, rf_costo_ventas: -600 },
    };
    const b: EmpresaCorte = {
      empresaId: 'b', nombre: 'Filial', rol: 'filial', participacion: 100, saldoInversion: null,
      valores: { sf_efectivo: 2500, sf_impuestos_corrientes_activo: 190, sf_acreedores: 1190, sf_capital: 1000, sf_resultado_periodo: 500, rf_ingresos: 1500, rf_costo_ventas: -1000 },
    };
    const r = consolidarCorte({
      moneda: 'CLP', hasta: '2026-12-31', empresas: [a, b], manuales: [],
      saldos: [{ acreedoraId: 'a', deudoraId: 'b', porCobrar: 1190, porPagar: 1190 }],
      transacciones: [{ vendedoraId: 'a', compradoraId: 'b', ventas: 1000, compras: 1000 }],
    });
    expect(r.consolidado).toMatchObject({ rf_ingresos: 1500, rf_costo_ventas: -600, rf_ganancia_bruta: 900, rf_resultado: 900, sf_deudores: 0, sf_acreedores: 0, sf_resultado_periodo: 900 });
    expect(r.eliminaciones).toMatchObject({ rf_ingresos: -1000, rf_costo_ventas: 1000, sf_deudores: -1190, sf_acreedores: -1190, rf_resultado: 0 });
    expect(r.resultado).toEqual({ consolidado: 900, controladora: 900, noControladoras: 0 });
    expect(r.totales).toEqual({ activos: 5090, pasivos: 190, patrimonio: 4900, diferencia: 0 });
    expect(r.advertencias.some((x) => x.includes('no tiene una cuenta de inversión'))).toBe(true);

    // Con B al 60 % y una cuenta de inversión: plusvalía, no controladoras y sigue cuadrando.
    const r60 = consolidarCorte({
      moneda: 'CLP', hasta: '2026-12-31', manuales: [{ glosa: 'Utilidad no realizada', lineas: [{ linea: 'rf_costo_ventas', debe: 100, haber: 0 }, { linea: 'sf_inventarios', debe: 0, haber: 100 }] }],
      empresas: [
        { ...a, valores: { ...a.valores, sf_efectivo: 1200, sf_otros_activos_no_corrientes: 800 } },
        { ...b, participacion: 60, saldoInversion: 800, patrimonioInicio: { capital: 1000, resultadosAcumulados: 0, otrasReservas: 0 } },
      ],
      saldos: [], transacciones: [],
    });
    expect(r60.consolidado.sf_intangibles).toBe(200);
    expect(r60.consolidado.sf_otros_activos_no_corrientes).toBe(0);
    expect(r60.consolidado.sf_no_controladoras).toBe(600);
    expect(r60.resultado).toEqual({ consolidado: 800, controladora: 600, noControladoras: 200 });
    expect(r60.totales.diferencia).toBe(0);
    expect(r60.ajustes.map((x) => x.tipo)).toEqual(['inversion', 'no_controladoras', 'manual']);
  });
});
