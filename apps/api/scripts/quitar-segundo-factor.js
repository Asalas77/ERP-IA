// Le quita el segundo factor a una persona que perdió su celular y sus códigos, cuando nadie puede hacerlo desde la app (por
// ejemplo, el único dueño). Cierra sus sesiones y queda en la auditoría de sus empresas.
// Uso: npm run quitar-segundo-factor -- correo@ejemplo.cl
// Usa MIGRATION_DATABASE_URL o DATABASE_URL; sin ninguna, la base embebida (con la API detenida).
const fs = require('fs');
const path = require('path');

function cargarEntorno() {
  const archivo = path.resolve(__dirname, '..', '.env');
  if (!fs.existsSync(archivo)) return;
  for (const linea of fs.readFileSync(archivo, 'utf8').split(/\r?\n/)) {
    const m = linea.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

async function conectar() {
  const url = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
  if (url) {
    const { Client } = require('pg');
    const c = new Client({ connectionString: url, application_name: 'erpia-quitar-segundo-factor' });
    await c.connect();
    return { q: async (sql, p) => (await c.query(sql, p)).rows, cerrar: () => c.end() };
  }
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite(process.env.PGLITE_DIR || path.resolve(__dirname, '..', '.pglite'));
  return { q: async (sql, p) => (await pg.query(sql, p)).rows, cerrar: () => pg.close() };
}

async function main() {
  cargarEntorno();
  const email = (process.argv[2] || '').trim().toLowerCase();
  if (!email) throw new Error('Indica el correo: npm run quitar-segundo-factor -- correo@ejemplo.cl');
  const { q, cerrar } = await conectar();
  try {
    await q('BEGIN');
    const [u] = await q('SELECT id FROM usuarios WHERE email = $1', [email]);
    if (!u) throw new Error('No hay una cuenta con ese correo');
    const borrados = await q('DELETE FROM segundos_factores WHERE usuario_id = $1 RETURNING usuario_id', [u.id]);
    if (!borrados.length) throw new Error('Esa persona no tiene segundo factor');
    await q('DELETE FROM equipos_confianza WHERE usuario_id = $1', [u.id]);
    await q('DELETE FROM pases_segundo_factor WHERE usuario_id = $1', [u.id]);
    await q('UPDATE sesiones_refresco SET revocado_en = now() WHERE usuario_id = $1 AND revocado_en IS NULL', [u.id]);
    await q('UPDATE usuarios SET version_token = version_token + 1 WHERE id = $1', [u.id]);
    for (const { tenant_id: tenant } of await q('SELECT tenant_id FROM membresias WHERE usuario_id = $1', [u.id])) {
      await q("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
      await q(
        `INSERT INTO audit_logs (tenant_id, actor_id, entidad, entidad_id, accion, cambios) VALUES ($1, NULL, 'usuario', $2, 'quitar_segundo_factor', '{"porInstalacion":true}')`,
        [tenant, u.id],
      );
    }
    await q('COMMIT');
    console.log('Listo: esa persona ya entra solo con su contraseña. Pídele que active el segundo factor otra vez.');
  } catch (e) {
    await q('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    await cerrar();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
