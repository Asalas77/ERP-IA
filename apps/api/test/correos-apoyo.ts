import { inflateSync } from 'node:zlib';
import { vi } from 'vitest';
import { type CorreoEmpresa, CorreoService } from '../src/correo/correo.service';
import type { Contexto } from './harness';

/** Reemplaza el servidor de correo por una lista: en las pruebas nunca sale un correo de verdad. */
export function correoFalso(ctx: Contexto) {
  vi.stubEnv('SMTP_URL', 'smtp://127.0.0.1:1');
  vi.stubEnv('CORREO_REMITENTE', 'ERP-IA <no-responder@prueba.test>');
  vi.stubEnv('WEB_URL', 'https://erp.prueba.test');
  const enviados: CorreoEmpresa[] = [];
  const entregar = vi.spyOn(ctx.app.get(CorreoService), 'entregar').mockImplementation(async (c) => {
    enviados.push(c);
    return { rechazados: [] };
  });
  /** Adelanta los envíos que esperan y los corre. */
  const correr = async () => {
    await ctx.db.pg.query(`UPDATE jobs SET ejecutar_en = now() WHERE tipo = 'correos.enviar' AND estado = 'pendiente'`);
    await ctx.worker.procesarPendientes(100);
  };
  return { enviados, entregar, correr };
}

/** El texto de un PDF hecho por la app, página por página. Sirve solo para las letras estándar, que van en Windows-1252. */
export function textoPdf(pdf: Buffer): string[] {
  const crudo = pdf.toString('latin1');
  const paginas: string[] = [];
  for (let i = crudo.indexOf('stream\n'); i >= 0; i = crudo.indexOf('stream\n', i)) {
    const inicio = i + 7;
    const fin = crudo.indexOf('endstream', inicio);
    i = fin + 9;
    let contenido: string;
    try {
      contenido = inflateSync(pdf.subarray(inicio, fin)).toString('latin1');
    } catch {
      continue;
    }
    if (!contenido.includes(' Tf')) continue;
    // Cada TJ es un trozo de texto; adentro viene cortado por el espaciado entre letras.
    paginas.push([...contenido.matchAll(/\[([^\]]*)\] TJ/g)].map((m) => [...m[1].matchAll(/<([0-9a-f]+)>/gi)].map((h) => new TextDecoder('windows-1252').decode(Buffer.from(h[1], 'hex'))).join('')).join('\n'));
  }
  return paginas;
}

/** Lo que responde la API en una ruta que entrega un archivo. */
export async function pedirArchivo(ctx: Contexto, ruta: string, token: string) {
  const r = await fetch(`${await ctx.app.getUrl()}/api${ruta}`, { headers: { authorization: `Bearer ${token}` } });
  return { estado: r.status, tipo: r.headers.get('content-type'), cache: r.headers.get('cache-control'), nombre: r.headers.get('content-disposition'), contenido: Buffer.from(await r.arrayBuffer()) };
}
