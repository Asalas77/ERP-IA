import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ZodObject } from 'zod';
import { hoyEnChile } from '../src/comun/fechas';
import { encolarCorreo } from '../src/correo/cola';
import * as esquemas from '../src/integracion/esquemas';
import { CLAVES_PERMISOS_INTEGRACION } from '../src/integracion/permisos';
import { TrabajosService } from '../src/trabajos/trabajos.service';
import { crearApiSiiFalsa } from './api-sii-falsa';
import { Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';

type Empresa = Awaited<ReturnType<typeof registrarEmpresa>>;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const EJEMPLOS = join(__dirname, '../../../docs/integraciones/ejemplos');

describe('API abierta', () => {
  let ctx: Contexto;
  let base: string;
  let e: Empresa;
  let t: string;
  let sucursalId: string;
  let todas: string;
  const hoy = hoyEnChile();

  const app = (metodo: string, ruta: string, cuerpo?: unknown, token = t) => ctx.http(metodo as 'POST', ruta, { token, cuerpo });
  const ok = async (metodo: string, ruta: string, cuerpo?: unknown, token = t): Promise<any> => {
    const r = await app(metodo, ruta, cuerpo, token);
    expect(r.estado, `${metodo} ${ruta}: ${JSON.stringify(r.cuerpo)}`).toBeLessThan(300);
    return r.cuerpo;
  };
  /** Una petición de otro sistema. Las escrituras llevan una Idempotency-Key nueva, salvo que se indique. */
  const api = async (metodo: string, ruta: string, cuerpo?: unknown, o: { llave?: string; clave?: string | null; ifMatch?: string } = {}) => {
    const res = await fetch(`${base}/integracion/v1${ruta}`, {
      method: metodo,
      headers: {
        authorization: `Bearer ${o.llave ?? todas}`, 'content-type': 'application/json',
        ...(metodo === 'GET' || o.clave === null ? {} : { 'idempotency-key': o.clave ?? randomUUID() }), ...(o.ifMatch ? { 'if-match': o.ifMatch } : {}),
      },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    const datos = Buffer.from(await res.arrayBuffer());
    const json = res.headers.get('content-type')?.includes('json') && datos.length;
    return { estado: res.status, cuerpo: json ? JSON.parse(datos.toString()) : undefined, datos, encabezados: res.headers };
  };
  const bien = async (...a: Parameters<typeof api>) => {
    const r = await api(...a);
    expect(r.estado, `${a[0]} ${a[1]}: ${JSON.stringify(r.cuerpo)}`).toBe(200);
    return r.cuerpo;
  };
  const llave = async (permisos: readonly string[], o: Record<string, unknown> = {}, token = t) =>
    (await ok('POST', '/integraciones/llaves', { nombre: 'Tienda', sistema: 'otro', permisos, limitePorMinuto: 10_000, ...o }, token)) as { llave: string; id: string; responsable: { id: string; nombre: string; activo: boolean } };
  /** La respuesta calza con lo que dice la documentación: ni falta ni sobra un campo. */
  const calza = (esquema: any, valor: any) => {
    const r = esquema.safeParse(valor);
    expect(r.success, r.success ? '' : JSON.stringify(r.error.issues)).toBe(true);
    expect(Object.keys(valor).sort()).toEqual(Object.keys((esquema as ZodObject).shape).sort());
  };
  const producto = async (o: Record<string, unknown> = {}, stock = 0) => {
    const p = await ok('POST', '/productos', { nombre: `Producto ${randomUUID().slice(0, 8)}`, precio: 1190, ...o });
    if (stock) await ok('POST', '/stock/movimientos', { productoId: p.id, sucursalId, tipo: 'ingreso', cantidad: stock, costoUnitario: 500 });
    return p as { id: string; sku: string };
  };
  const cliente = async (o: Record<string, unknown> = {}) =>
    (await ok('POST', '/clientes', { rut: rutDePrueba(), razonSocial: 'Constructora Abierta Ltda', giro: 'Obras', direccion: 'Uno 1', comuna: 'Maipú', limiteCredito: 10_000_000, ...o })) as { id: string; rut: string };
  const contar = async (tabla: string, donde = 'true') => (await ctx.db.tx(e.tenantId, (q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM ${tabla} WHERE ${donde}`)))[0].n;

  beforeAll(async () => {
    ctx = await crearContexto();
    base = `${await ctx.app.getUrl()}/api`;
    e = await registrarEmpresa(ctx, { razonSocial: 'Empresa Abierta SpA' });
    t = e.tokens.accessToken;
    sucursalId = (await ok('GET', '/sucursales'))[0].id;
    todas = (await llave(CLAVES_PERMISOS_INTEGRACION)).llave;
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await ctx.cerrar();
  });

  describe('lecturas', () => {
    it('productos con sus datos nuevos, por id, por SKU y con su foto', async () => {
      const categoria = await ok('POST', '/categorias', { nombre: 'Clavos' });
      const campo = await ok('POST', '/campos-propios', { entidad: 'producto', nombre: 'Largo', tipo: 'numero' });
      const p = await producto({ sku: 'Clavo-2', categoriaId: categoria.id, tipo: 'pesable', unidad: 'KG', codigosBarra: ['7801'] });
      await ok('PUT', '/campos-propios/valores', { entidad: 'producto', entidadId: p.id, valores: { [campo.id]: 2.5 } });
      const { foto } = await ok('PUT', `/productos/${p.id}/foto`, { archivoBase64: PNG });
      const r = await api('GET', '/productos/por-sku/clavo-2');
      calza(esquemas.ProductoSchema, r.cuerpo);
      expect(r.cuerpo).toMatchObject({
        id: p.id, sku: 'Clavo-2', tipo: 'pesable', unidad: 'KG', categoria: { id: categoria.id, nombre: 'Clavos' }, codigosBarra: ['7801'], camposPropios: { Largo: 2.5 },
        foto: `/api/integracion/v1/productos/${p.id}/foto?v=${foto.slice(0, 8)}`,
      });
      expect(await bien('GET', `/productos/${p.id}`)).toEqual(r.cuerpo);
      const imagen = await api('GET', `/productos/${p.id}/foto?v=1`);
      expect([imagen.estado, imagen.encabezados.get('content-type'), imagen.datos.toString('base64')]).toEqual([200, 'image/png', PNG]);
      expect((await api('GET', `/productos/${(await producto()).id}/foto`)).estado).toBe(404);
      expect((await api('GET', '/productos/por-sku/no-esta')).estado).toBe(404);
      expect((await api('GET', `/productos/${randomUUID()}`)).estado).toBe(404);
      const categorias = await bien('GET', '/categorias');
      calza(esquemas.CategoriaSchema, categorias.datos.find((c: any) => c.id === categoria.id));
      calza(esquemas.ClienteSchema, await bien('GET', `/clientes/por-rut/${(await cliente({ diasCredito: 45 })).rut}`));
    });

    it('el precio que rige y de dónde sale: góndola, lista, cantidad y promoción', async () => {
      const [a, b, c, d] = [await producto({ precio: 1000 }), await producto({ precio: 2000 }), await producto({ precio: 3000, tipo: 'pesable', unidad: 'KG' }), await producto({ precio: 4000 })];
      const lista = await ok('POST', '/precios/listas', { nombre: 'Mayorista', ajustePorcentaje: 0 });
      await ok('PUT', `/precios/listas/${lista.id}/productos`, { productos: [{ productoId: b.id, precio: 1500 }] });
      await ok('PUT', `/precios/productos/${c.id}/tramos`, { tramos: [{ desde: 0.5, precio: 2500 }] });
      await ok('POST', '/precios/promociones', { nombre: 'Oferta', tipo: 'porcentaje', porcentaje: 25, alcance: 'productos', productoIds: [d.id], desde: hoy, activa: true });
      const cli = await cliente({ listaPrecioId: lista.id });
      const pedir = async (rut?: string) => {
        const r = await bien('GET', `/precios?productoIds=${[a, b, c, d].map((x) => x.id).join(',')}&sucursalId=${sucursalId}${rut ? `&clienteRut=${rut}` : ''}`);
        calza(esquemas.PreciosSchema, r);
        return [a, b, c, d].map((x) => {
          const y = r.datos.find((z: any) => z.productoId === x.id);
          return [y.precio, y.origen.tipo, y.origen.nombre];
        });
      };
      expect(await pedir()).toEqual([[1000, 'gondola', null], [2000, 'gondola', null], [2500, 'cantidad', null], [3000, 'promocion', 'Oferta']]);
      expect(await pedir(cli.rut)).toEqual([[1000, 'gondola', null], [1500, 'lista', 'Mayorista'], [2500, 'cantidad', null], [3000, 'promocion', 'Oferta']]);
      expect((await api('GET', '/precios')).estado).toBe(400);
      const listas = await bien('GET', '/listas-precios');
      calza(esquemas.ListaPreciosSchema, listas.datos[0]);
      expect(listas.datos[0]).toMatchObject({ nombre: 'Mayorista', productos: [{ productoId: b.id, precio: 1500 }] });
    });

    it('ventas, pedidos, despachos, cobranza, compras y contabilidad, con la forma de la documentación', async () => {
      const p = await producto({ precio: 11_900 }, 20);
      const c = await cliente();
      const caja = (await ok('GET', '/sucursales'))[0].cajas[0];
      await ok('POST', `/cajas/${caja.id}/turnos`, { fondoInicial: 0 });
      const boleta = await ok('POST', '/ventas', { id: randomUUID(), cajaId: caja.id, lineas: [{ productoId: p.id, cantidad: 1 }], pagos: [{ medio: 'efectivo', monto: 11_900, recibido: 20_000 }] });
      const pedidoId = randomUUID();
      await ok('POST', '/pedidos', { id: pedidoId, sucursalId, clienteId: c.id, lineas: [{ productoId: p.id, cantidad: 3 }] });
      await ok('POST', `/pedidos/${pedidoId}/confirmar`, {});
      const despacho = await ok('POST', `/pedidos/${pedidoId}/despachar`, { id: randomUUID(), lineas: [{ linea: 1, cantidad: 2 }], destino: { direccion: 'Uno 1', comuna: 'Maipú' } });
      const factura = await ok('POST', '/despachos/facturar', { id: randomUUID(), despachoIds: [despacho.id] });
      const cobro = await ok('POST', '/cobros', { clienteId: c.id, fecha: hoy, medio: 'transferencia', monto: 10_000 });
      const proveedorId = (await ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial: 'Mayorista Abierto', banco: 'Banco X', numeroCuenta: '123' })).id;
      const compra = await ok('POST', '/compras', { proveedorId, tipo: 'factura', folio: 9, fechaEmision: hoy, sucursalId, lineas: [{ descripcion: 'Cosa', productoId: p.id, cantidad: 1, costoUnitario: 1000 }] });
      await ok('POST', `/compras/${compra.id}/aceptar`, {});
      const pago = await ok('POST', '/pagos-proveedores', { proveedorId, fecha: hoy, medio: 'transferencia', aplicaciones: [{ compraId: compra.id, monto: 190 }] });

      const v = await bien('GET', `/ventas/${boleta.id}`);
      calza(esquemas.VentaSchema, v);
      expect(v).toMatchObject({ canal: 'pos', caja: { id: caja.id }, estado: 'vigente', totales: { total: 11_900 }, cliente: null, documento: null, pagos: [{ medio: 'efectivo', monto: 11_900 }] });
      expect(await bien('GET', `/ventas/${factura.id}`)).toMatchObject({ canal: 'empresa', saldo: 13_800, estadoCobro: 'pendiente', pedidoId, lineas: [{ pedidoId, despachoId: despacho.id, cantidad: 2 }] });
      const ped = await bien('GET', `/pedidos/${pedidoId}`);
      calza(esquemas.PedidoSchema, ped);
      expect(ped).toMatchObject({ estado: 'confirmado', estadoEntrega: 'parcial', estadoFacturacion: 'parcial', lineas: [{ cantidad: 3, despachada: 2, facturada: 2 }] });
      const g = await bien('GET', `/despachos/${despacho.id}`);
      calza(esquemas.DespachoSchema, g);
      expect(g).toMatchObject({ estado: 'facturado', ventaId: factura.id, pedidoId });
      const cob = await bien('GET', `/cobros/${cobro.id}`);
      calza(esquemas.CobroSchema, cob);
      expect(cob).toMatchObject({ monto: 10_000, aplicaciones: [{ ventaId: factura.id, monto: 10_000 }], saldoAFavor: 0 });
      const deuda = await bien('GET', `/cuentas-por-cobrar?clienteId=${c.id}`);
      calza(esquemas.PorCobrarSchema, deuda.datos[0]);
      expect(deuda).toMatchObject({ datos: [{ ventaId: factura.id, saldo: 13_800, diasAtraso: 0 }], siguiente: null, cliente: { id: c.id, deuda: 13_800, limiteCredito: 10_000_000, disponible: 9_986_200, bloqueado: false } });
      expect((await bien('GET', '/cuentas-por-cobrar')).cliente).toBeNull();
      expect((await api('GET', `/cuentas-por-cobrar?clienteId=${randomUUID()}`)).estado).toBe(404);
      const comp = await bien('GET', `/compras/${compra.id}`);
      calza(esquemas.CompraSchema, comp);
      expect(comp).toMatchObject({ estado: 'aceptada', folio: 9, saldo: 1000, totales: { neto: 1000, iva: 190, total: 1190 }, lineas: [{ productoId: p.id, costoUnitario: 1000 }] });
      const pp = await bien('GET', '/cuentas-por-pagar');
      calza(esquemas.PorPagarSchema, pp.datos[0]);
      expect(pp.datos).toMatchObject([{ compraId: compra.id, saldo: 1000 }]);
      const pagos = await bien('GET', '/pagos-proveedores');
      calza(esquemas.PagoProveedorSchema, pagos.datos[0]);
      expect(pagos.datos[0].id).toBe(pago.id);
      const proveedores = await bien('GET', '/proveedores');
      calza(esquemas.ProveedorSchema, proveedores.datos[0]);
      // Sus datos bancarios no salen.
      expect(JSON.stringify(proveedores)).not.toContain('Banco X');

      const cuentas = await bien('GET', '/plan-cuentas?limite=500');
      calza(esquemas.CuentaSchema, cuentas.datos[0]);
      const asientos = await bien('GET', `/asientos?periodo=${hoy.slice(0, 7)}&limite=500`);
      for (const a of asientos.datos) {
        calza(esquemas.AsientoSchema, a);
        const suma = (k: 'debe' | 'haber') => a.lineas.reduce((x: number, l: any) => x + l[k], 0);
        expect(suma('debe')).toBe(suma('haber'));
      }
      expect(asientos.datos.map((a: any) => a.origen)).toEqual(expect.arrayContaining(['compra', 'cobro', 'pago_proveedor', 'venta', 'despacho']));
      expect((await bien('GET', '/asientos?periodo=2020-01')).datos).toEqual([]);
      expect((await api('GET', '/asientos?periodo=enero')).estado).toBe(400);
    });

    it('lo que cambia en las líneas o en el saldo también mueve la fecha de actualización', async () => {
      const p = await producto({ precio: 1190 }, 30);
      const c = await cliente();
      const marca = async (ruta: string) => (await bien('GET', ruta)).actualizadoEn as string;
      const mueve = async (ruta: string, hacer: () => Promise<unknown>) => {
        const antes = await marca(ruta);
        await new Promise((r) => setTimeout(r, 5));
        await hacer();
        expect((await marca(ruta)) > antes, ruta).toBe(true);
      };
      const pedidoId = randomUUID();
      await ok('POST', '/pedidos', { id: pedidoId, sucursalId, clienteId: c.id, lineas: [{ productoId: p.id, cantidad: 5 }] });
      await mueve(`/pedidos/${pedidoId}`, () => ok('POST', `/pedidos/${pedidoId}/confirmar`, {}));
      let despacho: any;
      await mueve(`/pedidos/${pedidoId}`, async () => (despacho = await ok('POST', `/pedidos/${pedidoId}/despachar`, { id: randomUUID(), lineas: [{ linea: 1, cantidad: 2 }], destino: { direccion: 'Uno 1', comuna: 'Maipú' } })));
      const factura = randomUUID();
      await mueve(`/despachos/${despacho.id}`, () => ok('POST', '/despachos/facturar', { id: factura, despachoIds: [despacho.id] }));
      await mueve(`/ventas/${factura}`, () => ok('POST', '/cobros', { clienteId: c.id, fecha: hoy, medio: 'efectivo', monto: 100 }));
      await mueve(`/ventas/${factura}`, () => ok('POST', `/ventas/${factura}/devoluciones`, { id: randomUUID(), lineas: [{ linea: 1, cantidad: 1 }], motivo: 'Fallado', medio: 'transferencia' }));
      expect(await bien('GET', `/ventas/${factura}`)).toMatchObject({ estado: 'vigente', devuelto: 1190, lineas: [{ devuelta: 1 }], devoluciones: [{ total: 1190, motivo: 'Fallado' }] });
      // El saldo a favor que se usa y se devuelve.
      const anticipo = (await ok('POST', '/cobros', { clienteId: c.id, fecha: hoy, medio: 'efectivo', monto: 5000, saldoAFavor: true, aplicaciones: [] })).id;
      let uso: any;
      await mueve(`/cobros/${anticipo}`, async () => (uso = await ok('POST', '/cobros/anticipos/devolver', { clienteId: c.id, fecha: hoy, monto: 1000, medio: 'efectivo' })));
      expect((await bien('GET', `/cobros/${anticipo}`)).saldoAFavorDisponible).toBe(4000);
      await mueve(`/cobros/${anticipo}`, () => ok('POST', `/cobros/anticipos/usos/${uso.id}/anular`, { motivo: 'Error' }));
      // Lo que se paga, se anula y se corrige de una compra.
      const proveedorId = (await ok('POST', '/proveedores', { rut: rutDePrueba(), razonSocial: 'Mayorista Marca' })).id;
      const nueva = async (cuerpo: Record<string, unknown>) =>
        (await ok('POST', '/compras', { proveedorId, tipo: 'factura', fechaEmision: hoy, sucursalId, lineas: [{ descripcion: 'Cosa', productoId: p.id, cantidad: 1, costoUnitario: 1000 }], ...cuerpo })).id as string;
      const compra = await nueva({ folio: 31 });
      await mueve(`/compras/${compra}`, () => ok('POST', `/compras/${compra}/aceptar`, {}));
      let pago: any;
      await mueve(`/compras/${compra}`, async () => (pago = await ok('POST', '/pagos-proveedores', { proveedorId, fecha: hoy, medio: 'transferencia', aplicaciones: [{ compraId: compra, monto: 100 }] })));
      await mueve(`/compras/${compra}`, () => ok('POST', `/pagos-proveedores/${pago.id}/anular`, { motivo: 'Error' }));
      const nota = await nueva({ tipo: 'nota_credito', folio: 32, referenciaId: compra });
      await mueve(`/compras/${compra}`, () => ok('POST', `/compras/${nota}/aceptar`, {}));
      expect((await bien('GET', `/compras/${compra}`)).saldo).toBe(0);
    });

    it('se recorre por partes desde una fecha, sin repetir ni saltar', async () => {
      for (const ruta of ['/ventas', '/pedidos', '/despachos', '/cobros', '/compras', '/productos', '/clientes', '/categorias', '/plan-cuentas', '/asientos', '/proveedores', '/pagos-proveedores', '/listas-precios']) {
        const completa = await bien('GET', `${ruta}?limite=500`);
        const vistos: string[] = [];
        let cursor: string | null = '';
        while (cursor !== null) {
          const r: any = await bien('GET', `${ruta}?limite=7${cursor ? `&cursor=${cursor}` : ''}`);
          vistos.push(...r.datos.map((x: any) => x.id));
          cursor = r.siguiente;
        }
        expect(vistos, ruta).toEqual(completa.datos.map((x: any) => x.id));
        const ultima = completa.datos.at(-1);
        const desde = (await bien('GET', `${ruta}?desde=${ultima.actualizadoEn}`)).datos;
        expect(desde.map((x: any) => x.id), ruta).toContain(ultima.id);
        expect(desde.length, ruta).toBeLessThanOrEqual(completa.datos.length);
      }
      expect((await api('GET', '/ventas?cursor=basura')).estado).toBe(400);
      expect((await api('GET', '/ventas?limite=501')).estado).toBe(400);
    });

    it('cada ruta pide su permiso, y con la llave de otra empresa no se ve nada', async () => {
      const rutas: Record<string, string[]> = {
        'ventas.leer': ['/ventas', `/ventas/${randomUUID()}`],
        'documentos.leer': ['/documentos', `/documentos/${randomUUID()}`, `/documentos/${randomUUID()}/pdf`],
        'pedidos.leer': ['/pedidos', `/pedidos/${randomUUID()}`, '/despachos', `/despachos/${randomUUID()}`],
        'cuentas_por_cobrar.leer': ['/cuentas-por-cobrar', '/cobros', `/cobros/${randomUUID()}`],
        'compras.leer': ['/proveedores', '/compras', `/compras/${randomUUID()}`, '/cuentas-por-pagar', '/pagos-proveedores'],
        'productos.leer': ['/categorias', '/listas-precios', `/precios?productoIds=${randomUUID()}`, `/productos/${randomUUID()}`, '/productos/por-sku/x', `/productos/${randomUUID()}/foto`],
        'contabilidad.leer': ['/plan-cuentas', '/asientos'],
        'reportes.leer': ['/reportes', `/reportes/${randomUUID()}/datos`],
      };
      const otra = await registrarEmpresa(ctx, { razonSocial: 'Otra SpA' });
      const ajena = (await llave(CLAVES_PERMISOS_INTEGRACION, {}, otra.tokens.accessToken)).llave;
      for (const [permiso, lista] of Object.entries(rutas)) {
        const sin = (await llave(CLAVES_PERMISOS_INTEGRACION.filter((p) => p !== permiso))).llave;
        const con = (await llave([permiso])).llave;
        for (const ruta of lista) {
          expect((await api('GET', ruta, undefined, { llave: sin })).estado, `${ruta} sin ${permiso}`).toBe(403);
          expect([200, 404], `${ruta} con ${permiso}`).toContain((await api('GET', ruta, undefined, { llave: con })).estado);
        }
      }
      for (const ruta of ['/ventas', '/pedidos', '/compras', '/cobros', '/proveedores', '/asientos', '/cuentas-por-cobrar']) expect((await bien('GET', ruta, undefined, { llave: ajena })).datos, ruta).toEqual([]);
      const [venta] = (await bien('GET', '/ventas')).datos;
      expect((await api('GET', `/ventas/${venta.id}`, undefined, { llave: ajena })).estado).toBe(404);
    });

    it('los reportes que su dueño deja disponibles, con los permisos que él tenga hoy y los costos solo con stock.leer o compras.leer', async () => {
      const encargado = await invitar(ctx, t, { rol: 'Encargado' });
      const suyo = encargado.tokens.accessToken;
      const periodo = { tipo: 'este_mes' };
      const crear = (nombre: string, definicion: Record<string, unknown>, o: Record<string, unknown> = {}, token = suyo) =>
        ok('POST', '/reportes/medida', { id: randomUUID(), nombre, definicion: { periodo, ...definicion }, disponibleApi: true, ...o }, token);
      const ventas = await crear('Ventas por producto', { conjunto: 'ventas', medidas: ['venta_neta'], dimensiones: ['producto'] });
      expect(ventas).toMatchObject({ disponibleApi: true });
      const margen = await crear('Margen', { conjunto: 'ventas', medidas: ['margen'], dimensiones: ['producto'] });
      const compras = await crear('Compras del mes', { conjunto: 'compras', medidas: ['compra_neta'] }, {}, t);
      const privado = await crear('Privado', { conjunto: 'ventas', medidas: ['venta_neta'] }, { disponibleApi: false });

      const solo = (await llave(['reportes.leer'])).llave;
      const lista = await bien('GET', '/reportes', undefined, { llave: solo });
      calza(esquemas.ReportesSchema, lista);
      expect(lista.datos.map((r: any) => r.nombre)).toEqual(expect.arrayContaining(['Margen', 'Ventas por producto']));
      expect(lista.datos.map((r: any) => r.nombre)).not.toContain('Privado');
      const datos = await bien('GET', `/reportes/${ventas.id}/datos`, undefined, { llave: solo });
      calza(esquemas.DatosReporteSchema, datos);
      expect(datos.filas.length).toBeGreaterThan(0);
      expect(datos.totales.venta_neta).toBeGreaterThan(0);
      expect((await bien('GET', `/reportes/${ventas.id}/datos?desde=2020-01-01&hasta=2020-01-31`, undefined, { llave: solo })).filas).toEqual([]);
      expect((await api('GET', `/reportes/${ventas.id}/datos?desde=2020-01-01`, undefined, { llave: solo })).estado).toBe(400);
      expect((await api('GET', `/reportes/${privado.id}/datos`, undefined, { llave: solo })).estado).toBe(404);
      const costos = await api('GET', `/reportes/${margen.id}/datos`, undefined, { llave: solo });
      expect(costos.estado).toBe(403);
      expect(costos.cuerpo.mensaje).toContain('stock.leer');
      await bien('GET', `/reportes/${margen.id}/datos`, undefined, { llave: (await llave(['reportes.leer', 'stock.leer'])).llave });
      expect((await api('GET', `/reportes/${compras.id}/datos`, undefined, { llave: (await llave(['reportes.leer', 'stock.leer'])).llave })).estado).toBe(403);
      await bien('GET', `/reportes/${compras.id}/datos`, undefined, { llave: (await llave(['reportes.leer', 'compras.leer'])).llave });

      // Solo quien lo creó lo deja disponible: se lee con sus permisos.
      const { nombre, descripcion, definicion } = privado;
      expect((await app('PUT', `/reportes/medida/${privado.id}`, { nombre, descripcion, definicion, compartido: true }, suyo)).estado).toBe(200);
      expect((await app('PUT', `/reportes/medida/${privado.id}`, { nombre, descripcion, definicion, compartido: true, disponibleApi: true })).estado).toBe(403);
      // Si su dueño pierde el permiso o se va, deja de entregarse.
      const personas = await ok('GET', '/usuarios');
      const suMembresia = (personas.datos ?? personas).find((x: any) => x.email === encargado.email);
      const roles = await ok('GET', '/roles');
      await ok('PATCH', `/usuarios/${suMembresia.id}`, { rolId: roles.find((r: any) => r.nombre === 'Bodega').id });
      expect((await api('GET', `/reportes/${ventas.id}/datos`, undefined, { llave: solo })).estado).toBe(403);
      expect((await bien('GET', '/reportes', undefined, { llave: solo })).datos.map((r: any) => r.id)).not.toContain(ventas.id);
      await ok('PATCH', `/usuarios/${suMembresia.id}`, { activa: false });
      expect((await api('GET', `/reportes/${ventas.id}/datos`, undefined, { llave: solo })).estado).toBe(404);
    });
  });

  describe('responsable de la llave', () => {
    it('por defecto es quien la crea; se cambia sin cambiar la llave, y nadie da permisos que no tiene', async () => {
      const l = await llave(['clientes.leer']);
      expect(l.responsable).toEqual({ id: e.yo.usuario.id, nombre: 'Dueño de Prueba', activo: true });
      const encargado = await invitar(ctx, t, { rol: 'Encargado' });
      expect(await ok('PATCH', `/integraciones/llaves/${l.id}`, { responsableId: encargado.usuarioId, nombre: 'Tienda nueva' })).toMatchObject({ id: l.id, nombre: 'Tienda nueva', responsable: { id: encargado.usuarioId, activo: true } });
      await bien('GET', '/clientes', undefined, { llave: l.llave });
      // El encargado no ve la contabilidad: no puede responder por una llave que la lea.
      const mala = await app('PATCH', `/integraciones/llaves/${l.id}`, { permisos: ['clientes.leer', 'contabilidad.leer'] });
      expect(mala.estado).toBe(400);
      expect(mala.cuerpo.errores.responsableId[0]).toContain('contabilidad.leer');
      expect((await app('POST', '/integraciones/llaves', { nombre: 'De nadie', sistema: 'otro', permisos: ['clientes.leer'], responsableId: randomUUID() })).estado).toBe(400);
      const personas = await ok('GET', '/integraciones/responsables');
      const vista = personas.find((x: any) => x.id === encargado.usuarioId);
      expect(vista).toMatchObject({ rol: 'Encargado' });
      expect(vista.permisos).toContain('pedidos.escribir');
      expect(vista.permisos).not.toContain('contabilidad.leer');

      await ok('POST', '/roles', { nombre: 'Llavero', permisos: ['integraciones.gestionar', 'pedidos.ver'] });
      const llavero = (await invitar(ctx, t, { rol: 'Llavero' })).tokens.accessToken;
      const intentar = (permisos: string[]) => app('POST', '/integraciones/llaves', { nombre: 'Escalada', sistema: 'otro', permisos, responsableId: e.yo.usuario.id }, llavero);
      expect((await intentar(['contabilidad.leer'])).estado).toBe(403);
      expect((await intentar(['pedidos.leer'])).estado).toBe(201);
    });

    it('escribe a su nombre, con sus permisos y nunca con más; si se va, la llave solo lee', async () => {
      const encargado = await invitar(ctx, t, { rol: 'Encargado' });
      const l = await llave(['pedidos.escribir', 'pedidos.leer', 'clientes.escribir', 'inventario.ajustar'], { nombre: 'Tienda del encargado', responsableId: encargado.usuarioId });
      const [p, c] = [await producto({ precio: 1190 }, 5), await cliente()];
      const pedido = await bien('POST', '/pedidos', { cliente: { id: c.id }, lineas: [{ sku: p.sku, cantidad: 1 }] }, { llave: l.llave });
      expect(pedido.vendedor).toBe('Encargado de Prueba');
      const [a] = await ctx.db.tx(e.tenantId, (q) => q(`SELECT actor_id, cambios FROM audit_logs WHERE entidad = 'pedido' AND entidad_id = $1`, [pedido.id]));
      expect(a).toMatchObject({ actor_id: encargado.usuarioId, cambios: { llave: 'Tienda del encargado', sistema: 'otro' } });

      const roles = await ok('GET', '/roles');
      const personas = await ok('GET', '/usuarios');
      const persona = (personas.datos ?? personas).find((x: any) => x.email === encargado.email);
      // Le cambian el rol: la llave pierde lo mismo, también para leer.
      await ok('PATCH', `/usuarios/${persona.id}`, { rolId: roles.find((r: any) => r.nombre === 'Cajero').id });
      expect((await api('POST', '/pedidos', { cliente: { id: c.id }, lineas: [{ sku: p.sku, cantidad: 1 }] }, { llave: l.llave })).estado).toBe(403);
      expect((await api('GET', '/pedidos', undefined, { llave: l.llave })).estado).toBe(403);
      await ok('PATCH', `/usuarios/${persona.id}`, { rolId: roles.find((r: any) => r.nombre === 'Encargado').id });
      await ok('PATCH', `/usuarios/${persona.id}`, { activa: false });
      const r = await api('PUT', `/clientes/por-rut/${c.rut}`, { razonSocial: 'Otra', externoId: 'x' }, { llave: l.llave });
      expect(r.estado).toBe(403);
      expect(r.cuerpo.mensaje).toContain('ya no está activa');
      expect((await api('POST', '/lote', { operaciones: [{ id: '1', ruta: 'POST /pedidos', cuerpo: { cliente: { id: c.id }, lineas: [{ sku: p.sku, cantidad: 1 }] } }] }, { llave: l.llave })).estado).toBe(403);
      await bien('GET', `/pedidos/${pedido.id}`, undefined, { llave: l.llave });
      expect((await ok('GET', '/integraciones')).llaves.find((x: any) => x.id === l.id).responsable).toMatchObject({ id: encargado.usuarioId, activo: false });
    });
  });

  describe('escrituras', () => {
    it('PUT de un producto por SKU lo crea o cambia solo lo que viene, sin tocar el stock', async () => {
      await ok('POST', '/campos-propios', { entidad: 'producto', nombre: 'Color', tipo: 'lista', opciones: ['Rojo', 'Azul'] });
      const faltan = await api('PUT', '/productos/por-sku/WEB-1', { nombre: 'Polera' });
      expect(faltan.estado).toBe(400);
      expect(faltan.cuerpo.errores.precio).toBeDefined();
      const nuevo = await bien('PUT', '/productos/por-sku/WEB-1', { nombre: 'Polera', precio: 9990, categoria: 'Ropa', codigosBarra: ['780999'], stockMinimo: 3, camposPropios: { color: 'Rojo' } });
      calza(esquemas.ProductoSchema, nuevo);
      expect(nuevo).toMatchObject({ sku: 'WEB-1', nombre: 'Polera', precio: 9990, tipo: 'simple', unidad: 'UN', categoria: { nombre: 'Ropa' }, codigosBarra: ['780999'], activo: true, camposPropios: { Color: 'Rojo' } });
      await ok('POST', '/stock/movimientos', { productoId: nuevo.id, sucursalId, tipo: 'ingreso', cantidad: 7, costoUnitario: 100 });
      await ok('PATCH', `/productos/${nuevo.id}`, { descripcion: 'De algodón', ubicacion: 'A-1' });
      const editado = await bien('PUT', '/productos/por-sku/web-1', { precio: 8990, categoria: nuevo.categoria });
      expect(editado).toMatchObject({ id: nuevo.id, sku: 'WEB-1', nombre: 'Polera', precio: 8990, categoria: nuevo.categoria, codigosBarra: ['780999'], camposPropios: { Color: 'Rojo' } });
      expect(await ok('GET', `/productos/${nuevo.id}`)).toMatchObject({ stock: 7, stockMinimo: 3, descripcion: 'De algodón', ubicacion: 'A-1' });
      expect((await bien('PUT', '/productos/por-sku/web-1', { categoria: null, activo: false })).categoria).toBeNull();
      expect((await api('PUT', '/productos/por-sku/WEB-1', { camposPropios: { Color: 'Verde' } })).estado).toBe(400);
      expect((await api('PUT', '/productos/por-sku/WEB-1', { camposPropios: { Talla: 'M' } })).cuerpo.errores['camposPropios.Talla'][0]).toContain('Color');
      expect((await api('PUT', '/productos/por-sku/WEB-1', { categoria: randomUUID() })).estado).toBe(400);
      // Ya se movió: no puede pasar a venderse por kilo. Y un código de otro producto no se quita.
      expect((await api('PUT', '/productos/por-sku/WEB-1', { unidad: 'KG' })).estado).toBe(400);
      expect((await api('PUT', '/productos/por-sku/WEB-2', { nombre: 'Otra', precio: 1, codigosBarra: ['780999'] })).estado).toBe(409);
      expect(await contar('productos', `sku = 'WEB-2'`)).toBe(0);
      // Un responsable que no cambia precios tampoco lo hace con la llave.
      const bodega = await invitar(ctx, t, { rol: 'Bodega' });
      const l = (await llave(['productos.escribir'], { responsableId: bodega.usuarioId })).llave;
      expect((await api('PUT', '/productos/por-sku/WEB-1', { precio: 1 }, { llave: l })).estado).toBe(403);
      expect((await bien('PUT', '/productos/por-sku/WEB-1', { nombre: 'Polera básica', precio: 8990 }, { llave: l })).nombre).toBe('Polera básica');
    });

    it('un pedido por RUT y SKU: sin precio rige el de la lista; con uno más bajo, valen las reglas de los descuentos', async () => {
      const lista = await ok('POST', '/precios/listas', { nombre: 'Web', ajustePorcentaje: -10 });
      const c = await cliente({ listaPrecioId: lista.id });
      const [a, b] = [await producto({ precio: 10_000 }, 4), await producto({ precio: 5000 })];
      const cuerpo = {
        cliente: { rut: c.rut }, sucursalId, ordenCliente: 'WEB-9', entrega: { direccion: 'Dos 2', comuna: 'Ñuñoa' }, nota: 'Dejar en portería', fechaEntrega: hoy,
        lineas: [{ sku: a.sku, cantidad: 6 }, { productoId: b.id, cantidad: 2, precio: 4500 }],
      };
      const antes = await contar('pedidos');
      const s = await bien('POST', '/pedidos/simular', cuerpo, { clave: null });
      expect(s.lineas).toMatchObject([
        { sku: a.sku, precioBase: 10_000, precio: 9000, origen: { tipo: 'lista', nombre: 'Web' }, disponible: 4, falta: 2, total: 54_000 },
        { sku: b.sku, precio: 4500, origen: { tipo: 'acordado' }, total: 9000 },
      ]);
      expect(s).toMatchObject({ totales: { total: 63_000 }, problemas: [] });
      expect(await contar('pedidos')).toBe(antes);
      const p = await bien('POST', '/pedidos', { ...cuerpo, confirmar: true });
      calza(esquemas.PedidoSchema, p);
      expect(p).toMatchObject({
        estado: 'confirmado', cliente: { id: c.id }, ordenCliente: 'WEB-9', entrega: { direccion: 'Dos 2', comuna: 'Ñuñoa', ciudad: null }, nota: 'Dejar en portería', fechaEntrega: hoy, totales: { total: 63_000 },
        lineas: [{ precioUnitario: 9000, cantidad: 6 }, { precioUnitario: 4500, cantidad: 2 }],
      });

      // Con un responsable que descuenta solo hasta el tope de la empresa.
      await ok('PATCH', '/empresa', { topeDescuento: 15 });
      await ok('POST', '/roles', { nombre: 'Vendedor web', permisos: ['pedidos.ver', 'pedidos.crear', 'descuentos.aplicar'] });
      const vendedor = await invitar(ctx, t, { rol: 'Vendedor web' });
      const l = (await llave(['pedidos.escribir'], { responsableId: vendedor.usuarioId })).llave;
      const con = (precio: number) => api('POST', '/pedidos', { cliente: { id: c.id }, lineas: [{ sku: b.sku, cantidad: 1, precio }] }, { llave: l });
      expect((await con(4000)).estado).toBe(200); // 11 % bajo los 4.500 de su lista
      const bajo = await con(3000);
      expect(bajo.estado).toBe(403);
      expect(bajo.cuerpo).toEqual({ estado: 403, codigo: 'sin_permiso', mensaje: expect.stringContaining('tope de 15 %') });
      expect((await con(9000)).cuerpo.lineas[0].precioUnitario).toBe(9000);
      // Esa condición no llega desde la app: ahí el precio lo pone siempre la base.
      const id = randomUUID();
      await ok('POST', '/pedidos', { id, sucursalId, clienteId: c.id, lineas: [{ productoId: b.id, cantidad: 1, precioAcordado: 1 }] });
      expect((await ok('GET', `/pedidos/${id}`)).lineas[0].precioUnitario).toBe(4500);
    });

    it('sin crédito no se confirma ni se crea; los errores dicen qué línea y no muestran nada interno', async () => {
      const c = await cliente({ limiteCredito: 1000 });
      const p = await producto({ precio: 5000 });
      const antes = await contar('pedidos');
      const simulado = await bien('POST', '/pedidos/simular', { cliente: { id: c.id }, lineas: [{ sku: p.sku, cantidad: 1 }] }, { clave: null });
      expect(simulado.problemas).toMatchObject([{ codigo: 'credito' }]);
      const r = await api('POST', '/pedidos', { cliente: { id: c.id }, lineas: [{ sku: p.sku, cantidad: 1 }], confirmar: true });
      expect(r.estado).toBe(409);
      expect(r.cuerpo).toMatchObject({ codigo: 'sobre_limite', limite: 1000 });
      expect(await contar('pedidos')).toBe(antes);
      const malo = await api('POST', '/pedidos', { cliente: { id: c.id }, lineas: [{ sku: p.sku, cantidad: 1 }, { sku: 'NO-HAY', cantidad: 1 }] });
      expect(malo.cuerpo).toEqual({ estado: 400, mensaje: 'Uno de los productos no existe', errores: { 'lineas.1.sku': ['No existe'] } });
      expect((await api('POST', '/pedidos', { cliente: { rut: '1-1' }, lineas: [{ sku: p.sku, cantidad: 1 }] })).cuerpo.errores['cliente.rut']).toBeDefined();
      expect((await api('POST', '/pedidos', { cliente: {}, lineas: [] })).estado).toBe(400);
      expect((await api('POST', '/pedidos', { cliente: { id: c.id }, sucursalId: randomUUID(), lineas: [{ sku: p.sku, cantidad: 1 }] })).estado).toBe(400);
      // Confirmar y anular por separado.
      const pedido = await bien('POST', '/pedidos', { cliente: { id: c.id }, condicion: 'contado', lineas: [{ sku: p.sku, cantidad: 1 }] });
      expect((await bien('POST', `/pedidos/${pedido.id}/confirmar`)).estado).toBe('confirmado');
      expect((await api('POST', `/pedidos/${pedido.id}/confirmar`)).estado).toBe(409);
      expect((await api('POST', `/pedidos/${pedido.id}/anular`, {})).estado).toBe(400);
      expect(await bien('POST', `/pedidos/${pedido.id}/anular`, { motivo: 'Se arrepintió' })).toMatchObject({ estado: 'anulado', motivo: 'Se arrepintió' });
      expect((await api('POST', `/pedidos/${randomUUID()}/confirmar`)).estado).toBe(404);
    });

    it('cobros con saldo a favor, y asientos con las cuentas por su código', async () => {
      const c = await cliente();
      const cobro = await bien('POST', '/cobros', { clienteId: c.id, fecha: hoy, medio: 'transferencia', monto: 7000, saldoAFavor: true });
      calza(esquemas.CobroSchema, cobro);
      expect(cobro).toMatchObject({ monto: 7000, saldoAFavor: 7000, saldoAFavorDisponible: 7000 });
      expect((await api('POST', '/cobros', { clienteId: c.id, fecha: hoy, medio: 'transferencia', monto: 7000 })).cuerpo).toMatchObject({ codigo: 'cobro_excede_deuda' });

      const cuentas = (await bien('GET', '/plan-cuentas?limite=500')).datos;
      const imputable = (tipo: string, f = (x: any) => !x.exigeAuxiliar && !x.exigeCentroCosto) => cuentas.find((x: any) => x.imputable && x.activa && x.tipo === tipo && f(x)).codigo;
      const [caja, capital] = [imputable('activo'), imputable('patrimonio')];
      const a = await bien('POST', '/asientos', { fecha: hoy, glosa: 'Aporte', lineas: [{ cuenta: caja, debe: 500 }, { cuenta: capital, haber: 500 }] });
      calza(esquemas.AsientoSchema, a);
      expect(a).toMatchObject({ tipo: 'manual', total: 500, lineas: [{ cuenta: { codigo: caja }, debe: 500 }, { cuenta: { codigo: capital }, haber: 500 }] });
      expect((await api('POST', '/asientos', { fecha: hoy, glosa: 'Malo', lineas: [{ cuenta: caja, debe: 500 }, { cuenta: capital, haber: 400 }] })).cuerpo.mensaje).toContain('no cuadra');
      const conCliente = cuentas.find((x: any) => x.imputable && x.exigeAuxiliar === 'cliente').codigo;
      expect((await api('POST', '/asientos', { fecha: hoy, glosa: 'Sin cliente', lineas: [{ cuenta: conCliente, debe: 1 }, { cuenta: capital, haber: 1 }] })).estado).toBe(400);
      expect((await bien('POST', '/asientos', { fecha: hoy, glosa: 'Con cliente', lineas: [{ cuenta: conCliente, debe: 1, auxiliar: { tipo: 'cliente', rut: c.rut } }, { cuenta: capital, haber: 1 }] })).lineas[0].auxiliar.id).toBe(c.id);
      expect((await api('POST', '/asientos', { fecha: hoy, glosa: 'No existe', lineas: [{ cuenta: '9.9.99', debe: 1 }, { cuenta: capital, haber: 1 }] })).cuerpo.errores['lineas.0.cuenta']).toBeDefined();
    });

    it('ajustes de inventario: todas las líneas o ninguna, con su asiento y un solo aviso', async () => {
      const [a, b, serv] = [await producto({}, 10), await producto({}, 10), await producto({ tipo: 'servicio' })];
      const s = await ok('POST', '/integraciones/suscripciones', { nombre: 'Stock', url: 'https://tienda.prueba.test/x', eventos: ['stock.cambiado'] });
      const avisos = () => contar('outbox_eventos', `suscripcion_id = '${s.id}'`);
      const asientos = await contar('asientos');
      const saldo = async (id: string) => (await ok('GET', `/productos/${id}`)).stock;
      const malo = await api('POST', '/inventario/ajustes', { sucursalId, tipo: 'merma', motivo: 'Vencidos', lineas: [{ sku: a.sku, cantidad: 2 }, { sku: serv.sku, cantidad: 1 }] });
      expect(malo.estado).toBe(400);
      expect(malo.cuerpo.mensaje).toContain('Línea 2');
      expect(malo.cuerpo.errores['lineas.1']).toBeDefined();
      expect([await saldo(a.id), await contar('asientos'), await avisos()]).toEqual([10, asientos, 0]);
      const r = await bien('POST', '/inventario/ajustes', { sucursalId, tipo: 'conteo', motivo: 'Toma anual', lineas: [{ sku: a.sku, cantidad: 7 }, { productoId: b.id, cantidad: 12 }] });
      expect(r).toEqual({ sucursalId, tipo: 'conteo', datos: [{ productoId: a.id, cantidad: -3, saldo: 7 }, { productoId: b.id, cantidad: 2, saldo: 12 }] });
      expect([await saldo(a.id), await saldo(b.id), await contar('asientos'), await avisos()]).toEqual([7, 12, asientos + 2, 1]);
      expect((await bien('POST', '/inventario/ajustes', { sucursalId, tipo: 'conteo', motivo: 'Igual', lineas: [{ sku: a.sku, cantidad: 7 }] })).datos).toEqual([{ productoId: a.id, cantidad: 0, saldo: 7 }]);
      expect((await api('POST', '/inventario/ajustes', { sucursalId, tipo: 'ingreso', motivo: 'Dos veces', lineas: [{ sku: a.sku, cantidad: 1 }, { productoId: a.id, cantidad: 1 }] })).estado).toBe(400);
      expect((await api('POST', '/inventario/ajustes', { sucursalId, tipo: 'ingreso', motivo: 'Muchas', lineas: Array.from({ length: 501 }, () => ({ sku: a.sku, cantidad: 1 })) })).estado).toBe(400);
      await ok('DELETE', `/integraciones/suscripciones/${s.id}`);
    });

    it('la Idempotency-Key es obligatoria; repetida, también a la vez, aplica una sola vez, y si falló se puede reintentar', async () => {
      const [p, c] = [await producto({ precio: 1000 }, 5), await cliente()];
      const cuerpo = { cliente: { id: c.id }, lineas: [{ sku: p.sku, cantidad: 1 }] };
      for (const [metodo, ruta] of [['PUT', '/productos/por-sku/X'], ['POST', '/pedidos'], ['POST', `/pedidos/${randomUUID()}/confirmar`], ['POST', '/cobros'], ['POST', '/inventario/ajustes'], ['POST', '/asientos'], ['POST', '/lote']]) {
        const sin = await api(metodo, ruta, ruta === '/pedidos' ? cuerpo : ruta === '/lote' ? { operaciones: [{ id: '1', ruta: 'POST /pedidos', cuerpo }] } : ruta === '/cobros' ? { clienteId: c.id, fecha: hoy, medio: 'efectivo', monto: 1 } : ruta === '/asientos' ? { fecha: hoy, glosa: 'xx', lineas: [{ cuenta: '1' }, { cuenta: '1' }] } : ruta === '/inventario/ajustes' ? { sucursalId, tipo: 'ingreso', motivo: 'xxx', lineas: [{ sku: p.sku, cantidad: 1 }] } : {}, { clave: null });
        expect([sin.estado, sin.cuerpo.mensaje], ruta).toEqual([400, 'Falta el encabezado Idempotency-Key (máximo 200 caracteres)']);
      }
      const antes = await contar('pedidos');
      const iguales = await Promise.all(Array.from({ length: 6 }, () => api('POST', '/pedidos', cuerpo, { clave: 'orden-77' })));
      expect(iguales.map((r) => r.estado)).toEqual(Array(6).fill(200));
      expect(new Set(iguales.map((r) => r.cuerpo.id)).size).toBe(1);
      expect(new Set(iguales.map((r) => r.encabezados.get('etag'))).size).toBe(1);
      expect(await contar('pedidos')).toBe(antes + 1);
      expect((await api('POST', '/cobros', { clienteId: c.id, fecha: hoy, medio: 'efectivo', monto: 1, saldoAFavor: true }, { clave: 'orden-77' })).estado).toBe(409);
      // Una que falla no gasta la clave.
      const ajuste = { sucursalId, tipo: 'merma', motivo: 'Rotos', lineas: [{ sku: 'TODAVIA-NO', cantidad: 1 }] };
      expect((await api('POST', '/inventario/ajustes', ajuste, { clave: 'ajuste-1' })).estado).toBe(400);
      const nuevo = await producto({ sku: 'TODAVIA-NO' }, 3);
      expect((await bien('POST', '/inventario/ajustes', ajuste, { clave: 'ajuste-1' })).datos).toEqual([{ productoId: nuevo.id, cantidad: -1, saldo: 2 }]);
      expect((await bien('POST', '/inventario/ajustes', ajuste, { clave: 'ajuste-1' })).datos[0].saldo).toBe(2);
      // La misma clave con otra llave es otra petición.
      const otra = (await llave(['pedidos.escribir'])).llave;
      expect((await bien('POST', '/pedidos', cuerpo, { clave: 'orden-77', llave: otra })).id).not.toBe(iguales[0].cuerpo.id);
    });

    it('con If-Match, lo que cambió entre medio responde 412 y no se toca; un movimiento de stock no cuenta', async () => {
      const p = await producto({ precio: 1000 }, 5);
      const leido = await api('GET', `/productos/${p.id}`);
      const etag = leido.encabezados.get('etag')!;
      expect(etag).toMatch(/^"[\w-]{22}"$/);
      await ok('POST', '/stock/movimientos', { productoId: p.id, sucursalId, tipo: 'ingreso', cantidad: 5, costoUnitario: 900 });
      const escrito = await api('PUT', `/productos/por-sku/${p.sku}`, { precio: 1100 }, { ifMatch: etag });
      expect(escrito.estado).toBe(200);
      expect(escrito.encabezados.get('etag')).not.toBe(etag);
      const viejo = await api('PUT', `/productos/por-sku/${p.sku}`, { precio: 1200 }, { ifMatch: etag });
      expect(viejo.estado).toBe(412);
      expect(viejo.cuerpo.codigo).toBe('version_distinta');
      expect((await bien('GET', `/productos/${p.id}`)).precio).toBe(1100);
      expect((await api('PUT', '/productos/por-sku/NUEVO-IM', { nombre: 'Nuevo', precio: 1 }, { ifMatch: etag })).estado).toBe(412);
      expect(await contar('productos', `sku = 'NUEVO-IM'`)).toBe(0);

      const c = await cliente();
      const deCliente = (await api('GET', `/clientes/por-rut/${c.rut}`)).encabezados.get('etag')!;
      await bien('PUT', `/clientes/por-rut/${c.rut}`, { razonSocial: 'Cambiada', externoId: 'c-1' });
      expect((await api('PUT', `/clientes/por-rut/${c.rut}`, { razonSocial: 'Otra', externoId: 'c-1' }, { ifMatch: deCliente })).estado).toBe(412);

      const pedido = await api('POST', '/pedidos', { cliente: { id: c.id }, lineas: [{ sku: p.sku, cantidad: 1 }] });
      const dePedido = pedido.encabezados.get('etag')!;
      await ok('PUT', `/pedidos/${pedido.cuerpo.id}`, { sucursalId, clienteId: c.id, lineas: [{ productoId: p.id, cantidad: 9 }] });
      expect((await api('POST', `/pedidos/${pedido.cuerpo.id}/confirmar`, undefined, { ifMatch: dePedido })).estado).toBe(412);
      expect((await api('POST', `/pedidos/${pedido.cuerpo.id}/anular`, {}, { ifMatch: dePedido })).estado).toBe(412);
      const ahora = await api('GET', `/pedidos/${pedido.cuerpo.id}`);
      expect(ahora.cuerpo.estado).toBe('borrador');
      expect((await api('POST', `/pedidos/${pedido.cuerpo.id}/confirmar`, undefined, { ifMatch: ahora.encabezados.get('etag')! })).cuerpo.estado).toBe('confirmado');
    });
  });

  describe('lote', () => {
    it('aplica todo en orden, y cada operación avisa por su cuenta', async () => {
      const s = await ok('POST', '/integraciones/suscripciones', { nombre: 'Todo', url: 'https://tienda.prueba.test/x', eventos: ['producto.guardado', 'cliente.guardado', 'pedido.creado', 'pedido.confirmado', 'stock.cambiado'] });
      const rut = rutDePrueba();
      const r = await bien('POST', '/lote', {
        operaciones: [
          { id: 'cli', ruta: `PUT /clientes/por-rut/${rut}`, cuerpo: { externoId: 'w-1', razonSocial: 'Cliente del lote', giro: 'Comercio', direccion: 'Tres 3', comuna: 'Macul' } },
          { id: 'prod', ruta: 'PUT /productos/por-sku/LOTE%2D1', cuerpo: { nombre: 'Del lote', precio: 1000 } },
          { id: 'stock', ruta: 'POST /inventario/ajustes', cuerpo: { sucursalId, tipo: 'ingreso', motivo: 'Inicial', lineas: [{ sku: 'LOTE-1', cantidad: 5, costoUnitario: 400 }] } },
          { id: 'ped', ruta: 'POST /pedidos', cuerpo: { cliente: { rut }, condicion: 'contado', lineas: [{ sku: 'LOTE-1', cantidad: 2 }], confirmar: true } },
          { id: 'mas', ruta: 'POST /inventario/ajustes', cuerpo: { sucursalId, tipo: 'merma', motivo: 'Rotos', lineas: [{ sku: 'LOTE-1', cantidad: 1 }] } },
        ],
      });
      expect(r.resultados.map((x: any) => x.id)).toEqual(['cli', 'prod', 'stock', 'ped', 'mas']);
      expect(r.resultados[3].resultado).toMatchObject({ estado: 'confirmado', cliente: { id: r.resultados[0].resultado.id }, totales: { total: 2000 } });
      const avisos = await ctx.db.tx(e.tenantId, (q) => q(`SELECT evento, cuerpo FROM outbox_eventos WHERE suscripcion_id = $1 ORDER BY secuencia`, [s.id]));
      expect(avisos.map((x: any) => x.evento)).toEqual(['cliente.guardado', 'producto.guardado', 'stock.cambiado', 'pedido.creado', 'pedido.confirmado', 'stock.cambiado']);
      expect([avisos[2].cuerpo.productos[0], avisos[5].cuerpo.productos[0]].map((x: any) => [x.cantidad, x.disponible])).toEqual([[5, 5], [4, 2]]);
      expect(avisos[3].cuerpo.estado).toBe('borrador');
      await ok('DELETE', `/integraciones/suscripciones/${s.id}`);
    });

    it('si una falla no queda nada de ninguna: ni registros, ni asientos, ni auditoría, ni avisos, ni trabajos; y dice cuál y por qué', async () => {
      const s = await ok('POST', '/integraciones/suscripciones', { nombre: 'Nada', url: 'https://tienda.prueba.test/x', eventos: ['producto.guardado', 'cliente.guardado', 'stock.cambiado', 'pedido.creado'] });
      const c = await cliente({ limiteCredito: 0 });
      const p = await producto({ precio: 1000 }, 5);
      const foto = async () => Promise.all(['clientes', 'productos', 'categorias', 'pedidos', 'movimientos_stock', 'asientos', 'audit_logs', 'outbox_eventos', 'peticiones_integracion', 'jobs', 'correos_enviados', 'ids_externos', 'correlativos'].map((x) => contar(x)));
      const antes = await foto();
      const numeros = await ctx.db.tx(e.tenantId, (q) => q(`SELECT nombre, valor FROM correlativos ORDER BY nombre`));
      const operaciones = [
        { id: 'a', ruta: 'PUT /productos/por-sku/NADA-1', cuerpo: { nombre: 'No queda', precio: 1, categoria: 'Tampoco' } },
        { id: 'b', ruta: `PUT /clientes/por-rut/${rutDePrueba()}`, cuerpo: { externoId: 'w-2', razonSocial: 'No queda' } },
        { id: 'c', ruta: 'POST /inventario/ajustes', cuerpo: { sucursalId, tipo: 'merma', motivo: 'Rotos', lineas: [{ sku: p.sku, cantidad: 1 }] } },
        { id: 'd', ruta: 'POST /pedidos', cuerpo: { cliente: { id: c.id }, lineas: [{ sku: p.sku, cantidad: 1 }], confirmar: true } },
      ];
      const r = await api('POST', '/lote', { operaciones }, { clave: 'lote-1' });
      expect(r.estado).toBe(409);
      expect(r.cuerpo).toMatchObject({ codigo: 'sobre_limite', operacion: { id: 'd', indice: 3, ruta: 'POST /pedidos' } });
      expect(r.cuerpo.mensaje).toContain('La operación «d» falló y no se aplicó ninguna');
      expect(await foto()).toEqual(antes);
      expect(await ctx.db.tx(e.tenantId, (q) => q(`SELECT nombre, valor FROM correlativos ORDER BY nombre`))).toEqual(numeros);
      // Corregida, la misma clave sirve.
      expect((await bien('POST', '/lote', { operaciones: operaciones.slice(0, 3) }, { clave: 'lote-1' })).resultados).toHaveLength(3);
      await ok('DELETE', `/integraciones/suscripciones/${s.id}`);
    });

    it('pide el permiso de cada operación, sus datos bien y solo las rutas que admite', async () => {
      const p = await producto();
      const uno = (ruta: string, cuerpo: unknown = {}, o: Parameters<typeof api>[3] = {}) => api('POST', '/lote', { operaciones: [{ id: 'x', ruta, cuerpo }] }, o);
      const solo = (await llave(['productos.escribir'])).llave;
      const sin = await uno('POST /pedidos', {}, { llave: solo });
      expect([sin.estado, sin.cuerpo.operacion?.id]).toEqual([403, 'x']);
      expect((await uno('PUT /productos/por-sku/L-9', { nombre: 'Con permiso', precio: 1 }, { llave: solo })).estado).toBe(200);
      const mal = await uno(`PUT /productos/por-sku/${p.sku}`, { precio: -1 });
      expect([mal.estado, mal.cuerpo.errores.precio, mal.cuerpo.operacion.indice]).toEqual([400, expect.any(Array), 0]);
      for (const ruta of ['POST /cobros', 'POST /asientos', 'DELETE /productos/por-sku/x', 'POST /lote', '/pedidos', 'POST /webhooks']) expect((await uno(ruta)).estado, ruta).toBe(400);
      const cuerpo = { nombre: 'X', precio: 1 };
      expect((await api('POST', '/lote', { operaciones: [{ id: 'r', ruta: 'PUT /productos/por-sku/A', cuerpo }, { id: 'r', ruta: 'PUT /productos/por-sku/B', cuerpo }] })).estado).toBe(400);
      expect((await api('POST', '/lote', { operaciones: Array.from({ length: 51 }, (_, i) => ({ id: String(i), ruta: `PUT /productos/por-sku/M${i}`, cuerpo })) })).estado).toBe(400);
      expect((await api('POST', '/lote', { operaciones: [] })).estado).toBe(400);
    });
  });

  describe('documentos tributarios', () => {
    it('un documento con su folio, su estado, su PDF y sus avisos', async () => {
      const falsa = await crearApiSiiFalsa();
      vi.stubEnv('API_SII_URL', falsa.url);
      const x = await registrarEmpresa(ctx, { razonSocial: 'Con Boletas SpA' });
      const tx = x.tokens.accessToken;
      await ok('PUT', '/facturacion/datos', { direccion: 'Uno 1', comuna: 'Maipú', ciudad: 'Santiago', actecos: [471100] }, tx);
      await ok('PATCH', '/empresa', { giro: 'Minimarket' }, tx);
      await ok('POST', '/facturacion/conectar', undefined, tx);
      const k = (await llave(CLAVES_PERMISOS_INTEGRACION, {}, tx)).llave;
      const s = await ok('POST', '/integraciones/suscripciones', { nombre: 'Folios', url: 'https://tienda.prueba.test/x', eventos: ['documento.emitido', 'documento.estado'] }, tx);
      const { id: productoId } = await ok('POST', '/productos', { nombre: 'Pan', precio: 1000 }, tx);
      const caja = (await ok('GET', '/sucursales', undefined, tx))[0].cajas[0];
      await ok('POST', `/cajas/${caja.id}/turnos`, { fondoInicial: 0 }, tx);
      const venta = await ok('POST', '/ventas', { id: randomUUID(), cajaId: caja.id, lineas: [{ productoId, cantidad: 1 }], pagos: [{ medio: 'debito', monto: 1000 }] }, tx);
      const [d] = (await bien('GET', '/documentos', undefined, { llave: k })).datos;
      calza(esquemas.DocumentoSchema, d);
      expect(d).toMatchObject({ tipoDte: 39, tipo: 'Boleta electrónica', folio: venta.documento.folio, montoTotal: 1000, ventaId: venta.id, estado: 'emitido', pdf: `/api/integracion/v1/documentos/${d.id}/pdf` });
      expect(await bien('GET', `/documentos/${d.id}`, undefined, { llave: k })).toEqual(d);
      expect((await bien('GET', `/ventas/${venta.id}`, undefined, { llave: k })).documento).toEqual({ id: d.id, tipoDte: 39, folio: d.folio, estado: 'emitido' });
      const pdf = await api('GET', `/documentos/${d.id}/pdf`, undefined, { llave: k });
      expect([pdf.estado, pdf.encabezados.get('content-type'), pdf.datos.length > 0]).toEqual([200, 'application/pdf', true]);
      expect((await api('GET', `/documentos/${d.id}/pdf`)).estado).toBe(404);

      await ctx.db.pg.query(`UPDATE jobs SET ejecutar_en = now() WHERE tenant_id = $1 AND tipo = 'dte.seguimiento'`, [x.tenantId]);
      await ctx.worker.procesarPendientes(50);
      const avisos = await ctx.db.tx(x.tenantId, (q) => q(`SELECT evento, cuerpo FROM outbox_eventos WHERE suscripcion_id = $1 ORDER BY secuencia`, [s.id]));
      expect(avisos[0]).toMatchObject({ evento: 'documento.emitido', cuerpo: { id: d.id, folio: d.folio } });
      const estado = (await bien('GET', `/documentos/${d.id}`, undefined, { llave: k })).estado;
      if (estado !== 'emitido') expect(avisos.at(-1)).toMatchObject({ evento: 'documento.estado', cuerpo: { id: d.id, estado } });
      expect(estado).not.toBe('emitido');
      await falsa.cerrar();
    });
  });

  describe('ejemplos de la guía', () => {
    const correr = promisify(execFile);
    it('el pedido de una tienda en línea se pasa una sola vez', async () => {
      const p = await producto({ precio: 2990 }, 10);
      const env = { ...process.env, ERPIA_URL: base, ERPIA_LLAVE: (await llave(['clientes.escribir', 'pedidos.escribir'])).llave, CLIENTE_RUT: rutDePrueba(), SKU: p.sku, CANTIDAD: '2', ORDEN: 'WEB-55' };
      const antes = await contar('pedidos');
      const { stdout } = await correr(process.execPath, [join(EJEMPLOS, 'pedido-tienda.mjs')], { env });
      expect(stdout).toMatch(/Pedido N° \d+ confirmado por \$5980/);
      expect(stdout).toContain('$2990 (gondola), quedan 8 disponibles');
      expect((await correr(process.execPath, [join(EJEMPLOS, 'pedido-tienda.mjs')], { env })).stdout).toContain('confirmado por $5980');
      expect(await contar('pedidos')).toBe(antes + 1);
    });

    it('el receptor acepta la firma de cualquiera de los dos secretos mientras se rota, y no aplica dos veces lo mismo', async () => {
      const { firmaValida, servidor } = await import(/* @vite-ignore */ `file://${join(EJEMPLOS, 'recibir-webhook.mjs').replace(/\\/g, '/')}`);
      const { firmar } = await import('../src/integracion/outbox.service');
      const ahora = Math.floor(Date.now() / 1000);
      const cuerpo = JSON.stringify({ id: 'ev-1', evento: 'stock.cambiado', datos: { productos: [{ productoId: 'p1', disponible: 3 }] } });
      const dos = { 'x-integracion-timestamp': String(ahora), 'x-integracion-firma': `${firmar('nuevo', ahora, cuerpo)},${firmar('viejo', ahora, cuerpo)}` };
      expect([firmaValida('nuevo', dos, cuerpo), firmaValida('viejo', dos, cuerpo), firmaValida('otro', dos, cuerpo), firmaValida('nuevo', dos, `${cuerpo} `), firmaValida('nuevo', dos, cuerpo, ahora + 600)]).toEqual([true, true, false, false, false]);
      const vistos: string[][] = [];
      const srv = servidor('viejo', (lineas: string[]) => vistos.push(lineas));
      await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
      const enviar = (h: Record<string, string>) => fetch(`http://127.0.0.1:${srv.address().port}/`, { method: 'POST', headers: h, body: cuerpo }).then((r) => r.status);
      expect([await enviar(dos), await enviar(dos), await enviar({ ...dos, 'x-integracion-firma': 'v1=mala' })]).toEqual([204, 204, 401]);
      expect(vistos).toEqual([['El producto p1 quedó con 3 disponibles']]);
      await new Promise((r) => srv.close(r));
    });
  });

  it('un correo encolado por una operación del lote tampoco queda si otra falla', async () => {
    // Ninguna operación del lote envía correos hoy: se prueba con la misma transacción que usa el lote.
    const c = await cliente();
    const trabajos = ctx.app.get(TrabajosService);
    const encolar = () =>
      ctx.db.tx(e.tenantId, (q) =>
        encolarCorreo(q, trabajos, e.tenantId, { tipo: 'aviso_cobranza', documentoId: null, clienteId: c.id, para: ['a@cliente.cl'], asunto: 'Hola', mensaje: 'Hola', adjuntos: [], automatico: false, creadoPor: null }),
      );
    const foto = async () => [await contar('jobs'), await contar('correos_enviados')];
    const antes = await foto();
    await expect(
      ctx.db.txUnida(e.tenantId, async () => {
        // Cada servicio abre «su» transacción, que aquí es siempre la misma.
        expect(await encolar()).not.toBeNull();
        await ctx.db.tx(e.tenantId, async () => {
          throw new Error('falla la segunda');
        });
      }),
    ).rejects.toThrow('falla la segunda');
    expect(await foto()).toEqual(antes);
    await encolar();
    expect(await foto()).toEqual(antes.map((n) => n + 1));
  });
});
