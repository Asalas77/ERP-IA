import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ActivosService } from '../src/activos/activos.service';
import { hoyEnChile } from '../src/comun/fechas';
import { Contexto, crearContexto, invitar, registrarEmpresa } from './harness';

/** AAAA-MM de hace `n` meses. */
function mesMenos(n: number): string {
  const hoy = hoyEnChile();
  let anio = Number(hoy.slice(0, 4));
  let mes = Number(hoy.slice(5, 7)) - n;
  while (mes < 1) {
    mes += 12;
    anio--;
  }
  return `${anio}-${String(mes).padStart(2, '0')}`;
}

describe('activo fijo (hito C5.1)', () => {
  let ctx: Contexto;
  let t: string;
  let tenantId: string;
  let sucursalId: string;
  let cajaId: string;
  let proveedorId: string;
  let clases: Record<string, any>;
  let cuentas: Record<string, string>;
  let compraId: string;
  let computador: any;
  let mueble: any;
  const hoy = hoyEnChile();
  // La compra, dos meses atrás; el mes anterior se deprecia a mano; el actual es el de la baja.
  const mCompra = mesMenos(2);
  const mDep = mesMenos(1);
  const mActual = hoy.slice(0, 7);

  const ok = async (metodo: string, ruta: string, cuerpo?: unknown) => {
    const r = await ctx.http(metodo, ruta, { token: t, cuerpo });
    if (r.estado >= 300) throw new Error(`${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
    return r.cuerpo;
  };
  const get = (ruta: string) => ok('GET', ruta);
  const neto = (a: any, codigo: string, libro?: string) =>
    a.lineas.filter((l: any) => l.cuenta.codigo === codigo && (!libro || l.libro === 'ambos' || l.libro === libro)).reduce((s: number, l: any) => s + l.debe - l.haber, 0);
  /** Cuadra en los dos libros. */
  const cuadra = (a: any) =>
    (['ifrs', 'tributario'] as const).every((libro) => {
      const ls = a.lineas.filter((l: any) => l.libro === 'ambos' || l.libro === libro);
      return ls.reduce((s: number, l: any) => s + l.debe - l.haber, 0) === 0;
    });
  const asientosDe = async (origen: string, origenId?: string) => {
    const lista = (await get(`/contabilidad/asientos?origen=${origen}&limite=200`)).datos as any[];
    const filtrados = lista.filter((a) => (!origenId || a.origenId === origenId) && a.tipo !== 'reversa' && a.vigente);
    return Promise.all(filtrados.map((a) => get(`/contabilidad/asientos/${a.id}`)));
  };

  beforeAll(async () => {
    ctx = await crearContexto();
    const d = await registrarEmpresa(ctx, { razonSocial: 'Ferretería Activos SpA', rubro: 'ferreteria' });
    t = d.tokens.accessToken;
    tenantId = d.tenantId;
    const sucursales = await get('/sucursales');
    sucursalId = sucursales[0].id;
    cajaId = sucursales[0].cajas[0].id;
    clases = Object.fromEntries(((await get('/activos/clases')) as any[]).map((c) => [c.codigo, c]));
    cuentas = Object.fromEntries(((await get('/contabilidad/cuentas')) as any[]).map((c) => [c.codigo, c.id]));
    proveedorId = (await ok('POST', '/proveedores', { rut: '96.509.660-4', razonSocial: 'Computación Central S.A.' })).id;
  });

  afterAll(() => ctx?.cerrar());

  it('trae las clases iniciales con sus vidas útiles', () => {
    expect(clases.COMP).toMatchObject({ nombre: 'Equipos computacionales', vidaUtilFinancieraMeses: 72, vidaUtilTributariaMeses: 72, valorResidualPct: 0 });
    expect(clases.CONS.vidaUtilTributariaMeses).toBe(480);
    expect(Object.keys(clases)).toHaveLength(6);
  });

  it('solo el contador o el dueño gestionan activos', async () => {
    const encargado = await invitar(ctx, t, { rol: 'Encargado' });
    const r = await ctx.http('POST', '/activos/clases', {
      token: encargado.tokens.accessToken, cuerpo: { codigo: 'X', nombre: 'Otra', vidaUtilFinancieraMeses: 12, vidaUtilTributariaMeses: 12 },
    });
    expect(r.estado).toBe(403);
    const contador = await invitar(ctx, t, { rol: 'Contador' });
    const c = await ctx.http('POST', '/activos/clases', {
      token: contador.tokens.accessToken, cuerpo: { codigo: 'HERR', nombre: 'Herramientas', vidaUtilFinancieraMeses: 36, vidaUtilTributariaMeses: 36, valorResidualPct: 10 },
    });
    expect(c.estado).toBe(201);
    expect((await ctx.http('POST', '/activos/clases', { token: t, cuerpo: { codigo: 'HERR', nombre: 'Repetida', vidaUtilFinancieraMeses: 12, vidaUtilTributariaMeses: 12 } })).estado).toBe(409);
  });

  it('una compra de un computador carga el activo fijo, crea el activo y va a la línea 525 del F29', async () => {
    const malo = await ctx.http('POST', '/compras', {
      token: t,
      cuerpo: {
        proveedorId, tipo: 'factura', folio: 9001, fechaEmision: `${mCompra}-15`, sucursalId,
        lineas: [{ descripcion: 'Notebook', claseActivoId: clases.COMP.id, categoriaGastoId: randomUUID(), cantidad: 1, costoUnitario: 1 }],
      },
    });
    expect(malo.estado).toBe(400);
    const c = await ok('POST', '/compras', {
      proveedorId, tipo: 'factura', folio: 9001, fechaEmision: `${mCompra}-15`, sucursalId,
      lineas: [{ descripcion: 'Notebook 14 pulgadas', claseActivoId: clases.COMP.id, cantidad: 1, costoUnitario: 1_200_000 }],
    });
    compraId = c.id;
    expect(c.lineas[0]).toMatchObject({ claseActivoId: clases.COMP.id, claseActivo: { id: clases.COMP.id, nombre: 'Equipos computacionales' } });
    const aceptada = await ok('POST', `/compras/${compraId}/aceptar`, {});
    expect(aceptada.lineas[0].activoId).toBeTruthy();

    const [a] = await asientosDe('compra', compraId);
    expect(cuadra(a)).toBe(true);
    expect(neto(a, '1.2.01.001')).toBe(1_200_000);
    expect(neto(a, '1.1.03.001')).toBe(228_000);
    expect(neto(a, '2.1.01.001')).toBe(-1_428_000);

    const lista = await get('/activos');
    expect(lista).toHaveLength(1);
    computador = lista[0];
    expect(computador).toMatchObject({
      codigo: 'AF-0001', descripcion: 'Notebook 14 pulgadas', estado: 'en_uso', fechaAlta: `${mCompra}-15`, valorCompra: 1_200_000, metodoTributario: 'normal',
      clase: { id: clases.COMP.id, nombre: 'Equipos computacionales' }, sucursal: { id: sucursalId }, compraId, linea: 1,
      depreciacionIfrs: 0, depreciacionTributaria: 0, valorLibroIfrs: 1_200_000, valorLibroTributario: 1_200_000,
    });
    const ficha = await get(`/activos/${computador.id}`);
    expect(ficha.componentes).toEqual([expect.objectContaining({ valor: 1_200_000, vidaUtilFinancieraMeses: 72, valorResidual: 0 })]);
    expect(ficha.asientoAltaId).toBeNull();
    // Proyección: 72 meses desde el mes siguiente a la compra.
    const ifrs = ficha.depreciaciones.filter((f: any) => f.libro === 'ifrs');
    expect(ifrs).toHaveLength(72);
    expect(ifrs[0]).toMatchObject({ periodo: mDep, monto: 16667, proyeccion: true, asientoId: null });

    // El alta manual desde esa línea choca con el activo que ya tiene.
    const repetido = await ctx.http('POST', '/activos', {
      token: t,
      cuerpo: { descripcion: 'Otro', claseId: clases.COMP.id, sucursalId, fechaAlta: `${mCompra}-15`, valorCompra: 1_200_000, contrapartida: { compraId, linea: 1 } },
    });
    expect(repetido.estado).toBe(409);

    const f29 = await ok('POST', `/impuestos/f29/${mCompra}/calcular`);
    const linea = (codigo: number) => f29.lineas.find((l: any) => l.codigo === codigo);
    expect(linea(525)).toMatchObject({ monto: 228_000, cantidad: 1 });
    expect(linea(520).monto).toBe(0);
    expect(f29.advertencias).not.toContain('Las compras de activo fijo aún no se separan');
  });

  it('alta manual con instantánea: el tributario deprecia todo el mes del alta y el IFRS su cuota desde el siguiente', async () => {
    const sinCuenta = await ctx.http('POST', '/activos', {
      token: t,
      cuerpo: { descripcion: 'Escritorio', claseId: clases.MUE.id, sucursalId, fechaAlta: `${mDep}-05`, valorCompra: 840_000, contrapartida: { cuentaId: cuentas['3.1.01'] } },
    });
    expect(sinCuenta.estado).toBe(400);
    mueble = await ok('POST', '/activos', {
      descripcion: 'Escritorio y estantería', claseId: clases.MUE.id, sucursalId, fechaAlta: `${mDep}-05`, valorCompra: 840_000, metodoTributario: 'instantanea',
      contrapartida: { cuentaId: cuentas['3.1.01.001'] },
    });
    expect(mueble).toMatchObject({ codigo: 'AF-0002', metodoTributario: 'instantanea', asientoAltaId: expect.any(String) });
    const alta = await get(`/contabilidad/asientos/${mueble.asientoAltaId}`);
    expect(alta).toMatchObject({ origen: 'alta_activo', origenId: mueble.id, enlace: { ruta: `/activos/${mueble.id}` } });
    expect(neto(alta, '1.2.01.001')).toBe(840_000);
    expect(neto(alta, '3.1.01.001')).toBe(-840_000);
  });

  it('el cierre del mes pide la depreciación; al generarla cuadra, tiene los montos esperados y repetirla responde 409', async () => {
    const [anio, mes] = mDep.split('-').map(Number);
    const antes = await get(`/contabilidad/cierre/${anio}/${mes}`);
    expect(antes.verificaciones.map((v: any) => v.clave)).toEqual(['mes_anterior', 'turnos', 'compras', 'bancos', 'rcv', 'depreciacion', 'ajustes_ifrs', 'f29', 'remuneraciones', 'tipo_cambio']);
    expect(antes.verificaciones.find((v: any) => v.clave === 'depreciacion')).toMatchObject({ estado: 'pendiente', bloquea: true, enlace: '/activos/depreciacion' });
    expect(antes.puedeCerrar).toBe(false);

    const r = await ok('POST', '/activos/depreciar', { periodo: mDep });
    // Computador: 1.200.000 / 72 en los dos libros. Escritorio: 0 IFRS (empieza el mes siguiente), 840.000 tributario.
    expect(r).toMatchObject({ periodo: mDep, activos: 2, totalIfrs: 16667, totalTributario: 16667 + 840_000, asientoId: expect.any(String) });
    const a = await get(`/contabilidad/asientos/${r.asientoId}`);
    expect(a).toMatchObject({ origen: 'depreciacion', origenId: mDep, enlace: { ruta: '/activos/depreciacion' } });
    expect(a.fecha.slice(0, 7)).toBe(mDep);
    expect(cuadra(a)).toBe(true);
    expect(neto(a, '6.1.04.001', 'ifrs')).toBe(16667);
    expect(neto(a, '6.1.04.001', 'tributario')).toBe(856_667);
    expect(neto(a, '1.2.01.002', 'ifrs')).toBe(-16667);
    expect(neto(a, '1.2.01.002', 'tributario')).toBe(-856_667);
    expect(a.lineas.find((l: any) => l.cuenta.codigo === '6.1.04.001').centroCosto).toMatchObject({ codigo: 'CC01' });
    expect((await ctx.http('POST', '/activos/depreciar', { token: t, cuerpo: { periodo: mDep } })).estado).toBe(409);
    // El trabajo mensual es idempotente: con el mes ya generado no hace nada.
    expect(await ctx.app.get(ActivosService).trabajoDepreciacion(tenantId, mDep)).toBeNull();
    expect((await ctx.http('POST', '/activos/depreciar', { token: t, cuerpo: { periodo: '2099-01' } })).estado).toBe(400);

    const despues = await get(`/contabilidad/cierre/${anio}/${mes}`);
    expect(despues.verificaciones.find((v: any) => v.clave === 'depreciacion').estado).toBe('ok');
    // El web lista los meses generados por el origen del asiento.
    expect((await get('/contabilidad/asientos?origen=depreciacion')).datos.map((x: any) => x.origenId)).toEqual([mDep]);

    const ficha = await get(`/activos/${mueble.id}`);
    expect(ficha).toMatchObject({ depreciacionIfrs: 0, depreciacionTributaria: 840_000, valorLibroTributario: 0, valorLibroIfrs: 840_000 });
    expect(ficha.depreciaciones.find((f: any) => f.periodo === mDep && f.libro === 'tributario')).toMatchObject({ monto: 840_000, proyeccion: false, asientoId: r.asientoId });
    expect(ficha.depreciaciones.find((f: any) => f.libro === 'ifrs')).toMatchObject({ periodo: mActual, monto: 10_000, proyeccion: true });
    // Con depreciación ya no se cambian los componentes.
    const comp = await ctx.http('PATCH', `/activos/${mueble.id}`, { token: t, cuerpo: { componentes: [{ nombre: 'Todo', valor: 840_000, vidaUtilFinancieraMeses: 12 }] } });
    expect(comp.estado).toBe(409);
    expect((await ok('PATCH', `/activos/${mueble.id}`, { descripcion: 'Escritorio gerencia' })).descripcion).toBe('Escritorio gerencia');
  });

  it('la baja lleva la pérdida por el valor libro de cada libro', async () => {
    const r = await ok('POST', `/activos/${mueble.id}/baja`, { fecha: hoy, motivo: 'Se rompió en el traslado' });
    expect(r).toMatchObject({ estado: 'dado_de_baja', fechaBaja: hoy, motivoBaja: 'Se rompió en el traslado', asientoBajaId: expect.any(String) });
    const a = await get(`/contabilidad/asientos/${r.asientoBajaId}`);
    expect(a.origen).toBe('baja_activo');
    expect(cuadra(a)).toBe(true);
    // IFRS: nada depreciado, pierde el valor completo. Tributario: depreciado entero, sin pérdida.
    expect(neto(a, '6.1.04.002', 'ifrs')).toBe(840_000);
    expect(neto(a, '6.1.04.002', 'tributario')).toBe(0);
    expect(neto(a, '1.2.01.002', 'tributario')).toBe(840_000);
    expect(neto(a, '1.2.01.001')).toBe(-840_000);
    expect((await ctx.http('POST', `/activos/${mueble.id}/baja`, { token: t, cuerpo: { fecha: hoy, motivo: 'Otra vez' } })).estado).toBe(409);
    // Ya no deprecia: este mes solo el computador.
    expect((await get('/activos?estado=en_uso')).map((x: any) => x.id)).toEqual([computador.id]);
  });

  it('anular la compra con su activo ya depreciado responde 409', async () => {
    expect((await ctx.http('POST', `/compras/${compraId}/anular`, { token: t })).estado).toBe(409);
  });

  it('al anular una compra, lo adjunto a sus activos pasa a ella sin repetirse', async () => {
    const c = await ok('POST', '/compras', {
      proveedorId, tipo: 'factura', folio: 9002, fechaEmision: hoy, sucursalId,
      lineas: [1, 2].map((n) => ({ descripcion: `Impresora ${n}`, claseActivoId: clases.COMP.id, cantidad: 1, costoUnitario: 100_000 })),
    });
    const [uno, dos] = (await ok('POST', `/compras/${c.id}/aceptar`, {})).lineas.map((l: any) => l.activoId);
    const adjuntar = (entidad: string, entidadId: string, texto: string) =>
      ok('POST', '/adjuntos', { entidad, entidadId, nombre: `${texto}.pdf`, archivoBase64: Buffer.from(`%PDF-1.4 ${texto}`).toString('base64') });
    await adjuntar('compra', c.id, 'factura');
    await adjuntar('activo', uno, 'factura');
    for (const id of [uno, dos]) await adjuntar('activo', id, 'garantia');
    await adjuntar('activo', dos, 'foto');
    await ok('POST', `/compras/${c.id}/anular`);
    expect((await get(`/adjuntos?entidad=compra&entidadId=${c.id}`)).map((x: any) => x.nombre).sort()).toEqual(['factura.pdf', 'foto.pdf', 'garantia.pdf']);
    for (const id of [uno, dos]) expect(await get(`/adjuntos?entidad=activo&entidadId=${id}`)).toEqual([]);
  });

  describe('estados financieros', () => {
    beforeAll(async () => {
      // Una venta con boleta en un turno cerrado y el pago parcial de la factura del computador.
      const prod = (await ok('POST', '/productos', { nombre: 'Martillo', precio: 11900 })).id;
      await ok('POST', '/stock/movimientos', { productoId: prod, sucursalId, tipo: 'ingreso', cantidad: 10, costoUnitario: 5000 });
      await ok('POST', `/cajas/${cajaId}/turnos`, { fondoInicial: 0 });
      const turnoId = (await get(`/cajas/${cajaId}/turno`)).turno.id;
      await ok('POST', '/ventas', { id: randomUUID(), cajaId, lineas: [{ productoId: prod, cantidad: 2 }], pagos: [{ medio: 'debito', monto: 23800 }] });
      const informe = await get(`/turnos/${turnoId}/informe`);
      await ok('POST', `/turnos/${turnoId}/cerrar`, { declarado: Object.fromEntries(informe.porMedio.map((m: any) => [m.medio, m.esperado])) });
      await ok('POST', '/pagos-proveedores', { proveedorId, fecha: hoy, medio: 'transferencia', aplicaciones: [{ compraId, monto: 400_000 }] });
    });

    it('cuadran en los dos libros, el resultado es el del balance y el flujo cuadra con la variación del efectivo', async () => {
      for (const libro of ['ifrs', 'tributario']) {
        const e = await get(`/contabilidad/estados?libro=${libro}`);
        expect(e.situacion.totalActivos.actual).toBe(e.situacion.totalPasivosPatrimonio.actual);
        expect(e.advertencias.filter((x: string) => /no cuadra/.test(x))).toEqual([]);
        const balance = await get(`/contabilidad/balance?libro=${libro}&hasta=${hoy}`);
        const resultado = e.resultados.lineas.find((l: any) => l.codigo === 'rf_resultado');
        expect(resultado.actual).toBe(balance.resultado);
        const situacionResultado = e.situacion.secciones.find((s: any) => s.clave === 'patrimonio').lineas.find((l: any) => l.codigo === 'sf_resultado_periodo');
        expect(situacionResultado.actual).toBe(balance.resultado);
        expect(e.flujo.diferencia).toBe(0);
        expect(e.flujo.efectivoFinal - e.flujo.efectivoInicial).toBe(e.flujo.variacion);
        const ppe = e.flujo.inversion.find((i: any) => i.concepto === 'Compras de propiedades, planta y equipo');
        // Hito C5.2: solo lo pagado en efectivo es inversión: la parte del computador en el pago parcial de su factura
        // (400.000 × 1.200.000 / 1.428.000). El aporte en especie y el saldo a crédito se revelan aparte.
        expect(ppe.actual).toBe(-336_134);
        expect(e.flujo.sinEfectivo.map((i: any) => i.monto)).toEqual(expect.arrayContaining([1_200_000, 840_000]));
        expect(e.patrimonio.filas.at(-1)).toMatchObject({ concepto: 'Saldo final', total: e.situacion.secciones.find((s: any) => s.clave === 'patrimonio').total.actual });
      }
      const ifrs = await get('/contabilidad/estados?libro=ifrs');
      const ppe = ifrs.situacion.secciones.find((s: any) => s.clave === 'activo_no_corriente').lineas.find((l: any) => l.codigo === 'sf_ppe');
      // Costo del computador menos su depreciación (el escritorio ya está dado de baja).
      expect(ppe.actual).toBe(1_200_000 - 16667);
    });

    it('el CSV trae los cuatro estados con BOM y punto y coma', async () => {
      const res = await fetch(`${await ctx.app.getUrl()}/api/contabilidad/estados.csv?libro=ifrs`, { headers: { authorization: `Bearer ${t}` } });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/text\/csv/);
      // text() quita el BOM al decodificar: se revisa en los bytes.
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      const texto = new TextDecoder().decode(bytes);
      expect(texto).toContain('Estado de situación financiera');
      expect(texto).toContain('Estado de flujos de efectivo (método indirecto)');
      expect(texto).toContain(';');
    });
  });
});
