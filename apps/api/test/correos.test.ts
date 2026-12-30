import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import { deflateSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hoyEnChile, sumarDias } from '../src/comun/fechas';
import { type CorreoEmpresa, CorreoService, ENVIO_DUDOSO, ErrorEntrega } from '../src/correo/correo.service';
import { escribible, generarHoja } from '../src/correo/pdf/hoja';
import { completar, errorPlantilla, PLANTILLAS } from '../src/correo/plantillas';
import { crearApiSiiFalsa } from './api-sii-falsa';
import { correoFalso, pedirArchivo, textoPdf } from './correos-apoyo';
import { type Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const hoy = hoyEnChile();

/** Un PNG con las medidas y los datos que se pidan, sin revisar que tengan sentido. */
function png(ancho: number, alto: number, datos: Buffer): string {
  const trozo = (tipo: string, d: Buffer) => {
    const largo = Buffer.alloc(4);
    largo.writeUInt32BE(d.length);
    return Buffer.concat([largo, Buffer.from(tipo, 'latin1'), d, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(ancho, 0);
  ihdr.writeUInt32BE(alto, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), trozo('IHDR', ihdr), trozo('IDAT', datos), trozo('IEND', Buffer.alloc(0))]).toString('base64');
}

describe('PDF y textos (funciones puras)', () => {
  const base = { titulo: 'COTIZACIÓN', subtitulo: 'N° 7', empresa: { nombre: 'Ñandú & Compañía SpA', lineas: ['RUT 76.000.000-0'] }, logo: null, bloques: [], pie: 'Transferir a Cuenta Corriente N° 1\nGracias' };

  it('escribe tildes, ñ y $, y una tabla larga sigue en otras páginas con su encabezado, el pie y el número', async () => {
    const filas = Array.from({ length: 120 }, (_, i) => [`Tornillo ñandú ${i + 1}`, `$${i}.990`]);
    const paginas = textoPdf(await generarHoja({ ...base, secciones: [{ tipo: 'tabla', columnas: [{ titulo: 'Descripción', ancho: 3 }, { titulo: 'Precio', ancho: 1, derecha: true }], filas }] }));
    expect(paginas.length).toBeGreaterThan(2);
    expect(paginas[0]).toContain('Ñandú & Compañía SpA');
    for (const [i, p] of paginas.entries()) {
      expect(p).toContain('Descripción');
      expect(p).toContain('Transferir a Cuenta Corriente N° 1');
      expect(p).toContain(`Página ${i + 1} de ${paginas.length}`);
    }
    // Ninguna fila se pierde ni se repite al cambiar de página.
    const todo = paginas.join('\n');
    for (let i = 1; i <= 120; i++) expect(todo.match(new RegExp(`Tornillo ñandú ${i}$`, 'gm')), `fila ${i}`).toHaveLength(1);
  });

  it('un texto enorme o con emojis no rompe la hoja, y un logo ilegible se omite', async () => {
    expect(escribible('Café “ñ” € 5 − 3 🎉 漢字\u202f$1')).toBe('Café “ñ” € 5 - 3   $1');
    const paginas = textoPdf(await generarHoja({
      ...base, logo: Buffer.from('no soy una imagen'), pie: 'x\n'.repeat(250),
      secciones: [{ tipo: 'tabla', columnas: [{ titulo: 'A', ancho: 1 }], filas: [['palabra '.repeat(3000)], ['🎉'], ['última']] }, { tipo: 'texto', texto: 'nota '.repeat(5000) }],
    }));
    expect(paginas.length).toBeLessThan(5);
    expect(paginas.join('\n')).toContain('última');
  });

  it('las variables se completan una sola vez, y las desconocidas se rechazan', () => {
    const valor = (v: string) => ({ cliente: '{total}', total: '$1' })[v];
    expect(completar('Hola {cliente}, son {total} {otra}', valor)).toBe('Hola {total}, son $1 {otra}');
    expect(errorPlantilla({ asunto: 'a', mensaje: '{cliente} {clinte}' }, ['cliente'])).toBe('No existe {clinte}. Puedes usar {cliente}');
    for (const p of Object.values(PLANTILLAS)) expect(errorPlantilla(p, p.variables), p.nombre).toBeNull();
  });
});

describe('entrega por SMTP', () => {
  /** Un servidor SMTP de juguete en este equipo: responde lo que diga cada prueba y guarda lo que recibe. */
  let servidor: Server;
  let respuestas: Record<string, string | null>;
  let recibido: string;
  beforeEach(async () => {
    respuestas = {};
    recibido = '';
    servidor = createServer((s) => {
      let enDatos = false;
      const decir = (clave: string, normal: string) => {
        const r = respuestas[clave] === undefined ? normal : respuestas[clave];
        if (r === null) s.destroy();
        else s.write(`${r}\r\n`);
      };
      s.on('error', () => undefined);
      decir('SALUDO', '220 prueba');
      s.on('data', (d) => {
        for (const linea of d.toString('utf8').split('\r\n')) {
          if (enDatos) {
            recibido += `${linea}\n`;
            if (linea === '.') {
              enDatos = false;
              decir('FIN', '250 ok');
            }
          } else if (/^(EHLO|HELO)/.test(linea)) decir('EHLO', '250 prueba');
          else if (/^MAIL/.test(linea)) decir('MAIL', '250 ok');
          else if (/^RCPT/.test(linea)) decir(linea.includes('malo@') ? 'MALO' : 'RCPT', linea.includes('malo@') ? '550 5.1.1 no existe' : '250 ok');
          else if (/^DATA/.test(linea)) {
            enDatos = respuestas.DATA === undefined;
            decir('DATA', '354 dale');
          } else if (/^QUIT/.test(linea)) decir('QUIT', '221 chao');
          else if (linea) s.write('250 ok\r\n');
        }
      });
    });
    await new Promise<void>((ok) => servidor.listen(0, '127.0.0.1', ok));
    vi.stubEnv('SMTP_URL', `smtp://127.0.0.1:${(servidor.address() as AddressInfo).port}?ignoreTLS=true`);
    vi.stubEnv('CORREO_REMITENTE', 'ERP-IA <no-responder@prueba.test>');
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await new Promise((ok) => servidor.close(ok));
  });
  const correo: CorreoEmpresa = {
    id: 'abc', empresa: 'Ferretería "El Perno"', responderA: 'ventas@perno.cl', para: ['a@cliente.cl'], cc: [], asunto: 'Cotización', texto: 'Hola', html: '<p>Hola</p>',
    adjuntos: [{ nombre: 'Cotizacion-1.pdf', tipo: 'application/pdf', contenido: Buffer.from('%PDF-') }], automatico: true,
  };
  const entregar = (cambio: Partial<CorreoEmpresa> = {}) => new CorreoService().entregar({ ...correo, ...cambio });
  const error = async () => {
    const e = await entregar().catch((x) => x);
    expect(e).toBeInstanceOf(ErrorEntrega);
    return e as ErrorEntrega;
  };

  it('sale de la dirección de la instalación con el nombre de la empresa, y las respuestas llegan a la empresa', async () => {
    expect(await entregar()).toEqual({ rechazados: [] });
    expect(recibido).toMatch(/^From: .*<no-responder@prueba\.test>$/m);
    expect(recibido).toMatch(/^Reply-To: ventas@perno\.cl$/m);
    expect(recibido).toMatch(/^Message-ID: <abc@prueba\.test>$/m);
    expect(recibido).toMatch(/^Auto-Submitted: auto-generated$/m);
    expect(recibido).toContain('filename=Cotizacion-1.pdf');
  });

  it('dice qué direcciones no aceptó el servidor', async () => {
    expect(await entregar({ para: ['a@cliente.cl', 'malo@cliente.cl'] })).toEqual({ rechazados: ['malo@cliente.cl'] });
  });

  it('distingue lo que se puede reintentar, lo definitivo y lo que quizás salió', async () => {
    respuestas = { RCPT: '550 5.1.1 Esa casilla no existe' };
    expect(await error()).toMatchObject({ tipo: 'definitivo', message: 'El servidor de correo lo rechazó (550): Esa casilla no existe' });
    respuestas = { FIN: '554 parece publicidad' };
    expect((await error()).tipo).toBe('definitivo');
    respuestas = { RCPT: '451 vuelve en unos minutos' };
    expect((await error()).tipo).toBe('temporal');
    respuestas = { SALUDO: null };
    expect((await error()).tipo).toBe('temporal');
    // Se cortó después de pasarle el mensaje: el servidor pudo haberlo aceptado.
    respuestas = { FIN: null };
    expect(await error()).toMatchObject({ tipo: 'dudoso', message: ENVIO_DUDOSO });
    vi.stubEnv('SMTP_URL', 'smtp://127.0.0.1:1');
    expect(await error()).toMatchObject({ tipo: 'temporal', message: 'No se pudo conectar con el servidor de correo' });
  });
});

describe('documentos por correo', () => {
  let ctx: Contexto;
  let sii: Awaited<ReturnType<typeof crearApiSiiFalsa>>;
  let t: string;
  let tenantId: string;
  let otra: string;
  let cajaId: string;
  let sucursalId: string;
  let taladro: string;
  let correo: ReturnType<typeof correoFalso>;

  const llamar = (metodo: string, ruta: string, cuerpo?: unknown, token = t) => ctx.http(metodo, ruta, { token, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown, token = t) => {
    const r = await llamar(metodo, ruta, cuerpo, token);
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const sql = async <T = any>(texto: string, params: unknown[] = []) => (await ctx.db.pg.query<T>(texto, params)).rows;
  const cliente = async (razonSocial: string, email: string | null = 'compras@cliente.cl') => {
    const { id } = await ok('POST', '/clientes', { rut: rutDePrueba(), razonSocial, giro: 'Construcción', direccion: 'Calle 1', comuna: 'Talca', ciudad: 'Talca', ...(email ? { email } : {}) });
    await ok('PUT', `/cobranza/clientes/${id}/credito`, { limiteCredito: 10_000_000, diasCredito: 30, bloqueado: false });
    return id as string;
  };
  const cotizar = async (clienteId?: string, nota?: string) =>
    (await ok('POST', '/cotizaciones', { cajaId, tipoDocumento: clienteId ? 'factura' : 'boleta', clienteId, nota, lineas: [{ productoId: taladro, cantidad: 2 }] })).id as string;
  const facturar = async (clienteId: string, cantidad = 1) =>
    (await ok('POST', '/ventas', { id: randomUUID(), cajaId, tipoDocumento: 'factura', clienteId, condicion: 'credito', lineas: [{ productoId: taladro, cantidad }], pagos: [] })).id as string;
  const nuevo = (tipo: string, documentoId: string, extra: object = {}) => ({ id: randomUUID(), tipo, documentoId, para: ['a@cliente.cl'], asunto: 'Asunto', mensaje: 'Mensaje', ...extra });
  const estado = async (id: string) => (await sql(`SELECT estado, intentos, error, entregando_en, enviado_en FROM correos_enviados WHERE id = $1`, [id]))[0];
  const encargado = async (rol: string) => (await invitar(ctx, t, { rol })).tokens.accessToken;

  beforeAll(async () => {
    sii = await crearApiSiiFalsa();
    process.env.API_SII_URL = sii.url;
    ctx = await crearContexto();
    const e = await registrarEmpresa(ctx, { rubro: 'ferreteria', razonSocial: 'Ferretería El Perno SpA' });
    [t, tenantId] = [e.tokens.accessToken, e.tenantId];
    otra = (await registrarEmpresa(ctx, { rubro: 'ferreteria' })).tokens.accessToken;
    const [su] = await ok('GET', '/sucursales');
    [cajaId, sucursalId] = [su.cajas[0].id, su.id];
    await ok('POST', `/cajas/${cajaId}/turnos`, { fondoInicial: 0 });
    taladro = (await ok('POST', '/productos', { nombre: 'Taladro percutor ½"', precio: 11_900 })).id;
    await ok('PATCH', '/empresa', { giro: 'Venta de artículos de ferretería' });
    await ok('PUT', '/facturacion/datos', { direccion: 'Av. Prueba 123', comuna: 'Santiago', ciudad: 'Santiago', actecos: [475201], resolucionNumero: 0, resolucionFecha: '2026-12-01' });
    await ok('POST', '/facturacion/conectar', {});
  });
  afterAll(async () => {
    await ctx.cerrar();
    await sii.cerrar();
  });
  beforeEach(() => {
    correo = correoFalso(ctx);
  });
  afterEach(async () => {
    // Lo que una prueba deja en la cola no lo envía la siguiente.
    await sql(`UPDATE correos_enviados SET encolado_en = NULL`);
    await sql(`DELETE FROM jobs WHERE tipo = 'correos.enviar'`);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  describe('marca de la empresa', () => {
    it('parte vacía, se edita por partes y cada empresa ve la suya', async () => {
      expect(await ok('GET', '/empresa/marca')).toEqual({ logo: null, pie: null, correoRespuesta: null, telefono: null, sitio: null });
      expect(await ok('PATCH', '/empresa/marca', { pie: 'Cuenta corriente 123', correoRespuesta: 'ventas@perno.cl', telefono: '+56 2 2345 6789', sitio: 'www.perno.cl' })).toMatchObject({ pie: 'Cuenta corriente 123', sitio: 'www.perno.cl' });
      expect(await ok('PATCH', '/empresa/marca', { telefono: null })).toEqual({ logo: null, pie: 'Cuenta corriente 123', correoRespuesta: 'ventas@perno.cl', telefono: null, sitio: 'www.perno.cl' });
      for (const malo of [{ correoRespuesta: 'no es correo' }, { sitio: 'javascript:alert(1)' }, { pie: 'x'.repeat(501) }]) expect((await llamar('PATCH', '/empresa/marca', malo)).estado).toBe(400);
      const cajero = await encargado('Cajero');
      expect((await ok('GET', '/empresa/marca', undefined, cajero)).sitio).toBe('www.perno.cl');
      expect((await llamar('PATCH', '/empresa/marca', { pie: 'x' }, cajero)).estado).toBe(403);
      expect((await llamar('PUT', '/empresa/marca/logo', { archivoBase64: PNG }, cajero)).estado).toBe(403);
      expect((await ok('GET', '/empresa/marca', undefined, otra)).pie).toBeNull();
    });

    it('el logo se valida por su contenido, cambia de dirección y se puede quitar', async () => {
      const subir = (archivoBase64: string) => llamar('PUT', '/empresa/marca/logo', { archivoBase64 });
      const primero = (await subir(PNG)).cuerpo.logo as string;
      const r = await pedirArchivo(ctx, primero, t);
      expect(r).toMatchObject({ estado: 200, tipo: 'image/png', cache: 'private, max-age=31536000, immutable' });
      expect(r.contenido.toString('base64')).toBe(PNG);
      expect((await pedirArchivo(ctx, '/empresa/marca/logo', t)).cache).toBe('private, no-cache');
      expect((await pedirArchivo(ctx, primero, otra)).estado).toBe(404);
      const segundo = (await subir(PNG)).cuerpo.logo as string;
      expect(segundo).not.toBe(primero);

      // Ni un SVG, ni un archivo que solo dice ser imagen, ni uno que al abrirse ocuparía toda la memoria.
      const bomba = deflateSync(Buffer.alloc(50 * 1024 * 1024));
      const malos = [Buffer.from('<svg onload="alert(1)"/>').toString('base64'), 'no es base64', png(10, 10, Buffer.from('basura')), png(10, 10, bomba), png(20_000, 20_000, bomba), png(10, 10, deflateSync(Buffer.alloc(5)))];
      for (const [i, m] of malos.entries()) expect((await subir(m)).estado, `imagen ${i}`).toBe(400);
      expect((await subir(Buffer.concat([Buffer.from(PNG, 'base64'), Buffer.alloc(1024 * 1024)]).toString('base64'))).estado).toBe(400);
      expect((await ok('GET', '/empresa/marca')).logo).toBe(segundo);
      // Casi 1 MB sí cabe, aunque en base64 pase del límite de las demás rutas.
      expect((await subir(Buffer.concat([Buffer.from(PNG, 'base64'), Buffer.alloc(1000 * 1024)]).toString('base64'))).estado).toBe(200);

      const pdf = await pedirArchivo(ctx, `/cotizaciones/${await cotizar()}/pdf`, t);
      expect(pdf.contenido.toString('latin1')).toContain('/Subtype /Image');
      expect((await ok('DELETE', '/empresa/marca/logo')).logo).toBeNull();
      expect((await pedirArchivo(ctx, segundo, t)).estado).toBe(404);
    });
  });

  it('cotización y orden de compra en PDF, con el permiso de su documento y solo en su empresa', async () => {
    await ok('PATCH', '/empresa/marca', { pie: 'Banco Ñuñoa, cuenta 55', telefono: '+56 9 1111 2222' });
    const c = await cotizar(await cliente('Constructora Ñirehue & Hijos Ltda.'), 'Entrega en obra');
    const r = await pedirArchivo(ctx, `/cotizaciones/${c}/pdf`, t);
    expect(r).toMatchObject({ estado: 200, tipo: 'application/pdf', nombre: expect.stringMatching(/^inline; filename="Cotizacion-\d+\.pdf"$/) });
    const [hoja] = textoPdf(r.contenido);
    for (const texto of ['COTIZACIÓN', 'Constructora Ñirehue & Hijos Ltda.', 'Taladro percutor ½"', '$23.800', 'Entrega en obra', 'Banco Ñuñoa, cuenta 55', '+56 9 1111 2222', 'Página 1 de 1']) expect(hoja).toContain(texto);
    expect((await pedirArchivo(ctx, `/cotizaciones/${c}/pdf`, otra)).estado).toBe(404);
    const bodega = await encargado('Bodega');
    expect((await pedirArchivo(ctx, `/cotizaciones/${c}/pdf`, bodega)).estado).toBe(403);

    const proveedorId = (await ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial: 'Aceros del Sur S.A.', email: 'ventas@aceros.cl' })).id;
    const o = await ok('POST', '/ordenes-compra', { proveedorId, sucursalId, nota: 'Horario de bodega: 9 a 17', lineas: [{ productoId: taladro, cantidad: 12.5, costoUnitario: 4000.5 }] });
    const po = await pedirArchivo(ctx, `/ordenes-compra/${o.id}/pdf`, bodega);
    const [orden] = textoPdf(po.contenido);
    for (const texto of ['ORDEN DE COMPRA', 'Aceros del Sur S.A.', '12,5', '$4.000,5', '$50.006', 'Horario de bodega: 9 a 17']) expect(orden).toContain(texto);
    expect((await pedirArchivo(ctx, `/ordenes-compra/${o.id}/pdf`, await encargado('Cajero'))).estado).toBe(403);
    expect((await pedirArchivo(ctx, `/ordenes-compra/${o.id}/pdf`, otra)).estado).toBe(404);
  });

  describe('envío', () => {
    it('del borrador al correo: el texto de la empresa, el PDF de API_SII y quién lo envió', async () => {
      await ok('PATCH', '/empresa/marca', { correoRespuesta: 'ventas@perno.cl' });
      const v = await facturar(await cliente('Obras Lontué'));
      const doc = (await ok('GET', `/documentos?tipoDte=33`)).datos.find((d: any) => d.ventaId === v);
      const b = await ok('GET', `/correos/borrador?tipo=documento&id=${doc.id}`);
      expect(b).toEqual({ disponible: true, para: ['compras@cliente.cl'], asunto: `Documento N° ${doc.folio} de Ferretería El Perno SpA`, mensaje: expect.stringContaining('por $11.900'), adjuntos: [`Factura-${doc.folio}.pdf`] });

      const c = await ok('POST', '/correos', nuevo('documento', doc.id, { para: ['a@cliente.cl', 'A@cliente.cl'], cc: ['a@cliente.cl', 'jefe@cliente.cl'], asunto: 'Hola\r\nBcc: todos@x.cl', mensaje: b.mensaje }));
      // Los saltos en el asunto podrían agregar cabeceras.
      expect(c).toEqual({
        id: expect.any(String), tipo: 'documento', documentoId: doc.id, para: ['a@cliente.cl'], cc: ['jefe@cliente.cl'], asunto: 'Hola Bcc: todos@x.cl', mensaje: b.mensaje, adjuntos: [`Factura-${doc.folio}.pdf`],
        estado: 'pendiente', intentos: 0, error: null, automatico: false, creadoPor: 'Dueño de Prueba', creadoEn: expect.any(String), enviadoEn: null,
      });
      expect(correo.enviados).toHaveLength(0);
      await correo.correr();
      expect(correo.enviados).toHaveLength(1);
      expect(correo.enviados[0]).toMatchObject({ empresa: 'Ferretería El Perno SpA', responderA: 'ventas@perno.cl', para: ['a@cliente.cl'], cc: ['jefe@cliente.cl'], automatico: false });
      expect(correo.enviados[0].adjuntos.map((a) => [a.nombre, a.contenido.toString()])).toEqual([[`Factura-${doc.folio}.pdf`, '%PDF-1.4 falso carta']]);
      const { datos, total } = await ok('GET', `/correos?tipo=documento&documentoId=${doc.id}`);
      expect([total, datos[0].estado, datos[0].intentos]).toEqual([1, 'enviado', 1]);
      expect(datos[0].enviadoEn).toEqual(expect.any(String));
    });

    it('un trabajo o una petición repetidos no lo envían dos veces', async () => {
      const cuerpo = nuevo('cotizacion', await cotizar());
      const dos = await Promise.all([llamar('POST', '/correos', cuerpo), llamar('POST', '/correos', cuerpo)]);
      expect(dos.map((r) => [r.estado, r.cuerpo.id])).toEqual([[201, cuerpo.id], [201, cuerpo.id]]);
      expect(await sql(`SELECT 1 FROM jobs WHERE tipo = 'correos.enviar' AND payload->>'correoId' = $1`, [cuerpo.id])).toHaveLength(1);
      // El mismo trabajo dos veces más, a la vez y después.
      const repetir = () => sql(`INSERT INTO jobs (tenant_id, tipo, payload) VALUES ($1, 'correos.enviar', $2)`, [tenantId, JSON.stringify({ correoId: cuerpo.id })]);
      await repetir();
      await correo.correr();
      await repetir();
      await correo.correr();
      expect((await ok('POST', '/correos', cuerpo)).estado).toBe('enviado');
      await correo.correr();
      expect(correo.enviados).toHaveLength(1);
      expect((await llamar('POST', '/correos', { ...cuerpo, documentoId: await cotizar() })).estado).toBe(409);
    });

    it('si se corta después de entregarlo, no lo vuelve a enviar: avisa que quizás salió', async () => {
      const { id } = await ok('POST', '/correos', nuevo('cotizacion', await cotizar()));
      // El proceso se cae entre la entrega y la anotación: queda la marca puesta antes de entregar.
      await sql(`UPDATE correos_enviados SET entregando_en = now(), intentos = 1 WHERE id = $1`, [id]);
      await correo.correr();
      // Otra instancia podría estar entregándolo: espera.
      expect(await estado(id)).toMatchObject({ estado: 'pendiente', intentos: 1 });
      await sql(`UPDATE correos_enviados SET entregando_en = now() - interval '11 minutes' WHERE id = $1`, [id]);
      await correo.correr();
      expect(await estado(id)).toMatchObject({ estado: 'fallido', error: ENVIO_DUDOSO });
      expect(correo.enviados).toHaveLength(0);
      // Una persona sí puede decidir enviarlo otra vez.
      expect(await ok('POST', `/correos/${id}/reintentar`)).toMatchObject({ estado: 'pendiente', intentos: 0, error: null });
      await correo.correr();
      expect(correo.enviados).toHaveLength(1);
      expect((await llamar('POST', `/correos/${id}/reintentar`)).cuerpo.mensaje).toBe('Ese correo ya se envió');
    });

    it('lo temporal se intenta hasta 5 veces, cada vez más tarde; un rechazo definitivo o dudoso, una sola', async () => {
      const falla = (tipo: 'temporal' | 'definitivo' | 'dudoso') => correo.entregar.mockRejectedValue(new ErrorEntrega(`Falla ${tipo}`, tipo, 'x'));
      falla('temporal');
      const { id } = await ok('POST', '/correos', nuevo('cotizacion', await cotizar()));
      const esperas: number[] = [];
      for (let i = 1; i <= 5; i++) {
        await correo.correr();
        expect((await estado(id)).intentos).toBe(i);
        const [j] = await sql(`SELECT round(extract(epoch FROM ejecutar_en - now()))::int AS s FROM jobs WHERE tipo = 'correos.enviar' AND estado = 'pendiente'`);
        if (j) esperas.push(Math.round(j.s / 60));
      }
      expect(esperas).toEqual([1, 5, 15, 60]);
      expect(await estado(id)).toMatchObject({ estado: 'fallido', error: 'Falla temporal', entregando_en: null });
      await correo.correr();
      expect(correo.entregar).toHaveBeenCalledTimes(5);

      for (const tipo of ['definitivo', 'dudoso'] as const) {
        falla(tipo);
        const otro = (await ok('POST', '/correos', nuevo('cotizacion', await cotizar()))).id;
        await correo.correr();
        await correo.correr();
        expect(await estado(otro)).toMatchObject({ estado: 'fallido', intentos: 1, error: `Falla ${tipo}` });
      }
    });

    it('lo que viene de datos o de una persona va escapado en el HTML', async () => {
      const malo = '<img src=x onerror="alert(1)">';
      const c = await cotizar(await cliente(`A & B ${malo}`));
      const b = await ok('GET', `/correos/borrador?tipo=cotizacion&id=${c}`);
      expect(b.mensaje).toContain(malo);
      await ok('PATCH', '/empresa', { nombreFantasia: '<b>Perno</b>' });
      await ok('POST', '/correos', nuevo('cotizacion', c, { mensaje: `${b.mensaje}\n<script>x</script>` }));
      await correo.correr();
      await ok('PATCH', '/empresa', { nombreFantasia: null });
      const { html, texto } = correo.enviados[0];
      expect(texto).toContain('<script>x</script>');
      expect(html).toContain('A &amp; B &lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
      expect(html).toContain('&lt;b&gt;Perno&lt;/b&gt;');
      expect(html).not.toMatch(/<script|<img|<b>/);
    });

    it('tope de destinatarios y tope diario de la empresa', async () => {
      const c = await cotizar();
      const muchos = Array.from({ length: 11 }, (_, i) => `p${i}@x.cl`);
      expect((await llamar('POST', '/correos', nuevo('cotizacion', c, { para: muchos }))).estado).toBe(400);
      expect((await llamar('POST', '/correos', nuevo('cotizacion', c, { para: muchos.slice(0, 6), cc: muchos.slice(6) }))).estado).toBe(400);
      expect((await llamar('POST', '/correos', nuevo('cotizacion', c, { para: [] }))).estado).toBe(400);

      await ok('PUT', '/parametros', { valores: { correosDia: 2 } });
      // Tres a la vez con cupo para dos.
      const r = await Promise.all([1, 2, 3].map(() => llamar('POST', '/correos', nuevo('cotizacion', c))));
      expect(r.map((x) => x.estado).sort()).toEqual([201, 201, 429]);
      expect(r.find((x) => x.estado === 429)!.cuerpo.mensaje).toMatch(/tope de 2 correos por día/);
      // El tope es de cada empresa, y los de ayer no cuentan.
      await sql(`UPDATE correos_enviados SET encolado_en = now() - interval '1 day' WHERE documento_id = $1`, [c]);
      expect((await llamar('POST', '/correos', nuevo('cotizacion', c))).estado).toBe(201);
      await ok('PUT', '/parametros', { valores: { correosDia: 500 } });
      expect((await llamar('PUT', '/parametros', { valores: { correosDia: 5001 } })).estado).toBe(400);
    });

    it('cada uno envía y ve lo que su permiso le deja, y nada de otra empresa', async () => {
      const c = await cotizar();
      const { id } = await ok('POST', '/correos', nuevo('cotizacion', c));
      const [cajero, contador] = [await encargado('Cajero'), await encargado('Contador')];
      // El cajero vende y cobra, pero no lee documentos tributarios. El contador no cotiza.
      expect((await llamar('GET', `/correos/borrador?tipo=cotizacion&id=${c}`, undefined, cajero)).estado).toBe(200);
      expect((await llamar('GET', `/correos/borrador?tipo=cotizacion&id=${c}`, undefined, contador)).estado).toBe(403);
      expect((await llamar('POST', '/correos', nuevo('cotizacion', c), contador)).estado).toBe(403);
      expect((await llamar('GET', '/correos?tipo=documento', undefined, cajero)).estado).toBe(403);
      expect((await llamar('GET', '/correos', undefined, cajero)).estado).toBe(403);
      expect((await ok('GET', `/correos?documentoId=${c}`, undefined, cajero)).total).toBe(1);
      expect((await ok('GET', `/correos?documentoId=${c}`, undefined, contador)).total).toBe(0);
      expect((await llamar('POST', `/correos/${id}/reintentar`, undefined, contador)).estado).toBe(403);
      expect((await ok('GET', '/correos?limite=1')).datos).toHaveLength(1);
      expect((await llamar('GET', '/correos/configuracion', undefined, cajero)).estado).toBe(403);

      expect((await ok('GET', '/correos', undefined, otra)).total).toBe(0);
      expect((await llamar('GET', `/correos/borrador?tipo=cotizacion&id=${c}`, undefined, otra)).estado).toBe(404);
      expect((await llamar('POST', '/correos', nuevo('cotizacion', c), otra)).estado).toBe(404);
      expect((await llamar('POST', `/correos/${id}/reintentar`, undefined, otra)).estado).toBe(404);
      // El mismo id en otra empresa es otro correo.
      const suCaja = (await ok('GET', '/sucursales', undefined, otra))[0].cajas[0].id;
      const suProducto = (await ok('POST', '/productos', { nombre: 'Pala', precio: 1000 }, otra)).id;
      const suya = (await ok('POST', '/cotizaciones', { cajaId: suCaja, lineas: [{ productoId: suProducto, cantidad: 1 }] }, otra)).id;
      expect((await ok('POST', '/correos', { ...nuevo('cotizacion', suya), id }, otra)).documentoId).toBe(suya);
      expect((await ok('GET', `/correos?documentoId=${c}`)).datos[0].documentoId).toBe(c);
    });

    it('no envía lo anulado, lo que falta aprobar ni un aviso desde aquí', async () => {
      const c = await cotizar();
      await ok('POST', `/cotizaciones/${c}/anular`);
      expect((await llamar('POST', '/correos', nuevo('cotizacion', c))).cuerpo.mensaje).toMatch(/anulada/);
      const proveedorId = (await ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial: 'Pinturas', email: 'v@pinturas.cl' })).id;
      const o = await ok('POST', '/ordenes-compra', { proveedorId, sucursalId, lineas: [{ productoId: taladro, cantidad: 1, costoUnitario: 5 }] }, await encargado('Encargado'));
      expect(o.estado).toBe('por_aprobar');
      expect((await llamar('POST', '/correos', nuevo('orden_compra', o.id))).cuerpo.mensaje).toMatch(/aún no está aprobada/);
      await ok('POST', `/ordenes-compra/${o.id}/aprobar`, {});
      expect((await ok('GET', `/correos/borrador?tipo=orden_compra&id=${o.id}`)).para).toEqual(['v@pinturas.cl']);
      await ok('POST', '/correos', nuevo('orden_compra', o.id));
      await correo.correr();
      expect(textoPdf(correo.enviados[0].adjuntos[0].contenido)[0]).toContain('ORDEN DE COMPRA');
      expect((await llamar('POST', '/correos', nuevo('aviso_cobranza', c))).estado).toBe(400);
      expect((await llamar('POST', '/correos', nuevo('alerta', c))).estado).toBe(400);
    });

    it('sin correo configurado, la app lo dice y no ofrece nada', async () => {
      expect((await ok('GET', '/auth/yo')).correoDisponible).toBe(true);
      vi.stubEnv('SMTP_URL', '');
      expect((await ok('GET', '/auth/yo')).correoDisponible).toBe(false);
      const c = await cotizar();
      expect((await ok('GET', `/correos/borrador?tipo=cotizacion&id=${c}`)).disponible).toBe(false);
      expect(await llamar('POST', '/correos', nuevo('cotizacion', c))).toMatchObject({ estado: 409, cuerpo: { codigo: 'correo_no_disponible' } });
      expect(await ok('GET', '/correos/configuracion')).toMatchObject({ disponible: false, remitente: null, facturasAutomaticas: false });
      expect((await llamar('PUT', '/correos/configuracion', { facturasAutomaticas: true })).estado).toBe(409);
      expect((await pedirArchivo(ctx, `/cotizaciones/${c}/pdf`, t)).estado).toBe(200);
    });
  });

  describe('estado de cuenta por correo', () => {
    it('lleva el período elegido, y al reintentar es el mismo', async () => {
      const c = await cliente('Rango SpA');
      const v = await facturar(c, 2);
      await sql(`UPDATE ventas SET creada_en = creada_en - interval '40 days' WHERE id = $1`, [v]);
      await ok('POST', '/cobros', { clienteId: c, fecha: sumarDias(hoy, -10), medio: 'transferencia', monto: 3800 });
      const rango = { desde: sumarDias(hoy, -60), hasta: sumarDias(hoy, -20) };
      const consulta = `desde=${rango.desde}&hasta=${rango.hasta}`;
      // Antes del pago debía todo; hoy, el resto.
      expect((await ok('GET', `/correos/borrador?tipo=estado_cuenta&id=${c}&${consulta}`)).mensaje).toContain('$23.800');
      expect((await ok('GET', `/correos/borrador?tipo=estado_cuenta&id=${c}`)).mensaje).toContain('$20.000');

      correo.entregar.mockRejectedValueOnce(new ErrorEntrega('No', 'definitivo', 'x'));
      const { id } = await ok('POST', '/correos', nuevo('estado_cuenta', c, rango));
      await correo.correr();
      await ok('POST', `/correos/${id}/reintentar`);
      await correo.correr();
      const hoja = textoPdf(correo.enviados[0].adjuntos[0].contenido).join('\n');
      const chilena = (f: string) => f.split('-').reverse().join('-');
      expect(correo.enviados[0].adjuntos[0].nombre).toBe(`Estado-de-cuenta-${rango.hasta}.pdf`);
      expect(hoja).toContain(`${chilena(rango.desde)} al ${chilena(rango.hasta)}`);
      expect(hoja).not.toContain('$20.000');
      expect(await sql(`SELECT desde::text, hasta::text FROM correos_enviados WHERE id = $1`, [id])).toEqual([rango]);

      // Sin fechas quedan guardados los últimos 90 días.
      const libre = (await ok('POST', '/correos', nuevo('estado_cuenta', c))).id;
      expect(await sql(`SELECT desde::text, hasta::text FROM correos_enviados WHERE id = $1`, [libre])).toEqual([{ desde: sumarDias(hoy, -90), hasta: hoy }]);
      // El historial del cliente, con cobranza.ver.
      expect((await ok('GET', `/correos?tipo=estado_cuenta&clienteId=${c}`, undefined, await encargado('Cajero'))).total).toBe(2);
    });

    it('rechaza un período al revés, inexistente o en otro tipo de documento', async () => {
      const c = await cliente('Fechas SpA');
      const cot = await cotizar();
      const alReves = { desde: hoy, hasta: sumarDias(hoy, -1) };
      expect((await llamar('POST', '/correos', nuevo('estado_cuenta', c, alReves))).estado).toBe(400);
      expect((await llamar('GET', `/correos/borrador?tipo=estado_cuenta&id=${c}&desde=${alReves.desde}&hasta=${alReves.hasta}`)).estado).toBe(400);
      expect((await llamar('POST', '/correos', nuevo('cotizacion', cot, { desde: hoy }))).estado).toBe(400);
      expect((await llamar('GET', `/correos/borrador?tipo=cotizacion&id=${cot}&hasta=${hoy}`)).estado).toBe(400);
      expect((await llamar('POST', '/correos', nuevo('estado_cuenta', c, { desde: '2026-02-31' }))).estado).toBe(400);
    });
  });

  describe('configuración', () => {
    it('textos propios con sus variables, y volver al inicial', async () => {
      const c = await ok('GET', '/correos/configuracion');
      expect(c).toMatchObject({ disponible: true, remitente: 'Ferretería El Perno SpA <no-responder@prueba.test>', facturasAutomaticas: false });
      expect(c.plantillas.map((p: any) => [p.tipo, p.esInicial])).toEqual([['documento', true], ['cotizacion', true], ['orden_compra', true], ['estado_cuenta', true], ['solicitud_cotizacion', true]]);
      const guardar = (p: object) => llamar('PUT', '/correos/configuracion', { plantillas: [p] });
      expect((await guardar({ tipo: 'cotizacion', asunto: 'Precio {numero}', mensaje: 'Son {totl}' })).cuerpo.mensaje).toMatch(/No existe \{totl\}/);
      expect((await guardar({ tipo: 'cotizacion', asunto: 'Precio', mensaje: '{saldo}' })).estado).toBe(400);
      const r = (await guardar({ tipo: 'cotizacion', asunto: 'Precio {numero}', mensaje: 'Son {total}, {cliente}' })).cuerpo;
      expect(r.plantillas[1]).toMatchObject({ asunto: 'Precio {numero}', esInicial: false });
      const cot = await cotizar(await cliente('Luz'));
      expect(await ok('GET', `/correos/borrador?tipo=cotizacion&id=${cot}`)).toMatchObject({ asunto: expect.stringMatching(/^Precio \d+$/), mensaje: 'Son $23.800, Luz' });
      expect((await ok('GET', '/correos/configuracion', undefined, otra)).plantillas[1].esInicial).toBe(true);
      expect((await guardar({ tipo: 'cotizacion', restaurar: true })).cuerpo.plantillas[1]).toEqual(c.plantillas[1]);
    });

    it('con el envío automático, cada factura sale una vez a los clientes con correo', async () => {
      const [con, sin] = [await cliente('Con correo'), await cliente('Sin correo', null)];
      const deVenta = async (v: string) => sql(`SELECT co.* FROM correos_enviados co JOIN documentos d ON d.id = co.documento_id WHERE d.venta_id = $1`, [v]);
      expect(await deVenta(await facturar(con))).toEqual([]);

      await ok('PUT', '/correos/configuracion', { facturasAutomaticas: true });
      // La primera emisión falla: sale después, cuando de verdad tiene folio.
      sii.fallarProximas(1);
      const v = await facturar(con);
      expect(await deVenta(v)).toEqual([]);
      const [doc] = await sql(`SELECT id FROM documentos WHERE venta_id = $1`, [v]);
      await ok('POST', `/documentos/${doc.id}/reintentar`);
      await ok('POST', `/documentos/${doc.id}/reintentar`);
      expect(await deVenta(v)).toEqual([expect.objectContaining({ automatico: true, creado_por: null, para: ['compras@cliente.cl'], estado: 'pendiente' })]);
      expect(await deVenta(await facturar(sin))).toEqual([]);

      // La nota de crédito también sale; una boleta, no.
      const nota = randomUUID();
      await ok('POST', `/ventas/${v}/devoluciones`, { id: nota, lineas: [{ linea: 1, cantidad: 1 }], motivo: 'Falló', medio: 'transferencia' });
      await correo.correr();
      expect(correo.enviados.map((c) => c.adjuntos[0].nombre.replace(/\d+/, 'N')).sort()).toEqual(['Factura-N.pdf', 'Nota-de-credito-N.pdf']);
      expect(correo.enviados.every((c) => c.automatico)).toBe(true);

      // Al tope del día queda anotada, a la vista, y la factura se emite igual.
      await sql(`UPDATE correos_enviados SET encolado_en = now() WHERE tenant_id = $1`, [tenantId]);
      await ok('PUT', '/parametros', { valores: { correosDia: 1 } });
      const ultima = await facturar(con);
      expect(await deVenta(ultima)).toEqual([expect.objectContaining({ estado: 'fallido', error: expect.stringContaining('tope de 1 correos') })]);
      expect((await sql(`SELECT estado FROM documentos WHERE venta_id = $1`, [ultima]))[0].estado).toBe('emitido');
      await ok('PUT', '/parametros', { valores: { correosDia: 500 } });
      await ok('PUT', '/correos/configuracion', { facturasAutomaticas: false });
    });
  });

  it('una alerta propia avisa también por correo a quien la creó, si lo pidió', async () => {
    const r = await ok('POST', '/reportes/medida', { id: randomUUID(), nombre: 'Cuánto se vendió', definicion: { conjunto: 'ventas', dimensiones: [], medidas: ['documentos'], filtros: [] } });
    const base = { reporteId: r.id, medida: 'documentos', operador: 'mayor', umbral: 0, frecuencia: 'hora' };
    const con = await ok('POST', '/alertas', { ...base, id: randomUUID(), nombre: 'Hay <ventas>', porCorreo: true });
    const sin = await ok('POST', '/alertas', { ...base, id: randomUUID(), nombre: 'Callada' });
    expect([con.porCorreo, sin.porCorreo]).toEqual([true, false]);
    await sql(`UPDATE alertas_propias SET proxima_revision = now()`);
    await sql(`UPDATE jobs SET ejecutar_en = now() WHERE tipo = 'alertas.revisar'`);
    await ctx.worker.procesarPendientes(50);
    await correo.correr();
    const [{ email }] = await sql(`SELECT u.email FROM usuarios u JOIN alertas_propias a ON a.creada_por = u.id WHERE a.id = $1`, [con.id]);
    expect(correo.enviados).toHaveLength(1);
    expect(correo.enviados[0]).toMatchObject({ para: [email], asunto: 'Alerta: Hay <ventas>', automatico: true, adjuntos: [] });
    expect(correo.enviados[0].texto).toContain(`https://erp.prueba.test/reportes/medida/${r.id}`);
    expect(correo.enviados[0].html).toContain('Hay &lt;ventas&gt;');
    // En la app quedan las dos.
    expect((await ok('GET', '/notificaciones')).datos.map((n: any) => n.titulo).sort()).toEqual(['Callada', 'Hay <ventas>']);
  });
});
