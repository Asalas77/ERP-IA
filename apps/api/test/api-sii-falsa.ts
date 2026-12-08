import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const KEY_PLATAFORMA = 'plataforma-de-prueba';

export interface DocumentoFalso {
  id: string;
  rut: string;
  tipoDte: number;
  folio: number;
  estado: string;
  cuerpo: any;
  idempotencia: string | undefined;
}

/**
 * API_SII simulada para las pruebas: implementa los endpoints que usa ERP-IA con sus formas de respuesta, asigna
 * folios por tipo, respeta la Idempotency-Key y puede fallar a pedido. Con `validar` revisa cada documento contra
 * el esquema real de API_SII (prueba de contrato). Con `archivo` guarda su estado en disco para sobrevivir reinicios
 * (uso en desarrollo).
 */
export async function crearApiSiiFalsa(opciones: { validar?: (cuerpo: unknown) => string | null; puerto?: number; archivo?: string } = {}) {
  const guardado = opciones.archivo && existsSync(opciones.archivo) ? JSON.parse(readFileSync(opciones.archivo, 'utf8')) : null;
  const empresas = new Map<string, any>(guardado?.empresas ?? []);
  const keys = new Map<string, string[]>(guardado?.keys ?? []);
  const documentos: DocumentoFalso[] = guardado?.documentos ?? [];
  const porIdempotencia = new Map<string, DocumentoFalso>(documentos.filter((d) => d.idempotencia).map((d) => [d.idempotencia!, d]));
  const certificados: string[] = guardado?.certificados ?? [];
  let fallas = 0;
  const guardar = () => {
    if (opciones.archivo) writeFileSync(opciones.archivo, JSON.stringify({ empresas: [...empresas], keys: [...keys], documentos, certificados }));
  };

  const responder = (res: ServerResponse, estado: number, cuerpo?: unknown) => {
    guardar();
    res.writeHead(estado, { 'content-type': 'application/json' });
    res.end(cuerpo === undefined ? '' : JSON.stringify(cuerpo));
  };
  const leer = (req: IncomingMessage) =>
    new Promise<Buffer>((ok) => {
      const partes: Buffer[] = [];
      req.on('data', (p) => partes.push(p));
      req.on('end', () => ok(Buffer.concat(partes)));
    });
  const aRespuesta = (d: DocumentoFalso) => ({
    id: d.id, tipoDte: d.tipoDte, folio: d.folio, fechaEmision: '2026-12-01', estado: d.estado, estadoSii: null, glosaSii: null, totales: { montoTotal: 0 },
  });

  const servidor = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const ruta = url.pathname.replace(/^\/v1/, '');
    const cuerpoCrudo = await leer(req);
    const json = (req.headers['content-type'] ?? '').includes('application/json') && cuerpoCrudo.length ? JSON.parse(cuerpoCrudo.toString('utf8')) : undefined;
    const key = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    const alcance = key === KEY_PLATAFORMA ? ['*'] : keys.get(key);
    if (!alcance) return responder(res, 401, { code: 'NO_AUTENTICADO', detail: 'API key inválida' });
    const deEmpresa = /^\/empresas\/([0-9]+-[0-9K])/.exec(ruta)?.[1];
    if (deEmpresa && !alcance.includes('*') && !alcance.includes(deEmpresa)) return responder(res, 403, { code: 'NO_AUTORIZADO', detail: 'Otra empresa' });
    if (fallas > 0 && ruta.endsWith('/documentos') && req.method === 'POST') {
      fallas--;
      return responder(res, 503, { code: 'SII_NO_DISPONIBLE', detail: 'Servicio caído (simulado)' });
    }

    if (req.method === 'POST' && ruta === '/empresas') {
      if (empresas.has(json.rut)) return responder(res, 409, { code: 'CONFLICTO', detail: 'La empresa ya existe' });
      empresas.set(json.rut, json);
      return responder(res, 201, { id: randomUUID(), ...json });
    }
    if (req.method === 'PATCH' && deEmpresa && ruta === `/empresas/${deEmpresa}`) {
      empresas.set(deEmpresa, { ...empresas.get(deEmpresa), ...json });
      return responder(res, 200, empresas.get(deEmpresa));
    }
    if (req.method === 'POST' && ruta === '/api-keys') {
      const clave = `sk_test_${randomUUID().replace(/-/g, '')}`;
      keys.set(clave, json.empresas);
      return responder(res, 201, { id: randomUUID(), clave });
    }
    if (req.method === 'POST' && ruta.endsWith('/certificados')) {
      const texto = cuerpoCrudo.toString('latin1');
      if (!texto.includes('name="archivo"') || !texto.includes('name="password"')) return responder(res, 400, { code: 'VALIDACION', detail: 'Falta el archivo o la contraseña' });
      certificados.push(deEmpresa!);
      return responder(res, 201, { id: randomUUID(), nombreFirmante: 'Firmante de Prueba', validoHasta: '2027-12-01T00:00:00Z', activo: true });
    }
    if (req.method === 'POST' && ruta.endsWith('/cafs')) {
      const texto = cuerpoCrudo.toString('latin1');
      if (!texto.includes('name="archivo"') || !texto.includes('<AUTORIZACION>')) return responder(res, 422, { code: 'CAF_INVALIDO', detail: 'CAF inválido' });
      return responder(res, 201, { tipoDte: 39, folioDesde: 1, folioHasta: 100 });
    }
    if (req.method === 'GET' && ruta.endsWith('/folios')) {
      const usados = documentos.filter((d) => d.rut === deEmpresa && d.tipoDte === 39).length;
      return responder(res, 200, { datos: [{ tipoDte: 39, folioDesde: 1, folioHasta: 100, folioSiguiente: usados + 1, disponibles: 100 - usados, vencido: false, agotado: false }] });
    }
    if (req.method === 'POST' && deEmpresa && ruta === `/empresas/${deEmpresa}/documentos`) {
      const idempotencia = req.headers['idempotency-key'] as string | undefined;
      const previo = idempotencia ? porIdempotencia.get(idempotencia) : undefined;
      if (previo) {
        res.setHeader('idempotent-replayed', 'true');
        return responder(res, 200, aRespuesta(previo));
      }
      const error = opciones.validar?.(json);
      if (error) return responder(res, 422, { code: 'DOCUMENTO_INVALIDO', detail: error });
      const tipoDte = json.idDoc.tipoDte;
      const folio = documentos.filter((d) => d.rut === deEmpresa && d.tipoDte === tipoDte).length + 1;
      const doc: DocumentoFalso = { id: randomUUID(), rut: deEmpresa, tipoDte, folio, estado: 'emitido', cuerpo: json, idempotencia };
      documentos.push(doc);
      if (idempotencia) porIdempotencia.set(idempotencia, doc);
      return responder(res, 201, aRespuesta(doc));
    }
    if (req.method === 'POST' && deEmpresa && ruta === `/empresas/${deEmpresa}/envios`) {
      const enviados = documentos.filter((d) => d.rut === deEmpresa && d.tipoDte === json.tipo && d.estado === 'emitido');
      enviados.forEach((d) => (d.estado = 'enviado'));
      return responder(res, 201, { envios: enviados.length ? [{ trackId: '123', documentos: enviados.length }] : [] });
    }
    if (req.method === 'POST' && deEmpresa && ruta === `/empresas/${deEmpresa}/documentos/consultar-estados`) {
      const resultados = (json.documentoIds as string[]).map((id) => {
        const d = documentos.find((x) => x.id === id);
        if (!d) return { documentoId: id, ok: false, estado: null, estadoSii: null, glosaSii: null, esFinal: null, error: { code: 'NO_ENCONTRADO', detail: '' } };
        if (d.estado === 'enviado') d.estado = 'aceptado';
        return { documentoId: id, ok: true, estado: d.estado, estadoSii: d.estado === 'aceptado' ? 'EPR' : null, glosaSii: d.estado === 'aceptado' ? 'Envío procesado' : null, esFinal: d.estado === 'aceptado' };
      });
      return responder(res, 200, { total: resultados.length, resultados });
    }
    const pdf = /^\/documentos\/([^/]+)\/pdf$/.exec(ruta);
    if (req.method === 'GET' && pdf) {
      res.writeHead(200, { 'content-type': 'application/pdf' });
      return res.end(`%PDF-1.4 falso ${url.searchParams.get('formato')}`);
    }
    responder(res, 404, { code: 'NO_ENCONTRADO', detail: `${req.method} ${ruta}` });
  });

  await new Promise<void>((ok) => servidor.listen(opciones.puerto ?? 0, '127.0.0.1', ok));
  const { port } = servidor.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    empresas,
    keys,
    documentos,
    certificados,
    fallarProximas(n: number) {
      fallas = n;
    },
    cerrar: () => new Promise<void>((ok) => servidor.close(() => ok())),
  };
}
