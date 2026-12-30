import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hoyEnChile } from '../src/comun/fechas';
import { Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';

describe('consolidación de grupos de empresas (hito C9.2)', () => {
  let ctx: Contexto;
  let tA: string;
  let tB: string;
  let aId: string;
  let bId: string;
  let grupoId: string;
  let cuentasA: Record<string, string>;
  const hoy = hoyEnChile();
  const anio = Number(hoy.slice(0, 4));
  const haceUnAnio = `${anio - 1}-06-30`;

  const ok = async (metodo: string, ruta: string, cuerpo?: unknown, token = tA) => {
    const r = await ctx.http(metodo, ruta, { token, cuerpo });
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const cuentas = async (token: string) => Object.fromEntries(((await ok('GET', '/contabilidad/cuentas', undefined, token)) as any[]).map((c) => [c.codigo, c.id])) as Record<string, string>;
  const asiento = (token: string, fecha: string, glosa: string, debe: string, haber: string, monto: number) =>
    ok('POST', '/contabilidad/asientos', { fecha, glosa, lineas: [{ cuentaId: debe, debe: monto }, { cuentaId: haber, haber: monto }] }, token);
  const estados = async (consulta = 'comparativo=no', token = tA) => ok('GET', `/consolidacion/grupos/${grupoId}/estados?hasta=${hoy}&${consulta}`, undefined, token);
  const fila = (e: any, codigo: string) => {
    const f = [...e.situacion, ...e.resultados].find((x: any) => x.codigo === codigo);
    if (!f) throw new Error(`No está la fila ${codigo}`);
    return f;
  };
  const miembros = (lista: unknown[]) => ok('PUT', `/consolidacion/grupos/${grupoId}/miembros`, lista);

  beforeAll(async () => {
    ctx = await crearContexto();
    const rutA = rutDePrueba();
    const a = await registrarEmpresa(ctx, { razonSocial: 'Matriz Uno SpA', rut: rutA });
    tA = a.tokens.accessToken;
    aId = a.tenantId;
    const rutB = rutDePrueba();
    const nueva = await ok('POST', '/empresas', { rut: rutB, razonSocial: 'Filial Dos SpA', rubro: 'minimarket' });
    tB = nueva.accessToken;
    bId = (await ok('GET', '/auth/yo', undefined, tB)).empresa.id;

    // Capitales e inversión de A en B, registrados el año pasado.
    cuentasA = await cuentas(tA);
    const cuentasB = await cuentas(tB);
    await asiento(tA, haceUnAnio, 'Aporte de capital', cuentasA['1.1.01.003'], cuentasA['3.1.01.001'], 5_000_000);
    await asiento(tA, haceUnAnio, 'Inversión en Filial Dos', cuentasA['1.2.02.002'], cuentasA['1.1.01.003'], 1_000_000);
    await asiento(tB, haceUnAnio, 'Aporte de capital', cuentasB['1.1.01.003'], cuentasB['3.1.01.001'], 1_000_000);

    // A vende a crédito a B con factura (cliente con el RUT de B): neto 100.000 + IVA.
    const cajaId = (await ok('GET', '/sucursales'))[0].cajas[0].id;
    await ok('POST', `/cajas/${cajaId}/turnos`, { fondoInicial: 0 });
    const producto = (await ok('POST', '/productos', { nombre: 'Caja de mercadería', precio: 119_000 })).id;
    const cliente = (await ok('POST', '/clientes', { rut: rutB, razonSocial: 'Filial Dos SpA', giro: 'Comercio', direccion: 'Calle 2', comuna: 'Talca', ciudad: 'Talca' })).id;
    await ok('PUT', `/cobranza/clientes/${cliente}/credito`, { limiteCredito: 1_000_000, diasCredito: 30, bloqueado: false });
    await ok('POST', '/ventas', { id: randomUUID(), cajaId, tipoDocumento: 'factura', clienteId: cliente, condicion: 'credito', lineas: [{ productoId: producto, cantidad: 1 }], pagos: [] });

    // B registra la compra a A (proveedor con el RUT de A) y la acepta.
    const sucursalB = (await ok('GET', '/sucursales', undefined, tB))[0].id;
    const proveedor = (await ok('POST', '/proveedores', { rut: rutA, razonSocial: 'Matriz Uno SpA' }, tB)).id;
    const categoria = ((await ok('GET', '/categorias-gasto', undefined, tB)) as any[]).find((c) => c.nombre === 'Otros gastos').id;
    const compra = await ok(
      'POST', '/compras',
      { proveedorId: proveedor, tipo: 'factura', folio: 1, fechaEmision: hoy, sucursalId: sucursalB, lineas: [{ descripcion: 'Mercadería', categoriaGastoId: categoria, cantidad: 1, costoUnitario: 100_000 }] },
      tB,
    );
    await ok('POST', `/compras/${compra.id}/aceptar`, {}, tB);
  });
  afterAll(() => ctx.cerrar());

  it('crea el grupo desde la matriz con sus empresas disponibles; rechaza miembros inválidos', async () => {
    const disponibles = await ok('GET', '/consolidacion/empresas-disponibles');
    expect(disponibles).toEqual([{ empresaId: bId, nombre: 'Filial Dos SpA', rut: expect.stringMatching(/^\d+-[\dK]$/) }]);

    const g = await ok('POST', '/consolidacion/grupos', { nombre: 'Grupo Uno', moneda: 'CLP' });
    grupoId = g.id;
    expect(g).toMatchObject({ nombre: 'Grupo Uno', moneda: 'CLP', miembros: 0, lista: [], eliminaciones: [], matriz: { empresaId: aId, nombre: 'Matriz Uno SpA' } });
    expect(await ok('GET', '/consolidacion/grupos')).toEqual([{ id: grupoId, nombre: 'Grupo Uno', moneda: 'CLP', miembros: 0 }]);

    const put = (lista: unknown) => ctx.http('PUT', `/consolidacion/grupos/${grupoId}/miembros`, { token: tA, cuerpo: lista });
    expect((await put([{ empresaId: bId, tipo: 'filial', participacion: 40, desde: haceUnAnio }])).estado).toBe(400);
    expect((await put([{ empresaId: aId, tipo: 'filial', participacion: 100, desde: haceUnAnio }])).estado).toBe(400);
    const ajena = await registrarEmpresa(ctx, { razonSocial: 'Ajena SpA' });
    const sinAcceso = await put([{ empresaId: ajena.tenantId, tipo: 'filial', participacion: 100, desde: haceUnAnio }]);
    expect(sinAcceso.estado).toBe(400);
    expect(sinAcceso.cuerpo.mensaje).toMatch(/No tienes acceso/);
    // La cuenta de inversión debe ser de activo e imputable.
    const malaCuenta = await put([{ empresaId: bId, tipo: 'filial', participacion: 100, desde: haceUnAnio, cuentaInversionId: cuentasA['3.1.01.001'] }]);
    expect(malaCuenta.estado).toBe(400);
    expect(malaCuenta.cuerpo.mensaje).toMatch(/cuenta imputable de activo/);

    const conB = await miembros([{ empresaId: bId, tipo: 'filial', participacion: 100, desde: haceUnAnio }]);
    expect(conB.lista).toEqual([
      expect.objectContaining({ empresaId: bId, nombre: 'Filial Dos SpA', tipo: 'filial', participacion: 100, desde: haceUnAnio, cuentaInversionId: null, accesible: true }),
    ]);
  });

  it('filial al 100 %: el consolidado no tiene la venta entre ellas ni la cuenta por cobrar y pagar; el resultado es la suma', async () => {
    const e = await estados();
    expect(e.columnas.map((c: any) => [c.empresaId, c.rol])).toEqual([[aId, 'matriz'], [bId, 'filial']]);
    const ingresos = fila(e, 'rf_ingresos');
    expect(ingresos.empresas.map((p: any) => p.actual)).toEqual([100_000, 0]);
    expect(ingresos.eliminaciones.actual).toBe(-100_000);
    expect(ingresos.consolidado.actual).toBe(0);
    expect(fila(e, 'sf_deudores').consolidado.actual).toBe(0);
    expect(fila(e, 'sf_deudores').eliminaciones.actual).toBe(-119_000);
    expect(fila(e, 'sf_acreedores').consolidado.actual).toBe(0);
    // B registró la compra como gasto de administración: la eliminación rebaja ese gasto y no toca el costo de ventas.
    const costo = fila(e, 'rf_costo_ventas');
    expect(costo.eliminaciones.actual).toBe(0);
    expect(costo.consolidado.actual).toBe(costo.empresas.reduce((t: number, p: any) => t + p.actual, 0));
    const administracion = fila(e, 'rf_administracion');
    expect(administracion.empresas[1].actual).toBe(-100_000);
    expect(administracion.eliminaciones.actual).toBe(100_000);
    expect(administracion.consolidado.actual).toBe(administracion.empresas[0].actual);
    expect(e.ajustes.find((x: any) => x.tipo === 'ventas').lineas).toEqual([
      { linea: 'rf_ingresos', debe: 100_000, haber: 0 },
      { linea: 'rf_administracion', debe: 0, haber: 100_000 },
    ]);
    const resultado = fila(e, 'rf_resultado');
    expect(resultado.consolidado.actual).toBe(resultado.empresas.reduce((t: number, p: any) => t + p.actual, 0));
    expect(e.resultado.consolidado.actual).toBe(resultado.consolidado.actual);
    expect(e.resultado.noControladoras.actual).toBe(0);
    expect(e.totales.diferencia.actual).toBe(0);
    expect(e.situacion.some((x: any) => x.codigo === 'sf_no_controladoras')).toBe(false);
    expect(e.ajustes.map((x: any) => x.tipo)).toEqual(['saldos', 'ventas']);
    expect(e.advertencias.join(' ')).toMatch(/por validar con el contador/);
    expect(e.advertencias.join(' ')).toMatch(/no tiene una cuenta de inversión/);

    const ic = await ok('GET', `/consolidacion/grupos/${grupoId}/intercompania?hasta=${hoy}`);
    expect(ic.saldos).toEqual([expect.objectContaining({ acreedora: { empresaId: aId, nombre: 'Matriz Uno SpA' }, porCobrar: 119_000, porPagar: 119_000, eliminado: 119_000, diferencia: 0 })]);
    expect(ic.transacciones).toEqual([expect.objectContaining({ vendedora: { empresaId: aId, nombre: 'Matriz Uno SpA' }, ventas: 100_000, compras: 100_000, eliminado: 100_000 })]);

    // Con comparativo responde el año anterior; el CSV trae las dos hojas.
    const conComparativo = await estados('comparativo=si');
    expect(conComparativo.hastaAnterior).toBe(`${anio - 1}${hoy.slice(4)}`);
    const csv = await fetch(`${await ctx.app.getUrl()}/api/consolidacion/grupos/${grupoId}/estados.csv?hasta=${hoy}`, { headers: { authorization: `Bearer ${tA}` } });
    expect(csv.status).toBe(200);
    const bytes = Buffer.from(await csv.arrayBuffer());
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const texto = bytes.toString('utf8');
    expect(texto).toContain('Estado de situación financiera consolidado');
    expect(texto).toContain('Estado de resultados por función consolidado');
  });

  it('filial al 60 % con cuenta de inversión: no controladoras y la inversión se elimina contra el patrimonio', async () => {
    await miembros([{ empresaId: bId, tipo: 'filial', participacion: 60, desde: haceUnAnio, cuentaInversionId: cuentasA['1.2.02.002'] }]);
    const e = await estados();
    // Patrimonio de B: capital 1.000.000 menos el gasto de 100.000. No controladoras: 40 %.
    expect(fila(e, 'sf_no_controladoras').consolidado.actual).toBe(360_000);
    expect(e.resultado.noControladoras.actual).toBe(-40_000);
    expect(e.resultado.controladora.actual).toBe(e.resultado.consolidado.actual + 40_000);
    // Inversión 1.000.000 contra el 60 % del capital de B al cierre del año anterior: plusvalía de 400.000.
    expect(fila(e, 'sf_otros_activos_no_corrientes').consolidado.actual).toBe(0);
    expect(fila(e, 'sf_intangibles').consolidado.actual).toBe(400_000);
    expect(fila(e, 'sf_capital').consolidado.actual).toBe(5_000_000);
    expect(e.totales.diferencia.actual).toBe(0);
    expect(e.ajustes.map((x: any) => x.tipo)).toEqual(['saldos', 'ventas', 'inversion', 'no_controladoras']);
  });

  it('asociada al 30 %: método de la participación, sin sumar sus líneas', async () => {
    await miembros([{ empresaId: bId, tipo: 'asociada', participacion: 30, desde: haceUnAnio, cuentaInversionId: cuentasA['1.2.02.002'] }]);
    const e = await estados();
    expect(e.columnas.map((c: any) => c.empresaId)).toEqual([aId]);
    expect(e.asociadas).toEqual([{ empresaId: bId, nombre: 'Filial Dos SpA', participacion: 30, patrimonio: 900_000, valorParticipacion: 270_000, resultadoParticipacion: -30_000 }]);
    expect(fila(e, 'rf_asociadas').consolidado.actual).toBe(-30_000);
    expect(fila(e, 'sf_otros_activos_no_corrientes').consolidado.actual).toBe(270_000);
    // Sin consolidar a B, la venta a ella se mantiene.
    expect(fila(e, 'rf_ingresos').consolidado.actual).toBe(100_000);
    expect(e.resultado.consolidado.actual).toBe(fila(e, 'rf_resultado').empresas[0].actual - 30_000);
    expect(e.totales.diferencia.actual).toBe(0);
  });

  it('eliminación manual: se aplica y se quita; descuadrada se rechaza', async () => {
    await miembros([{ empresaId: bId, tipo: 'filial', participacion: 100, desde: haceUnAnio }]);
    const lineas = [{ linea: 'rf_costo_ventas', debe: 5_000, haber: 0 }, { linea: 'sf_inventarios', debe: 0, haber: 5_000 }];
    const mala = await ctx.http('POST', `/consolidacion/grupos/${grupoId}/eliminaciones`, {
      token: tA, cuerpo: { anio, glosa: 'Utilidad no realizada', motivo: 'Mercadería en inventario de B', lineas: [lineas[0], { ...lineas[1], haber: 4_000 }] },
    });
    expect(mala.estado).toBe(400);
    expect(mala.cuerpo.mensaje).toMatch(/no cuadra/);
    const antes = await estados();
    const el = await ok('POST', `/consolidacion/grupos/${grupoId}/eliminaciones`, { anio, glosa: 'Utilidad no realizada', motivo: 'Mercadería en inventario de B', lineas });
    expect(el).toMatchObject({ anio, glosa: 'Utilidad no realizada', lineas, creadoPor: 'Dueño de Prueba' });
    const con = await estados();
    expect(fila(con, 'rf_costo_ventas').consolidado.actual).toBe(fila(antes, 'rf_costo_ventas').consolidado.actual - 5_000);
    expect(con.resultado.consolidado.actual).toBe(antes.resultado.consolidado.actual - 5_000);
    expect(con.totales.diferencia.actual).toBe(0);
    expect(con.ajustes.map((x: any) => x.tipo)).toContain('manual');
    expect((await ok('GET', `/consolidacion/grupos/${grupoId}`)).eliminaciones).toHaveLength(1);

    expect((await ctx.http('DELETE', `/consolidacion/grupos/${grupoId}/eliminaciones/${el.id}`, { token: tA })).estado).toBe(204);
    const sin = await estados();
    expect(sin.resultado.consolidado.actual).toBe(antes.resultado.consolidado.actual);
  });

  it('grupo en USD: sin tipo de cambio responde 400; con tipos de cambio cuadra con la diferencia de conversión', async () => {
    await ok('PUT', `/consolidacion/grupos/${grupoId}`, { nombre: 'Grupo Uno', moneda: 'USD' });
    const falta = await ctx.http('GET', `/consolidacion/grupos/${grupoId}/estados?hasta=${hoy}&comparativo=no`, { token: tA });
    expect(falta.estado).toBe(400);
    expect(falta.cuerpo.mensaje).toMatch(/Falta el tipo de cambio del USD/);

    for (const [fecha, valor] of [[haceUnAnio, 900], [`${anio - 1}-12-31`, 950], [`${anio}-01-02`, 960], [hoy, 1000]] as const) {
      await ctx.db.pg.query(`INSERT INTO tipos_cambio (tenant_id, moneda, fecha, valor, fuente) VALUES ($1, 'USD', $2, $3, 'manual') ON CONFLICT DO NOTHING`, [aId, fecha, valor]);
    }
    const e = await estados();
    expect(e.grupo.moneda).toBe('USD');
    expect(e.conversion.aplica).toBe(true);
    expect(e.conversion.tipos.map((t: any) => [t.empresaId, t.cierre])).toEqual([[aId, 1000], [bId, 1000]]);
    expect(e.conversion.tipos[1].historico).toBe(900);
    expect(e.totales.diferencia.actual).toBe(0);
    const conversion = fila(e, 'sf_diferencia_conversion');
    expect(conversion.empresas.some((p: any) => p.actual !== 0)).toBe(true);
    // Los montos en dólares van con 2 decimales como máximo.
    expect(fila(e, 'sf_capital').consolidado.actual).toBe(Math.round(fila(e, 'sf_capital').consolidado.actual * 100) / 100);
    await ok('PUT', `/consolidacion/grupos/${grupoId}`, { nombre: 'Grupo Uno', moneda: 'CLP' });
  });

  it('acceso: sin el permiso en B responde 403; un rol sin consolidacion.ver, 403; otra empresa no ve el grupo', async () => {
    const email = `contador-${randomUUID().slice(0, 8)}@prueba.test`;
    const contador = await invitar(ctx, tA, { rol: 'Contador', email });
    await invitar(ctx, tB, { rol: 'Cajero', email });
    const r = await ctx.http('GET', `/consolidacion/grupos/${grupoId}/estados?hasta=${hoy}`, { token: contador.tokens.accessToken });
    expect(r.estado).toBe(403);
    expect(r.cuerpo.mensaje).toBe('No tienes acceso a Filial Dos SpA: pide el permiso Ver consolidación en esa empresa');
    // Ve el grupo, con B marcada sin acceso.
    const g = await ok('GET', `/consolidacion/grupos/${grupoId}`, undefined, contador.tokens.accessToken);
    expect(g.lista[0].accesible).toBe(false);

    const cajero = await invitar(ctx, tA, { rol: 'Cajero' });
    expect((await ctx.http('GET', '/consolidacion/grupos', { token: cajero.tokens.accessToken })).estado).toBe(403);
    expect((await ctx.http('GET', `/consolidacion/grupos/${grupoId}/estados`, { token: cajero.tokens.accessToken })).estado).toBe(403);

    const otra = await registrarEmpresa(ctx, { razonSocial: 'Otra Empresa SpA' });
    expect(await ok('GET', '/consolidacion/grupos', undefined, otra.tokens.accessToken)).toEqual([]);
    expect((await ctx.http('GET', `/consolidacion/grupos/${grupoId}`, { token: otra.tokens.accessToken })).estado).toBe(404);
    expect((await ctx.http('GET', `/consolidacion/grupos/${grupoId}/estados`, { token: otra.tokens.accessToken })).estado).toBe(404);
  });

  it('un anticipo entre ellas se elimina contra otros activos y pasivos, sin tocar deudores ni acreedores', async () => {
    const antes = await estados();
    const rutDe = async (token: string) => (await ok('GET', '/auth/yo', undefined, token)).empresa.rut;
    const cliente = ((await ok('GET', `/clientes?buscar=${await rutDe(tB)}`)) as any[])[0].id;
    const proveedor = ((await ok('GET', `/proveedores?buscar=${await rutDe(tA)}`, undefined, tB)) as any[])[0].id;
    await ok('POST', '/cobros', { clienteId: cliente, fecha: hoy, medio: 'transferencia', monto: 40_000, saldoAFavor: true, aplicaciones: [] });
    const conAviso = await estados();
    expect(conAviso.advertencias.join(' ')).toMatch(/Los anticipos que Matriz Uno SpA recibió/);
    await ok('POST', '/pagos-proveedores', { proveedorId: proveedor, fecha: hoy, medio: 'transferencia', anticipo: 40_000 }, tB);
    const e = await estados();
    expect(e.advertencias.join(' ')).not.toMatch(/Los anticipos que/);
    for (const codigo of ['sf_otros_activos_corrientes', 'sf_otros_pasivos_corrientes']) {
      expect(fila(e, codigo).eliminaciones.actual).toBe(-40_000);
      expect(fila(e, codigo).consolidado.actual).toBe(fila(antes, codigo).consolidado.actual);
    }
    for (const codigo of ['sf_deudores', 'sf_acreedores', 'sf_efectivo']) expect(fila(e, codigo).consolidado.actual).toBe(fila(antes, codigo).consolidado.actual);
    expect(e.totales.diferencia.actual).toBe(0);
  });

  it('cada consulta consolidada queda auditada en la matriz con las empresas leídas; borrar el grupo se lleva sus datos', async () => {
    const auditoria = await ok('GET', '/auditoria?limite=200');
    const consultas = auditoria.datos.filter((x: any) => x.entidad === 'grupo_consolidacion' && x.accion === 'consultar');
    expect(consultas.length).toBeGreaterThan(5);
    expect(consultas[0].cambios.empresas.map((x: any) => x.empresaId).sort()).toEqual([aId, bId].sort());
    expect(consultas.some((x: any) => x.cambios.consulta === 'intercompania')).toBe(true);
    // B no recibe la entrada: queda solo en la matriz.
    const enB = await ok('GET', '/auditoria?limite=200', undefined, tB);
    expect(enB.datos.some((x: any) => x.entidad === 'grupo_consolidacion')).toBe(false);

    expect((await ctx.http('DELETE', `/consolidacion/grupos/${grupoId}`, { token: tA })).estado).toBe(204);
    expect(await ok('GET', '/consolidacion/grupos')).toEqual([]);
    const [{ n }] = (await ctx.db.pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM grupo_miembros WHERE grupo_id = $1`, [grupoId])).rows;
    expect(n).toBe(0);
  });
});
