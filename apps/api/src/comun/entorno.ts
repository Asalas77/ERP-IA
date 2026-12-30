import * as fs from 'node:fs';
import * as path from 'node:path';
import { urlWeb } from '../correo/correo.service';

/** Carga apps/api/.env sin pisar las variables que ya vienen del entorno. */
export function cargarEntorno(archivo = path.resolve(__dirname, '..', '..', '.env')): void {
  if (!fs.existsSync(archivo)) return;
  for (const linea of fs.readFileSync(archivo, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(linea);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

/** Secretos de apps/api/.env.example: sirven solo para desarrollo. */
const SECRETOS_DE_EJEMPLO = new Set([
  'desarrollo-access-cambiar-en-produccion-0001',
  'desarrollo-refresh-cambiar-en-produccion-0002',
]);
/** Palabras que delatan un secreto de ejemplo o de desarrollo. */
const PALABRAS_DE_EJEMPLO = ['desarrollo', 'cambiar', 'ejemplo', 'prueba', 'changeme', 'secret'];

/** ¿El secreto JWT parece de ejemplo? */
export function secretoDeEjemplo(valor: string): boolean {
  const v = valor.toLowerCase();
  return SECRETOS_DE_EJEMPLO.has(valor) || PALABRAS_DE_EJEMPLO.some((p) => v.includes(p));
}

/** ¿La clave maestra (base64) es de ejemplo: todos sus bytes iguales (como la de las pruebas) o muy repetitiva? */
export function claveMaestraDeEjemplo(valor: string): boolean {
  const bytes = Buffer.from(valor, 'base64');
  return new Set(bytes).size < 8;
}

/** Falla al iniciar si falta configuración obligatoria, en vez de fallar en la primera petición. */
export function validarEntorno(entorno: NodeJS.ProcessEnv = process.env): void {
  const errores: string[] = [];
  const produccion = entorno.NODE_ENV === 'production';
  for (const nombre of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET']) {
    const valor = entorno[nombre] ?? '';
    if (valor.length < 32) errores.push(`${nombre} debe tener al menos 32 caracteres`);
    else if (produccion && secretoDeEjemplo(valor)) {
      errores.push(`${nombre} es un valor de ejemplo o de desarrollo: genera uno propio para producción`);
    }
  }
  if (entorno.JWT_ACCESS_SECRET && entorno.JWT_ACCESS_SECRET === entorno.JWT_REFRESH_SECRET) {
    errores.push('JWT_ACCESS_SECRET y JWT_REFRESH_SECRET deben ser distintos');
  }
  if (produccion && !entorno.DATABASE_URL) {
    errores.push('DATABASE_URL es obligatoria en producción');
  }
  if (produccion) {
    const clave = entorno.FACTURACION_MASTER_KEY ?? '';
    if (!clave) errores.push('FACTURACION_MASTER_KEY es obligatoria en producción (32 bytes en base64)');
    else if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clave) || Buffer.from(clave, 'base64').length !== 32) {
      errores.push('FACTURACION_MASTER_KEY debe tener exactamente 32 bytes en base64');
    } else if (claveMaestraDeEjemplo(clave)) {
      errores.push('FACTURACION_MASTER_KEY es un valor de ejemplo o de pruebas: genera una al azar para producción');
    }
  }
  if (entorno.REGISTRO && !['abierto', 'cerrado'].includes(entorno.REGISTRO)) errores.push('REGISTRO debe ser abierto o cerrado');
  if (entorno.SMTP_URL) {
    if (!/^smtps?:\/\/[^/]/i.test(entorno.SMTP_URL)) errores.push('SMTP_URL debe ser smtp://usuario:clave@servidor:puerto (o smtps://)');
    if (!entorno.CORREO_REMITENTE) errores.push('Con SMTP_URL también hace falta CORREO_REMITENTE');
    const web = urlWeb(entorno);
    if (!/^https?:\/\//i.test(web)) errores.push('Con SMTP_URL también hace falta WEB_URL (o CORS_ORIGIN): los correos llevan enlaces a la web');
    else if (produccion && !/^https:/i.test(web)) errores.push('WEB_URL debe ser https en producción: los enlaces de los correos dan acceso a la cuenta');
  }
  if (errores.length) {
    throw new Error(
      `Configuración inválida (ver apps/api/.env.example). Genera secretos con: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"\n- ${errores.join('\n- ')}`,
    );
  }
}

/** Minutos que sirve el enlace para recuperar la contraseña (60; entre 5 y un día). */
export function minutosRecuperacion(): number {
  const n = Number(process.env.RECUPERACION_MINUTOS || 60);
  return Number.isInteger(n) && n >= 5 && n <= 1440 ? n : 60;
}

/** ¿Cualquiera puede crear su empresa desde la pantalla de ingreso? Con REGISTRO=cerrado, no. */
export const registroAbierto = () => process.env.REGISTRO !== 'cerrado';

/** Costo de bcrypt. Las pruebas usan uno bajo para ser rápidas. */
export function costoBcrypt(): number {
  const n = Number(process.env.BCRYPT_COST ?? 12);
  return Number.isInteger(n) && n >= 4 && n <= 15 ? n : 12;
}
