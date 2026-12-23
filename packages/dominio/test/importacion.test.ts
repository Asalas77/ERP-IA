import { describe, expect, it } from 'vitest';
import { detectarColumnas, parsearCantidad, parsearCsv, parsearMonto } from '../src';

describe('parsearMonto y parsearCantidad', () => {
  it('entiende montos chilenos', () => {
    expect(parsearMonto('$1.990')).toBe(1990);
    expect(parsearMonto('1990')).toBe(1990);
    expect(parsearMonto(' $ 12.345.678 ')).toBe(12345678);
    expect(parsearMonto('1.990,6')).toBe(1991);
    expect(parsearMonto('$1,990')).toBe(1990);
    expect(parsearMonto('0,5')).toBe(1);
    expect(parsearMonto(2490)).toBe(2490);
    expect(parsearMonto('')).toBeNull();
    expect(parsearMonto('gratis')).toBeNull();
  });

  it('entiende cantidades con coma o punto decimal', () => {
    expect(parsearCantidad('2,5')).toBe(2.5);
    expect(parsearCantidad('1.5')).toBe(1.5);
    expect(parsearCantidad('0,125')).toBe(0.125);
    expect(parsearCantidad('1.000')).toBe(1000);
    expect(parsearCantidad('1,234.5')).toBe(1234.5);
    expect(parsearCantidad('-3')).toBe(-3);
  });
});

describe('parsearCsv', () => {
  it('detecta el punto y coma y respeta comillas', () => {
    const csv = '﻿Nombre;Precio\n"Cerveza; lata 470cc";"$1.290"\r\n\nPan "amasado";990\n';
    expect(parsearCsv(csv)).toEqual([
      ['Nombre', 'Precio'],
      ['Cerveza; lata 470cc', '$1.290'],
      ['Pan "amasado"', '990'],
    ]);
  });

  it('detecta la coma y las comillas dobles escapadas', () => {
    expect(parsearCsv('a,b\n"x ""y""",2')).toEqual([
      ['a', 'b'],
      ['x "y"', '2'],
    ]);
  });
});

describe('detectarColumnas', () => {
  it('reconoce encabezados habituales con o sin tildes', () => {
    expect(detectarColumnas(['Código', 'Descripción', 'Código de barras', 'Precio Venta', 'Costo', 'Categoría', 'Stock', 'Stock mínimo'])).toEqual({
      sku: 0,
      nombre: 1,
      codigoBarras: 2,
      precio: 3,
      costo: 4,
      categoria: 5,
      stock: 6,
      stockMinimo: 7,
    });
  });

  it('usa coincidencias parciales y no repite columnas', () => {
    expect(detectarColumnas(['Nombre del producto', 'EAN13', 'PVP', 'Otra'])).toEqual({ nombre: 0, codigoBarras: 1, precio: 2 });
  });
});
