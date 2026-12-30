// Datos de demostración para desarrollo local. Llama a la API en marcha (npm run dev:api).
// Uso: npm run seed:demo        (otra URL: API_URL=http://localhost:3110/api npm run seed:demo)
//
// Credenciales SOLO para desarrollo local, nunca para un ambiente real:
//   dueña:   duena@demo.erpia.test   (dueña de las dos empresas)
//   cajero:  cajero@demo.erpia.test  (cajero en el minimarket)
//   clave de ambos: la constante CLAVE de abajo
// Empresas: Minimarket (modo rápido), Ferretería (modo mesón) y Restaurante (modo restaurante), todas de la dueña.
// Para probar el registro desde la web: RUT 33.333.333-3, correo registro@demo.erpia.test y la misma CLAVE.
// Los RUT son de prueba (11.111.111-1, 22.222.222-2, 33.333.333-3, 44.444.444-4): válidos en formato, no de empresas reales.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const API = process.env.API_URL ?? 'http://localhost:3110/api';
// Con DEMO_CLAVE, las cuentas quedan con esa clave: la de aquí es pública y solo sirve en un equipo local.
const CLAVE = process.env.DEMO_CLAVE || 'demo-erpia-2026';
if (!process.env.DEMO_CLAVE && !/^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(API)) {
  console.error('Define DEMO_CLAVE: la clave de la demo es pública y no se usa fuera de un equipo local.');
  process.exit(1);
}

const DUENA = { nombre: 'Daniela Demo', email: 'duena@demo.erpia.test' };
const CAJERO = { nombre: 'Carlos Demo', email: 'cajero@demo.erpia.test' };
const MINIMARKET = {
  rut: '11.111.111-1',
  razonSocial: 'Minimarket Demo SpA',
  nombreFantasia: 'Minimarket El Barrio',
  giro: 'Venta al por menor de alimentos',
  rubro: 'minimarket',
};
const FERRETERIA = {
  rut: '22.222.222-2',
  razonSocial: 'Ferretería Demo Ltda',
  giro: 'Venta al por menor de artículos de ferretería',
  rubro: 'ferreteria',
};
const RESTAURANTE = {
  rut: '44.444.444-4',
  razonSocial: 'Restaurante Demo SpA',
  nombreFantasia: 'Picada El Fogón',
  giro: 'Restaurante',
  rubro: 'restaurante',
};

// Productos del minimarket: [nombre, categoría, precio con IVA, código de barras o null, tipo, unidad, stock inicial, extra]
const PRODUCTOS = [
  ['Arroz grado 1 1 kg', 'Abarrotes', 1690, '7801111000011', 'simple', 'UN', 50],
  ['Azúcar granulada 1 kg', 'Abarrotes', 1390, '7801111000028', 'simple', 'UN', 40],
  ['Aceite maravilla 1 L', 'Abarrotes', 2990, '7801111000035', 'simple', 'UN', 30],
  ['Fideos spaghetti 400 g', 'Abarrotes', 990, '7801111000042', 'simple', 'UN', 60],
  ['Bebida cola 1,5 L', 'Bebidas', 1990, '7801111000059', 'simple', 'UN', 48],
  ['Agua mineral 1,6 L', 'Bebidas', 990, '7801111000066', 'simple', 'UN', 36],
  ['Cerveza lager lata 470 cc', 'Bebidas', 1290, '7801111000073', 'simple', 'UN', 72, { esAlcohol: true, codigoImpuestoAdicional: 26 }],
  ['Leche entera 1 L', 'Lácteos', 1150, '7801111000080', 'simple', 'UN', 40],
  ['Yogur frutilla 125 g', 'Lácteos', 450, '7801111000097', 'simple', 'UN', 30],
  ['Jamón de pavo', 'Fiambrería', 11990, null, 'pesable', 'KG', 5],
  ['Queso gauda', 'Fiambrería', 13990, null, 'pesable', 'KG', 4],
  ['Pan marraqueta', 'Panadería', 2490, null, 'pesable', 'KG', 10],
  ['Papas fritas 180 g', 'Snacks y golosinas', 1890, '7801111000103', 'simple', 'UN', 25],
  ['Detergente líquido 3 L', 'Aseo', 6990, '7801111000110', 'simple', 'UN', 12],
];

