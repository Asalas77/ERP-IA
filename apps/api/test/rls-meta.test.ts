import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crearBase, DbPrueba } from './harness';

/**
 * Meta-prueba de la Row Level Security: revisa el catálogo de PostgreSQL después de aplicar todas las migraciones.
 * Una tabla nueva con tenant_id que olvide ENABLE/FORCE ROW LEVEL SECURITY o su política hace fallar esta prueba.
 * Corre en PGlite y, con PRUEBAS_DATABASE_URL, en PostgreSQL real.
 */

/** Tablas con tenant_id que, a propósito, no tienen RLS. Cada una con su razón; agregar aquí exige justificarlo. */
const SIN_RLS: Record<string, string> = {
  // 001_base.sql: el login lista las empresas de un usuario antes de saber en cuál trabajará.
  membresias: 'se consulta por usuario antes de fijar la empresa (login y cambio de empresa)',
  // 001_base.sql: el worker toma trabajos de todas las empresas y fija la empresa de cada uno al ejecutarlo.
  jobs: 'la cola es global: el worker reclama trabajos de cualquier empresa',
  // 020_sesiones.sql: el token de refresco se busca por su hash antes de saber de quién es.
  sesiones_refresco: 'el canje busca por hash sin conocer la empresa; el código filtra por hash, familia o usuario',
};

/** Políticas que no filtran por app.tenant_id (tabla.política). Se suman con OR a la de aislamiento. */
const POLITICAS_SIN_TENANT: Record<string, string> = {
  // 008_integraciones.sql: solo deja leer la llave cuyo hash fijó en la transacción quien ya tiene la llave completa.
  'llaves_integracion.buscar_por_hash': 'autenticación con llave antes de conocer la empresa (app.llave_hash)',
  // 050_mesas.sql: quien escanea el QR trae el código completo, y con él solo se lee esa mesa.
  'mesas.buscar_por_codigo': 'QR de la mesa antes de conocer la empresa (app.mesa_codigo)',
  // 051_fotos_productos.sql: una etiqueta <img> no lleva sesión; con el id completo solo se lee esa foto.
  'producto_fotos.buscar_por_id': 'foto pedida por su id antes de conocer la empresa (app.foto_id)',
  // 022_cuentas.sql: la persona invitada ve y acepta sus invitaciones antes de pertenecer a la empresa.
  'invitaciones.invitado': 'la persona invitada ve sus invitaciones (app.usuario_id)',
};

interface TablaRls {
  tabla: string;
  rls: boolean;
  forzada: boolean;
  politicas: number;
}

describe('meta-prueba de RLS', () => {
  let base: { db: DbPrueba; borrar(): Promise<void> };
  let tablas: TablaRls[];

  beforeAll(async () => {
    // Basta la base con las migraciones: no hace falta levantar la API.
    base = await crearBase();
    tablas = (
      await base.db.pg.query<TablaRls>(
        `SELECT c.relname AS tabla, c.relrowsecurity AS rls, c.relforcerowsecurity AS forzada,
                (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = n.nspname AND p.tablename = c.relname) AS politicas
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
            AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)
          ORDER BY c.relname`,
      )
    ).rows;
  });
  afterAll(async () => {
    await base?.db.onModuleDestroy();
    await base?.borrar();
  });

  it('encuentra las tablas de las empresas', () => {
    expect(tablas.length).toBeGreaterThan(20);
    expect(tablas.map((t) => t.tabla)).toEqual(expect.arrayContaining(['ventas', 'asientos', 'audit_logs']));
  });

  it('toda tabla con tenant_id tiene RLS activa, forzada y al menos una política (salvo las excepciones justificadas)', () => {
    const faltas = tablas
      .filter((t) => !(t.tabla in SIN_RLS))
      .flatMap((t) => [
        ...(t.rls ? [] : [`${t.tabla}: falta ENABLE ROW LEVEL SECURITY`]),
        ...(t.forzada ? [] : [`${t.tabla}: falta FORCE ROW LEVEL SECURITY`]),
        ...(t.politicas > 0 ? [] : [`${t.tabla}: no tiene políticas`]),
      ]);
    expect(faltas).toEqual([]);
  });

  it('las excepciones siguen existiendo y siguen sin RLS (la lista no queda obsoleta)', () => {
    for (const nombre of Object.keys(SIN_RLS)) {
      const t = tablas.find((x) => x.tabla === nombre);
      expect(t, `${nombre} ya no existe o no tiene tenant_id: sácala de SIN_RLS`).toBeDefined();
      expect(t!.rls, `${nombre} ya tiene RLS: sácala de SIN_RLS`).toBe(false);
    }
  });

  it('cada tabla con RLS se aísla por app.tenant_id y toda política que no lo usa está justificada', async () => {
    const { rows } = await base.db.pg.query<{ tabla: string; politica: string; por_tenant: boolean }>(
      `SELECT tablename AS tabla, policyname AS politica,
              (coalesce(qual, '') LIKE '%app.tenant_id%' OR coalesce(with_check, '') LIKE '%app.tenant_id%') AS por_tenant
         FROM pg_policies
        -- Las restrictivas (limite_sucursal) solo pueden ocultar: no amplían lo visible.
        WHERE schemaname = 'public' AND permissive = 'PERMISSIVE'
        ORDER BY 1, 2`,
    );
    const conRls = tablas.filter((t) => !(t.tabla in SIN_RLS)).map((t) => t.tabla);
    const sinAislamiento = conRls.filter((tabla) => !rows.some((p) => p.tabla === tabla && p.por_tenant));
    expect(sinAislamiento).toEqual([]);
    // Las políticas permisivas se suman con OR: una que no mira app.tenant_id amplía lo visible y debe estar listada.
    const otras = rows.filter((p) => !p.por_tenant).map((p) => `${p.tabla}.${p.politica}`);
    expect(otras.sort()).toEqual(Object.keys(POLITICAS_SIN_TENANT).sort());
  });

  it('erpia_app no es superusuario, no salta la RLS y no es dueño de ninguna tabla', async () => {
    const [rol] = (
      await base.db.pg.query<{ superusuario: boolean; bypass: boolean; propias: number }>(
        `SELECT rolsuper AS superusuario, rolbypassrls AS bypass,
                (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE n.nspname = 'public' AND c.relowner = r.oid) AS propias
           FROM pg_roles r WHERE rolname = 'erpia_app'`,
      )
    ).rows;
    expect(rol).toEqual({ superusuario: false, bypass: false, propias: 0 });
  });
});
