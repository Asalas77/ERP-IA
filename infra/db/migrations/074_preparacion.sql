-- Preparación de pedidos. Ver apps/api/src/pedidos/preparaciones.service.ts.

CREATE TABLE preparaciones (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  sucursal_id uuid NOT NULL,
  responsable_id uuid REFERENCES usuarios(id),
  estado text NOT NULL DEFAULT 'por_preparar' CHECK (estado IN ('por_preparar', 'en_curso', 'lista', 'despachada', 'anulada')),
  aviso text,
  version int NOT NULL DEFAULT 1,
  creada_por uuid NOT NULL REFERENCES usuarios(id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  motivo_anulacion text CHECK (length(motivo_anulacion) <= 300),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, numero),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id)
);

CREATE TABLE preparacion_pedidos (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  preparacion_id uuid NOT NULL,
  pedido_id uuid NOT NULL,
  -- Mientras está activo, el pedido no puede entrar en otra preparación.
  activa boolean NOT NULL DEFAULT true,
  -- El id de la guía que saldrá: despachar dos veces no crea dos.
  despacho_solicitado uuid NOT NULL DEFAULT gen_random_uuid(),
  despacho_id uuid,
  error text,
  PRIMARY KEY (tenant_id, preparacion_id, pedido_id),
  FOREIGN KEY (tenant_id, preparacion_id) REFERENCES preparaciones (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, pedido_id) REFERENCES pedidos (tenant_id, id)
);
CREATE UNIQUE INDEX preparacion_pedidos_uno ON preparacion_pedidos (tenant_id, pedido_id) WHERE activa;

CREATE TABLE preparacion_lineas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  preparacion_id uuid NOT NULL,
  linea int NOT NULL,
  pedido_id uuid NOT NULL,
  pedido_linea int NOT NULL,
  producto_id uuid NOT NULL,
  pedido numeric(14,3) NOT NULL CHECK (pedido >= 0),
  preparado numeric(14,3) CHECK (preparado >= 0),
  faltante text CHECK (length(faltante) <= 200),
  bulto int CHECK (bulto BETWEEN 1 AND 999),
  lotes jsonb NOT NULL DEFAULT '[]',
  series text[] NOT NULL DEFAULT '{}',
  -- De dónde se tomó, en la unidad que lleva el stock. Se fija al preparar la línea.
  tomar jsonb NOT NULL DEFAULT '[]',
  PRIMARY KEY (tenant_id, preparacion_id, linea),
  FOREIGN KEY (tenant_id, preparacion_id) REFERENCES preparaciones (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id)
);

CREATE TABLE preparacion_bultos (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  preparacion_id uuid NOT NULL,
  numero int NOT NULL CHECK (numero BETWEEN 1 AND 999),
  peso numeric(10,3) CHECK (peso >= 0),
  PRIMARY KEY (tenant_id, preparacion_id, numero),
  FOREIGN KEY (tenant_id, preparacion_id) REFERENCES preparaciones (tenant_id, id) ON DELETE CASCADE
);

DO $$
DECLARE
  t text;
  e uuid;
  antes text := COALESCE(current_setting('app.tenant_id', true), '');
BEGIN
  FOREACH t IN ARRAY ARRAY['preparaciones', 'preparacion_pedidos', 'preparacion_lineas', 'preparacion_bultos'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
  -- En las empresas que ya existen solo se suma el permiso a los roles predeterminados que tienen.
  FOR e IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.tenant_id', e::text, true);
    UPDATE roles SET permisos = permisos || ARRAY['pedidos.preparar']
     WHERE tenant_id = e AND predeterminado AND nombre IN ('Encargado', 'Bodega') AND NOT permisos @> ARRAY['pedidos.preparar'];
  END LOOP;
  PERFORM set_config('app.tenant_id', antes, true);
END $$;
CREATE POLICY limite_sucursal ON preparaciones AS RESTRICTIVE FOR SELECT
  USING ((SELECT sucursales_visibles()) IS NULL OR sucursal_id = ANY ((SELECT sucursales_visibles())::uuid[]));
GRANT SELECT, INSERT, UPDATE ON preparaciones, preparacion_pedidos, preparacion_lineas, preparacion_bultos TO erpia_app;