// Ferretería: [nombre, categoría, precio, código o null, tipo, unidad, stock, extra]
const PRODUCTOS_FERRETERIA = [
  ['Cable eléctrico 2,5 mm', 'Electricidad', 890, null, 'pesable', 'MT', 500, { ubicacion: 'Pasillo 3' }],
  ['Manguera de jardín 1/2"', 'Jardín', 1290, null, 'pesable', 'MT', 200, { ubicacion: 'Bodega B' }],
  ['Clavo corriente 2"', 'Fijaciones', 2990, null, 'pesable', 'KG', 80, { ubicacion: 'Pasillo 1' }],
  ['Tornillo volcanita 6x1"', 'Fijaciones', 45, '7802222000014', 'simple', 'UN', 2000, { ubicacion: 'Pasillo 1' }],
  ['Taladro percutor 650 W', 'Herramientas', 39990, '7802222000021', 'simple', 'UN', 6, { ubicacion: 'Vitrina' }],
  ['Martillo carpintero', 'Herramientas', 8990, '7802222000038', 'simple', 'UN', 15, { ubicacion: 'Pasillo 2' }],
  ['Látex blanco 1 galón', 'Pinturas', 14990, '7802222000045', 'simple', 'UN', 20, { ubicacion: 'Pasillo 4' }],
  ['Cemento 25 kg', 'Construcción', 5490, '7802222000052', 'simple', 'UN', 40, { ubicacion: 'Patio' }],
  ['Llave de paso 1/2"', 'Gasfitería', 6490, '7802222000069', 'simple', 'UN', 12, { ubicacion: 'Pasillo 5' }],
];

// Restaurante: [nombre, categoría, precio, grupos de modificadores]. Son servicios (no llevan stock), salvo los platos
// con receta (RECETAS_RESTAURANTE), que son productos simples: al venderlos se descuentan sus insumos.
const PRODUCTOS_RESTAURANTE = [
  ['Hamburguesa clásica', 'Platos', 7990, ['Punto de la carne', 'Agregados', 'Sin']],
  ['Lomo a lo pobre', 'Platos', 11990, ['Punto de la carne']],
  ['Completo italiano', 'Platos', 3990, ['Agregados', 'Sin']],
  ['Chorrillana para dos', 'Platos', 14990, ['Sin']],
  ['Ensalada César', 'Platos', 6490, ['Agregados']],
  ['Limonada menta jengibre', 'Bebidas', 2990, []],
  ['Bebida en lata', 'Bebidas', 1790, []],
  ['Schop 500 cc', 'Bebidas', 3490, []],
  ['Pie de limón', 'Postres', 3290, []],
  ['Leche asada', 'Postres', 2990, []],
];

// Insumos del restaurante (hito C8.2): [nombre, tipo, unidad, costo neto, stock inicial]. El pebre se elabora.
const INSUMOS_RESTAURANTE = [
  ['Lomo vetado', 'pesable', 'KG', 14000, 10],
  ['Carne molida', 'pesable', 'KG', 7500, 8],
  ['Papas', 'pesable', 'KG', 900, 30],
  ['Huevo', 'simple', 'UN', 180, 120],
  ['Cebolla', 'pesable', 'KG', 900, 15],
  ['Tomate', 'pesable', 'KG', 1500, 15],
  ['Palta', 'pesable', 'KG', 5500, 8],
  ['Cilantro', 'pesable', 'KG', 4000, 2],
  ['Aceite vegetal', 'pesable', 'LT', 2200, 20],
  ['Mayonesa', 'pesable', 'KG', 3500, 5],
  ['Queso laminado', 'pesable', 'KG', 9000, 4],
  ['Pan de completo', 'simple', 'UN', 160, 100],
  ['Vienesa', 'simple', 'UN', 250, 100],
  ['Pan de hamburguesa', 'simple', 'UN', 250, 60],
  ['Pebre', 'simple', 'KG', 0, 0],
];

