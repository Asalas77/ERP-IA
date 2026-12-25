// Verificación manual del RUT de una empresa, para quien administra la instalación. Hace falta cuando la empresa ya existía
// en API_SII (por ejemplo, porque la usa otro sistema) o cuando dos personas registraron el mismo RUT.
// Antes de verificar, revisa los antecedentes de quien lo pide (por ejemplo, la carpeta tributaria y su cédula).
// Usa MIGRATION_DATABASE_URL (dueño del esquema), de una variable de entorno o de apps/api/.env.
//
//   npm run verificar-rut -- 76.086.428-5                  lista las empresas registradas con ese RUT
//   npm run verificar-rut -- 76.086.428-5 --empresa <id>   lo deja verificado para esa; las demás dejan de facturar
//   npm run verificar-rut -- 76.086.428-5 --quitar <id>    deshace una verificación equivocada
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import pg from 'pg';

// Con import, el paquete apunta a su código fuente (para Vite); con require, a dist.
const dominio = createRequire(import.meta.url)('@erpia/dominio');

const MENSAJES = {
  verificado: 'RUT verificado. Las otras empresas con el mismo RUT dejaron de facturar.',
  ya_verificado: 'El RUT ya estaba verificado para esa empresa.',
  de_otra: 'El RUT está verificado para otra empresa. Si fue un error, quítaselo primero con --quitar.',
};

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { empresa: { type: 'string' }, quitar: { type: 'string' } } });
  const rut = dominio.parsearRut(positionals[0] ?? '');
  if (!rut) throw new Error('Indica un RUT válido. Ejemplo: npm run verificar-rut -- 76.086.428-5');
  if (values.empresa && values.quitar) throw new Error('Usa --empresa o --quitar, no los dos');

  const env = fileURLToPath(new URL('../.env', import.meta.url));
  if (existsSync(env)) process.loadEnvFile(env);
  if (!process.env.MIGRATION_DATABASE_URL) throw new Error('Falta MIGRATION_DATABASE_URL (variable de entorno o apps/api/.env)');

  const c = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL, application_name: 'erpia-verificar-rut' });
  await c.connect();
  try {
    const { rows } = await c.query(
      `SELECT id, razon_social, creado_en, facturacion_activa, rut_verificado_en, rut_verificado_por FROM tenants WHERE rut = $1 ORDER BY creado_en`,
      [rut.cuerpo],
    );
    if (!rows.length) throw new Error(`No hay empresas registradas con el RUT ${dominio.formatearRut(rut)}`);
    const id = values.empresa ?? values.quitar;
    if (!id) {
      for (const e of rows) {
        // membresias tiene RLS también para el dueño del esquema: se lee desde cada empresa.
        await c.query(`SELECT set_config('app.tenant_id', $1, false)`, [e.id]);
        const duenos = await c.query(
          `SELECT u.email FROM membresias m JOIN roles r ON r.id = m.rol_id JOIN usuarios u ON u.id = m.usuario_id WHERE m.tenant_id = $1 AND r.es_dueno ORDER BY u.email`,
          [e.id],
        );
        console.log(`${e.id}  ${e.razon_social}`);
        console.log(`  creada el ${e.creado_en.toLocaleDateString('es-CL')} · dueño: ${duenos.rows.map((d) => d.email).join(', ') || 'sin dueño'}`);
        console.log(`  ${e.rut_verificado_en ? `RUT verificado (${e.rut_verificado_por})` : 'RUT sin verificar'} · ${e.facturacion_activa ? 'factura' : 'no factura'}`);
      }
      return;
    }
    if (!rows.some((e) => e.id === id)) throw new Error('Esa empresa no tiene ese RUT. Ejecuta el comando sin opciones para ver la lista');
    if (values.quitar) {
      const r = await c.query(`SELECT quitar_verificacion_rut($1) AS ok`, [id]);
      console.log(r.rows[0].ok ? 'Verificación retirada: la empresa dejó de facturar.' : 'Esa empresa no tenía el RUT verificado.');
      return;
    }
    const { resultado } = (await c.query(`SELECT verificar_rut($1, 'operador') AS resultado`, [id])).rows[0];
    console.log(MENSAJES[resultado] ?? resultado);
    if (resultado === 'de_otra') process.exitCode = 1;
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
