import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tasaRetencion } from './tributarios';
import { hoyEnChile } from '../src/comun/fechas';
import { Contexto, crearContexto, invitar, registrarEmpresa, rutDePrueba } from './harness';
import { tasaEn } from '@erpia/dominio';
import { TRIBUTARIOS } from './tributarios';

/**
 * Renta anual (hito C9.1). Los montos esperados se calculan a mano en cada prueba. Todas las reglas están por validar
 * con el contador: estas pruebas fijan la propuesta, no la ley.
 */
describe('renta anual, F22 y DJ 1879 (hito C9.1)', () => {
  let ctx: Contexto;
  const hoy = hoyEnChile();
  const A = Number(hoy.slice(0, 4)) - 1;
  const PRO_PYME = tasaEn(TRIBUTARIOS.rentaProPyme, `${A}-12-31`), SEMI = tasaEn(TRIBUTARIOS.rentaSemiIntegrado, `${A}-12-31`);
  const Y0 = A - 1;

  type Empresa = { t: string; tenantId: string; cuentas: Record<string, string>; centroId: string };
  const ok = async (e: Empresa | string, metodo: string, ruta: string, cuerpo?: unknown) => {
    const r = await ctx.http(metodo, ruta, { token: typeof e === 'string' ? e : e.t, cuerpo });
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const empresa = async (razonSocial: string, regimen: string): Promise<Empresa> => {
    const d = await registrarEmpresa(ctx, { razonSocial, rubro: 'minimarket' });
    const t = d.tokens.accessToken;
    const cuentas = Object.fromEntries(((await ok(t, 'GET', '/contabilidad/cuentas')) as any[]).map((c) => [c.codigo, c.id]));
    const centroId = (await ok(t, 'GET', '/contabilidad/centros-costo'))[0].id;
    await ok(t, 'PUT', '/impuestos/configuracion', { regimenTributario: regimen, tasaPpm: 0.25 });
    return { t, tenantId: d.tenantId, cuentas, centroId };
  };
  /** Asiento manual: [código, debe, haber, extras]. Las cuentas de resultado van con centro de costo. */
  const asiento = (e: Empresa, fecha: string, glosa: string, lineas: [string, number, number, Record<string, unknown>?][]) =>
    ok(e, 'POST', '/contabilidad/asientos', {
      fecha, glosa,
      lineas: lineas.map(([codigo, debe, haber, extra]) => ({ cuentaId: e.cuentas[codigo], debe, haber, ...(/^[456]/.test(codigo) ? { centroCostoId: e.centroId } : {}), ...extra })),
    });
  const neto = (a: any, codigo: string, libro: 'ifrs' | 'tributario') =>
    a.lineas.filter((l: any) => l.cuenta.codigo === codigo && (l.libro === 'ambos' || l.libro === libro)).reduce((s: number, l: any) => s + l.debe - l.haber, 0);
  const cuadra = (a: any) =>
    (['ifrs', 'tributario'] as const).every((libro) => a.lineas.filter((l: any) => l.libro === 'ambos' || l.libro === libro).reduce((s: number, l: any) => s + l.debe - l.haber, 0) === 0);

  beforeAll(async () => {
    ctx = await crearContexto();
  });
  afterAll(() => ctx?.cerrar());

  describe('semi integrado', () => {
    let e: Empresa;
    // IPC: nov Y0 = 100, dic Y0 = 101, ene a oct = 102, nov = 103, dic = 103,5.
    // Factor inicial 0,03; movimientos de febrero a noviembre: 103/102 − 1 = 0,0098; PPM de marzo: 0,0098.
    const fInicial = 0.03;
    const fMes = 0.0098;
    let provisionId: string;

    beforeAll(async () => {
      e = await empresa('Distribuidora Semi SpA', 'semi_integrado');
      const ipc = [
        { periodo: `${Y0}-11`, indice: 100 }, { periodo: `${Y0}-12`, indice: 101 },
        ...Array.from({ length: 10 }, (_, i) => ({ periodo: `${A}-${String(i + 1).padStart(2, '0')}`, indice: 102 })),
        { periodo: `${A}-11`, indice: 103 }, { periodo: `${A}-12`, indice: 103.5 },
      ];
      expect(await ok(e, 'PUT', '/impuestos/ipc', ipc)).toHaveLength(14);

      // Año Y0: aporte de capital y un gasto (pérdida de 300.000).
      await asiento(e, `${Y0}-01-15`, 'Aporte de capital', [['1.1.01.001', 1_000_000, 0], ['3.1.01.001', 0, 1_000_000]]);
      await asiento(e, `${Y0}-06-10`, 'Arriendo', [['6.1.01.001', 300_000, 0], ['1.1.01.001', 0, 300_000]]);
      // Año A: aporte, venta, gasto, multa, PPM y retiro.
      await asiento(e, `${A}-02-15`, 'Aumento de capital', [['1.1.01.001', 200_000, 0], ['3.1.01.001', 0, 200_000]]);
      await asiento(e, `${A}-03-10`, 'Ventas', [['1.1.01.001', 2_000_000, 0], ['4.1.01.001', 0, 2_000_000]]);
      await asiento(e, `${A}-04-10`, 'Arriendo', [['6.1.01.001', 500_000, 0], ['1.1.01.001', 0, 500_000]]);
      await asiento(e, `${A}-04-20`, 'PPM de marzo', [['1.1.03.002', 30_000, 0], ['1.1.01.001', 0, 30_000]]);
      await asiento(e, `${A}-05-10`, 'Multa del SII', [['6.1.03.004', 40_000, 0], ['1.1.01.001', 0, 40_000]]);
      await asiento(e, `${A}-07-01`, 'Retiro de un socio', [['3.1.03.001', 100_000, 0], ['1.1.01.001', 0, 100_000]]);
      // F29 de marzo presentado con 30.000 de PPM (línea 62).
      await ctx.db.pg.query(
        `INSERT INTO declaraciones (tenant_id, formulario, periodo, estado, lineas, folio, presentada_en) VALUES ($1,'F29',$2,'presentada',$3,1001,$4)`,
        [e.tenantId, `${A}-03`, JSON.stringify([{ codigo: 62, glosa: 'PPM', monto: 30_000, seccion: 'ppm', origen: { tipo: 'calculo' } }]), `${A}-04-12`],
      );
    });

    it('el IPC se lee por año y las multas son un agregado por defecto', async () => {
      const ipc = await ok(e, 'GET', `/impuestos/ipc?anio=${A}`);
      expect(ipc).toHaveLength(12);
      expect(ipc[0]).toEqual({ periodo: `${A}-01`, indice: 102 });
      expect(ipc[11]).toEqual({ periodo: `${A}-12`, indice: 103.5 });
      const trat = await ok(e, 'GET', '/renta/tratamientos');
      expect(trat.find((x: any) => x.codigo === '6.1.03.004')).toMatchObject({ tipo: 'gasto', tratamiento: 'agregado' });
      expect(trat.find((x: any) => x.codigo === '4.1.01.001')).toMatchObject({ tipo: 'ingreso', tratamiento: 'normal' });
      expect((await ctx.http('PUT', `/renta/tratamientos/${e.cuentas['1.1.01.001']}`, { token: e.t, cuerpo: { tratamiento: 'agregado' } })).estado).toBe(400);
    });

    it('el año con pérdida se aprueba, no se contabiliza (sin impuesto ni PPM) y su pérdida pasa al año siguiente', async () => {
      const d0 = await ok(e, 'GET', `/renta/${Y0}`);
      expect(d0).toMatchObject({ anio: Y0, regimen: 'semi_integrado', estado: 'borrador', guardada: false, subtotal: -300_000, rli: 0, perdidaArrastreFinal: 300_000, impuesto: 0 });
      const aprobada = await ok(e, 'POST', `/renta/${Y0}/aprobar`);
      expect(aprobada).toMatchObject({ estado: 'aprobada', guardada: true, aprobadaPor: expect.any(String), aprobadaEn: expect.any(String) });
      const r = await ctx.http('POST', `/renta/${Y0}/contabilizar`, { token: e.t });
      expect(r.estado).toBe(400);
      expect(r.cuerpo.mensaje).toMatch(/no tiene impuesto ni PPM/);
      expect((await ctx.http('PUT', `/renta/${Y0}/parametros`, { token: e.t, cuerpo: { tasa: 20 } })).estado).toBe(409);
    });

    it('calcula la RLI y la corrección monetaria al peso', async () => {
      const d = await ok(e, 'POST', `/renta/${A}/calcular`);
      expect(d).toMatchObject({ anio: A, regimen: 'semi_integrado', estado: 'borrador', guardada: true, tasa: SEMI, tasaPorDefecto: true });
      // CPT inicial = caja 700.000 al 31-12 de Y0.
      const cmCpt = Math.round(700_000 * fInicial);
      const aumento = Math.round(200_000 * fMes);
      const retiro = Math.round(100_000 * fMes);
      expect(d.correccionMonetaria).toMatchObject({
        aplica: true, factorInicial: fInicial, cptInicial: 700_000, cmCpt, existencias: 0, total: -(cmCpt + aumento - retiro),
        aumentos: [{ periodo: `${A}-02`, monto: 200_000, factor: fMes, correccion: aumento }],
        disminuciones: [{ periodo: `${A}-07`, monto: 100_000, factor: fMes, correccion: retiro }],
      });
      expect(d.lineas.map((l: any) => [l.clave, l.monto])).toEqual([
        ['base', 1_460_000], [`cuenta:${e.cuentas['6.1.03.004']}`, 40_000], ['cm', -(cmCpt + aumento - retiro)],
      ]);
      const subtotal = 1_460_000 + 40_000 - (cmCpt + aumento - retiro);
      expect(d.subtotal).toBe(subtotal);
      expect(d).toMatchObject({ perdidaArrastreInicial: 300_000, perdidaDesdeAnterior: true, perdidaImputada: 300_000, perdidaArrastreFinal: 0, rli: subtotal - 300_000 });
      const impuesto = Math.round(((subtotal - 300_000) * 27) / 100);
      expect(d.impuesto).toBe(impuesto);
      expect(d.ppm).toEqual({ nominal: 30_000, reajustado: 30_294, fuente: 'f29', meses: [{ periodo: `${A}-03`, nominal: 30_000, factor: fMes, reajustado: 30_294 }] });
      expect(d.resultado).toBe(impuesto - 30_294);
      expect(d.ipcFaltantes).toEqual([]);
      expect(d.factores[0]).toEqual({ periodo: `${A}-01`, factor: 0.0198 });
      expect(d.factores[11]).toEqual({ periodo: `${A}-12`, factor: 0 });
      expect(d.conciliacion).toMatchObject({ resultadoIfrs: 1_460_000, resultadoTributario: 1_460_000, diferencias: [], rli: subtotal - 300_000, impuestoCorriente: impuesto });
      expect(d.registros.aplica).toBe(true);
      expect(d.registros.saldosDesdeAnterior).toBe(true);
      expect(d.registros.registros.map((r: any) => r.registro)).toEqual(['RAI', 'REX', 'SAC', 'DDAN']);
      expect(d.advertencias).toEqual(expect.arrayContaining([expect.stringMatching(/por validar con el contador/), expect.stringMatching(/art\. 31 N° 3/)]));
      // La pérdida viene del año anterior: no se ingresa a mano.
      expect((await ctx.http('PUT', `/renta/${A}/parametros`, { token: e.t, cuerpo: { perdidaArrastreInicial: 1 } })).estado).toBe(400);
      expect((await ctx.http('PUT', `/renta/${A}/saldos-registros`, { token: e.t, cuerpo: { rai: 0, rex: 0, sac: 0, ddan: 0 } })).estado).toBe(400);
    });

    it('aprobar congela; contabilizar registra la provisión en los dos libros y la CM solo en el tributario', async () => {
      const aprobada = await ok(e, 'POST', `/renta/${A}/aprobar`);
      expect(aprobada.estado).toBe('aprobada');
      expect((await ctx.http('POST', `/renta/${A}/ajustes`, { token: e.t, cuerpo: { tipo: 'linea', seccion: 'agregado', glosa: 'Otro', monto: 1, motivo: 'Prueba de bloqueo' } })).estado).toBe(409);
      // La reapertura del año anterior exige reabrir primero este.
      expect((await ctx.http('POST', `/renta/${Y0}/reabrir`, { token: e.t, cuerpo: { motivo: 'Corregir la pérdida' } })).estado).toBe(409);

      const d = await ok(e, 'POST', `/renta/${A}/contabilizar`);
      expect(d.estado).toBe('contabilizada');
      expect(d.asientoProvision).toMatchObject({ id: expect.any(String), anio: A });
      expect(d.asientoCm).toMatchObject({ id: expect.any(String), anio: A });
      provisionId = d.asientoProvision.id;

      const prov = await ok(e, 'GET', `/contabilidad/asientos/${d.asientoProvision.id}`);
      expect(prov).toMatchObject({ origen: 'renta_anual', origenId: String(A), enlace: { ruta: `/impuestos/renta?anio=${A}` } });
      expect(prov.fecha.slice(0, 10)).toBe(`${A}-12-31`);
      expect(cuadra(prov)).toBe(true);
      for (const libro of ['ifrs', 'tributario'] as const) {
        expect(neto(prov, '6.2.01.002', libro)).toBe(d.impuesto);
        expect(neto(prov, '1.1.03.002', libro)).toBe(-30_000);
        expect(neto(prov, '2.1.02.005', libro)).toBe(-(d.impuesto - 30_000));
      }
      const cm = await ok(e, 'GET', `/contabilidad/asientos/${d.asientoCm.id}`);
      expect(cm.origen).toBe('correccion_monetaria');
      expect(cuadra(cm)).toBe(true);
      expect(cm.lineas.every((l: any) => l.libro === 'tributario')).toBe(true);
      expect(neto(cm, '4.2.01.006', 'tributario')).toBe(-d.correccionMonetaria.total);
      expect(neto(cm, '3.1.01.002', 'tributario')).toBe(d.correccionMonetaria.total);

      // Recalcular no duplica: la base sigue sin el impuesto ni la CM.
      const vista = await ok(e, 'GET', `/renta/${A}`);
      expect(vista.lineas[0].monto).toBe(1_460_000);
    });

    it('reabrir reversa los asientos y vuelve a borrador; con diciembre cerrado contabilizar responde 409', async () => {
      const antes = await ok(e, 'GET', `/renta/${A}`);
      const d = await ok(e, 'POST', `/renta/${A}/reabrir`, { motivo: 'Revisión del contador' });
      expect(d).toMatchObject({ estado: 'borrador', asientoProvision: null, asientoCm: null, aprobadaPor: null });
      // Sin la provisión, la base y la RLI son las mismas.
      expect(d.rli).toBe(antes.rli);
      expect((await ok(e, 'GET', `/contabilidad/asientos/${antes.asientoProvision.id}`)).vigente).toBe(false);
      expect((await ok(e, 'GET', `/contabilidad/asientos/${antes.asientoCm.id}`)).vigente).toBe(false);
      const [{ n }] = (await ctx.db.pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM registros_tributarios WHERE tenant_id = $1 AND anio = $2`, [e.tenantId, A])).rows;
      expect(n).toBe(0);

      await ok(e, 'POST', `/renta/${A}/aprobar`);
      await ctx.db.pg.query(`INSERT INTO periodos (tenant_id, anio, mes, estado) VALUES ($1,$2,12,'cerrado') ON CONFLICT (tenant_id, anio, mes) DO UPDATE SET estado = 'cerrado'`, [e.tenantId, A]);
      const r = await ctx.http('POST', `/renta/${A}/contabilizar`, { token: e.t });
      expect(r.estado).toBe(409);
      expect(r.cuerpo.mensaje).toBe(`Diciembre de ${A} está cerrado: reábrelo en Contabilidad › Cierre para registrar la provisión`);
      await ctx.db.pg.query(`UPDATE periodos SET estado = 'abierto' WHERE tenant_id = $1 AND anio = $2 AND mes = 12`, [e.tenantId, A]);
    });

    it('F22: vista previa, generar y presentar, con todos los códigos por validar', async () => {
      const d = await ok(e, 'GET', `/renta/${A}`);
      const vista = await ok(e, 'GET', `/impuestos/f22/${A}`);
      expect(vista).toMatchObject({ anio: A, anioTributario: A + 1, regimen: 'semi_integrado', estadoDeterminacion: 'aprobada', declaracion: null });
      const monto = (codigo: number) => vista.lineas.find((l: any) => l.codigo === codigo).monto;
      expect(monto(628)).toBe(2_000_000);
      expect(monto(635)).toBe(540_000);
      expect(monto(634)).toBe(300_000);
      expect(monto(18)).toBe(d.rli);
      expect(monto(20)).toBe(d.impuesto);
      expect(monto(36)).toBe(30_294);
      expect(monto(305)).toBe(d.resultado);
      expect(vista.lineas.every((l: any) => l.validacion === 'por_validar')).toBe(true);
      expect(vista.advertencias[0]).toMatch(/por validar con el contador/);

      expect((await ctx.http('POST', `/impuestos/f22/${A}/presentar`, { token: e.t, cuerpo: { folio: '123', fecha: hoy } })).estado).toBe(404);
      const generado = await ok(e, 'POST', `/impuestos/f22/${A}/generar`);
      expect(generado.declaracion).toMatchObject({ estado: 'borrador', folio: null });
      const presentado = await ok(e, 'POST', `/impuestos/f22/${A}/presentar`, { folio: '7654321', fecha: hoy });
      expect(presentado.declaracion).toMatchObject({ estado: 'presentada', folio: 7654321, presentadaEn: hoy });
      expect((await ctx.http('POST', `/impuestos/f22/${A}/generar`, { token: e.t })).estado).toBe(409);
      // Sin determinación aprobada no se genera.
      expect((await ctx.http('POST', `/impuestos/f22/${A + 1}/generar`, { token: e.t })).estado).toBe(409);
    });

    it('permisos: un rol sin impuestos.gestionar ve pero no escribe', async () => {
      const encargado = await invitar(ctx, e.t, { rol: 'Encargado' });
      const t = encargado.tokens.accessToken;
      expect((await ctx.http('GET', `/renta/${A}`, { token: t })).estado).toBe(200);
      expect((await ctx.http('GET', `/impuestos/f22/${A}`, { token: t })).estado).toBe(200);
      expect((await ctx.http('POST', `/renta/${A + 1}/calcular`, { token: t })).estado).toBe(403);
      expect((await ctx.http('PUT', '/renta/socios', { token: t, cuerpo: [] })).estado).toBe(403);
      expect((await ctx.http('PUT', '/impuestos/ipc', { token: t, cuerpo: [{ periodo: `${A}-01`, indice: 1 }] })).estado).toBe(403);
      expect((await ctx.http('POST', `/renta/${A}/contabilizar`, { token: t })).estado).toBe(403);
    });

    it('RLS: otra empresa no ve la determinación, el IPC ni los asientos', async () => {
      const otra = await empresa('Otra Empresa SpA', 'semi_integrado');
      const d = await ok(otra, 'GET', `/renta/${A}`);
      expect(d).toMatchObject({ guardada: false, estado: 'borrador', rli: 0, subtotal: 0 });
      expect((await ok(otra, 'GET', `/impuestos/ipc?anio=${A}`)).every((m: any) => m.indice === null)).toBe(true);
      expect((await ok(otra, 'GET', `/impuestos/f22/${A}`)).declaracion).toBeNull();
      expect((await ctx.http('GET', `/contabilidad/asientos/${provisionId}`, { token: e.t })).estado).toBe(200);
      expect((await ctx.http('GET', `/contabilidad/asientos/${provisionId}`, { token: otra.t })).estado).toBe(404);
      const [{ n }] = (await ctx.db.pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM determinaciones_renta WHERE tenant_id = $1`, [otra.tenantId])).rows;
      expect(n).toBe(0);
    });
  });

  describe('Pro Pyme general', () => {
    let e: Empresa;
    let ajusteId: string;

    beforeAll(async () => {
      e = await empresa('Comercial Pro Pyme SpA', 'pro_pyme_general');
      const cliente = (await ok(e, 'POST', '/clientes', { rut: rutDePrueba(), razonSocial: 'Cliente Crédito SpA', giro: 'Comercio', direccion: 'Calle 1', comuna: 'Talca', ciudad: 'Talca' })).id;
      const proveedor = (await ok(e, 'POST', '/proveedores', { rut: rutDePrueba(), razonSocial: 'Proveedor Crédito Ltda.' })).id;
      const cli = { auxiliarTipo: 'cliente', auxiliarId: cliente };
      const prov = { auxiliarTipo: 'proveedor', auxiliarId: proveedor };
      // Venta a crédito por 1.190.000 (cobrada la mitad) y gasto a crédito por 595.000 (impago).
      await asiento(e, `${A}-03-01`, 'Venta a crédito', [['1.1.02.001', 1_190_000, 0, cli], ['4.1.01.001', 0, 1_000_000], ['2.1.02.001', 0, 190_000]]);
      await asiento(e, `${A}-04-01`, 'Gasto a crédito', [['6.1.01.010', 500_000, 0], ['1.1.03.001', 95_000, 0], ['2.1.01.001', 0, 595_000, prov]]);
      await asiento(e, `${A}-05-01`, 'Cobro parcial', [['1.1.01.001', 595_000, 0], ['1.1.02.001', 0, 595_000, cli]]);
    });

    it('ajusta la base percibida y pagada y calcula el impuesto con la tasa del régimen', async () => {
      const d = await ok(e, 'POST', `/renta/${A}/calcular`);
      expect(d.lineas.map((l: any) => [l.clave, l.monto])).toEqual([
        ['base', 500_000], ['percibido_clientes', -500_000], ['pagado_proveedores', 500_000], ['existencias', 0],
      ]);
      expect(d).toMatchObject({ subtotal: 500_000, rli: 500_000, tasa: PRO_PYME, impuesto: 5_000 * PRO_PYME, correccionMonetaria: { aplica: false } });
      expect(d.ppm).toMatchObject({ fuente: 'cuenta', nominal: 0, meses: [] });
      expect(d.registros.registros.map((r: any) => r.registro)).toEqual(['RAI', 'REX', 'SAC']);
      expect(d.advertencias.join(' ')).toMatch(/art\. 14 D/);
    });

    it('ajustes manuales: línea, reemplazo y quitar; la base no se reemplaza', async () => {
      let d = await ok(e, 'POST', `/renta/${A}/ajustes`, { tipo: 'linea', seccion: 'agregado', glosa: 'Gasto sin respaldo', monto: 10_000, motivo: 'Boleta extraviada' });
      expect(d.subtotal).toBe(510_000);
      ajusteId = d.ajustes[0].id;
      // En una deducción el signo lo da la sección (el monto puede venir con o sin signo).
      const conDeduccion = await ok(e, 'POST', `/renta/${A}/ajustes`, { tipo: 'linea', seccion: 'deduccion', glosa: 'Ingreso no renta', monto: -4_000, motivo: 'Devolución de capital' });
      expect(conDeduccion.subtotal).toBe(506_000);
      d = await ok(e, 'DELETE', `/renta/${A}/ajustes/${conDeduccion.ajustes[1].id}`);
      expect(d.subtotal).toBe(510_000);
      expect(d.lineas.find((l: any) => l.clave === `manual:${ajusteId}`)).toMatchObject({ seccion: 'agregado', monto: 10_000, origen: 'manual', motivo: 'Boleta extraviada' });
      d = await ok(e, 'POST', `/renta/${A}/ajustes`, { tipo: 'reemplazo', clave: 'existencias', monto: -20_000, motivo: 'Inventario físico al 31-12' });
      expect(d.lineas.find((l: any) => l.clave === 'existencias')).toMatchObject({ monto: -20_000, montoCalculado: 0, motivo: 'Inventario físico al 31-12' });
      expect(d.subtotal).toBe(490_000);
      expect((await ctx.http('POST', `/renta/${A}/ajustes`, { token: e.t, cuerpo: { tipo: 'reemplazo', clave: 'base', monto: 0, motivo: 'No se puede' } })).estado).toBe(400);
      expect((await ctx.http('POST', `/renta/${A}/ajustes`, { token: e.t, cuerpo: { tipo: 'reemplazo', clave: 'cm_existencias', monto: 1, motivo: 'Solo semi' } })).estado).toBe(400);
      d = await ok(e, 'DELETE', `/renta/${A}/ajustes/${ajusteId}`);
      expect(d.subtotal).toBe(480_000);
      expect(d.ajustes).toHaveLength(1);
      expect((await ctx.http('DELETE', `/renta/${A}/ajustes/${ajusteId}`, { token: e.t })).estado).toBe(404);
      // La tasa se cambia y se vuelve a la del régimen.
      expect((await ok(e, 'PUT', `/renta/${A}/parametros`, { tasa: 10 })).impuesto).toBe(48_000);
      expect(await ok(e, 'PUT', `/renta/${A}/parametros`, { tasa: null, perdidaArrastreInicial: 80_000 })).toMatchObject({ tasaPorDefecto: true, tasa: PRO_PYME, rli: 400_000, impuesto: 4_000 * PRO_PYME });
    });

    it('el cierre del ejercicio avisa que la renta no está contabilizada, sin bloquearlo', async () => {
      for (const mes of [3, 4, 5]) await ok(e, 'POST', `/contabilidad/periodos/${A}/${mes}/cerrar`);
      const cerrado = await ok(e, 'POST', `/contabilidad/ejercicios/${A}/cerrar`);
      expect(cerrado.estado).toBe('cerrado');
      expect(cerrado.advertencias).toEqual([expect.stringMatching(/no está contabilizada/)]);
      // Con el ejercicio cerrado, contabilizar responde 409.
      await ok(e, 'POST', `/renta/${A}/aprobar`);
      expect((await ctx.http('POST', `/renta/${A}/contabilizar`, { token: e.t })).estado).toBe(409);
    });
  });

  describe('Pro Pyme transparente', () => {
    let e: Empresa;

    beforeAll(async () => {
      e = await empresa('Asesorías Transparente SpA', 'pro_pyme_transparente');
      await asiento(e, `${A}-06-01`, 'Ventas', [['1.1.01.001', 1_000_000, 0], ['4.1.01.001', 0, 1_000_000]]);
    });

    it('atribuye la renta a los socios y no contabiliza impuesto', async () => {
      expect((await ctx.http('PUT', '/renta/socios', { token: e.t, cuerpo: [{ rut: '11.111.111-1', nombre: 'Ana', porcentaje: 70 }, { rut: '22.222.222-2', nombre: 'Luis', porcentaje: 40 }] })).estado).toBe(400);
      expect((await ctx.http('PUT', '/renta/socios', { token: e.t, cuerpo: [{ rut: '11.111.111-2', nombre: 'Ana', porcentaje: 70 }] })).estado).toBe(400);
      const socios = await ok(e, 'PUT', '/renta/socios', [{ rut: '11.111.111-1', nombre: 'Ana Pérez', porcentaje: 70 }, { rut: '22.222.222-2', nombre: 'Luis Soto', porcentaje: 30 }]);
      expect(socios.map((s: any) => [s.rut, s.porcentaje])).toEqual([['11111111-1', 70], ['22222222-2', 30]]);
      expect(await ok(e, 'GET', '/renta/socios')).toHaveLength(2);

      const d = await ok(e, 'POST', `/renta/${A}/calcular`);
      expect(d).toMatchObject({ regimen: 'pro_pyme_transparente', rli: 1_000_000, tasa: 0, impuesto: 0, registros: { aplica: false } });
      expect(d.atribucion.map((a: any) => [a.nombre, a.monto])).toEqual([['Ana Pérez', 700_000], ['Luis Soto', 300_000]]);
      await ok(e, 'POST', `/renta/${A}/aprobar`);
      const r = await ctx.http('POST', `/renta/${A}/contabilizar`, { token: e.t });
      expect(r.estado).toBe(400);
      expect(r.cuerpo.mensaje).toBe('En el régimen transparente la empresa no paga impuesto de primera categoría');
    });
  });

  describe('DJ 1879', () => {
    let e: Empresa;
    let sucursalId: string;

    beforeAll(async () => {
      e = await empresa('Servicios Honorarios SpA', 'pro_pyme_general');
      sucursalId = (await ok(e, 'GET', '/sucursales'))[0].id;
      const categoria = ((await ok(e, 'GET', '/categorias-gasto')) as any[]).find((c) => c.nombre === 'Honorarios').id;
      const boleta = async (proveedorId: string, folio: number, fecha: string, bruto: number) => {
        const c = await ok(e, 'POST', '/compras', {
          proveedorId, tipo: 'boleta_honorarios', folio, fechaEmision: fecha, sucursalId, lineas: [{ descripcion: 'Asesoría', categoriaGastoId: categoria, cantidad: 1, costoUnitario: bruto }],
        });
        await ok(e, 'POST', `/compras/${c.id}/aceptar`, {});
      };
      const juan = (await ok(e, 'POST', '/proveedores', { rut: '12.345.678-5', razonSocial: 'Juan Pérez' })).id;
      const maria = (await ok(e, 'POST', '/proveedores', { rut: '9.876.543-3', razonSocial: 'María Rojas' })).id;
      await boleta(juan, 10, `${A}-03-12`, 100_000);
      await boleta(maria, 20, `${A}-08-05`, 200_000);
      await boleta(juan, 11, `${A}-08-20`, 50_000);
    });

    it('agrupa por prestador y mes, exporta el CSV y anota la presentación', async () => {
      const ret = (fecha: string, bruto: number) => Math.round((bruto * tasaRetencion(fecha)) / 100);
      const dj = await ok(e, 'GET', `/impuestos/dj1879/${A}`);
      // En orden de RUT (numérico).
      expect(dj.filas.map((f: any) => [f.rut, f.nombre, f.totalBruto])).toEqual([['9876543-3', 'María Rojas', 200_000], ['12345678-5', 'Juan Pérez', 150_000]]);
      const juan = dj.filas[1];
      expect(juan.meses).toHaveLength(12);
      expect(juan.meses[2]).toEqual({ mes: 3, bruto: 100_000, retencion: ret(`${A}-03-12`, 100_000) });
      expect(juan.meses[7]).toEqual({ mes: 8, bruto: 50_000, retencion: ret(`${A}-08-20`, 50_000) });
      expect(juan.totalRetencion).toBe(ret(`${A}-03-12`, 100_000) + ret(`${A}-08-20`, 50_000));
      expect(dj.totales).toEqual({ bruto: 350_000, retencion: juan.totalRetencion + dj.filas[0].totalRetencion, informados: 2 });
      expect(dj.declaracion).toBeNull();
      expect(dj.advertencias[0]).toMatch(/por validar con el contador/);

      const res = await fetch(`${await ctx.app.getUrl()}/api/impuestos/dj1879/${A}/archivo`, { headers: { authorization: `Bearer ${e.t}` } });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/text\/csv/);
      const bytes = Buffer.from(await res.arrayBuffer());
      // UTF-8 con BOM (fetch lo quitaría al leer como texto).
      expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      const csv = bytes.toString('utf8');
      const filas = csv.replace(/^\uFEFF/, '').trim().split('\r\n');
      expect(filas).toHaveLength(3);
      expect(filas[0].split(';').slice(0, 4)).toEqual(['RUT', 'Nombre', 'Enero honorario bruto', 'Enero retención']);
      expect(filas[1].split(';')).toHaveLength(28);
      expect(filas[2].startsWith('12345678-5;Juan Pérez;0;0;0;0;100000;')).toBe(true);

      const presentada = await ok(e, 'POST', `/impuestos/dj1879/${A}/presentar`, { folio: 555, fecha: hoy });
      expect(presentada.declaracion).toMatchObject({ estado: 'presentada', folio: 555, presentadaEn: hoy });
      expect(presentada.filas).toEqual(dj.filas);
      expect((await ctx.http('POST', `/impuestos/dj1879/${A}/presentar`, { token: e.t, cuerpo: { folio: 556, fecha: hoy } })).estado).toBe(409);
    });
  });
});