// Recetas (hito C8.2): [producto, modo, rendimiento, [[insumo, cantidad, merma %]]]. Primero el pebre, que usan los platos.
const RECETAS_RESTAURANTE = [
  ['Pebre', 'produccion', 5, [['Tomate', 3, 10], ['Cebolla', 1.5, 10], ['Cilantro', 0.2, 25], ['Aceite vegetal', 0.3, 0]]],
  ['Lomo a lo pobre', 'venta', 1, [['Lomo vetado', 0.25, 10], ['Papas', 0.3, 20], ['Huevo', 2, 0], ['Cebolla', 0.15, 10], ['Aceite vegetal', 0.1, 0]]],
  ['Completo italiano', 'venta', 1, [['Pan de completo', 1, 0], ['Vienesa', 1, 0], ['Palta', 0.06, 30], ['Tomate', 0.04, 10], ['Mayonesa', 0.02, 0], ['Pebre', 0.02, 0]]],
  ['Hamburguesa clásica', 'venta', 1, [['Pan de hamburguesa', 1, 0], ['Carne molida', 0.18, 5], ['Queso laminado', 0.03, 0], ['Tomate', 0.03, 10], ['Pebre', 0.02, 0]]],
];

// Lo que agregan (+) o quitan (−) los modificadores por plato vendido: [opción, insumo, cantidad].
const MODIFICADORES_INSUMOS = [
  ['Palta', 'Palta', 0.05],
  ['Extra queso', 'Queso laminado', 0.03],
  ['Sin tomate', 'Tomate', -0.03],
  ['Sin mayonesa', 'Mayonesa', -0.02],
];

// Datos del emisor para conectar la facturación con la API_SII simulada (npm run api-sii:simulada).
const EMISOR = { direccion: 'Av. Demo 123', comuna: 'Santiago', ciudad: 'Santiago', actecos: [471100] };

