import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

/** Planilla de minimarket con 5.000 productos, con montos y cantidades escritos como en Excel chileno. */
function planilla(n: number) {
  const categorias = ['Abarrotes', 'Bebidas', 'Lácteos', 'Aseo', 'Mascotas'];
  return Array.from({ length: n }, (_, i) => ({
    sku: `MM-${i + 1}`,
    nombre: `Producto de prueba ${i + 1}`,
    codigoBarras: String(7800000000000 + i),
    precio: `$${(990 + (i % 50) * 100).toLocaleString('es-CL')}`,
    costo: String(500 + (i % 50) * 50),
    categoria: categorias[i % categorias.length],
    unidad: i % 10 === 0 ? 'kg' : 'UN',
    stock: i % 10 === 0 ? '2,5' : String(i % 40),
    stockMinimo: '5',
  }));
}

describe('importación de productos', () => {
  let ctx: Contexto;
  let t: string;
  let tenantId: string;

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx);
    t = d.tokens.accessToken;
    tenantId = d.tenantId;
  });
  afterAll(() => ctx.cerrar());

  const importar = (cuerpo: Record<string, unknown>, token = t) => ctx.http('POST', '/productos/importar', { token, cuerpo });

  it('importa 5.000 productos en menos de un minuto, con stock inicial y kardex cuadrado', async () => {
    const inicio = Date.now();
    const r = await importar({ filas: planilla(5000) });
    const segundos = (Date.now() - inicio) / 1000;
    expect(r.estado).toBe(201);
    expect(r.cuerpo).toMatchObject({ creados: 5000, actualizados: 0, omitidos: 0, errores: [] });
    expect(segundos).toBeLessThan(60);
    console.log(`Importación de 5.000 productos: ${segundos.toFixed(1)} s`);

    const lista = await ctx.http('GET', '/productos?buscar=MM-11', { token: t });
    expect(lista.cuerpo.datos[0]).toMatchObject({ sku: 'MM-11', unidad: 'KG', tipo: 'pesable', precio: 1990, stock: 2.5, categoria: { nombre: 'Abarrotes' } });

    const [cuadre] = await ctx.db.tx(tenantId, (q) =>
      q<{ productos: number; descuadres: number; movimientos: number }>(
        `SELECT (SELECT count(*)::int FROM productos) AS productos,
                (SELECT count(*)::int FROM movimientos_stock) AS movimientos,
                (SELECT count(*)::int FROM stock s
                  WHERE s.cantidad <> (SELECT sum(m.cantidad) FROM movimientos_stock m WHERE m.producto_id = s.producto_id AND m.sucursal_id = s.sucursal_id)) AS descuadres`,
      ),
    );
    expect(cuadre.productos).toBe(5000);
    expect(cuadre.descuadres).toBe(0);
    expect(cuadre.movimientos).toBe(5000);
  }, 120_000);

  it('volver a importar la misma planilla actualiza sin duplicar y avisa que el stock no cambia', async () => {
    const r = await importar({ filas: planilla(200) });
    expect(r.cuerpo).toMatchObject({ creados: 0, actualizados: 200, omitidos: 0 });
    expect(r.cuerpo.avisos[0].mensaje).toMatch(/stock solo se carga en productos nuevos/);
  });

  it('solo validar revisa todo sin guardar nada', async () => {
    const r = await importar({ soloValidar: true, filas: [{ nombre: 'Producto nuevo', precio: '1.000' }] });
    expect(r.cuerpo).toMatchObject({ soloValidar: true, creados: 1 });
    expect((await ctx.http('GET', '/productos?buscar=nuevo', { token: t })).cuerpo.total).toBe(0);
  });

  it('informa cada fila con error y guarda las demás', async () => {
    const r = await importar({
      filas: [
        { nombre: 'Fila buena', precio: '1.990' },
        { nombre: '', precio: '1.000' },
        { nombre: 'Precio malo', precio: 'gratis' },
        { nombre: 'Unidad mala', precio: '100', unidad: 'cajón' },
        { sku: 'OTRO-1', nombre: 'Código ajeno', precio: '100', codigoBarras: '7800000000001' },
        { nombre: 'Stock con decimales', precio: '100', stock: '1,5' },
      ],
    });
    expect(r.cuerpo.creados).toBe(1);
    expect(r.cuerpo.errores).toEqual([
      { indice: 1, mensaje: 'Falta el nombre' },
      { indice: 2, mensaje: 'Precio inválido: "gratis"' },
      { indice: 3, mensaje: 'Unidad desconocida: "cajón" (usa UN, KG, MT o LT)' },
      { indice: 4, mensaje: 'El código 7800000000001 ya es del producto "Producto de prueba 2"' },
      { indice: 5, mensaje: 'El stock de un producto por unidad debe ser un número entero' },
    ]);
  });

  it('quien no puede cambiar precios no los cambia importando', async () => {
    const bodega = await invitar(ctx, t, { rol: 'Bodega' });
    const r = await importar({ filas: [{ sku: 'MM-1', nombre: 'Producto de prueba 1', precio: '99' }] }, bodega.tokens.accessToken);
    expect(r.cuerpo.errores).toEqual([{ indice: 0, mensaje: 'No tienes permiso para cambiar precios' }]);
  });
});
