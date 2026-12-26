import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TrabajosService } from '../src/trabajos/trabajos.service';
import { esperaReintento, TrabajosWorker } from '../src/trabajos/trabajos.worker';
import { Contexto, crearContexto, registrarEmpresa } from './harness';

describe('cola de trabajos', () => {
  let ctx: Contexto;
  let servicio: TrabajosService;
  let empresa: Awaited<ReturnType<typeof registrarEmpresa>>;
  let otra: Awaited<ReturnType<typeof registrarEmpresa>>;

  beforeAll(async () => {
    ctx = await crearContexto();
    servicio = ctx.app.get(TrabajosService);
    empresa = await registrarEmpresa(ctx);
    otra = await registrarEmpresa(ctx);
    // Al crear una empresa queda encolada la descarga de indicadores: aquí la cola parte vacía.
    await ctx.db.pg.query(`DELETE FROM jobs`);
  });
  afterAll(() => ctx.cerrar());

  it('ejecuta cada trabajo dentro de la transacción de su empresa', async () => {
    const vistos: unknown[] = [];
    ctx.worker.registrar('prueba.contar', async ({ q, tenantId, payload, intento }) => {
      const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM sucursales`);
      vistos.push({ tenantId, payload, intento, sucursales: n });
    });
    await ctx.db.tx(empresa.tenantId, (q) => servicio.encolar(q, empresa.tenantId, { tipo: 'prueba.contar', payload: { hola: 'mundo' } }));

    expect(await ctx.worker.procesarPendientes()).toBe(1);
    expect(vistos).toEqual([{ tenantId: empresa.tenantId, payload: { hola: 'mundo' }, intento: 1, sucursales: 1 }]);
    const [trabajo] = await ctx.db.query(`SELECT estado, terminado_en FROM jobs WHERE tipo = 'prueba.contar'`);
    expect(trabajo.estado).toBe('hecho');
    expect(trabajo.terminado_en).not.toBeNull();
  });

  it('si falla, deshace lo que hizo, espera y reintenta; al agotar los intentos queda fallido', async () => {
    ctx.worker.registrar('prueba.falla', async ({ q }) => {
      await q(`INSERT INTO sucursales (tenant_id, nombre) VALUES (current_setting('app.tenant_id')::uuid, 'No debe quedar')`);
      throw new Error('el SII no responde');
    });
    await ctx.db.tx(empresa.tenantId, (q) => servicio.encolar(q, empresa.tenantId, { tipo: 'prueba.falla', maxIntentos: 2 }));

    expect(await ctx.worker.procesarPendientes()).toBe(1);
    let [trabajo] = await ctx.db.query(`SELECT * FROM jobs WHERE tipo = 'prueba.falla'`);
    expect(trabajo).toMatchObject({ estado: 'pendiente', intentos: 1, ultimo_error: 'el SII no responde' });
    expect(new Date(trabajo.ejecutar_en).getTime()).toBeGreaterThan(Date.now() + 20_000);
    const nombres = await ctx.db.tx(empresa.tenantId, (q) => q<{ nombre: string }>(`SELECT nombre FROM sucursales`));
    expect(nombres.map((s) => s.nombre)).not.toContain('No debe quedar');

    // Todavía no vence la espera: no lo toma.
    expect(await ctx.worker.procesarPendientes()).toBe(0);
    await ctx.db.pg.query(`UPDATE jobs SET ejecutar_en = now() WHERE id = $1`, [trabajo.id]);
    expect(await ctx.worker.procesarPendientes()).toBe(1);
    [trabajo] = await ctx.db.query(`SELECT * FROM jobs WHERE tipo = 'prueba.falla'`);
    expect(trabajo).toMatchObject({ estado: 'fallido', intentos: 2 });
  });

  it('no encola dos veces la misma clave mientras siga pendiente, pero sí en otra empresa', async () => {
    const despues = new Date(Date.now() + 60_000);
    const encolar = (tenantId: string) =>
      ctx.db.tx(tenantId, (q) => servicio.encolar(q, tenantId, { tipo: 'prueba.contar', claveUnica: 'envio-boletas', ejecutarEn: despues }));
    expect(await encolar(empresa.tenantId)).not.toBeNull();
    expect(await encolar(empresa.tenantId)).toBeNull();
    expect(await encolar(otra.tenantId)).not.toBeNull();
  });

  /** Promesa que se resuelve desde afuera: deja un trabajo "corriendo" el tiempo que la prueba quiera. */
  const pausa = () => {
    let soltar!: () => void;
    const promesa = new Promise<void>((r) => (soltar = r));
    return { promesa, soltar };
  };
  const hasta = async (condicion: () => boolean | Promise<boolean>, ms = 5000) => {
    const fin = Date.now() + ms;
    while (!(await condicion())) {
      if (Date.now() > fin) throw new Error('No se cumplió la condición a tiempo');
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const trabajoDe = async (tipo: string) => (await ctx.db.query(`SELECT * FROM jobs WHERE tipo = $1 ORDER BY id DESC LIMIT 1`, [tipo]))[0];
  const encolarTipo = (tipo: string, extra: Record<string, unknown> = {}) =>
    ctx.db.tx(empresa.tenantId, (q) => servicio.encolar(q, empresa.tenantId, { tipo, ...extra }));

  describe('arrendamiento con latido', () => {
    it('un trabajo con el arrendamiento vigente no se vuelve a tomar aunque lleve mucho rato; vencido, sí, y no hay doble cierre', async () => {
      const p = pausa();
      let ejecuciones = 0;
      ctx.worker.registrarExterno('prueba.lento', async () => {
        ejecuciones++;
        if (ejecuciones === 1) await p.promesa;
      });
      // Otra instancia de la API, con el mismo manejador.
      const otra = new TrabajosWorker(ctx.db);
      otra.registrarExterno('prueba.lento', async () => {
        ejecuciones++;
      });
      await encolarTipo('prueba.lento');

      const primera = ctx.worker.procesarPendientes();
      await hasta(() => ejecuciones === 1);
      let t = await trabajoDe('prueba.lento');
      expect(t).toMatchObject({ estado: 'en_curso', intentos: 1 });
      expect(t.bloqueado_por).toBeTruthy();
      expect(new Date(t.bloqueado_hasta).getTime()).toBeGreaterThan(Date.now());

      // Lleva "10 minutos" corriendo pero su arrendamiento sigue vigente: la otra instancia no lo toma.
      await ctx.db.pg.query(`UPDATE jobs SET bloqueado_en = now() - interval '10 minutes' WHERE id = $1`, [t.id]);
      expect(await otra.procesarPendientes()).toBe(0);
      expect(ejecuciones).toBe(1);

      // Vence el arrendamiento (la primera instancia "se cayó"): la otra lo toma y lo termina.
      const dueno = t.bloqueado_por;
      await ctx.db.pg.query(`UPDATE jobs SET bloqueado_hasta = now() - interval '1 second' WHERE id = $1`, [t.id]);
      expect(await otra.procesarPendientes()).toBe(1);
      expect(ejecuciones).toBe(2);
      t = await trabajoDe('prueba.lento');
      expect(t).toMatchObject({ estado: 'hecho', intentos: 2 });
      expect(t.bloqueado_por).not.toBe(dueno);
      const terminado = t.terminado_en;

      // La primera termina después: ya no es dueña, así que no toca el trabajo.
      p.soltar();
      expect(await primera).toBe(1);
      t = await trabajoDe('prueba.lento');
      expect(t).toMatchObject({ estado: 'hecho', intentos: 2 });
      expect(t.terminado_en).toEqual(terminado);
    });

    it('un trabajo transaccional que perdió el arrendamiento deshace lo que hizo', async () => {
      ctx.worker.registrar('prueba.tx.perdido', async ({ q }) => {
        await q(`INSERT INTO sucursales (tenant_id, nombre) VALUES (current_setting('app.tenant_id')::uuid, 'No debe quedar')`);
        // Mientras corría, su arrendamiento venció y otra instancia lo tomó (PGlite tiene una sola conexión: se
        // simula dentro de la misma transacción).
        await q(`UPDATE jobs SET bloqueado_por = 'otra-instancia' WHERE tipo = 'prueba.tx.perdido'`);
      });
      await encolarTipo('prueba.tx.perdido');
      expect(await ctx.worker.procesarPendientes()).toBe(1);
      // Se deshizo todo, también el cambio de dueño simulado: el trabajo no quedó marcado como hecho por esta instancia.
      const t = await trabajoDe('prueba.tx.perdido');
      expect(t.estado).toBe('en_curso');
      expect(t.terminado_en).toBeNull();
      const nombres = await ctx.db.tx(empresa.tenantId, (q) => q<{ nombre: string }>(`SELECT nombre FROM sucursales`));
      expect(nombres.map((x) => x.nombre)).not.toContain('No debe quedar');
      await ctx.db.pg.query(`UPDATE jobs SET estado = 'hecho', terminado_en = now() WHERE id = $1`, [t.id]);
    });

    it('el latido renueva el arrendamiento mientras el trabajo corre', async () => {
      const p = pausa();
      let corriendo = false;
      ctx.worker.registrarExterno('prueba.latido', async () => {
        corriendo = true;
        await p.promesa;
      });
      const arriendo = ctx.worker.arriendoSegundos;
      ctx.worker.arriendoSegundos = 1;
      try {
        await encolarTipo('prueba.latido');
        const corrida = ctx.worker.procesarPendientes();
        await hasta(() => corriendo);
        const inicial = new Date((await trabajoDe('prueba.latido')).bloqueado_hasta).getTime();
        // Pasado más de un plazo completo, sigue vigente porque el latido lo renovó.
        await new Promise((r) => setTimeout(r, 1500));
        const t = await trabajoDe('prueba.latido');
        expect(new Date(t.bloqueado_hasta).getTime()).toBeGreaterThan(inicial);
        expect(new Date(t.bloqueado_hasta).getTime()).toBeGreaterThan(Date.now());
        expect(await new TrabajosWorker(ctx.db).procesarPendientes()).toBe(0);
        p.soltar();
        await corrida;
        expect((await trabajoDe('prueba.latido')).estado).toBe('hecho');
      } finally {
        ctx.worker.arriendoSegundos = arriendo;
      }
    });

    it('retomado tras una caída con los intentos agotados, queda fallido sin correr', async () => {
      let corrio = false;
      ctx.worker.registrarExterno('prueba.agotado', async () => {
        corrio = true;
      });
      await encolarTipo('prueba.agotado', { maxIntentos: 1 });
      const t = await trabajoDe('prueba.agotado');
      await ctx.db.pg.query(
        `UPDATE jobs SET estado = 'en_curso', intentos = 1, bloqueado_por = 'caida', bloqueado_hasta = now() - interval '1 minute' WHERE id = $1`,
        [t.id],
      );
      expect(await ctx.worker.procesarPendientes()).toBe(1);
      expect(corrio).toBe(false);
      expect(await trabajoDe('prueba.agotado')).toMatchObject({ estado: 'fallido', intentos: 2 });
    });
  });

  it('un tipo lento no bloquea a los demás: hay un cupo por tipo', async () => {
    const p = pausa();
    let lentos = 0;
    const rapidos: number[] = [];
    ctx.worker.registrarExterno('prueba.muy.lento', async () => {
      lentos++;
      await p.promesa;
    });
    ctx.worker.registrarExterno('prueba.rapido', async ({ payload }) => {
      rapidos.push(payload.n);
    });
    // Los lentos son más antiguos: con la cola en orden estricto, ocuparían todo.
    for (let i = 0; i < 5; i++) await encolarTipo('prueba.muy.lento', { ejecutarEn: new Date(Date.now() - 60_000) });
    for (let n = 0; n < 3; n++) await encolarTipo('prueba.rapido', { payload: { n } });

    const corrida = ctx.worker.procesarPendientes(20);
    await hasta(() => rapidos.length === 3);
    expect(lentos).toBe(ctx.worker.concurrenciaPorTipo);
    p.soltar();
    await corrida;
    expect(lentos).toBe(5);
  });

  it('al apagar espera al trabajo en curso, con tope', async () => {
    const p = pausa();
    let corriendo = false;
    let termino = false;
    const w = new TrabajosWorker(ctx.db);
    w.registrarExterno('prueba.apagado', async () => {
      corriendo = true;
      await p.promesa;
      termino = true;
    });
    await encolarTipo('prueba.apagado');
    const corrida = w.procesarPendientes();
    await hasta(() => corriendo);
    const apagado = w.onModuleDestroy();
    setTimeout(() => p.soltar(), 100);
    await apagado;
    expect(termino).toBe(true);
    await corrida;
    expect((await trabajoDe('prueba.apagado')).estado).toBe('hecho');
    // Apagado: ya no toma más.
    await encolarTipo('prueba.apagado');
    expect(await w.procesarPendientes()).toBe(0);

    // Con tope: no espera más que eso.
    const p2 = pausa();
    const w2 = new TrabajosWorker(ctx.db);
    w2.esperaApagadoMs = 100;
    w2.registrarExterno('prueba.apagado', async () => {
      await p2.promesa;
    });
    const corrida2 = w2.procesarPendientes();
    await hasta(async () => (await trabajoDe('prueba.apagado')).estado === 'en_curso');
    const inicio = Date.now();
    await w2.onModuleDestroy();
    expect(Date.now() - inicio).toBeLessThan(2000);
    p2.soltar();
    await corrida2;
  });

  it('purga los trabajos terminados hace más de N días', async () => {
    await encolarTipo('prueba.purga');
    await encolarTipo('prueba.purga');
    await encolarTipo('prueba.purga');
    const ids = (await ctx.db.query<{ id: string }>(`SELECT id FROM jobs WHERE tipo = 'prueba.purga' ORDER BY id`)).map((f) => f.id);
    await ctx.db.pg.query(`UPDATE jobs SET estado = 'hecho', terminado_en = now() - interval '40 days' WHERE id = $1`, [ids[0]]);
    await ctx.db.pg.query(`UPDATE jobs SET estado = 'fallido', terminado_en = now() - interval '10 days' WHERE id = $1`, [ids[1]]);
    expect(await ctx.worker.purgar(30)).toBe(1);
    expect(await ctx.worker.purgar(5)).toBeGreaterThanOrEqual(1);
    const quedan = (await ctx.db.query<{ id: string }>(`SELECT id FROM jobs WHERE tipo = 'prueba.purga'`)).map((f) => f.id);
    expect(quedan).toEqual([ids[2]]);
  });

  it('con la tabla casi vacía toma los trabajos de a uno y no deja ninguno sin ejecutar', async () => {
    await ctx.db.pg.query(`DELETE FROM jobs`);
    let hechos = 0;
    ctx.worker.registrar('prueba.varios', async () => {
      hechos++;
    });
    const encolar = () => ctx.db.tx(empresa.tenantId, (q) => servicio.encolar(q, empresa.tenantId, { tipo: 'prueba.varios' }));
    await encolar();
    // Con estas estadísticas PostgreSQL elige un plan que repite la búsqueda del trabajo por cada fila.
    await ctx.db.pg.query(`ANALYZE jobs`);
    for (let i = 0; i < 5; i++) await encolar();
    expect(await ctx.worker.procesarPendientes(50)).toBe(6);
    expect(hechos).toBe(6);
  });

  it('espera cada vez el doble, hasta 30 minutos', () => {
    expect([1, 2, 3, 4].map(esperaReintento)).toEqual([30, 60, 120, 240]);
    expect(esperaReintento(20)).toBe(1800);
  });
});