async function llamar(metodo, ruta, { cuerpo, token } = {}) {
  const res = await fetch(`${API}${ruta}`, {
    method: metodo,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  const texto = await res.text();
  return { estado: res.status, cuerpo: texto ? JSON.parse(texto) : null };
}

function exigir(r, esperado, que) {
  if (r.estado !== esperado) throw new Error(`${que}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
  return r.cuerpo;
}

/** Crea los productos de la lista en la empresa del token, con stock inicial en cada sucursal. */
async function cargarProductos(token, lista) {
  const categorias = exigir(await llamar('GET', '/categorias', { token }), 200, 'Categorías');
  const sucursales = exigir(await llamar('GET', '/sucursales', { token }), 200, 'Sucursales');
  for (const [nombre, categoria, precio, codigo, tipo, unidad, stock, extra] of lista) {
    const producto = exigir(
      await llamar('POST', '/productos', {
        token,
        cuerpo: {
          nombre,
          categoriaId: categorias.find((c) => c.nombre === categoria)?.id,
          precio,
          tipo,
          unidad,
          codigosBarra: codigo ? [codigo] : [],
          stockMinimo: Math.ceil(stock / 5),
          costo: Math.round(precio * 0.6),
          ...extra,
        },
      }),
      201,
      `Producto ${nombre}`,
    );
    for (const sucursal of stock ? sucursales : []) {
      const cuerpo = { productoId: producto.id, sucursalId: sucursal.id, tipo: 'ingreso', cantidad: stock, costoUnitario: Math.round(precio * 0.6) };
      exigir(await llamar('POST', '/stock/movimientos', { token, cuerpo }), 201, `Stock de ${nombre}`);
    }
  }
}

/** Fotos de licencia libre para los productos de la demo que todavía no tienen. Autores y licencias: fotos-demo/creditos.json. */
async function cargarFotos(token) {
  const fotos = JSON.parse(readFileSync(new URL('./fotos-demo/creditos.json', import.meta.url), 'utf8'));
  const { datos } = exigir(await llamar('GET', '/productos?limite=200', { token }), 200, 'Productos');
  let n = 0;
  for (const p of datos) {
    const foto = fotos.find((f) => f.producto === p.nombre);
    if (!foto || p.foto) continue;
    const archivoBase64 = readFileSync(new URL(`./fotos-demo/${foto.archivo}`, import.meta.url)).toString('base64');
    exigir(await llamar('PUT', `/productos/${p.id}/foto`, { token, cuerpo: { archivoBase64 } }), 200, `Foto de ${p.nombre}`);
    n++;
  }
  return `${n} fotos`;
}

/** Ocho mesas con su QR, si el restaurante no tiene ninguna. */
async function cargarMesas(token) {
  if (exigir(await llamar('GET', '/mesas/configuracion', { token }), 200, 'Mesas').mesas.length) return 'ya tenía mesas';
  const [sucursal] = exigir(await llamar('GET', '/sucursales', { token }), 200, 'Sucursales');
  const nombres = ['1', '2', '3', '4', '5', '6', 'Terraza 1', 'Terraza 2'];
  exigir(await llamar('POST', '/mesas', { token, cuerpo: { sucursalId: sucursal.id, nombres } }), 201, 'Mesas');
  return `${nombres.length} mesas`;
}

/** Conecta la facturación con la API_SII configurada en la API (la simulada, en desarrollo). */
async function conectarFacturacion(token) {
  exigir(await llamar('PUT', '/facturacion/datos', { token, cuerpo: EMISOR }), 200, 'Datos del emisor');
  const conexion = await llamar('POST', '/facturacion/conectar', { token });
  return conexion.estado < 300 ? 'facturación conectada' : `facturación sin conectar: ${conexion.cuerpo?.mensaje ?? conexion.estado}`;
}

/** Token de la empresa con ese RUT, creándola si la dueña todavía no la tiene. Indica si es nueva. */
async function empresaDe(token, datos) {
  const yo = exigir(await llamar('GET', '/auth/yo', { token }), 200, 'Sesión');
  const rut = datos.rut.replace(/\./g, '');
  const existente = yo.empresas.find((e) => e.rut === rut);
  if (existente) {
    const cambio = exigir(await llamar('POST', '/auth/cambiar-empresa', { token, cuerpo: { tenantId: existente.id } }), 200, `Cambiar a ${datos.razonSocial}`);
    return { token: cambio.accessToken, nueva: false };
  }
  const creada = exigir(await llamar('POST', '/empresas', { token, cuerpo: datos }), 201, datos.razonSocial);
  return { token: creada.accessToken, nueva: true };
}

const sinProductos = async (token) => exigir(await llamar('GET', '/productos?limite=1', { token }), 200, 'Productos').total === 0;

/**
 * Recetas del restaurante (hito C8.2), idempotente: crea los insumos y los platos que falten, pasa a producto simple los
 * platos con receta que eran servicios (no tienen movimientos), guarda las recetas que no existan, los insumos de los
 * modificadores y una orden de producción de pebre terminada, si todavía no hay órdenes.
 */
async function cargarRecetas(token) {
  const productos = async () =>
    new Map(exigir(await llamar('GET', '/productos?limite=200&incluirInactivos=true', { token }), 200, 'Productos').datos.map((p) => [p.nombre, p]));
  const categorias = exigir(await llamar('GET', '/categorias', { token }), 200, 'Categorías');
  const grupos = exigir(await llamar('GET', '/modificadores', { token }), 200, 'Modificadores');
  let porNombre = await productos();

  const faltantes = INSUMOS_RESTAURANTE.filter(([nombre]) => !porNombre.has(nombre));
  if (faltantes.length) {
    const insumos = categorias.find((c) => c.nombre === 'Insumos')?.id;
    const sucursales = exigir(await llamar('GET', '/sucursales', { token }), 200, 'Sucursales');
    for (const [nombre, tipo, unidad, costo, stock] of faltantes) {
      const p = exigir(
        await llamar('POST', '/productos', { token, cuerpo: { nombre, categoriaId: insumos, precio: 0, tipo, unidad, costo, stockMinimo: Math.ceil(stock / 5) } }),
        201,
        `Insumo ${nombre}`,
      );
      for (const sucursal of stock ? sucursales : []) {
        const cuerpo = { productoId: p.id, sucursalId: sucursal.id, tipo: 'ingreso', cantidad: stock, costoUnitario: costo };
        exigir(await llamar('POST', '/stock/movimientos', { token, cuerpo }), 201, `Stock de ${nombre}`);
      }
    }
  }
  // Platos con receta: simples (un servicio no tiene receta). Los que falten se crean.
  for (const [nombre, modo] of RECETAS_RESTAURANTE) {
    if (modo !== 'venta') continue;
    const plato = porNombre.get(nombre);
    if (plato?.tipo === 'servicio') exigir(await llamar('PATCH', `/productos/${plato.id}`, { token, cuerpo: { tipo: 'simple' } }), 200, `Plato ${nombre}`);
    if (!plato) {
      const [, categoria, precio, deGrupos] = PRODUCTOS_RESTAURANTE.find(([n]) => n === nombre);
      const cuerpo = {
        nombre, categoriaId: categorias.find((c) => c.nombre === categoria)?.id, precio, tipo: 'simple', unidad: 'UN',
        gruposModificadores: deGrupos.map((g) => grupos.find((x) => x.nombre === g).id),
      };
      exigir(await llamar('POST', '/productos', { token, cuerpo }), 201, `Plato ${nombre}`);
    }
  }
  porNombre = await productos();

  let recetas = 0;
  for (const [nombre, modo, rendimiento, insumos] of RECETAS_RESTAURANTE) {
    const producto = porNombre.get(nombre);
    if (exigir(await llamar('GET', `/recetas/${producto.id}`, { token }), 200, `Receta de ${nombre}`).receta) continue;
    const cuerpo = { modo, rendimiento, insumos: insumos.map(([insumo, cantidad, mermaPct]) => ({ productoId: porNombre.get(insumo).id, cantidad, mermaPct })) };
    exigir(await llamar('PUT', `/recetas/${producto.id}`, { token, cuerpo }), 200, `Receta de ${nombre}`);
    recetas++;
  }

  const opciones = exigir(await llamar('GET', '/recetas/modificadores', { token }), 200, 'Modificadores con insumos');
  for (const [opcion, insumo, cantidad] of MODIFICADORES_INSUMOS) {
    const m = opciones.find((o) => o.nombre === opcion);
    if (!m || m.insumos.length) continue;
    const cuerpo = { insumos: [{ productoId: porNombre.get(insumo).id, cantidad }] };
    exigir(await llamar('PUT', `/recetas/modificadores/${m.id}`, { token, cuerpo }), 200, `Insumos de ${opcion}`);
  }

  // Una orden de 5 kg de pebre, terminada con algo más de tomate y 4,8 kg producidos: deja pebre en stock y una variación.
  let orden = 'ya había órdenes de producción';
  if (!exigir(await llamar('GET', '/produccion/ordenes', { token }), 200, 'Órdenes de producción').length) {
    const [sucursal] = exigir(await llamar('GET', '/sucursales', { token }), 200, 'Sucursales');
    const pebre = porNombre.get('Pebre').id;
    const o = exigir(await llamar('POST', '/produccion/ordenes', { token, cuerpo: { productoId: pebre, sucursalId: sucursal.id, cantidad: 5, nota: 'Pebre del día' } }), 201, 'Orden de pebre');
    const tomate = o.consumos.find((c) => c.producto.nombre === 'Tomate');
    const cuerpo = { cantidadProducida: 4.8, consumos: [{ productoId: tomate.producto.id, cantidadReal: Math.round(tomate.cantidadTeorica * 1.05 * 1000) / 1000 }] };
    exigir(await llamar('POST', `/produccion/ordenes/${o.id}/terminar`, { token, cuerpo }), 200, 'Terminar la orden de pebre');
    orden = 'una orden de pebre terminada';
  }
  return `${recetas} recetas nuevas, ${orden}`;
}

/** Fecha de Chile de hoy más n días, AAAA-MM-DD. */
const enDias = (n) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' });
const productosPorNombre = async (token) =>
  new Map(exigir(await llamar('GET', '/productos?limite=200', { token }), 200, 'Productos').datos.map((p) => [p.nombre, p]));

/** Minimarket: promociones, lotes por vencer y un traslado en camino. Solo si todavía no tiene listas de precios. */
async function cargarPreciosYBodega(token) {
  if (exigir(await llamar('GET', '/precios/listas', { token }), 200, 'Listas de precios').length) return 'ya tenía precios y bodega';
  const productos = await productosPorNombre(token);
  const id = (nombre) => productos.get(nombre).id;
  const categorias = exigir(await llamar('GET', '/categorias', { token }), 200, 'Categorías');
  const [matriz, plaza] = exigir(await llamar('GET', '/sucursales', { token }), 200, 'Sucursales');

  exigir(await llamar('POST', '/precios/listas', { token, cuerpo: { nombre: 'Convenio vecinos', ajustePorcentaje: -5, redondeo: 10 } }), 201, 'Lista de precios');
  exigir(await llamar('PUT', `/precios/productos/${id('Papas fritas 180 g')}/tramos`, { token, cuerpo: { tramos: [{ desde: 6, precio: 1690 }] } }), 200, 'Precio por cantidad');
  const promociones = [
    { nombre: 'Yogur 3x2', tipo: 'lleva_paga', lleva: 3, paga: 2, alcance: 'productos', productoIds: [id('Yogur frutilla 125 g')], desde: enDias(0) },
    { nombre: 'Viernes de bebidas', tipo: 'porcentaje', porcentaje: 15, alcance: 'categorias', categoriaIds: [categorias.find((c) => c.nombre === 'Bebidas').id], desde: enDias(0), dias: [5] },
    { nombre: 'Aceite en oferta', tipo: 'precio_fijo', precio: 2590, alcance: 'productos', productoIds: [id('Aceite maravilla 1 L')], desde: enDias(3), hasta: enDias(10) },
  ];
  for (const cuerpo of promociones) exigir(await llamar('POST', '/precios/promociones', { token, cuerpo }), 201, `Promoción ${cuerpo.nombre}`);

  // Lotes: uno que vence en días y otro con holgura, para que se vean la alerta y el orden de salida.
  const lotes = [
    ['Leche entera 1 L', 690, [['L-1187', 4, 18], ['L-1203', 45, 30]]],
    ['Yogur frutilla 125 g', 270, [['Y-0412', 2, 12], ['Y-0420', 20, 24]]],
  ];
  for (const [nombre, costoUnitario, partes] of lotes) {
    exigir(await llamar('PATCH', `/productos/${id(nombre)}`, { token, cuerpo: { controlLotes: true } }), 200, `Control de lotes de ${nombre}`);
    const cuerpo = {
      productoId: id(nombre), sucursalId: matriz.id, tipo: 'ingreso', costoUnitario, cantidad: partes.reduce((t, [, , n]) => t + n, 0),
      lotes: partes.map(([codigo, dias, cantidad]) => ({ codigo, vencimiento: enDias(dias), cantidad })),
    };
    exigir(await llamar('POST', '/stock/movimientos', { token, cuerpo }), 201, `Lotes de ${nombre}`);
  }
  if (!plaza) return '3 promociones y lotes';
  const traslado = { origenId: matriz.id, destinoId: plaza.id, enviar: true, permitirNegativo: true, nota: 'Reposición de la semana', lineas: [{ productoId: id('Fideos spaghetti 400 g'), cantidad: 12 }, { productoId: id('Azúcar granulada 1 kg'), cantidad: 10 }] };
  exigir(await llamar('POST', '/inventario/traslados', { token, cuerpo: traslado }), 201, 'Traslado');
  return '3 promociones, lotes y un traslado en camino';
}

/** Ferretería: lista mayorista y pedidos de una constructora, uno entregado en parte con guía. Solo si no tiene pedidos. */
async function cargarVentaEmpresas(token) {
  if (exigir(await llamar('GET', '/pedidos?limite=1', { token }), 200, 'Pedidos').total) return 'ya tenía pedidos';
  const clientes = exigir(await llamar('GET', '/clientes', { token }), 200, 'Clientes');
  const cliente = (clientes.datos ?? clientes).find((c) => c.razonSocial === 'Constructora Demo Ltda');
  if (!cliente) return 'sin pedidos (falta el cliente de la demo)';
  const productos = await productosPorNombre(token);
  const id = (nombre) => productos.get(nombre).id;
  const [sucursal] = exigir(await llamar('GET', '/sucursales', { token }), 200, 'Sucursales');
  let mayorista = exigir(await llamar('GET', '/precios/listas', { token }), 200, 'Listas de precios').find((l) => l.nombre === 'Mayorista');
  mayorista ??= exigir(await llamar('POST', '/precios/listas', { token, cuerpo: { nombre: 'Mayorista', ajustePorcentaje: -10, redondeo: 10 } }), 201, 'Lista mayorista');
  exigir(await llamar('PATCH', `/clientes/${cliente.id}`, { token, cuerpo: { listaPrecioId: mayorista.id, limiteCredito: 1_000_000, diasCredito: 30 } }), 200, 'Crédito de la constructora');

  const pedir = async (cuerpo) => {
    const p = exigir(await llamar('POST', '/pedidos', { token, cuerpo: { id: randomUUID(), sucursalId: sucursal.id, clienteId: cliente.id, condicion: 'credito', ...cuerpo } }), 201, 'Pedido');
    return exigir(await llamar('POST', `/pedidos/${p.id}/confirmar`, { token, cuerpo: {} }), 200, 'Confirmar pedido');
  };
  const obra = await pedir({
    ordenCliente: 'OC-4512', fechaEntrega: enDias(2), lineas: [{ productoId: id('Cemento 25 kg'), cantidad: 30 }, { productoId: id('Látex blanco 1 galón'), cantidad: 6 }],
  });
  await pedir({ ordenCliente: 'OC-4530', fechaEntrega: enDias(6), lineas: [{ productoId: id('Llave de paso 1/2"'), cantidad: 8 }] });
  const guia = {
    id: randomUUID(), lineas: [{ linea: 1, cantidad: 20 }], destino: { direccion: 'Calle Obra 45', comuna: 'Maipú', ciudad: 'Santiago' },
    // Con vehículo propio, la empresa que transporta es la misma ferretería.
    transporte: { categoria: 'autogestionado', transportista: { rut: FERRETERIA.rut }, chofer: { rut: '12.345.678-5', nombre: 'Pedro Demo' }, patente: 'BCDF12', fechaSalida: enDias(0) },
  };
  exigir(await llamar('POST', `/pedidos/${obra.id}/despachar`, { token, cuerpo: guia }), 201, 'Guía de despacho');
  return 'lista mayorista, 2 pedidos y una guía por facturar';
}

async function main() {
  const salud = await llamar('GET', '/salud').catch(() => null);
  if (salud?.estado !== 200) throw new Error(`La API no responde en ${API}. Iníciala con: npm run dev:api`);
  const resumen = [];

  // Minimarket: la empresa con que se registra la dueña. Si ya existe, se entra con sus credenciales.
  let token;
  const registro = await llamar('POST', '/auth/registro', { cuerpo: { empresa: MINIMARKET, usuario: { ...DUENA, password: CLAVE } } });
  if (registro.estado === 409) {
    token = exigir(await llamar('POST', '/auth/login', { cuerpo: { email: DUENA.email, password: CLAVE } }), 200, 'Login de la dueña').accessToken;
    resumen.push('Minimarket Demo SpA (ya existía)');
  } else {
    token = exigir(registro, 201, 'Registro del minimarket').accessToken;
    const roles = exigir(await llamar('GET', '/roles', { token }), 200, 'Roles');
    const rolCajero = roles.find((r) => r.nombre === 'Cajero');
    // El cajero nace con una contraseña temporal que debe cambiar al entrar: se hace aquí para que entre con CLAVE.
    const temporal = `${CLAVE}-temporal`;
    exigir(await llamar('POST', '/usuarios', { token, cuerpo: { ...CAJERO, password: temporal, rolId: rolCajero.id } }), 201, 'Cajero');
    const cajero = exigir(await llamar('POST', '/auth/login', { cuerpo: { email: CAJERO.email, password: temporal } }), 200, 'Login del cajero');
    exigir(
      await llamar('POST', '/auth/cambiar-clave', { token: cajero.accessToken, cuerpo: { actual: temporal, nueva: CLAVE } }),
      200,
      'Contraseña del cajero',
    );
    const plaza = exigir(
      await llamar('POST', '/sucursales', { token, cuerpo: { nombre: 'Local Plaza', direccion: 'Av. Demo 123', comuna: 'Santiago' } }),
      201,
      'Sucursal',
    );
    exigir(await llamar('POST', `/sucursales/${plaza.id}/cajas`, { token, cuerpo: { nombre: 'Caja 1', modoPos: 'rapido' } }), 201, 'Caja');
    await cargarProductos(token, PRODUCTOS);
    resumen.push(`Minimarket Demo SpA (${PRODUCTOS.length} productos, ${await conectarFacturacion(token)})`);
  }

  resumen.push(`minimarket: ${await cargarPreciosYBodega(token)}, ${await cargarFotos(token)}`);

  // Ferretería (POS en modo mesón, con cotizaciones).
  const ferreteria = await empresaDe(token, FERRETERIA);
  if (await sinProductos(ferreteria.token)) {
    await cargarProductos(ferreteria.token, PRODUCTOS_FERRETERIA);
    exigir(
      await llamar('POST', '/clientes', {
        token: ferreteria.token,
        cuerpo: { rut: '77.777.777-7', razonSocial: 'Constructora Demo Ltda', giro: 'Construcción', direccion: 'Calle Obra 45', comuna: 'Maipú', ciudad: 'Santiago' },
      }),
      201,
      'Cliente de la ferretería',
    );
    resumen.push(`Ferretería Demo Ltda (${PRODUCTOS_FERRETERIA.length} productos, un cliente, ${await conectarFacturacion(ferreteria.token)})`);
  } else {
    resumen.push('Ferretería Demo Ltda (ya tenía productos)');
  }

  resumen.push(`ferretería: ${await cargarVentaEmpresas(ferreteria.token)}, ${await cargarFotos(ferreteria.token)}`);

  // Restaurante (POS en modo restaurante, con modificadores, comandas y propina).
  const restaurante = await empresaDe(token, RESTAURANTE);
  if (await sinProductos(restaurante.token)) {
    const grupos = exigir(await llamar('GET', '/modificadores', { token: restaurante.token }), 200, 'Modificadores');
    const lista = PRODUCTOS_RESTAURANTE.map(([nombre, categoria, precio, deGrupos]) => [
      nombre, categoria, precio, null, RECETAS_RESTAURANTE.some(([n, modo]) => n === nombre && modo === 'venta') ? 'simple' : 'servicio', 'UN', 0,
      { gruposModificadores: deGrupos.map((g) => grupos.find((x) => x.nombre === g).id), esAlcohol: nombre.startsWith('Schop') },
    ]);
    await cargarProductos(restaurante.token, lista);
    resumen.push(`Restaurante Demo SpA (${lista.length} productos, ${await conectarFacturacion(restaurante.token)})`);
  } else {
    resumen.push('Restaurante Demo SpA (ya tenía productos)');
  }
  resumen.push(`recetas del restaurante: ${await cargarRecetas(restaurante.token)}`);
  resumen.push(`restaurante: ${await cargarMesas(restaurante.token)}, ${await cargarFotos(restaurante.token)}`);

  console.log(`Listo. Empresas: ${resumen.join('; ')}.`);
  console.log(`Usuarios: ${DUENA.email} (dueña) y ${CAJERO.email} (cajero del minimarket). La clave está en apps/api/scripts/seed-demo.mjs`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
