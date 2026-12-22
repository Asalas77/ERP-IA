// Corre la suite de la API contra un PostgreSQL real en vez de PGlite.
//
// - Con PRUEBAS_DATABASE_URL definida (URL de superusuario), la usa tal cual: cada archivo de prueba crea su propia base
//   erpia_prueba_<azar>, aplica infra/db y la borra al terminar.
// - Sin ella, levanta un contenedor Docker desechable (postgres:17-alpine en el puerto 5444, como el job de CI), corre
//   las pruebas y lo borra. PRUEBAS_PG_IMAGEN y PRUEBAS_PG_PUERTO cambian la imagen y el puerto.
//
// Uso: npm run test:postgres [-- archivos o filtros de vitest]
import { spawnSync } from 'node:child_process';

const argumentos = process.argv.slice(2);
const vitest = (env) =>
  spawnSync('npx', ['vitest', 'run', ...argumentos], { stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, ...env } }).status ?? 1;

if (process.env.PRUEBAS_DATABASE_URL) process.exit(vitest({}));

const imagen = process.env.PRUEBAS_PG_IMAGEN ?? 'postgres:17-alpine';
const puerto = process.env.PRUEBAS_PG_PUERTO ?? '5444';
const nombre = `erpia-pg-pruebas-${process.pid}`;
const clave = 'pruebas';
const docker = (...args) => spawnSync('docker', args, { encoding: 'utf8' });

const inicio = docker('run', '-d', '--rm', '--name', nombre, '-e', `POSTGRES_PASSWORD=${clave}`, '-p', `${puerto}:5432`, imagen);
if (inicio.status !== 0) {
  console.error(`No se pudo iniciar PostgreSQL en Docker:\n${inicio.stderr}`);
  process.exit(1);
}

let codigo = 1;
try {
  // pg_isready por TCP: durante la inicialización del contenedor Postgres escucha solo en el socket local.
  let listo = false;
  for (let i = 0; i < 120 && !listo; i++) {
    listo = docker('exec', nombre, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres').status === 0;
    if (!listo) await new Promise((r) => setTimeout(r, 500));
  }
  if (!listo) throw new Error('PostgreSQL no quedó listo en 60 segundos');
  console.log(`PostgreSQL ${imagen} listo en el puerto ${puerto}.`);
  codigo = vitest({ PRUEBAS_DATABASE_URL: `postgres://postgres:${clave}@127.0.0.1:${puerto}/postgres` });
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
} finally {
  docker('rm', '-f', nombre);
}
process.exit(codigo);
