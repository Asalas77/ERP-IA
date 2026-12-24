import { describe, expect, it } from 'vitest';
import { aplicarPlan, letraColumna, parsearCsv, proponerPlan } from '../src';

describe('planillas de cualquier forma', () => {
  it('una lista de proveedor: títulos arriba, categorías como subtítulos, precio neto, encabezado repetido y total', () => {
    const filas = [
      ['DISTRIBUIDORA EL SOL LTDA.', null, null, null],
      ['Lista de precios, diciembre 2026', null, null, null],
      [null, null, null, null],
      ['Cód.', 'Descripción', 'U.M.', 'Precio + IVA'],
      ['BEBIDAS', null, null, null],
      ['A1', 'Bebida cola 1,5 L', 'UN', 1000],
      ['A2', 'Agua mineral 600 cc', 'DISP', '$ 504,20'],
      ['Cód.', 'Descripción', 'U.M.', 'Precio + IVA'],
      ['ABARROTES:', null, null, null],
      ['B1', 'Arroz grado 1', 'Kg.', '1.680'],
      ['TOTAL', null, null, 3184],
    ];
    const plan = proponerPlan(filas);
    expect(plan).toEqual({ encabezado: 3, columnas: { sku: 0, nombre: 1, unidad: 2, precio: 3 }, preciosNetos: true, categoriaEnTitulos: true, unidades: {} });
    const r = aplicarPlan(filas, plan, 19);
    expect(r.filas).toEqual([
      { origen: 5, datos: { sku: 'A1', nombre: 'Bebida cola 1,5 L', unidad: 'UN', precio: 1190, categoria: 'BEBIDAS' } },
      { origen: 6, datos: { sku: 'A2', nombre: 'Agua mineral 600 cc', unidad: 'DISP', precio: 600, categoria: 'BEBIDAS' } },
      { origen: 9, datos: { sku: 'B1', nombre: 'Arroz grado 1', unidad: 'KG', precio: 1999, categoria: 'ABARROTES' } },
    ]);
    expect(r).toMatchObject({ saltadas: 4, unidadesDesconocidas: ['DISP'] });
    expect(aplicarPlan(filas, { ...plan, unidades: { DISP: 'UN' } }, 19)).toMatchObject({ unidadesDesconocidas: [], filas: [{}, { datos: { unidad: 'UN' } }, {}] });
  });

  it('sin encabezados reconoce el nombre, el código de barras y la unidad por su contenido, y nunca adivina el precio', () => {
    const filas = [
      ['7801610001622', 'Bebida cola 1,5 L', 'UN', 1990, 1200],
      ['7802920000015', 'Leche entera 1 L', 'UN', 1190, 800],
    ];
    expect(proponerPlan(filas)).toEqual({ encabezado: null, columnas: { codigoBarras: 0, nombre: 1, unidad: 2 }, preciosNetos: false, categoriaEnTitulos: false, unidades: {} });
    expect(aplicarPlan(filas, proponerPlan(filas), 19).filas.map((f) => f.origen)).toEqual([0, 1]);
  });

  it('una columna «Código» con códigos de barras no es el código interno, y encabezados raros no son un producto', () => {
    expect(proponerPlan([['Código', 'Producto', 'Precio'], ['7801610001622', 'Cola', 1990], ['7802920000015', 'Leche', 990]]).columnas).toEqual({ codigoBarras: 0, nombre: 1, precio: 2 });
    const raro = proponerPlan([['Qué es', 'Sale'], ['Pan amasado', 990], ['Queque', 1500]]);
    expect(raro).toMatchObject({ encabezado: 0, columnas: { nombre: 0 } });
    // Un nombre malo entre pocos no hace elegir otra columna de texto.
    expect(proponerPlan([['Qué es', 'Envase', 'Neto'], ['Bebida cola', 'UN', 1], ['Agua', 'DISP', 2], ['Arroz', 'KG', 3], ['x', 'UN', 4]]).columnas).toEqual({ nombre: 0 });
    // Al corregir la fila de encabezados se vuelve a deducir desde ahí.
    expect(proponerPlan([['x', 'y'], ['Producto', 'Precio'], ['Pan', 990]], 1).columnas).toEqual({ nombre: 0, precio: 1 });
  });

  it('una planilla ordenada se lee igual que antes; un pie de página no se toma por categoría', () => {
    const filas = [['Nombre', 'Precio', 'Categoría'], ['Pan', '1.990', 'Panadería'], ['Precios sujetos a cambio', '', '']];
    const plan = proponerPlan(filas);
    expect(plan).toMatchObject({ encabezado: 0, preciosNetos: false, categoriaEnTitulos: false });
    expect(aplicarPlan(filas, plan, 19).filas).toEqual([
      { origen: 1, datos: { nombre: 'Pan', precio: '1.990', categoria: 'Panadería' } },
      { origen: 2, datos: { nombre: 'Precios sujetos a cambio', precio: '', categoria: '' } },
    ]);
    expect(proponerPlan([])).toMatchObject({ encabezado: null, columnas: {} });
  });

  it('el separador del CSV no depende de la primera línea y puede conservar las filas vacías', () => {
    expect(parsearCsv('Lista de precios, 2026\nNombre;Precio\n\nPan;1,5', true)).toEqual([['Lista de precios, 2026'], ['Nombre', 'Precio'], [''], ['Pan', '1,5']]);
    expect(parsearCsv('Nombre\tPrecio\nPan, amasado\t1,5')).toEqual([['Nombre', 'Precio'], ['Pan, amasado', '1,5']]);
    expect([0, 25, 26, 51, 52, 701, 702].map(letraColumna)).toEqual(['A', 'Z', 'AA', 'AZ', 'BA', 'ZZ', 'AAA']);
  });
});
