// Aplica las migraciones pendientes de infra/db/migrations con el dueño del esquema (MIGRATION_DATABASE_URL).
// El rol erpia_app debe existir antes: lo crea infra/db/00-roles.sql (Docker o setup-local.ps1).
// En modo embebido (sin DATABASE_URL) no hace falta: la API aplica las migraciones al iniciar.
// Uso: npm run migrate
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

function cargarEntorno() {
  const archivo = path.resolve(__dirname, '..', '.env');
  if (!fs.existsSync(archivo)) return;
  for (const linea of fs.readFileSync(archivo, 'utf8').split(/\r?\n/)) {
    const m = linea.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

async function main() {
  cargarEntorno();
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error('Falta MIGRATION_DATABASE_URL en apps/api/.env');
  const dir = path.resolve(__dirname, '..', '..', '..', 'infra', 'db', 'migrations');
  const archivos = fs.readdirSync(dir).filter((f) => /^\d+_.+\.sql$/.test(f)).sort();

  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (nombre text PRIMARY KEY, aplicada_en timestamptz NOT NULL DEFAULT now())');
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
    await c.end();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
