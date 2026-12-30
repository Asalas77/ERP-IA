import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const KEY_PLATAFORMA = 'plataforma-de-prueba';

/** Documento que un proveedor le envió a una empresa, como lo guarda API_SII (recepción de DTE). */
export interface RecibidoFalso {
  id: string;
  empresa: string;
  tipoDte: number;
  folio: number;
  rutEmisor: string;
  razonSocialEmisor: string;
  fechaEmision: string;
  montoNeto: number;
  montoExento: number;
  iva: number;
  montoTotal: number;
  estadoComercial: string;
  plazoReclamoHasta: string;
  acuseReciboMercaderias: boolean;
  glosa: string | null;
  /** Como en API_SII: una lista, o null si el documento no trae otros impuestos. */
  otrosImpuestos?: { codigo: number; tasa: number; monto: number }[] | null;
  /** `impuesto`: código del impuesto adicional de la línea (CodImpAdic). */
  lineas: { nombre: string; codigo?: string; cantidad: number; precio: number; exento?: boolean; impuesto?: number }[];
  referencia?: { tipoDte: number; folio: number };
}

export interface NuevoRecibido {
  empresa: string;
  tipoDte?: number;
  folio: number;
  rutEmisor: string;
  razonSocialEmisor: string;
  fechaEmision?: string;
  lineas: RecibidoFalso['lineas'];
  /** Impuestos adicionales del documento, además del IVA: se suman al total. */
  otrosImpuestos?: { codigo: number; tasa: number; monto: number }[];
  referencia?: RecibidoFalso['referencia'];
  /** Días que faltan para el fin del plazo de reclamo (negativo: vencido). */
  diasPlazo?: number;
}

const escapar = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** El XML que API_SII entrega en /dte-recibidos/:id/xml, con lo que ERP-IA lee de él. */
export function xmlRecibido(r: RecibidoFalso): string {
  const detalle = r.lineas
    .map(
      (l, i) => `<Detalle><NroLinDet>${i + 1}</NroLinDet>${l.codigo ? `<CdgItem><TpoCodigo>INT1</TpoCodigo><VlrCodigo>${escapar(l.codigo)}</VlrCodigo></CdgItem>` : ''}${l.exento ? '<IndExe>1</IndExe>' : ''}<NmbItem>${escapar(l.nombre)}</NmbItem><QtyItem>${l.cantidad}</QtyItem><PrcItem>${l.precio}</PrcItem>${l.impuesto ? `<CodImpAdic>${l.impuesto}</CodImpAdic>` : ''}<MontoItem>${Math.round(l.cantidad * l.precio)}</MontoItem></Detalle>`,
    )
    .join('');
  const referencia = r.referencia ? `<Referencia><NroLinRef>1</NroLinRef><TpoDocRef>${r.referencia.tipoDte}</TpoDocRef><FolioRef>${r.referencia.folio}</FolioRef><CodRef>1</CodRef></Referencia>` : '';
  return `<?xml version="1.0" encoding="ISO-8859-1"?><EnvioDTE><SetDTE><DTE version="1.0"><Documento ID="F${r.folio}T${r.tipoDte}"><Encabezado><IdDoc><TipoDTE>${r.tipoDte}</TipoDTE><Folio>${r.folio}</Folio><FchEmis>${r.fechaEmision}</FchEmis></IdDoc><Emisor><RUTEmisor>${r.rutEmisor}</RUTEmisor><RznSoc>${escapar(r.razonSocialEmisor)}</RznSoc></Emisor><Totales><MntNeto>${r.montoNeto}</MntNeto><MntExe>${r.montoExento}</MntExe><IVA>${r.iva}</IVA>${(r.otrosImpuestos ?? []).map((i) => `<ImptoReten><TipoImp>${i.codigo}</TipoImp><TasaImp>${i.tasa}</TasaImp><MontoImp>${i.monto}</MontoImp></ImptoReten>`).join('')}<MntTotal>${r.montoTotal}</MntTotal></Totales></Encabezado>${detalle}${referencia}</Documento></DTE></SetDTE></EnvioDTE>`;
}

