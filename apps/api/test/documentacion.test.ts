import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { documentoApi } from '../src/comun/documentacion';
import { Contexto, crearContexto } from './harness';

type Operacion = Record<string, any>;

describe('documentación OpenAPI', () => {
  let ctx: Contexto;
  let operaciones: Array<{ metodo: string; ruta: string; op: Operacion }>;
  let doc: ReturnType<typeof documentoApi>;

  beforeAll(async () => {
    ctx = await crearContexto();
    doc = documentoApi(ctx.app);
    operaciones = Object.entries(doc.paths).flatMap(([ruta, item]) =>
      Object.entries(item as Record<string, Operacion>).map(([metodo, op]) => ({ metodo, ruta, op })),
    );
  });
  afterAll(() => ctx.cerrar());

  it('documenta todas las rutas, cada una con su forma de acceso y una etiqueta', () => {
    // Tantas operaciones como manejadores @Get/@Post/@Put/@Patch/@Delete hay en el código.
    const src = join(__dirname, '../src');
    const manejadores = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.ts'))
      .reduce((n, f) => n + (readFileSync(join(src, f), 'utf8').match(/^\s+@(Get|Post|Put|Patch|Delete)\(/gm)?.length ?? 0), 0);
    expect(operaciones.length).toBe(manejadores);
    const sinAcceso = operaciones.filter((o) => !o.op['x-acceso']).map((o) => `${o.metodo} ${o.ruta}`);
    expect(sinAcceso).toEqual([]);
    expect(operaciones.filter((o) => !o.op.tags?.length).map((o) => `${o.metodo} ${o.ruta}`)).toEqual([]);
  });

  it('cada ruta que recibe un cuerpo JSON trae el esquema que la valida', () => {
    const sinEsquema = operaciones
      .filter((o) => o.op.requestBody)
      .filter((o) => {
        const esquema = o.op.requestBody.content?.['application/json']?.schema;
        return !esquema || (!esquema.type && !esquema.anyOf && !esquema.oneOf && !esquema.allOf);
      })
      .map((o) => `${o.metodo} ${o.ruta}`);
    expect(sinEsquema).toEqual([]);
    expect(operaciones.filter((o) => o.op.requestBody).length).toBeGreaterThan(90);
  });

  it('traduce el acceso a seguridad y lo explica en la descripción', () => {
    const op = (metodo: string, ruta: string) => operaciones.find((o) => o.metodo === metodo && o.ruta === ruta)!.op;
    expect(op('post', '/api/auth/login').security).toEqual([]);
    expect(op('post', '/api/auth/login').requestBody.content['application/json'].schema).toMatchObject({
      type: 'object',
      properties: { email: expect.any(Object), password: expect.any(Object) },
    });

    const cuenta = op('post', '/api/tesoreria/cuentas');
    expect(cuenta.security).toEqual([{ sesion: [] }]);
    expect(cuenta.description).toContain('`tesoreria.gestionar`');
    expect(cuenta.requestBody.content['application/json'].schema.required).toEqual(expect.arrayContaining(['nombre']));

    const integracion = operaciones.find((o) => o.ruta.startsWith('/api/integracion/v1/') && o.ruta !== '/api/integracion/v1/webhooks')!.op;
    expect(integracion.security).toEqual([{ llave: [] }]);

    const movimientos = op('get', '/api/tesoreria/cuentas/{id}/movimientos');
    expect(movimientos.parameters.map((p: any) => `${p.in}:${p.name}`)).toEqual(expect.arrayContaining(['path:id', 'query:desde', 'query:hasta']));
  });
});
