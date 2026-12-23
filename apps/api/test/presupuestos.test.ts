import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';

describe('presupuestos, real contra presupuesto y compromisos (hito C8.1)', () => {
  let ctx: Contexto;
  let t: string;
  let tenantId: string;
  let sucursalId: string;
  let centroId: string;
  let proveedorId: string;
  let harina: string;
  let arriendoCat: string;
  let arriendoCuenta: string;
  let inventarioCuenta: string;
  let v1: string;
  let v2: string;
  const hoy = hoyEnChile();
  const anio = Number(hoy.slice(0, 4));
  const mes = Number(hoy.slice(5, 7));
  const hasta = hoy.slice(0, 7);
  let folio = 1000;

  const get = async (ruta: string, token = t) => {
    const r = await ctx.http('GET', ruta, { token });
    if (r.estado !== 200) throw new Error(`${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  /** Una factura aceptada, de gasto (categoría) o de mercadería (producto), opcionalmente contra una orden. */
  const compra = async (fecha: string, linea: Record<string, unknown>, ordenCompraId?: string) => {
    const c = await ctx.http('POST', '/compras', {
      token: t,
      cuerpo: { proveedorId, tipo: 'factura', folio: ++folio, fechaEmision: fecha, sucursalId, ...(ordenCompraId ? { ordenCompraId } : {}), lineas: [{ descripcion: 'Línea', ...linea }] },
    });
    expect(c.estado).toBe(201);
    const a = await ctx.http('POST', `/compras/${c.cuerpo.id}/aceptar`, { token: t, cuerpo: {} });
    expect(a.estado).toBe(200);
    return c.cuerpo.id as string;
  };
  const filaControl = async (cuentaId: string, centro: string | null = null) => {
    const r = await get(`/presupuestos/control?anio=${anio}&hasta=${hasta}`);
    return r.filas.find((f: any) => f.cuenta.id === cuentaId && (f.centroCosto?.id ?? null) === centro);
  };
  const orden = (token: string, cantidad: number, costoUnitario = 5000) =>
    ctx.http('POST', '/ordenes-compra', { token, cuerpo: { proveedorId, sucursalId, lineas: [{ productoId: harina, cantidad, costoUnitario }] } });

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Minimarket Presupuesto SpA', rubro: 'minimarket' });
    t = d.tokens.accessToken;
    tenantId = d.tenantId;
    sucursalId = (await get('/sucursales'))[0].id;
    centroId = (await get('/contabilidad/centros-costo'))[0].id;
    proveedorId = (await ctx.http('POST', '/proveedores', { token: t, cuerpo: { rut: rutDePrueba(), razonSocial: 'Molino del Sur Ltda.' } })).cuerpo.id;
    harina = (await ctx.http('POST', '/productos', { token: t, cuerpo: { nombre: 'Harina 25 kg', precio: 19990 } })).cuerpo.id;
    arriendoCat = (await get('/categorias-gasto')).find((c: any) => c.nombre === 'Arriendo').id;
    const det = await get('/contabilidad/determinacion');
    arriendoCuenta = det.find((f: any) => f.clave === 'gasto' && f.referencia?.nombre === 'Arriendo').cuenta.id;
    inventarioCuenta = det.find((f: any) => f.clave === 'inventario' && !f.referencia).cuenta.id;
  });
  afterAll(async () => {
    await ctx.cerrar();
  });

  it('permisos: el encargado ve los presupuestos pero no los edita; bodega no los ve', async () => {
    const encargado = (await invitar(ctx, t, { rol: 'Encargado' })).tokens.accessToken;
    const bodega = (await invitar(ctx, t, { rol: 'Bodega' })).tokens.accessToken;
    expect((await ctx.http('GET', '/presupuestos', { token: encargado })).estado).toBe(200);
    expect((await ctx.http('POST', '/presupuestos', { token: encargado, cuerpo: { anio, nombre: 'X', origen: 'vacio' } })).estado).toBe(403);
    expect((await ctx.http('GET', '/presupuestos', { token: bodega })).estado).toBe(403);
  });

  it('versiones: desde el real del año anterior con ajuste; una segunda aprobada reemplaza a la primera y solo hay una vigente', async () => {
    await compra(`${anio - 1}-03-10`, { categoriaGastoId: arriendoCat, cantidad: 1, costoUnitario: 100_000 });
    const r = await ctx.http('POST', '/presupuestos', { token: t, cuerpo: { anio, nombre: 'Original', origen: 'real_anterior', ajustePct: 10 } });
    expect(r.estado).toBe(201);
    expect(r.cuerpo).toMatchObject({ anio, version: 1, estado: 'borrador', control: 'ninguno', toleranciaPct: 0, vigenteDelAnio: null });
    const arriendo = r.cuerpo.filas.find((f: any) => f.cuenta.id === arriendoCuenta);
    expect(arriendo.centroCosto.id).toBe(centroId);
    expect(arriendo.meses[2]).toBe(110_000);
    expect(arriendo.total).toBe(110_000);
    // Solo cuentas de resultados: ni el IVA crédito ni proveedores.
    expect(r.cuerpo.filas.every((f: any) => ['ingreso', 'costo', 'gasto'].includes(f.cuenta.tipo))).toBe(true);
    expect(r.cuerpo.totales.gastos.total).toBe(110_000);
    v1 = r.cuerpo.id;
    const a1 = await ctx.http('POST', `/presupuestos/${v1}/aprobar`, { token: t });
    expect(a1.estado).toBe(200);
    expect(a1.cuerpo).toMatchObject({ estado: 'vigente', aprobadoPor: 'Dueño de Prueba' });

    // La vigente no se edita (salvo el control), ni se borra.
    expect((await ctx.http('PUT', `/presupuestos/${v1}/lineas`, { token: t, cuerpo: { filas: [] } })).estado).toBe(409);
    expect((await ctx.http('PATCH', `/presupuestos/${v1}`, { token: t, cuerpo: { nombre: 'Otro' } })).estado).toBe(409);
    expect((await ctx.http('DELETE', `/presupuestos/${v1}`, { token: t })).estado).toBe(409);

    const c = await ctx.http('POST', '/presupuestos', { token: t, cuerpo: { anio, nombre: 'Reforecast', origen: 'copia', desdePresupuestoId: v1 } });
    expect(c.cuerpo).toMatchObject({ version: 2, estado: 'borrador', vigenteDelAnio: { id: v1, version: 1 } });
    expect(c.cuerpo.filas.find((f: any) => f.cuenta.id === arriendoCuenta).meses[2]).toBe(110_000);
    v2 = c.cuerpo.id;
    // La grilla de la versión 2: arriendo del centro solo este mes, y compras de mercadería (activo) de toda la empresa.
    const meses = (m: number, monto: number) => Array.from({ length: 12 }, (_, i) => (i + 1 === m ? monto : 0));
    const put = await ctx.http('PUT', `/presupuestos/${v2}/lineas`, {
      token: t,
      cuerpo: {
        reemplazarTodo: true,
        filas: [
          { cuentaId: arriendoCuenta, centroCostoId: centroId, meses: meses(mes, 50_000) },
          { cuentaId: inventarioCuenta, centroCostoId: null, meses: meses(mes, 100_000) },
        ],
      },
    });
    expect(put.estado).toBe(200);
    expect(put.cuerpo.filas).toHaveLength(2);
    expect(put.cuerpo.totales).toMatchObject({ gastos: { total: 50_000 }, activos: { total: 100_000 }, resultado: { total: -50_000 } });
    // Pasivos no se presupuestan.
    const plan = await get('/contabilidad/cuentas');
    const proveedores = plan.find((x: any) => x.codigo === '2.1.01.001').id;
    expect((await ctx.http('PUT', `/presupuestos/${v2}/lineas`, { token: t, cuerpo: [{ cuentaId: proveedores, meses: meses(1, 1) }] })).estado).toBe(400);

    expect((await ctx.http('POST', `/presupuestos/${v2}/aprobar`, { token: t })).cuerpo.estado).toBe('vigente');
    const lista = await get(`/presupuestos?anio=${anio}`);
    expect(lista.map((p: any) => [p.version, p.estado])).toEqual([[2, 'vigente'], [1, 'reemplazado']]);
    expect(lista[0].total).toBe(150_000);
    // Un borrador sí se borra.
    const v3 = (await ctx.http('POST', '/presupuestos', { token: t, cuerpo: { anio, nombre: 'Borrador', origen: 'vacio' } })).cuerpo;
    expect(v3.version).toBe(3);
    expect((await ctx.http('DELETE', `/presupuestos/${v3.id}`, { token: t })).estado).toBe(204);
    expect((await ctx.http('GET', `/presupuestos/${v3.id}`, { token: t })).estado).toBe(404);
  });

  it('importa el texto pegado desde Excel: vista previa con errores por fila y luego guarda', async () => {
    const borrador = (await ctx.http('POST', '/presupuestos', { token: t, cuerpo: { anio: anio + 1, nombre: 'Pegado', origen: 'vacio' } })).cuerpo;
    const plan = await get('/contabilidad/cuentas');
    const arriendo = plan.find((x: any) => x.id === arriendoCuenta);
    const doce = (x: string) => Array.from({ length: 12 }, () => x).join(';');
    const texto = [`Cuenta;Centro;${doce('M')}`, `${arriendo.codigo};CC01;${doce('1.500,4')}`, `${arriendo.codigo};${doce('10')}`, `9.9.99;${doce('1')}`, `2.1.01.001;${doce('1')}`].join('\n');
    const previa = await ctx.http('POST', `/presupuestos/${borrador.id}/importar`, { token: t, cuerpo: { texto } });
    expect(previa.estado).toBe(200);
    expect(previa.cuerpo.guardados).toBe(0);
    expect(previa.cuerpo.validos.map((v: any) => [v.linea, v.centroCosto?.codigo ?? null, v.total])).toEqual([[2, 'CC01', 18_000], [3, null, 120]]);
    expect(previa.cuerpo.errores.map((e: any) => e.linea)).toEqual([4, 5]);
    expect((await get(`/presupuestos/${borrador.id}`)).filas).toHaveLength(0);
    const guardado = await ctx.http('POST', `/presupuestos/${borrador.id}/importar`, { token: t, cuerpo: { texto, guardar: true } });
    expect(guardado.cuerpo.guardados).toBe(2);
    expect((await get(`/presupuestos/${borrador.id}`)).total).toBe(18_120);
  });

  it('real contra presupuesto: una compra de gasto del mes aparece como real en su cuenta y centro, con el semáforo', async () => {
    await compra(hoy, { categoriaGastoId: arriendoCat, cantidad: 1, costoUnitario: 60_000 });
    const r = await get(`/presupuestos/control?anio=${anio}&hasta=${hasta}`);
    expect(r.presupuesto).toMatchObject({ id: v2, version: 2 });
    const f = r.filas.find((x: any) => x.cuenta.id === arriendoCuenta);
    expect(f).toMatchObject({
      centroCosto: { id: centroId }, enPresupuesto: true, presupuestoMes: 50_000, realMes: 60_000, presupuestoAcumulado: 50_000, realAcumulado: 60_000,
      variacion: 10_000, variacionPct: 20, semaforo: 'mal', semaforoTexto: 'Sobre el presupuesto', sobrePresupuestoMes: true,
    });
    expect(r.resumen.cuentasSobrePresupuesto).toBe(1);
    expect(r.totales.gastos.presupuestoAcumulado).toBe(50_000);
    // Por centro de costo y agrupado por línea del estado de resultados.
    const porCentro = await get(`/presupuestos/control?anio=${anio}&hasta=${hasta}&centroCostoId=${centroId}`);
    expect(porCentro.filas.find((x: any) => x.cuenta.id === arriendoCuenta).realMes).toBe(60_000);
    const porLinea = await get(`/presupuestos/control?anio=${anio}&hasta=${hasta}&agrupar=linea_eeff`);
    expect(porLinea.filas.every((x: any) => x.cuenta === null && x.linea.codigo)).toBe(true);
    expect(porLinea.filas.some((x: any) => x.realMes >= 60_000 && x.presupuestoMes === 50_000)).toBe(true);
    // El panel del dueño avisa.
    const panel = await get('/reportes/panel');
    expect(panel.alertas).toContainEqual({ clave: 'presupuesto_excedido', gravedad: 'media', texto: '1 cuenta está sobre el presupuesto del mes', enlace: '/presupuestos/control' });
  });

  it('estado de resultados contra el presupuesto: el presupuesto acumulado aparece en la línea de la cuenta', async () => {
    const e = await get(`/contabilidad/estados?libro=tributario&hasta=${hoy}&comparar=presupuesto`);
    expect(e.comparar).toBe('presupuesto');
    expect(e.presupuesto).toMatchObject({ id: v2, version: 2, hastaMes: mes });
    const linea = e.resultados.lineas.find((l: any) => l.cuentas.some((c: any) => c.id === arriendoCuenta));
    const cuenta = linea.cuentas.find((c: any) => c.id === arriendoCuenta);
    expect(cuenta).toMatchObject({ actual: -60_000, anterior: -50_000 });
    expect(linea.anterior).toBe(-50_000);
    // Sin comparar, como antes.
    const normal = await get(`/contabilidad/estados?libro=tributario&hasta=${hoy}`);
    expect(normal).toMatchObject({ comparar: 'anterior', presupuesto: null });
  });

  it('compromisos: una orden aprobada compromete; al facturarse en parte baja el compromiso y sube el real sin doble conteo; cerrada deja de comprometer', async () => {
    const o = await orden(t, 10);
    expect(o.cuerpo).toMatchObject({ estado: 'aprobada', excedePresupuesto: false, presupuesto: null });
    let f = await filaControl(inventarioCuenta);
    expect(f).toMatchObject({ compromisos: 50_000, realMes: 0, disponibleAnual: 50_000 });
    await compra(hoy, { productoId: harina, cantidad: 4, costoUnitario: 5000 }, o.cuerpo.id);
    f = await filaControl(inventarioCuenta);
    expect(f).toMatchObject({ compromisos: 30_000, realMes: 20_000, disponibleAnual: 50_000 });
    expect((await get(`/ordenes-compra/${o.cuerpo.id}`)).estado).toBe('recibida_parcial');
    expect((await ctx.http('POST', `/ordenes-compra/${o.cuerpo.id}/cerrar`, { token: t })).estado).toBe(200);
    f = await filaControl(inventarioCuenta);
    expect(f).toMatchObject({ compromisos: 0, realMes: 20_000, disponibleAnual: 80_000 });
    const disp = await get(`/presupuestos/disponible?anio=${anio}&mes=${mes}&productoId=${harina}&sucursalId=${sucursalId}`);
    expect(disp).toMatchObject({ ambito: 'empresa', cuenta: { id: inventarioCuenta }, presupuestoMes: 100_000, real: 20_000, compromisos: 0, disponible: 80_000 });
  });

  it('control bloquear: la orden que excede queda por aprobar aunque la cree el dueño; sin el permiso responde 409; con él y la confirmación se aprueba y queda en la auditoría', async () => {
    expect((await ctx.http('PATCH', `/presupuestos/${v2}`, { token: t, cuerpo: { control: 'bloquear' } })).cuerpo.control).toBe('bloquear');
    const simulada = await ctx.http('POST', '/presupuestos/evaluar-orden', { token: t, cuerpo: { sucursalId, lineas: [{ productoId: harina, cantidad: 20, costoUnitario: 5000 }] } });
    expect(simulada.cuerpo.presupuesto).toMatchObject({ control: 'bloquear', excede: true, detalle: [{ disponible: 80_000, monto: 100_000, exceso: 20_000 }] });

    const o = await orden(t, 20);
    expect(o.estado).toBe(201);
    expect(o.cuerpo).toMatchObject({ estado: 'por_aprobar', excedePresupuesto: true, motivoPorAprobar: 'Excede el presupuesto' });
    expect(o.cuerpo.presupuesto).toMatchObject({ presupuestoId: v2, control: 'bloquear', excede: true });
    expect(o.cuerpo.presupuesto.detalle[0]).toMatchObject({ cuenta: { id: inventarioCuenta }, ambito: 'empresa', mes, presupuesto: 100_000, real: 20_000, compromisos: 0, disponible: 80_000, monto: 100_000, exceso: 20_000, excede: true });

    // El bloqueo manda sobre la regla de compras sin aprobación.
    await ctx.http('PATCH', '/empresa', { token: t, cuerpo: { compraSinAprobacion: 1_000_000 } });
    const pide = (await invitar(ctx, t, { rol: 'Encargado' })).tokens.accessToken;
    expect((await orden(pide, 20)).cuerpo).toMatchObject({ estado: 'por_aprobar', aprobadaPorRegla: false, motivoPorAprobar: 'Excede el presupuesto' });
    await ctx.http('PATCH', '/empresa', { token: t, cuerpo: { compraSinAprobacion: 0 } });

    // Quien aprueba compras pero no excesos de presupuesto.
    await ctx.http('POST', '/roles', { token: t, cuerpo: { nombre: 'Comprador', permisos: ['compras.ver', 'compras.editar', 'compras.aprobar'] } });
    const comprador = (await invitar(ctx, t, { rol: 'Comprador' })).tokens.accessToken;
    const sinPermiso = await ctx.http('POST', `/ordenes-compra/${o.cuerpo.id}/aprobar`, { token: comprador, cuerpo: { confirmarExceso: true, motivo: 'Urgente' } });
    expect(sinPermiso.estado).toBe(409);
    expect(sinPermiso.cuerpo.presupuesto).toMatchObject({ excede: true });
    expect(sinPermiso.cuerpo.mensaje).toMatch(/excede el presupuesto/);
    // El dueño sin confirmar tampoco.
    expect((await ctx.http('POST', `/ordenes-compra/${o.cuerpo.id}/aprobar`, { token: t })).estado).toBe(409);
    const ok = await ctx.http('POST', `/ordenes-compra/${o.cuerpo.id}/aprobar`, { token: t, cuerpo: { confirmarExceso: true, motivo: 'Compra de temporada' } });
    expect(ok.estado).toBe(200);
    expect(ok.cuerpo).toMatchObject({ estado: 'aprobada', excedePresupuesto: true, motivoPorAprobar: null, excesoAprobado: { por: 'Dueño de Prueba', motivo: 'Compra de temporada' } });
    const [log] = await ctx.db.tx(tenantId, (q) =>
      q<{ cambios: any }>(`SELECT cambios FROM audit_logs WHERE entidad = 'orden_compra' AND entidad_id = $1 AND accion = 'aprobar'`, [o.cuerpo.id]),
    );
    expect(log.cambios.excesoPresupuesto).toMatchObject({ control: 'bloquear', motivo: 'Compra de temporada', detalle: [{ exceso: 20_000 }] });
    // Ya aprobada, compromete.
    expect((await filaControl(inventarioCuenta)).compromisos).toBe(100_000);
  });

  it('control advertir: la orden se aprueba y trae el detalle del exceso', async () => {
    await ctx.http('PATCH', `/presupuestos/${v2}`, { token: t, cuerpo: { control: 'advertir', toleranciaPct: 5 } });
    const o = await orden(t, 1);
    expect(o.cuerpo).toMatchObject({ estado: 'aprobada', excedePresupuesto: true, motivoPorAprobar: null });
    expect(o.cuerpo.presupuesto).toMatchObject({ control: 'advertir', toleranciaPct: 5, excede: true });
    expect(o.cuerpo.presupuesto.detalle[0]).toMatchObject({ presupuestoConTolerancia: 105_000, disponible: 105_000 - 20_000 - 100_000, monto: 5000, excede: true });
    // Creada por quien no aprueba, la aprueba el comprador (sin el permiso de excesos): con advertir, pasa.
    const encargado = (await invitar(ctx, t, { rol: 'Encargado' })).tokens.accessToken;
    const p = await orden(encargado, 1);
    expect(p.cuerpo).toMatchObject({ estado: 'por_aprobar', motivoPorAprobar: null });
    const comprador = (await invitar(ctx, t, { rol: 'Comprador' })).tokens.accessToken;
    const ok = await ctx.http('POST', `/ordenes-compra/${p.cuerpo.id}/aprobar`, { token: comprador });
    expect(ok.estado).toBe(200);
    expect(ok.cuerpo).toMatchObject({ estado: 'aprobada', excedePresupuesto: true, excesoAprobado: null, presupuesto: { excede: true } });
    expect((await get('/ordenes-compra?estado=abiertas')).every((x: any) => typeof x.excedePresupuesto === 'boolean')).toBe(true);
  });

  it('sin presupuesto vigente, las órdenes se crean y aprueban como antes, y el control lo dice', async () => {
    const b = await registrarEmpresa(ctx, { razonSocial: 'Sin Presupuesto SpA' });
    const tb = b.tokens.accessToken;
    const suc = (await get('/sucursales', tb))[0].id;
    const prov = (await ctx.http('POST', '/proveedores', { token: tb, cuerpo: { rut: rutDePrueba(), razonSocial: 'Proveedor B' } })).cuerpo.id;
    const prod = (await ctx.http('POST', '/productos', { token: tb, cuerpo: { nombre: 'Arroz', precio: 1500 } })).cuerpo.id;
    const cuerpo = { proveedorId: prov, sucursalId: suc, lineas: [{ productoId: prod, cantidad: 1000, costoUnitario: 1000 }] };
    const o = await ctx.http('POST', '/ordenes-compra', { token: tb, cuerpo });
    expect(o.cuerpo).toMatchObject({ estado: 'aprobada', excedePresupuesto: false, motivoPorAprobar: null, excesoAprobado: null, presupuesto: null });
    const encargado = (await invitar(ctx, tb, { rol: 'Encargado' })).tokens.accessToken;
    const p = await ctx.http('POST', '/ordenes-compra', { token: encargado, cuerpo });
    expect(p.cuerpo).toMatchObject({ estado: 'por_aprobar', motivoPorAprobar: null, presupuesto: null });
    expect((await ctx.http('POST', `/ordenes-compra/${p.cuerpo.id}/aprobar`, { token: tb })).cuerpo.estado).toBe('aprobada');
    const control = await get(`/presupuestos/control?anio=${anio}`, tb);
    expect(control).toMatchObject({ presupuesto: null, filas: [] });
    expect(control.mensaje).toMatch(/No hay un presupuesto vigente/);
    expect((await get('/reportes/panel', tb)).alertas.some((a: any) => a.clave === 'presupuesto_excedido')).toBe(false);

    // RLS: el presupuesto de una empresa no se ve desde otra.
    expect(await get('/presupuestos', tb)).toEqual([]);
    expect((await ctx.http('GET', `/presupuestos/${v2}`, { token: tb })).estado).toBe(404);
    expect((await ctx.http('PATCH', `/presupuestos/${v2}`, { token: tb, cuerpo: { control: 'ninguno' } })).estado).toBe(404);
    const n = await ctx.db.tx(b.tenantId, (q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM presupuestos`));
    expect(n[0].n).toBe(0);
  });
});