/** Libro electrónico generado en API_SII (POST /empresas/{rut}/libros/compras o /ventas). */
export interface LibroFalso {
  id: string;
  empresa: string;
  tipoOperacion: 'COMPRA' | 'VENTA';
  tipoLibro: string;
  tipoEnvio: string;
  periodo: string;
  cantidadDocumentos: number;
  trackId: string | null;
  estado: string | null;
  cuerpo: any;
}

const hoy = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
const masDias = (f: string, d: number) => new Date(Date.parse(`${f}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);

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
 * (uso en desarrollo). Con `recrearEmpresas` acepta crear de nuevo una empresa que ya tenía, para que borrar la base de
 * datos de desarrollo no obligue a verificar su RUT (la API_SII real responde 409).
 */
export async function crearApiSiiFalsa(
  opciones: { validar?: (cuerpo: unknown) => string | null; puerto?: number; archivo?: string; ejemplosRecibidos?: boolean; recrearEmpresas?: boolean } = {},
) {
  const guardado = opciones.archivo && existsSync(opciones.archivo) ? JSON.parse(readFileSync(opciones.archivo, 'utf8')) : null;
  const empresas = new Map<string, any>(guardado?.empresas ?? []);
  const keys = new Map<string, string[]>(guardado?.keys ?? []);
  const documentos: DocumentoFalso[] = guardado?.documentos ?? [];
  const porIdempotencia = new Map<string, DocumentoFalso>(documentos.filter((d) => d.idempotencia).map((d) => [d.idempotencia!, d]));
  const certificados: string[] = guardado?.certificados ?? [];
  const recibidos: RecibidoFalso[] = guardado?.recibidos ?? [];
  /** Libros electrónicos de compras y ventas generados (hito C4). */
  const libros: LibroFalso[] = guardado?.libros ?? [];
  const recibir = (n: NuevoRecibido): RecibidoFalso => {
    const tipoDte = n.tipoDte ?? 33;
    const neto = n.lineas.filter((l) => !l.exento).reduce((a, l) => a + Math.round(l.cantidad * l.precio), 0);
    const exento = n.lineas.filter((l) => l.exento).reduce((a, l) => a + Math.round(l.cantidad * l.precio), 0);
    const iva = tipoDte === 34 ? 0 : Math.round(neto * 0.19);
    const fecha = n.fechaEmision ?? hoy();
    const r: RecibidoFalso = {
      id: randomUUID(), empresa: n.empresa, tipoDte, folio: n.folio, rutEmisor: n.rutEmisor, razonSocialEmisor: n.razonSocialEmisor, fechaEmision: fecha,
      montoNeto: tipoDte === 34 ? 0 : neto, montoExento: tipoDte === 34 ? neto + exento : exento, iva, montoTotal: neto + exento + iva + (n.otrosImpuestos ?? []).filter((i) => i.codigo !== 15).reduce((a, i) => a + i.monto, 0),
      otrosImpuestos: n.otrosImpuestos?.length ? n.otrosImpuestos : null,
      estadoComercial: 'pendiente', plazoReclamoHasta: masDias(hoy(), n.diasPlazo ?? 8), acuseReciboMercaderias: false, glosa: null, lineas: n.lineas, referencia: n.referencia,
    };
    recibidos.push(r);
    guardar();
    return r;
  };
  const aRecibido = (r: RecibidoFalso) => {
    const { lineas: _l, referencia: _r, empresa, ...resto } = r;
    return { ...resto, empresa, plazoVencido: Date.parse(`${r.plazoReclamoHasta}T23:59:59Z`) < Date.now(), enlaces: { xml: `/v1/dte-recibidos/${r.id}/xml` } };
  };
  let fallas = 0;
  const guardar = () => {
    if (opciones.archivo) writeFileSync(opciones.archivo, JSON.stringify({ empresas: [...empresas], keys: [...keys], documentos, certificados, recibidos, libros }));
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
    id: d.id, tipoDte: d.tipoDte, folio: d.folio, fechaEmision: d.cuerpo.idDoc?.fechaEmision ?? '2026-12-01', estado: d.estado, estadoSii: null, glosaSii: null, totales: { montoTotal: 0 },
  });

  /** Facturas de ejemplo de dos proveedores, para ver la bandeja de compras en desarrollo. */
  const sembrarEjemplos = (empresa: string) => {
    recibir({
      empresa, folio: 18231, rutEmisor: '96.509.660-4'.replace(/\./g, ''), razonSocialEmisor: 'Distribuidora Central de Bebidas S.A.',
      lineas: [
        { nombre: 'BEBIDA COLA 1,5 LT X 6', codigo: '7801610001196', cantidad: 4, precio: 7980 },
        { nombre: 'AGUA MINERAL SIN GAS 1,6 LT X 6', codigo: 'AGM16', cantidad: 2, precio: 4290 },
      ],
    });
    recibir({
      empresa, folio: 552, rutEmisor: '76086428-5', razonSocialEmisor: 'Servicios Eléctricos del Maule Ltda.', diasPlazo: 2,
      lineas: [{ nombre: 'Mantención tablero eléctrico', cantidad: 1, precio: 85000 }],
    });
    recibir({
      empresa, tipoDte: 61, folio: 1204, rutEmisor: '96509660-4', razonSocialEmisor: 'Distribuidora Central de Bebidas S.A.',
      lineas: [{ nombre: 'Descuento por volumen', cantidad: 1, precio: 3000 }], referencia: { tipoDte: 33, folio: 18231 },
    });
  };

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
      if (empresas.has(json.rut) && !opciones.recrearEmpresas) return responder(res, 409, { code: 'CONFLICTO', detail: 'La empresa ya existe' });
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
      // Hito C7.2: la factura de exportación exige su bloque de exportación con Aduana y la dirección del receptor.
      if (json.idDoc?.tipoDte === 110 && !(json.exportacion?.aduana && json.exportacion?.extranjero && json.receptor?.direccion)) {
        return responder(res, 422, { code: 'DOCUMENTO_INVALIDO', detail: 'exportacion: es obligatorio en los documentos de exportación (110, 111, 112)' });
      }
      // Hito M3: lo que API_SII exige de una guía de despacho (52): tipo de traslado, datos del transporte y precio si es
      // venta; si no lo es (un traslado interno, 5, o una devolución, 7), el precio o el motivo por el que falta.
      if (json.idDoc?.tipoDte === 52) {
        const { idDoc, traslado: t, detalle } = json;
        const falta = !idDoc.indTraslado ? 'idDoc.indTraslado'
          : !(t?.categoria && t.destino?.direccion && t.destino?.comuna) ? 'traslado'
          : t.categoria === 'autogestionado' && !(t.transportista?.rut && t.chofer?.rut && t.chofer?.nombre && t.patente && t.fechaSalida) ? 'traslado: datos del transporte'
          : detalle.some((l: { precioUnitario?: number }) => !((l.precioUnitario ?? 0) > 0)) && (idDoc.indTraslado === 1 || !t.motivoSinPrecio) ? (idDoc.indTraslado === 1 ? 'detalle.precioUnitario' : 'traslado.motivoSinPrecio')
          : null;
        if (falta) return responder(res, 422, { code: 'DOCUMENTO_INVALIDO', detail: `${falta}: es obligatorio en la guía de despacho (52)` });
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
    if (req.method === 'GET' && deEmpresa && ruta === `/empresas/${deEmpresa}/dte-recibidos`) {
      // Para probar en desarrollo: la primera consulta de una empresa sin documentos recibe unos de ejemplo.
      if (opciones.ejemplosRecibidos && !recibidos.some((r) => r.empresa === deEmpresa)) sembrarEjemplos(deEmpresa);
      const periodo = url.searchParams.get('periodo');
      const pagina = Number(url.searchParams.get('pagina') ?? 1);
      const porPagina = Number(url.searchParams.get('porPagina') ?? 50);
      const filtrados = recibidos.filter((r) => r.empresa === deEmpresa && (!periodo || r.fechaEmision.startsWith(periodo)));
      return responder(res, 200, {
        datos: filtrados.slice((pagina - 1) * porPagina, pagina * porPagina).map(aRecibido),
        paginacion: { pagina, porPagina, total: filtrados.length, paginas: Math.max(1, Math.ceil(filtrados.length / porPagina)) },
      });
    }
    const libro = deEmpresa ? new RegExp(`^/empresas/${deEmpresa}/libros/(ventas|compras)$`).exec(ruta) : null;
    if (req.method === 'POST' && libro) {
      // Mismas validaciones básicas que el DTO de API_SII (libros.dto.ts): período AAAA-MM y documentos en compras.
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(json?.periodo ?? ''))) return responder(res, 400, { code: 'VALIDACION', detail: 'periodo debe tener formato AAAA-MM' });
      if (libro[1] === 'compras' && !json.desdeRecibidos && !Array.isArray(json.documentos)) {
        return responder(res, 400, { code: 'VALIDACION', detail: 'documentos es obligatorio (o use desdeRecibidos: true)' });
      }
      const cantidad = libro[1] === 'compras'
        ? (json.documentos ?? []).length
        : documentos.filter((d) => d.rut === deEmpresa && [33, 34, 56, 61, 110].includes(d.tipoDte)).length;
      const l: LibroFalso = {
        id: randomUUID(), empresa: deEmpresa!, tipoOperacion: libro[1] === 'compras' ? 'COMPRA' : 'VENTA', tipoLibro: json.tipoLibro ?? 'MENSUAL',
        tipoEnvio: json.tipoEnvio ?? 'TOTAL', periodo: json.periodo, cantidadDocumentos: cantidad, trackId: json.enviar ? '456' : null,
        estado: json.enviar ? 'REC' : null, cuerpo: json,
      };
      libros.push(l);
      const { cuerpo: _c, ...resto } = l;
      return responder(res, 201, { ...resto, esFinal: false, intentos: 0, enlaces: { xml: `/v1/libros/${l.id}/xml` } });
    }
    const recibido = /^\/dte-recibidos\/([^/]+)(?:\/([a-z-]+))?$/.exec(ruta);
    if (recibido) {
      const r = recibidos.find((x) => x.id === recibido[1]);
      if (!r || (!alcance.includes('*') && !alcance.includes(r.empresa))) return responder(res, 404, { code: 'NO_ENCONTRADO', detail: 'El DTE recibido no existe' });
      const accion = recibido[2];
      if (req.method === 'GET' && accion === 'xml') {
        res.writeHead(200, { 'content-type': 'application/xml; charset=ISO-8859-1' });
        return res.end(Buffer.from(xmlRecibido(r), 'latin1'));
      }
      if (req.method === 'GET' && !accion) return responder(res, 200, aRecibido(r));
      if (req.method === 'POST' && (accion === 'aceptar' || accion === 'rechazar')) {
        if (r.estadoComercial !== 'pendiente') return responder(res, 409, { code: 'YA_RESPONDIDO', detail: `El DTE ya está ${r.estadoComercial}` });
        if (accion === 'rechazar' && !json?.glosa) return responder(res, 400, { code: 'VALIDACION', detail: 'glosa es obligatoria' });
        r.estadoComercial = accion === 'aceptar' ? (json?.reparos ? 'aceptado_con_reparos' : 'aceptado') : 'rechazado';
        r.glosa = json?.glosa ?? null;
        return responder(res, 200, aRecibido(r));
      }
      if (req.method === 'POST' && accion === 'recibo-mercaderias') {
        if (!json?.recinto || !json?.rutFirma) return responder(res, 400, { code: 'VALIDACION', detail: 'recinto y rutFirma son obligatorios' });
        r.acuseReciboMercaderias = true;
        return responder(res, 200, aRecibido(r));
      }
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
    recibidos,
    libros,
    /** Simula que un proveedor envía un documento a la empresa. */
    recibir,
    fallarProximas(n: number) {
      fallas = n;
    },
    cerrar: () => new Promise<void>((ok) => servidor.close(() => ok())),
  };
}
