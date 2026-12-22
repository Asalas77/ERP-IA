import { describe, expect, it } from 'vitest';
import { cuadroRevisiones, DatosNotas, generarNota } from '../src/contabilidad/notas';

describe('notas del hito C9.3 (generadores)', () => {
  const base = { hasta: '2026-12-31', desde: '2026-01-01', finAnterior: '2025-12-31', activos: [], provisiones: [] };

  it('arrendamientos: contratos, saldos, gasto del año y los tratados como gasto', () => {
    const d = {
      ...base,
      arrendamientos: {
        contratos: [
          { codigo: 'AR-0001', descripcion: 'Local Providencia', tipo: 'local', tratamiento: 'derecho_uso', inicio: '2026-01-01', plazoMeses: 60, moneda: 'UF', cuota: 30, estado: 'vigente' },
          { codigo: 'AR-0002', descripcion: 'Bodega', tipo: 'bodega', tratamiento: 'gasto', inicio: '2026-07-01', plazoMeses: 12, moneda: 'CLP', cuota: 400_000, estado: 'vigente' },
        ],
        derechoUso: { bruto: 50_000_000, depreciacion: 10_000_000 },
        pasivo: { corriente: 9_000_000, noCorriente: 32_000_000 },
        gastoAnio: { depreciacion: 10_000_000, intereses: 2_500_000 },
        gastos: [{ codigo: 'AR-0002', descripcion: 'Bodega', moneda: 'CLP', cuota: 400_000, meses: 6 }],
      },
    } as unknown as DatosNotas;
    const n = generarNota('arrendamientos', d);
    expect(n).toMatchObject({ clave: 'arrendamientos', orden: 8, titulo: 'Arrendamientos' });
    expect(n.datos.tablas.map((t) => t.titulo)).toEqual(['Contratos', 'Saldos al 31-12-2026', 'Gasto del 01-01-2026 al 31-12-2026', 'Arrendamientos reconocidos como gasto']);
    expect(n.datos.tablas[1].filas).toContainEqual(['Derecho de uso neto', 40_000_000]);
    expect(n.datos.tablas[2].total).toEqual(['Total', 12_500_000]);
    expect(n.texto).toContain('$41.000.000');
    expect(generarNota('arrendamientos', { ...base, arrendamientos: null } as unknown as DatosNotas).texto).toBe('La entidad no tiene contratos de arrendamiento registrados.');
  });

  it('provisiones: los supuestos de la indemnización cuando hay trabajadores', () => {
    const d = { ...base, indemnizacion: { tasaDescuento: 5, rotacion: 10, crecimientoSalarial: 2, edadRetiro: 65, porDefecto: true, trabajadores: 3 } } as unknown as DatosNotas;
    const n = generarNota('provisiones', d);
    expect(n.datos.tablas[1].titulo).toBe('Supuestos de la indemnización por años de servicio');
    expect(n.texto).toContain('supuestos por defecto');
  });

  it('deterioro y revaluación por clase: del ejercicio y acumulado de los activos en uso', () => {
    const filas = cuadroRevisiones(
      [
        { clase: 'Vehículos', tipo: 'deterioro', fecha: '2025-06-30', diferencia: -100, vigente: true },
        { clase: 'Vehículos', tipo: 'reversion', fecha: '2026-03-31', diferencia: 40, vigente: true },
        { clase: 'Vehículos', tipo: 'revaluacion', fecha: '2026-05-31', diferencia: 500, vigente: false },
      ],
      '2026-01-01',
      '2026-12-31',
    );
    expect(filas).toEqual([{ clase: 'Vehículos', deterioro: 0, reversion: 40, revaluacion: 500, acumulado: -60 }]);
  });

  it('valor razonable sin datos', () => {
    expect(generarNota('valor_razonable', base as unknown as DatosNotas)).toMatchObject({ orden: 11, texto: 'La entidad no tiene activos medidos a valor razonable.', datos: { tablas: [] } });
  });
});
