import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { proximaHoraEnChile } from '../src/comun/fechas';
import { CuadraturaService } from '../src/integracion/cuadratura.service';
import { EntregasService, esperaEntrega, OutboxService } from '../src/integracion/outbox.service';
import { esIpOCidr, ipPermitida, LimitadorPorMinuto } from '../src/integracion/llaves';
import { Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';

type Empresa = Awaited<ReturnType<typeof registrarEmpresa>>;

interface Llamada {
  url: string;
  init: RequestInit;
}

describe('integraciones', () => {
  let ctx: Contexto;
  let base: string;
  let a: Empresa;
  let b: Empresa;
  let entregas: EntregasService;
  /** Secreto de la conexión crmv de la empresa A (se muestra una vez al crearla). */
  let secretoCrmvA: string;

  /** Petición con encabezados libres (llave, Idempotency-Key, webhooks). */
  const pedir = async (metodo: string, ruta: string, o: { llave?: string; cuerpo?: unknown; crudo?: string; encabezados?: Record<string, string> } = {}) => {
    const res = await fetch(`${base}${ruta}`, {
      method: metodo,
      headers: {
        'content-type': 'application/json',
        ...(o.llave ? { authorization: `Bearer ${o.llave}` } : {}),
        ...(o.encabezados ?? {}),
      },
      body: o.crudo ?? (o.cuerpo === undefined ? undefined : JSON.stringify(o.cuerpo)),
    });
    const texto = await res.text();
    return { estado: res.status, cuerpo: texto ? JSON.parse(texto) : undefined, encabezados: res.headers };
  };

  const crearLlave = async (e: Empresa, cuerpo: Record<string, unknown>) => {
    const r = await ctx.http('POST', '/integraciones/llaves', {
      token: e.tokens.accessToken,
      cuerpo: { nombre: 'Llave de prueba', sistema: 'crmv', permisos: ['empresa.leer'], ...cuerpo },
    });
    expect(r.estado).toBe(201);
    return r.cuerpo as { llave: string; id: string; prefijo: string };
  };

  const conectar = async (e: Empresa, sistema: string, cuerpo: Record<string, unknown> = {}) => {
    const r = await ctx.http('PUT', `/integraciones/conexiones/${sistema}`, {
      token: e.tokens.accessToken,
      cuerpo: { activa: true, urlBase: `https://${sistema}.prueba.test/api`, ...cuerpo },
    });
    expect(r.estado).toBe(200);
    return r.cuerpo;
  };

  const crearCliente = async (e: Empresa, razonSocial = 'Cliente de Prueba Ltda') => {
    const rut = rutDePrueba();
    const r = await ctx.http('POST', '/clientes', { token: e.tokens.accessToken, cuerpo: { rut, razonSocial } });
    expect(r.estado).toBe(201);
    return { id: r.cuerpo.id as string, rut: r.cuerpo.rut as string };
  };

  const enviarWebhook = (o: {
    empresa: Empresa;
    sistema?: string;
    evento: string;
    id: string;
    cuerpo: unknown;
    secreto: string;
    timestamp?: number;
    firma?: string;
  }) => {
    const crudo = JSON.stringify(o.cuerpo);
    const ts = String(o.timestamp ?? Math.floor(Date.now() / 1000));
    const firma = o.firma ?? `v1=${createHmac('sha256', o.secreto).update(`${ts}.${crudo}`).digest('hex')}`;
    return pedir('POST', '/integracion/v1/webhooks', {
      crudo,
      encabezados: {
        'x-integracion-sistema': o.sistema ?? 'crmv',
        'x-integracion-empresa': o.empresa.yo.empresa.rut,
        'x-integracion-evento': o.evento,
        'x-integracion-id': o.id,
        'x-integracion-timestamp': ts,
        'x-integracion-firma': firma,
      },
    });
  };

  const eventosDe = (e: Empresa, recursoId: string) =>
    ctx.db.tx(e.tenantId, (q) =>
      q<{ sistema_destino: string; evento: string; estado: string }>(
        `SELECT sistema_destino, evento, estado FROM outbox_eventos WHERE recurso_id = $1 ORDER BY sistema_destino`,
        [recursoId],
      ),
    );

  beforeAll(async () => {
    ctx = await crearContexto();
    base = `${await ctx.app.getUrl()}/api`;
    entregas = ctx.app.get(EntregasService);
    a = await registrarEmpresa(ctx, { razonSocial: 'Empresa A SpA' });
    b = await registrarEmpresa(ctx, { razonSocial: 'Empresa B SpA' });
    const crmv = await conectar(a, 'crmv', { llaveRemota: 'crmv_live_llave-remota-secreta-123' });
    secretoCrmvA = crmv.secreto;
    expect(secretoCrmvA).toMatch(/^whsec_[0-9a-f]{64}$/);
    await conectar(a, 'rrhh');
  });
  afterAll(() => ctx.cerrar());

  describe('autenticación con llave', () => {
    it('una llave válida responde el ping con su empresa; sin llave o con sesión de usuario, 401', async () => {
      const { llave, prefijo } = await crearLlave(a, { nombre: 'CRMV producción' });
      expect(llave).toMatch(/^erpia_live_[0-9A-Za-z]{40}$/);
      expect(llave.slice(11, 19)).toBe(prefijo);
      const r = await pedir('GET', '/integracion/v1/ping', { llave });
      expect(r.estado).toBe(200);
      expect(r.cuerpo).toEqual({
        ok: true, sistema: 'erpia', empresa: { rut: a.yo.empresa.rut, razonSocial: 'Empresa A SpA' },
        llave: { nombre: 'CRMV producción', permisos: ['empresa.leer'] },
      });
      expect((await pedir('GET', '/integracion/v1/ping')).estado).toBe(401);
      expect((await pedir('GET', '/integracion/v1/ping', { llave: a.tokens.accessToken })).estado).toBe(401);
      expect((await pedir('GET', '/integracion/v1/ping', { llave: `erpia_live_${'x'.repeat(40)}` })).estado).toBe(401);

      const resumen = await ctx.http('GET', '/integraciones', { token: a.tokens.accessToken });
      const vista = resumen.cuerpo.llaves.find((l: { prefijo: string }) => l.prefijo === prefijo);
      expect(vista.usadaEn).not.toBeNull();
      expect(JSON.stringify(resumen.cuerpo)).not.toContain(llave);
    });

    it('una llave revocada deja de funcionar', async () => {
      const { llave, id } = await crearLlave(a, {});
      expect((await pedir('GET', '/integracion/v1/empresa', { llave })).estado).toBe(200);
      const r = await ctx.http('POST', `/integraciones/llaves/${id}/revocar`, { token: a.tokens.accessToken });
      expect(r.estado).toBe(201);
      expect(r.cuerpo.revocadaEn).not.toBeNull();
      expect((await pedir('GET', '/integracion/v1/ping', { llave })).estado).toBe(401);
    });

    it('sin el permiso de la ruta, 403', async () => {
      const { llave } = await crearLlave(a, { permisos: ['empresa.leer'] });
      const r = await pedir('GET', '/integracion/v1/clientes', { llave });
      expect(r.estado).toBe(403);
      expect(r.cuerpo.mensaje).toContain('clientes.leer');
    });

    it('desde una IP fuera de la lista, 403', async () => {
      const fuera = await crearLlave(a, { ipsPermitidas: ['10.0.0.0/8', '2001:db8::/32'] });
      expect((await pedir('GET', '/integracion/v1/ping', { llave: fuera.llave })).estado).toBe(403);
      const dentro = await crearLlave(a, { ipsPermitidas: ['127.0.0.0/8'] });
      expect((await pedir('GET', '/integracion/v1/ping', { llave: dentro.llave })).estado).toBe(200);
    });

    it('al superar el límite por minuto, 429 con Retry-After', async () => {
      const { llave } = await crearLlave(a, { limitePorMinuto: 3 });
      for (let i = 0; i < 3; i++) expect((await pedir('GET', '/integracion/v1/ping', { llave })).estado).toBe(200);
      const r = await pedir('GET', '/integracion/v1/ping', { llave });
      expect(r.estado).toBe(429);
      expect(Number(r.encabezados.get('retry-after'))).toBeGreaterThan(0);
    });

    it('solo quien tiene integraciones.gestionar administra las integraciones', async () => {
      const encargado = await invitar(ctx, a.tokens.accessToken, { rol: 'Encargado' });
      expect((await ctx.http('GET', '/integraciones', { token: encargado.tokens.accessToken })).estado).toBe(403);
      expect((await ctx.http('POST', '/integraciones/llaves', { token: encargado.tokens.accessToken, cuerpo: {} })).estado).toBe(403);
    });

    it('valida permisos, IPs y la URL de la conexión', async () => {
      const t = a.tokens.accessToken;
      expect((await ctx.http('POST', '/integraciones/llaves', { token: t, cuerpo: { nombre: 'X1', sistema: 'crmv', permisos: ['ventas.crear'] } })).estado).toBe(400);
      expect((await ctx.http('POST', '/integraciones/llaves', { token: t, cuerpo: { nombre: 'X1', sistema: 'crmv', permisos: ['empresa.leer'], ipsPermitidas: ['300.1.1.1'] } })).estado).toBe(400);
      const r = await ctx.http('PUT', '/integraciones/conexiones/inventario', { token: t, cuerpo: { activa: true, urlBase: 'http://inventario.prueba.test' } });
      expect(r.estado).toBe(400);
      expect(r.cuerpo.errores.urlBase).toBeDefined();
      expect((await ctx.http('PUT', '/integraciones/conexiones/otro', { token: t, cuerpo: { activa: true, urlBase: 'https://x.test' } })).estado).toBe(400);
    });

    it('funciones de apoyo: CIDR, IPv6 y ventana de un minuto', () => {
      expect(esIpOCidr('200.1.2.0/24')).toBe(true);
      expect(esIpOCidr('2001:db8::/129')).toBe(false);
      expect(ipPermitida('::ffff:10.1.2.3', ['10.0.0.0/8'])).toBe(true);
      expect(ipPermitida('2001:db8::1', ['2001:db8::/32'])).toBe(true);
      expect(ipPermitida('2001:db9::1', ['2001:db8::/32'])).toBe(false);
      expect(ipPermitida('1.2.3.4', [])).toBe(true);
      const l = new LimitadorPorMinuto();
      expect(l.consumir('x', 1, 0)).toBe(0);
      expect(l.consumir('x', 1, 30_000)).toBe(30);
      expect(l.consumir('x', 1, 60_000)).toBe(0);
    });
  });

  describe('rutas de datos', () => {
    it('aislamiento: con la llave de A no se ve ningún cliente de B', async () => {
      const deA = await crearCliente(a, 'Cliente de A');
      const deB = await crearCliente(b, 'Cliente de B');
      const { llave } = await crearLlave(a, { permisos: ['clientes.leer'] });

      const lista = await pedir('GET', '/integracion/v1/clientes?limite=500', { llave });
      expect(lista.estado).toBe(200);
      const ruts = lista.cuerpo.datos.map((c: { rut: string }) => c.rut);
      expect(ruts).toContain(deA.rut);
      expect(ruts).not.toContain(deB.rut);
      expect((await pedir('GET', `/integracion/v1/clientes/por-rut/${deB.rut}`, { llave })).estado).toBe(404);
      const propio = await pedir('GET', `/integracion/v1/clientes/por-rut/${deA.rut}`, { llave });
      expect(propio.cuerpo).toMatchObject({ id: deA.id, rut: deA.rut, razonSocial: 'Cliente de A', externos: [] });
    });

    it('pagina con cursor por fecha de actualización', async () => {
      for (let i = 0; i < 3; i++) await crearCliente(a, `Cliente paginado ${i}`);
      const { llave } = await crearLlave(a, { permisos: ['clientes.leer'] });
      const vistos: string[] = [];
      let cursor: string | null = '';
      let paginas = 0;
      while (cursor !== null) {
        const r = await pedir('GET', `/integracion/v1/clientes?limite=2${cursor ? `&cursor=${cursor}` : ''}`, { llave });
        expect(r.estado).toBe(200);
        vistos.push(...r.cuerpo.datos.map((c: { id: string }) => c.id));
        cursor = r.cuerpo.siguiente;
        paginas++;
      }
      expect(paginas).toBeGreaterThan(1);
      expect(new Set(vistos).size).toBe(vistos.length);
      const [{ n }] = await ctx.db.tx(a.tenantId, (q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM clientes`));
      expect(vistos.length).toBe(n);
      expect((await pedir('GET', '/integracion/v1/clientes?cursor=basura', { llave })).estado).toBe(400);
    });

    it('empresa, sucursales, productos, stock y cuadratura', async () => {
      const { llave } = await crearLlave(a, { permisos: ['empresa.leer', 'sucursales.leer', 'productos.leer', 'stock.leer'] });
      const p = await ctx.http('POST', '/productos', { token: a.tokens.accessToken, cuerpo: { nombre: 'Bebida 1,5 L', precio: 1990, codigosBarra: ['7800000000017'] } });
      expect(p.estado).toBe(201);

      expect((await pedir('GET', '/integracion/v1/empresa', { llave })).cuerpo).toMatchObject({ rut: a.yo.empresa.rut, rubro: 'minimarket' });
      const suc = await pedir('GET', '/integracion/v1/sucursales', { llave });
      expect(suc.cuerpo.datos).toHaveLength(1);
      const prods = await pedir('GET', '/integracion/v1/productos', { llave });
      expect(prods.cuerpo.datos.find((x: { id: string }) => x.id === p.cuerpo.id)).toMatchObject({ precio: 1990, codigosBarra: ['7800000000017'], activo: true });
      const stock = await pedir('GET', `/integracion/v1/stock?productoIds=${p.cuerpo.id}`, { llave });
      expect(stock.estado).toBe(200);
      expect(Array.isArray(stock.cuerpo.datos)).toBe(true);
      const cu = await pedir('GET', '/integracion/v1/cuadratura?fecha=2026-01-01', { llave });
      expect(cu.cuerpo).toEqual({ fecha: '2026-01-01', totales: { clientesActualizados: 0, productosActualizados: 0, eventosEmitidos: 0 } });
      expect((await pedir('GET', '/integracion/v1/cuadratura?fecha=ayer', { llave })).estado).toBe(400);

      // Crear el producto avisó a las conexiones activas.
      expect((await eventosDe(a, p.cuerpo.id)).map((e) => `${e.sistema_destino}:${e.evento}`)).toEqual(['crmv:producto.guardado', 'rrhh:producto.guardado']);
    });

    it('PUT por RUT con la misma Idempotency-Key aplica una vez y no avisa de vuelta al sistema de la llave', async () => {
      const { llave } = await crearLlave(a, { nombre: 'CRMV clientes', sistema: 'crmv', permisos: ['clientes.leer', 'clientes.escribir'] });
      const rut = rutDePrueba();
      const cuerpo = { razonSocial: 'Comercial Desde CRMV Ltda', giro: 'Comercio', email: 'pagos@desdecrmv.test', externoId: 'org-991' };
      const enviar = (clave: string | undefined, c: object = cuerpo) =>
        pedir('PUT', `/integracion/v1/clientes/por-rut/${rut}`, { llave, cuerpo: c, encabezados: clave ? { 'idempotency-key': clave } : {} });

      expect((await enviar(undefined)).estado).toBe(400);
      const r1 = await enviar('crmv:a:1');
      expect(r1.estado).toBe(200);
      expect(r1.cuerpo).toMatchObject({ rut, razonSocial: 'Comercial Desde CRMV Ltda', giro: 'Comercio', externos: [{ sistema: 'crmv', externoId: 'org-991' }] });
      const r2 = await enviar('crmv:a:1', { ...cuerpo, razonSocial: 'No se aplica' });
      expect(r2.cuerpo).toEqual(r1.cuerpo);

      const eventos = await eventosDe(a, r1.cuerpo.id);
      expect(eventos.map((e) => `${e.sistema_destino}:${e.evento}`)).toEqual(['rrhh:cliente.guardado']);
      const auditoria = await ctx.db.tx(a.tenantId, (q) =>
        q(`SELECT actor_id, accion, cambios FROM audit_logs WHERE entidad = 'cliente' AND entidad_id = $1`, [r1.cuerpo.id]),
      );
      expect(auditoria).toHaveLength(1);
      // A nombre de la persona responsable de la llave (quien la creó), y diciendo qué llave fue.
      expect(auditoria[0]).toMatchObject({ actor_id: a.yo.usuario.id, accion: 'crear', cambios: { llave: 'CRMV clientes', sistema: 'crmv' } });

      // Otra llave de idempotencia sí aplica (edición).
      const r3 = await enviar('crmv:a:2', { razonSocial: 'Comercial Renombrada Ltda', externoId: 'org-991' });
      expect(r3.cuerpo).toMatchObject({ id: r1.cuerpo.id, razonSocial: 'Comercial Renombrada Ltda', giro: 'Comercio' });
      expect((await eventosDe(a, r1.cuerpo.id)).filter((e) => e.sistema_destino === 'crmv')).toHaveLength(0);
    });
  });

  describe('outbox y entregas', () => {
    let c: Empresa;
    let secreto: string;
    let llamadas: Llamada[];
    let respuesta: () => Response;

    beforeAll(async () => {
      c = await registrarEmpresa(ctx, { razonSocial: 'Empresa C SpA' });
      secreto = (await conectar(c, 'inventario')).secreto;
      llamadas = [];
      entregas.http = async (url, init) => {
        llamadas.push({ url, init });
        return respuesta();
      };
    });

    const evento = (id: string) =>
      ctx.db.tx(c.tenantId, (q) => q(`SELECT *, extract(epoch FROM proximo_intento_en - now())::int AS espera FROM outbox_eventos WHERE id = $1`, [id])).then((f) => f[0]);

    it('guardar un cliente encola cliente.guardado y la entrega va firmada', async () => {
      const cliente = await crearCliente(c, 'Cliente con Webhook');
      const [ev] = await ctx.db.tx(c.tenantId, (q) => q(`SELECT * FROM outbox_eventos WHERE recurso_id = $1`, [cliente.id]));
      expect(ev).toMatchObject({ sistema_destino: 'inventario', evento: 'cliente.guardado', estado: 'pendiente', idempotencia: `erpia:${c.tenantId}:${ev.id}` });
      const [trabajo] = await ctx.db.query(`SELECT estado FROM jobs WHERE tenant_id = $1 AND tipo = 'integraciones.entregar'`, [c.tenantId]);
      expect(trabajo.estado).toBe('pendiente');

      respuesta = () => new Response('{"ok":true}', { status: 200 });
      const r = await entregas.entregarPendientes(c.tenantId);
      expect(r).toMatchObject({ entregados: 1, fallidos: 0, repetirEnSegundos: null });
      const { url, init } = llamadas.at(-1)!;
      expect(url).toBe('https://inventario.prueba.test/api/integracion/webhooks/erpia');
      expect(init.redirect).toBe('manual');
      const h = init.headers as Record<string, string>;
      const cuerpo = String(init.body);
      expect(h['X-Integracion-Firma']).toBe(`v1=${createHmac('sha256', secreto).update(`${h['X-Integracion-Timestamp']}.${cuerpo}`).digest('hex')}`);
      expect(h).toMatchObject({ 'X-Integracion-Sistema': 'erpia', 'X-Integracion-Evento': 'cliente.guardado', 'X-Integracion-Id': ev.id, 'Idempotency-Key': ev.idempotencia });
      expect(JSON.parse(cuerpo)).toMatchObject({ id: ev.id, evento: 'cliente.guardado', empresa: { rut: c.yo.empresa.rut }, datos: { id: cliente.id, rut: cliente.rut } });
      expect(await evento(ev.id)).toMatchObject({ estado: 'entregado', intentos: 1, ultimo_codigo: 200 });
    });

    it('un 500 reprograma con espera, un 302 cuenta como fallo y tras 24 horas pasa a muerto (sin más reintentos automáticos)', async () => {
      const cliente = await crearCliente(c, 'Cliente con Fallas');
      const [{ id }] = await ctx.db.tx(c.tenantId, (q) => q(`SELECT id FROM outbox_eventos WHERE recurso_id = $1`, [cliente.id]));

      respuesta = () => new Response('se cayó', { status: 500 });
      expect(await entregas.entregarPendientes(c.tenantId)).toMatchObject({ entregados: 0, fallidos: 1 });
      let ev = await evento(id);
      expect(ev).toMatchObject({ estado: 'pendiente', intentos: 1, ultimo_codigo: 500 });
      expect(ev.ultimo_error).toContain('500');
      expect(ev.espera).toBeGreaterThanOrEqual(23);
      expect(ev.espera).toBeLessThanOrEqual(37);
      // Mientras no venza la espera no se vuelve a intentar.
      expect(await entregas.entregarPendientes(c.tenantId)).toMatchObject({ entregados: 0, fallidos: 0 });

      await ctx.db.pg.query(`UPDATE outbox_eventos SET proximo_intento_en = now() WHERE id = $1`, [id]);
      respuesta = () => new Response(null, { status: 302, headers: { location: 'https://otro.test' } });
      await entregas.entregarPendientes(c.tenantId);
      ev = await evento(id);
      expect(ev).toMatchObject({ estado: 'pendiente', intentos: 2, ultimo_codigo: 302 });
      expect(ev.ultimo_error).toContain('redirección');
      expect(ev.espera).toBeGreaterThanOrEqual(47);

      await ctx.db.pg.query(`UPDATE outbox_eventos SET proximo_intento_en = now(), creado_en = now() - interval '25 hours' WHERE id = $1`, [id]);
      respuesta = () => new Response('sigue caído', { status: 503 });
      const r = await entregas.entregarPendientes(c.tenantId);
      ev = await evento(id);
      expect(ev).toMatchObject({ estado: 'muerto', intentos: 3, ultimo_codigo: 503 });
      expect(r).toMatchObject({ muertos: 1, fallidos: 0, repetirEnSegundos: null });
      // Muerto: ya no se toma aunque venza la espera.
      await ctx.db.pg.query(`UPDATE outbox_eventos SET proximo_intento_en = now() - interval '1 hour' WHERE id = $1`, [id]);
      expect(await entregas.entregarPendientes(c.tenantId)).toMatchObject({ entregados: 0, fallidos: 0, muertos: 0 });

      const alertas = await ctx.http('GET', '/integraciones/alertas', { token: c.tokens.accessToken });
      expect(alertas.cuerpo).toEqual({ fallidos: 1, pendientes: 0 });

      // Reintentar lo deja para ya, y una entrega exitosa lo cierra.
      const re = await ctx.http('POST', '/integraciones/conexiones/inventario/reintentar', { token: c.tokens.accessToken });
      expect(re.cuerpo).toEqual({ reintentados: 1 });
      respuesta = () => new Response(null, { status: 204 });
      await entregas.entregarPendientes(c.tenantId);
      const final = await evento(id);
      expect(final).toMatchObject({ estado: 'entregado', intentos: 4 });
      expect(final.reactivado_en).not.toBeNull();
    });

    it('sin conexiones activas no se escribe nada; probar la conexión encola un ping solo a ese sistema', async () => {
      const cliente = await crearCliente(b, 'Sin conexiones');
      expect(await eventosDe(b, cliente.id)).toEqual([]);
      const ping = await ctx.http('POST', '/integraciones/conexiones/inventario/ping', { token: c.tokens.accessToken });
      expect(ping.estado).toBe(201);
      expect((await evento(ping.cuerpo.eventoId)).evento).toBe('ping');
      const eventos = await ctx.http('GET', '/integraciones/conexiones/inventario/eventos?estado=pendiente', { token: c.tokens.accessToken });
      expect(eventos.cuerpo.datos[0]).toMatchObject({ id: ping.cuerpo.eventoId, evento: 'ping', estado: 'pendiente' });
    });

    it('la espera crece al doble hasta una hora', () => {
      expect([0, 1, 2, 3].map(esperaEntrega)).toEqual([30, 60, 120, 240]);
      expect(esperaEntrega(20)).toBe(3600);
    });

    const encolar = (recursoId: string | null, n = 1) =>
      ctx.db.tx(c.tenantId, async (q) => {
        const ids: string[] = [];
        for (let i = 0; i < n; i++) {
          ids.push(...(await ctx.app.get(OutboxService).encolarEvento(q, c.tenantId, { evento: 'cliente.guardado', recursoId, cuerpo: { i } })));
        }
        return ids;
      });

    it('entrega en orden por recurso: un evento espera a que se entregue el anterior del mismo recurso', async () => {
      respuesta = () => new Response(null, { status: 204 });
      await entregas.entregarPendientes(c.tenantId); // deja la cola vacía
      const recurso = 'recurso-ordenado';
      const [primero] = await encolar(recurso);
      respuesta = () => new Response('caído', { status: 500 });
      expect(await entregas.entregarPendientes(c.tenantId)).toMatchObject({ entregados: 0, fallidos: 1 });

      // El segundo del mismo recurso está listo, pero el primero sigue sin entregar: no sale. Otro recurso, sí.
      const [segundo] = await encolar(recurso);
      const [otro] = await encolar('otro-recurso');
      respuesta = () => new Response(null, { status: 204 });
      const antes = llamadas.length;
      expect(await entregas.entregarPendientes(c.tenantId)).toMatchObject({ entregados: 1, fallidos: 0 });
      expect(llamadas.slice(antes).map((l) => (l.init.headers as Record<string, string>)['X-Integracion-Id'])).toEqual([otro]);
      expect((await evento(segundo)).estado).toBe('pendiente');
      expect((await evento(segundo)).intentos).toBe(0);

      // Vence la espera del primero: sale él y, en la vuelta siguiente, el segundo.
      await ctx.db.pg.query(`UPDATE outbox_eventos SET proximo_intento_en = now() WHERE id = $1`, [primero]);
      const r1 = await entregas.entregarPendientes(c.tenantId);
      expect(r1).toMatchObject({ entregados: 1, repetirEnSegundos: 15 });
      expect((await evento(primero)).estado).toBe('entregado');
      expect((await evento(segundo)).estado).toBe('pendiente');
      expect(await entregas.entregarPendientes(c.tenantId)).toMatchObject({ entregados: 1, repetirEnSegundos: null });
      expect((await evento(segundo)).estado).toBe('entregado');
      const ids = llamadas.slice(antes).map((l) => (l.init.headers as Record<string, string>)['X-Integracion-Id']);
      expect(ids).toEqual([otro, primero, segundo]);
    });

    it('un evento muerto no bloquea a los siguientes de su recurso', async () => {
      const recurso = 'recurso-muerto';
      const [muerto] = await encolar(recurso);
      await ctx.db.pg.query(`UPDATE outbox_eventos SET creado_en = now() - interval '25 hours' WHERE id = $1`, [muerto]);
      respuesta = () => new Response('caído', { status: 503 });
      expect(await entregas.entregarPendientes(c.tenantId)).toMatchObject({ muertos: 1 });
      expect((await evento(muerto)).estado).toBe('muerto');
      const [siguiente] = await encolar(recurso);
      respuesta = () => new Response(null, { status: 204 });
      expect(await entregas.entregarPendientes(c.tenantId)).toMatchObject({ entregados: 1 });
      expect((await evento(siguiente)).estado).toBe('entregado');
      expect((await evento(muerto)).estado).toBe('muerto');
      // Deja la empresa sin muertos para las pruebas siguientes.
      await ctx.db.pg.query(`UPDATE outbox_eventos SET estado = 'descartado' WHERE id = $1`, [muerto]);
    });

    it('envía en lotes y en una misma ejecución vacía la cola', async () => {
      await encolar(null, 12);
      respuesta = () => new Response(null, { status: 204 });
      const antes = llamadas.length;
      expect(await entregas.entregarPendientes(c.tenantId, 5)).toMatchObject({ entregados: 12, fallidos: 0, repetirEnSegundos: null });
      expect(llamadas.length - antes).toBe(12);
    });
  });

  describe('webhooks entrantes', () => {
    it('firma válida aplica; firma inválida o marca de tiempo vieja, 401; el mismo id se aplica una vez', async () => {
      const ping = await enviarWebhook({ empresa: a, evento: 'ping', id: 'crmv-ping-1', cuerpo: { datos: {} }, secreto: secretoCrmvA });
      expect(ping.estado).toBe(200);
      expect(ping.cuerpo).toMatchObject({ ok: true, resultado: 'aplicado' });

      const mala = await enviarWebhook({ empresa: a, evento: 'ping', id: 'crmv-ping-2', cuerpo: {}, secreto: 'whsec_otro' });
      expect(mala.estado).toBe(401);
      expect(mala.cuerpo.mensaje).toBe('Webhook no autorizado');
      const vieja = await enviarWebhook({ empresa: a, evento: 'ping', id: 'crmv-ping-3', cuerpo: {}, secreto: secretoCrmvA, timestamp: Math.floor(Date.now() / 1000) - 600 });
      expect(vieja.estado).toBe(401);
      // Empresa sin esa conexión: el mismo mensaje genérico.
      expect((await enviarWebhook({ empresa: b, evento: 'ping', id: 'x-1', cuerpo: {}, secreto: secretoCrmvA })).estado).toBe(401);

      const rut = rutDePrueba();
      const cuerpo = {
        id: 'ev-cli-1', evento: 'cliente.guardado',
        datos: { id: 'crmv-org-77', rut, razonSocial: 'Cliente Llegado de CRMV SpA', comuna: 'Ñuñoa', actualizadoEn: new Date().toISOString() },
      };
      const r1 = await enviarWebhook({ empresa: a, evento: 'cliente.guardado', id: 'ev-cli-1', cuerpo, secreto: secretoCrmvA });
      expect(r1.cuerpo).toMatchObject({ ok: true, resultado: 'aplicado' });
      const r2 = await enviarWebhook({ empresa: a, evento: 'cliente.guardado', id: 'ev-cli-1', cuerpo, secreto: secretoCrmvA });
      expect(r2.cuerpo).toEqual({ ok: true, repetido: true });

      const { llave } = await crearLlave(a, { permisos: ['clientes.leer'] });
      const cli = await pedir('GET', `/integracion/v1/clientes/por-rut/${rut}`, { llave });
      expect(cli.cuerpo).toMatchObject({ razonSocial: 'Cliente Llegado de CRMV SpA', comuna: 'Ñuñoa', externos: [{ sistema: 'crmv', externoId: 'crmv-org-77' }] });
      expect((await eventosDe(a, cli.cuerpo.id)).map((e) => e.sistema_destino)).toEqual(['rrhh']);
      const [{ n }] = await ctx.db.tx(a.tenantId, (q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM audit_logs WHERE entidad_id = $1`, [cli.cuerpo.id]));
      expect(n).toBe(1);

      const desconocido = await enviarWebhook({ empresa: a, evento: 'oportunidad.ganada', id: 'ev-x', cuerpo: {}, secreto: secretoCrmvA });
      expect(desconocido.cuerpo).toMatchObject({ ok: true, resultado: 'ignorado' });
      const invalido = await enviarWebhook({ empresa: a, evento: 'cliente.guardado', id: 'ev-malo', cuerpo: { datos: { rut: '1-1' } }, secreto: secretoCrmvA });
      expect(invalido.cuerpo).toMatchObject({ ok: false, resultado: 'error' });

      const recibidos = await ctx.http('GET', '/integraciones/conexiones/crmv/recibidos', { token: a.tokens.accessToken });
      expect(recibidos.cuerpo.datos.map((w: { eventoId: string; resultado: string }) => `${w.eventoId}:${w.resultado}`)).toEqual(
        expect.arrayContaining(['crmv-ping-1:aplicado', 'ev-cli-1:aplicado', 'ev-x:ignorado', 'ev-malo:error']),
      );
    });

    it('un cambio de CRMV más viejo que el local no pisa el dato', async () => {
      const local = await crearCliente(a, 'Nombre Local Vigente');
      const r = await enviarWebhook({
        empresa: a, evento: 'cliente.guardado', id: 'ev-viejo', secreto: secretoCrmvA,
        cuerpo: { datos: { id: 'crmv-org-5', rut: local.rut, razonSocial: 'Nombre Viejo de CRMV', actualizadoEn: new Date(Date.now() - 3_600_000).toISOString() } },
      });
      expect(r.cuerpo).toMatchObject({ ok: true, resultado: 'ignorado' });
      const [fila] = await ctx.db.tx(a.tenantId, (q) => q(`SELECT razon_social FROM clientes WHERE id = $1`, [local.id]));
      expect(fila.razon_social).toBe('Nombre Local Vigente');
      const [conflicto] = await ctx.db.tx(a.tenantId, (q) => q(`SELECT cambios FROM audit_logs WHERE entidad_id = $1 AND accion = 'conflicto_integracion'`, [local.id]));
      expect(conflicto.cambios.descartados.razonSocial.despues).toBe('Nombre Viejo de CRMV');

      // Uno más nuevo sí se aplica.
      const nuevo = await enviarWebhook({
        empresa: a, evento: 'cliente.guardado', id: 'ev-nuevo', secreto: secretoCrmvA,
        cuerpo: { datos: { id: 'crmv-org-5', rut: local.rut, razonSocial: 'Nombre Nuevo de CRMV', actualizadoEn: new Date(Date.now() + 1000).toISOString() } },
      });
      expect(nuevo.cuerpo.resultado).toBe('aplicado');
      const [despues] = await ctx.db.tx(a.tenantId, (q) => q(`SELECT razon_social FROM clientes WHERE id = $1`, [local.id]));
      expect(despues.razon_social).toBe('Nombre Nuevo de CRMV');
    });

    it('el secreto anterior vale durante la rotación y deja de valer al vencer', async () => {
      const rot = await ctx.http('POST', '/integraciones/conexiones/crmv/rotar-secreto', { token: a.tokens.accessToken });
      expect(rot.estado).toBe(201);
      const nuevo = rot.cuerpo.secreto as string;
      expect(nuevo).not.toBe(secretoCrmvA);
      expect((await enviarWebhook({ empresa: a, evento: 'ping', id: 'rot-1', cuerpo: {}, secreto: secretoCrmvA })).estado).toBe(200);
      expect((await enviarWebhook({ empresa: a, evento: 'ping', id: 'rot-2', cuerpo: {}, secreto: nuevo })).estado).toBe(200);

      await ctx.db.pg.query(`UPDATE conexiones_integracion SET secreto_anterior_vence_en = now() - interval '1 second' WHERE tenant_id = $1 AND sistema = 'crmv'`, [a.tenantId]);
      expect((await enviarWebhook({ empresa: a, evento: 'ping', id: 'rot-3', cuerpo: {}, secreto: secretoCrmvA })).estado).toBe(401);
      expect((await enviarWebhook({ empresa: a, evento: 'ping', id: 'rot-4', cuerpo: {}, secreto: nuevo })).estado).toBe(200);
      secretoCrmvA = nuevo;
    });
  });

  describe('cuadratura y secretos', () => {
    it('la cuadratura compara los totales del otro sistema y guarda las diferencias', async () => {
      const llamadas: Llamada[] = [];
      entregas.http = async (url, init) => {
        llamadas.push({ url, init });
        if (url.startsWith('https://crmv.')) {
          return Response.json({ fecha: '2026-01-01', totales: { clientesActualizados: 4, productosActualizados: 0, eventosEmitidos: 0 } });
        }
        return new Response('no', { status: 503 });
      };
      const { resultados } = await ctx.app.get(CuadraturaService).cuadrar(a.tenantId, '2026-01-01');
      expect(resultados.crmv).toMatchObject({ remoto: { clientesActualizados: 4 }, diferencias: [{ campo: 'clientesActualizados', local: 0, remoto: 4 }] });
      expect(resultados.rrhh.error).toContain('llave');
      const crmv = llamadas.find((l) => l.url.startsWith('https://crmv.'))!;
      expect(crmv.url).toBe('https://crmv.prueba.test/api/integracion/cuadratura?fecha=2026-01-01');
      expect((crmv.init.headers as Record<string, string>).Authorization).toBe('Bearer crmv_live_llave-remota-secreta-123');

      const resumen = await ctx.http('GET', '/integraciones', { token: a.tokens.accessToken });
      const conexion = resumen.cuerpo.conexiones.find((x: { sistema: string }) => x.sistema === 'crmv');
      expect(conexion).toMatchObject({ activa: true, tieneLlaveRemota: true, ultimaCuadratura: { fecha: '2026-01-01', diferencias: [{ campo: 'clientesActualizados' }] } });
      expect(conexion.ultimoEventoRecibido.evento).toBeDefined();
    });

    it('los secretos y las llaves quedan cifrados o como hash en la base', async () => {
      const { llave } = await crearLlave(a, {});
      const [c] = await ctx.db.pg.query<Record<string, string>>(
        `SELECT secreto_cifrado, secreto_anterior_cifrado, llave_remota_cifrada FROM conexiones_integracion WHERE tenant_id = $1 AND sistema = 'crmv'`,
        [a.tenantId],
      ).then((r) => r.rows);
      expect(c.secreto_cifrado).toMatch(/^v1:/);
      expect(c.secreto_cifrado).not.toContain(secretoCrmvA);
      expect(c.secreto_anterior_cifrado).toMatch(/^v1:/);
      expect(c.llave_remota_cifrada).toMatch(/^v1:/);
      expect(c.llave_remota_cifrada).not.toContain('llave-remota-secreta');
      const { rows } = await ctx.db.pg.query(`SELECT row_to_json(l)::text AS fila FROM llaves_integracion l WHERE tenant_id = $1`, [a.tenantId]);
      for (const r of rows as { fila: string }[]) expect(r.fila).not.toContain(llave.slice(11));
      const { rows: auditoria } = await ctx.db.pg.query(`SELECT cambios::text AS c FROM audit_logs WHERE tenant_id = $1`, [a.tenantId]);
      for (const r of auditoria as { c: string }[]) {
        expect(r.c).not.toContain(secretoCrmvA);
        expect(r.c).not.toContain('llave-remota-secreta');
      }
    });

    it('la cuadratura se programa a las 03:00 de Chile, con y sin horario de verano', () => {
      expect(proximaHoraEnChile(3, new Date('2026-12-08T12:00:00Z')).toISOString()).toBe('2026-12-09T06:00:00.000Z');
      expect(proximaHoraEnChile(3, new Date('2026-07-01T12:00:00Z')).toISOString()).toBe('2026-07-02T07:00:00.000Z');
      expect(proximaHoraEnChile(3, new Date('2026-12-08T05:00:00Z')).toISOString()).toBe('2026-12-08T06:00:00.000Z');
    });

    it('la RLS no deja leer llaves de otra empresa sin conocer su hash', async () => {
      await crearLlave(a, {});
      const filas = await ctx.db.tx(b.tenantId, (q) => q(`SELECT 1 FROM llaves_integracion WHERE tenant_id = $1`, [a.tenantId]));
      expect(filas).toEqual([]);
      const sinEmpresa = await ctx.db.query(`SELECT 1 FROM llaves_integracion`);
      expect(sinEmpresa).toEqual([]);
    });
  });
});
