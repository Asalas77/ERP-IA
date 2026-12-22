import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { validarEntorno } from '../src/comun/entorno';

const aleatorio = () => randomBytes(32).toString('base64');

const produccion = (extra: Record<string, string | undefined> = {}) => ({
  NODE_ENV: 'production',
  DATABASE_URL: 'postgres://erpia_app:x@db/erpia',
  JWT_ACCESS_SECRET: aleatorio(),
  JWT_REFRESH_SECRET: aleatorio(),
  FACTURACION_MASTER_KEY: aleatorio(),
  ...extra,
});

describe('validación del entorno al arrancar', () => {
  it('acepta una configuración de producción con secretos propios', () => {
    expect(() => validarEntorno(produccion())).not.toThrow();
  });

  it('en producción rechaza los secretos JWT de .env.example o que parecen de ejemplo', () => {
    expect(() => validarEntorno(produccion({ JWT_ACCESS_SECRET: 'desarrollo-access-cambiar-en-produccion-0001' }))).toThrow(
      /JWT_ACCESS_SECRET es un valor de ejemplo/,
    );
    expect(() => validarEntorno(produccion({ JWT_REFRESH_SECRET: 'desarrollo-refresh-cambiar-en-produccion-0002' }))).toThrow(
      /JWT_REFRESH_SECRET es un valor de ejemplo/,
    );
    for (const palabra of ['desarrollo', 'CAMBIAR', 'ejemplo']) {
      expect(() => validarEntorno(produccion({ JWT_ACCESS_SECRET: `${palabra}-${'x'.repeat(40)}` })), palabra).toThrow(/valor de ejemplo/);
    }
  });

  it('en producción exige FACTURACION_MASTER_KEY válida y que no sea la de pruebas', () => {
    expect(() => validarEntorno(produccion({ FACTURACION_MASTER_KEY: undefined }))).toThrow(/FACTURACION_MASTER_KEY es obligatoria/);
    expect(() => validarEntorno(produccion({ FACTURACION_MASTER_KEY: 'corta' }))).toThrow(/32 bytes/);
    expect(() => validarEntorno(produccion({ FACTURACION_MASTER_KEY: Buffer.alloc(32, 7).toString('base64') }))).toThrow(
      /FACTURACION_MASTER_KEY es un valor de ejemplo/,
    );
  });

  it('junta todos los errores en un solo mensaje claro', () => {
    try {
      validarEntorno(produccion({ JWT_ACCESS_SECRET: 'desarrollo-access-cambiar-en-produccion-0001', FACTURACION_MASTER_KEY: undefined, DATABASE_URL: undefined }));
      expect.unreachable();
    } catch (e) {
      const mensaje = (e as Error).message;
      expect(mensaje).toMatch(/^Configuración inválida/);
      expect(mensaje).toContain('JWT_ACCESS_SECRET');
      expect(mensaje).toContain('FACTURACION_MASTER_KEY');
      expect(mensaje).toContain('DATABASE_URL');
      expect(mensaje).toContain('randomBytes(32)');
    }
  });

  it('fuera de producción sigue aceptando los secretos de desarrollo y sin clave maestra', () => {
    expect(() =>
      validarEntorno({
        NODE_ENV: 'development',
        JWT_ACCESS_SECRET: 'desarrollo-access-cambiar-en-produccion-0001',
        JWT_REFRESH_SECRET: 'desarrollo-refresh-cambiar-en-produccion-0002',
      }),
    ).not.toThrow();
    expect(() => validarEntorno({ JWT_ACCESS_SECRET: 'corto', JWT_REFRESH_SECRET: 'x'.repeat(40) })).toThrow(/al menos 32/);
  });
});
