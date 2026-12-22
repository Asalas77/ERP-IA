// Aplica las migraciones pendientes de infra/db/migrations con el dueño del esquema (MIGRATION_DATABASE_URL).
// El rol erpia_app debe existir antes: lo crea infra/db/00-roles.sql (Docker o setup-local.ps1) o, en producción,
// infra/db/prod/01-roles.sh.
// En modo embebido (sin DATABASE_URL) no hace falta: la API aplica las migraciones al iniciar.
// Uso: npm run migrate
//
// Seguro con varias instancias: toma un candado consultivo (pg_advisory_lock), así dos procesos no migran a la vez; el
// segundo espera y, cuando entra, ya no encuentra pendientes. Cada migración corre en su propia transacción.
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

/** Debe coincidir con CANDADO_MIGRACIONES de src/comun/db.service.ts. */
const CANDADO_MIGRACIONES = 72011001;

function cargarEntorno() {
  const archivo = path.resolve(__dirname, '..', '.env');
  if (!fs.existsSync(archivo)) return;
  for (const linea of fs.readFileSync(archivo, 'utf8').split(/\r?\n/)) {
    const m = linea.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

/** Orden lexicográfico por nombre: "019_" < "019a_" < "019b_" < "020_". Igual que listarMigraciones() de la API. */
function ordenarMigraciones(archivos) {
  return archivos.filter((f) => /^\d+[a-z]?_.+\.sql$/.test(f)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

async function main() {
  cargarEntorno();
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error('Falta MIGRATION_DATABASE_URL (variable de entorno o apps/api/.env)');
  const dir = path.resolve(__dirname, '..', '..', '..', 'infra', 'db', 'migrations');
  const archivos = ordenarMigraciones(fs.readdirSync(dir));

  const c = new Client({ connectionString: url, application_name: 'erpia-migraciones' });
  await c.connect();
  try {
    console.log('Esperando el candado de migraciones...');
    await c.query('SELECT pg_advisory_lock($1)', [CANDADO_MIGRACIONES]);
    await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (nombre text PRIMARY KEY, aplicada_en timestamptz NOT NULL DEFAULT now())');
    // La API (erpia_app) lee esta tabla en /api/salud/lista para saber si hay migraciones pendientes.
    await c.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erpia_app') THEN GRANT SELECT ON schema_migrations TO erpia_app; END IF;
    END $$`);
    // Se leen después de tomar el candado: si otra instancia migró mientras esperábamos, ya no aparecen pendientes.
    const hechas = new Set((await c.query('SELECT nombre FROM schema_migrations')).rows.map((r) => r.nombre));
    let aplicadas = 0;
    for (const archivo of archivos) {
      if (hechas.has(archivo)) continue;
      process.stdout.write(`-> ${archivo} ... `);
      await c.query('BEGIN');
      try {
        await c.query(fs.readFileSync(path.join(dir, archivo), 'utf8'));
        await c.query('INSERT INTO schema_migrations (nombre) VALUES ($1)', [archivo]);
        await c.query('COMMIT');
        console.log('ok');
        aplicadas++;
      } catch (e) {
        await c.query('ROLLBACK');
        console.log('ERROR');
        throw e;
      }
    }
    console.log(aplicadas ? `${aplicadas} migración(es) aplicada(s).` : 'Sin migraciones pendientes.');
  } finally {
    // Cerrar la conexión libera también el candado; el unlock explícito es por claridad.
    await c.query('SELECT pg_advisory_unlock($1)', [CANDADO_MIGRACIONES]).catch(() => undefined);
    await c.end();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
