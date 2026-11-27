import * as fs from 'node:fs';
import * as path from 'node:path';

/** Carga apps/api/.env sin pisar las variables que ya vienen del entorno. */
export function cargarEntorno(archivo = path.resolve(__dirname, '..', '..', '.env')): void {
  if (!fs.existsSync(archivo)) return;
  for (const linea of fs.readFileSync(archivo, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(linea);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

/** Falla al iniciar si falta configuración obligatoria, en vez de fallar en la primera petición. */
export function validarEntorno(): void {
  const errores: string[] = [];
  for (const nombre of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET']) {
    if ((process.env[nombre] ?? '').length < 32) errores.push(`${nombre} debe tener al menos 32 caracteres`);
  }
  if (process.env.JWT_ACCESS_SECRET && process.env.JWT_ACCESS_SECRET === process.env.JWT_REFRESH_SECRET) {
    errores.push('JWT_ACCESS_SECRET y JWT_REFRESH_SECRET deben ser distintos');
  }
  if (process.env.NODE_ENV === 'production' && !process.env.DATABASE_URL) {
    errores.push('DATABASE_URL es obligatoria en producción');
  }
  if (errores.length) {
    throw new Error(`Configuración inválida (ver apps/api/.env.example):\n- ${errores.join('\n- ')}`);
  }
}

/** Costo de bcrypt. Las pruebas usan uno bajo para ser rápidas. */
export function costoBcrypt(): number {
  const n = Number(process.env.BCRYPT_COST ?? 12);
  return Number.isInteger(n) && n >= 4 && n <= 15 ? n : 12;
}
