import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { documentoIntegracion, EVENTOS_ENTRANTES, EVENTOS_SALIENTES, PREFIJO_INTEGRACION } from '../src/integracion/documentacion-integracion';
import { firmar } from '../src/integracion/outbox.service';
import { EVENTOS, NOMBRES_EVENTOS } from '../src/integracion/eventos';
import { CLAVES_PERMISOS_INTEGRACION, PERMISOS_INTEGRACION } from '../src/integracion/permisos';
import { WebhooksService } from '../src/integracion/webhooks.service';
import { Contexto, crearContexto } from './harness';

/*
 * La documentación de integración es lo que leen los equipos de otros sistemas: estas pruebas fallan si se desfasa del
 * código. Para regenerar el archivo publicado: npm run docs:integracion.
 */

const RAIZ = join(__dirname, '../../..');
const ARCHIVO = join(RAIZ, 'docs/integraciones/openapi-integracion.json');
const GUIA = join(RAIZ, 'docs/integraciones/guia-api.md');

/** Vector de prueba de la firma; la guía lo muestra para que cada equipo pruebe su implementación. */
const VECTOR = {
  secreto: 'whsec_ejemplo_no_usar',
  timestamp: 1765400000,
  cuerpo:
    '{"id":"evt_ejemplo_1","evento":"cliente.guardado","empresa":{"rut":"76.123.456-0"},"creadoEn":"2025-12-10T21:33:20.000Z","datos":{"rut":"12.345.678-5","razonSocial":"Comercial Ejemplo SpA"}}',
  firma: 'v1=d44e6fcf87b218c511e8138e4b1e21c9df47a1ab4f9dc1d6a678d4b167845733',
};

describe('documentación de la API de integración', () => {
  let ctx: Contexto;
  let doc: Record<string, any>;

  beforeAll(async () => {
    ctx = await crearContexto();
    doc = JSON.parse(JSON.stringify(documentoIntegracion(ctx.app)));
  });
  afterAll(() => ctx.cerrar());

  it('trae solo las rutas de integración, cada una con su respuesta, sus errores y un resumen', () => {
    const rutas = Object.keys(doc.paths);
    expect(Object.values<Record<string, unknown>>(doc.paths).reduce((n, item) => n + Object.keys(item).length, 0)).toBeGreaterThanOrEqual(10);
    expect(rutas.every((r) => r.startsWith(PREFIJO_INTEGRACION))).toBe(true);
    for (const [ruta, item] of Object.entries<Record<string, any>>(doc.paths)) {
      for (const [metodo, op] of Object.entries<any>(item)) {
        const nombre = `${metodo} ${ruta}`;
        expect(op.summary, nombre).toBeTruthy();
        // Las que entregan un archivo (la foto, el PDF) dicen de qué tipo; las demás, la forma de su respuesta.
        const contenido = op.responses['200']?.content ?? {};
        if (/\/(foto|pdf)$/.test(ruta)) expect(Object.values<any>(contenido).map((c) => c.schema.format), nombre).toContain('binary');
        else expect(contenido['application/json']?.schema?.type, nombre).toBe('object');
        // Toda escritura con llave lleva Idempotency-Key, menos la simulación, que no guarda nada.
        if (metodo !== 'get' && !/\/(webhooks|simular)$/.test(ruta)) expect(op.parameters?.map((p: any) => p.name), nombre).toContain('Idempotency-Key');
        expect(op.responses['401'], nombre).toBeTruthy();
      }
    }
    const guardar = doc.paths[`${PREFIJO_INTEGRACION}/clientes/por-rut/{rut}`].put;
    expect(guardar.parameters.map((p: any) => `${p.in}:${p.name}`)).toEqual(expect.arrayContaining(['header:Idempotency-Key', 'path:rut']));
    expect(guardar.requestBody.content['application/json'].schema.required).toEqual(expect.arrayContaining(['razonSocial', 'externoId']));
    const webhook = doc.paths[`${PREFIJO_INTEGRACION}/webhooks`].post;
    expect(webhook.security).toEqual([]);
    expect(webhook.parameters.filter((p: any) => p.in === 'header').map((p: any) => p.name)).toHaveLength(6);
  });

  it('lista los mismos permisos y eventos que el código', () => {
    expect(doc['x-permisos'].map((p: any) => p.clave)).toEqual(PERMISOS_INTEGRACION.map((p) => p.clave));

    // Entrantes: los manejadores registrados en WebhooksService.
    const aceptados = ctx.app.get(WebhooksService).eventosAceptados();
    const documentados = Object.entries(EVENTOS_ENTRANTES).flatMap(([evento, e]) => e.sistemas.map((s) => `${s}:${evento}`)).sort();
    expect(documentados).toEqual(aceptados);

    // Salientes: todo evento del catálogo se avisa en alguna parte del código (los nombres los revisa TypeScript).
    const src = join(__dirname, '../src');
    const avisados = new Set<string>();
    for (const f of readdirSync(src, { recursive: true }) as string[]) {
      if (!f.endsWith('.ts')) continue;
      const codigo = readFileSync(join(src, f), 'utf8');
      for (const m of codigo.matchAll(/anotarEvento\(\s*q, '([a-z_.]+)'/g)) avisados.add(m[1]);
      for (const m of codigo.matchAll(/evento: '(ping)'/g)) avisados.add(m[1]);
      if (!f.endsWith('anotar.ts') && codigo.includes('anotarStock(q')) avisados.add('stock.cambiado');
    }
    expect([...avisados].sort()).toEqual(Object.keys(EVENTOS_SALIENTES).sort());
    expect(NOMBRES_EVENTOS.filter((e) => !CLAVES_PERMISOS_INTEGRACION.includes(EVENTOS[e].permiso))).toEqual([]);
    expect(Object.keys(doc['x-webhooks'].salientes).sort()).toEqual(Object.keys(EVENTOS_SALIENTES).sort());
  });

  it('el vector de firma de la guía es correcto', () => {
    expect(firmar(VECTOR.secreto, VECTOR.timestamp, VECTOR.cuerpo)).toBe(VECTOR.firma);
    const guia = readFileSync(GUIA, 'utf8');
    for (const v of [VECTOR.secreto, String(VECTOR.timestamp), VECTOR.cuerpo, VECTOR.firma]) expect(guia).toContain(v);
  });

  it('el archivo publicado está al día con el código', () => {
    const generado = `${JSON.stringify(doc, null, 2)}\n`;
    if (process.env.ACTUALIZAR_DOCS === '1') {
      mkdirSync(dirname(ARCHIVO), { recursive: true });
      writeFileSync(ARCHIVO, generado);
    }
    expect(readFileSync(ARCHIVO, 'utf8').replace(/\r\n/g, '\n'), 'Ejecuta npm run docs:integracion').toBe(generado);
  });
});
