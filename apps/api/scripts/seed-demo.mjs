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

const API = process.env.API_URL ?? 'http://localhost:3110/api';
const CLAVE = 'demo-erpia-2026';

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

// Restaurante: [nombre, categoría, precio, grupos de modificadores]. Son servicios: no llevan stock.
const PRODUCTOS_RESTAURANTE = [
  ['Hamburguesa clásica', 'Platos', 7990, ['Punto de la carne', 'Agregados', 'Sin']],
  ['Lomo a lo pobre', 'Platos', 11990, ['Punto de la carne']],
  ['Chorrillana para dos', 'Platos', 14990, ['Sin']],
  ['Ensalada César', 'Platos', 6490, ['Agregados']],
  ['Limonada menta jengibre', 'Bebidas', 2990, []],
  ['Bebida en lata', 'Bebidas', 1790, []],
  ['Schop 500 cc', 'Bebidas', 3490, []],
  ['Pie de limón', 'Postres', 3290, []],
  ['Leche asada', 'Postres', 2990, []],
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
    exigir(await llamar('POST', '/usuarios', { token, cuerpo: { ...CAJERO, password: CLAVE, rolId: rolCajero.id } }), 201, 'Cajero');
    const plaza = exigir(
      await llamar('POST', '/sucursales', { token, cuerpo: { nombre: 'Local Plaza', direccion: 'Av. Demo 123', comuna: 'Santiago' } }),
      201,
      'Sucursal',
    );
    exigir(await llamar('POST', `/sucursales/${plaza.id}/cajas`, { token, cuerpo: { nombre: 'Caja 1', modoPos: 'rapido' } }), 201, 'Caja');
    await cargarProductos(token, PRODUCTOS);
    resumen.push(`Minimarket Demo SpA (${PRODUCTOS.length} productos, ${await conectarFacturacion(token)})`);
  }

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

  // Restaurante (POS en modo restaurante, con modificadores, comandas y propina).
  const restaurante = await empresaDe(token, RESTAURANTE);
  if (await sinProductos(restaurante.token)) {
    const grupos = exigir(await llamar('GET', '/modificadores', { token: restaurante.token }), 200, 'Modificadores');
    const lista = PRODUCTOS_RESTAURANTE.map(([nombre, categoria, precio, deGrupos]) => [
      nombre, categoria, precio, null, 'servicio', 'UN', 0,
      { gruposModificadores: deGrupos.map((g) => grupos.find((x) => x.nombre === g).id) },
    ]);
    await cargarProductos(restaurante.token, lista);
    resumen.push(`Restaurante Demo SpA (${lista.length} productos, ${await conectarFacturacion(restaurante.token)})`);
  } else {
    resumen.push('Restaurante Demo SpA (ya tenía productos)');
  }

  console.log(`Listo. Empresas: ${resumen.join('; ')}.`);
  console.log(`Usuarios: ${DUENA.email} (dueña) y ${CAJERO.email} (cajero del minimarket). La clave está en apps/api/scripts/seed-demo.mjs`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
