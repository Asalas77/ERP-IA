// Regenera docs/integraciones/openapi-integracion.json desde el código (la prueba documentacion-integracion lo compara).
// Uso: npm run docs:integracion
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const api = fileURLToPath(new URL('..', import.meta.url));
const r = spawnSync('npx', ['vitest', 'run', 'test/documentacion-integracion.test.ts'], {
  cwd: api,
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, ACTUALIZAR_DOCS: '1' },
});
process.exit(r.status ?? 1);
