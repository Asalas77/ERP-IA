// Datos de demostración para desarrollo local. Llama a la API en marcha (npm run dev:api).
// Uso: npm run seed:demo        (otra URL: API_URL=http://localhost:3100/api npm run seed:demo)
//
// Credenciales SOLO para desarrollo local, nunca para un ambiente real:
//   dueña:   duena@demo.erpia.test   (dueña de las dos empresas)
//   cajero:  cajero@demo.erpia.test  (cajero en el minimarket)
//   clave de ambos: la constante CLAVE de abajo
// Para probar el registro desde la web: RUT 33.333.333-3, correo registro@demo.erpia.test y la misma CLAVE.
// Los RUT son de prueba (11.111.111-1, 22.222.222-2, 33.333.333-3): válidos en formato, no de empresas reales.

const API = process.env.API_URL ?? 'http://localhost:3100/api';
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

async function main() {
  const salud = await llamar('GET', '/salud').catch(() => null);
  if (salud?.estado !== 200) throw new Error(`La API no responde en ${API}. Iníciala con: npm run dev:api`);

  const registro = await llamar('POST', '/auth/registro', { cuerpo: { empresa: MINIMARKET, usuario: { ...DUENA, password: CLAVE } } });
  if (registro.estado === 409) {
    console.log('Los datos de demostración ya existen. Las credenciales están al inicio de apps/api/scripts/seed-demo.mjs');
    return;
  }
  const { accessToken } = exigir(registro, 201, 'Registro del minimarket');

  const roles = exigir(await llamar('GET', '/roles', { token: accessToken }), 200, 'Roles');
  const rolCajero = roles.find((r) => r.nombre === 'Cajero');
  exigir(await llamar('POST', '/usuarios', { token: accessToken, cuerpo: { ...CAJERO, password: CLAVE, rolId: rolCajero.id } }), 201, 'Cajero');

  const plaza = exigir(
    await llamar('POST', '/sucursales', { token: accessToken, cuerpo: { nombre: 'Local Plaza', direccion: 'Av. Demo 123', comuna: 'Santiago' } }),
    201,
    'Sucursal',
  );
  exigir(await llamar('POST', `/sucursales/${plaza.id}/cajas`, { token: accessToken, cuerpo: { nombre: 'Caja 1', modoPos: 'rapido' } }), 201, 'Caja');

  exigir(await llamar('POST', '/empresas', { token: accessToken, cuerpo: FERRETERIA }), 201, 'Ferretería');

  console.log('Listo. Empresas: Minimarket Demo SpA y Ferretería Demo Ltda.');
  console.log(`Usuarios: ${DUENA.email} (dueña) y ${CAJERO.email} (cajero). La clave está en apps/api/scripts/seed-demo.mjs`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
