-- Contratos marco: precio y cantidad pactados con un cliente o un proveedor por un período.

CREATE TABLE contratos (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('venta', 'compra')),
  cliente_id uuid,
  proveedor_id uuid,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 1 AND 80),
  desde date NOT NULL,
  hasta date NOT NULL,
  estado text NOT NULL DEFAULT 'borrador' CHECK (estado IN ('borrador', 'vigente', 'terminado', 'anulado')),
  -- Vacío: en todas las sucursales.
  sucursal_ids uuid[] NOT NULL DEFAULT '{}',
  al_agotar text NOT NULL DEFAULT 'precio_normal' CHECK (al_agotar IN ('precio_normal', 'bloquear')),
  condiciones text CHECK (length(condiciones) <= 2000),
  creado_por uuid NOT NULL REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, numero),
  CHECK (desde <= hasta),
  CHECK ((tipo = 'venta' AND cliente_id IS NOT NULL AND proveedor_id IS NULL) OR (tipo = 'compra' AND proveedor_id IS NOT NULL AND cliente_id IS NULL)),
  FOREIGN KEY (tenant_id, cliente_id) REFERENCES clientes (tenant_id, id),
  FOREIGN KEY (tenant_id, proveedor_id) REFERENCES proveedores (tenant_id, id)
);
CREATE INDEX contratos_cliente_idx ON contratos (tenant_id, cliente_id) WHERE estado = 'vigente';
CREATE INDEX contratos_proveedor_idx ON contratos (tenant_id, proveedor_id) WHERE estado = 'vigente';

CREATE TABLE contrato_lineas (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contrato_id uuid NOT NULL,
  linea smallint NOT NULL,
  producto_id uuid NOT NULL,
  -- Nulo: sin tope. El precio lleva IVA en venta y es neto en compra.
  cantidad numeric(14, 3) CHECK (cantidad > 0),
  precio numeric(14, 4) NOT NULL CHECK (precio >= 0),
  -- Suma de contrato_usos. Una venta sin conexión puede pasar el tope: se registra y queda por revisar.
  reservado numeric(14, 3) NOT NULL DEFAULT 0 CHECK (reservado >= 0),
  consumido numeric(14, 3) NOT NULL DEFAULT 0 CHECK (consumido >= 0),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, contrato_id, producto_id),
  FOREIGN KEY (tenant_id, contrato_id) REFERENCES contratos (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id)
);
CREATE INDEX contrato_lineas_producto_idx ON contrato_lineas (tenant_id, producto_id);

-- Cada reserva, consumo y liberación, por documento. causa_id: la devolución o anulación que la hizo.
CREATE TABLE contrato_usos (
  id bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contrato_linea_id uuid NOT NULL,
  documento_tipo text NOT NULL CHECK (documento_tipo IN ('pedido', 'venta', 'orden_compra', 'recepcion', 'compra')),
  documento_id uuid NOT NULL,
  causa_id uuid,
  reservado numeric(14, 3) NOT NULL DEFAULT 0,
  consumido numeric(14, 3) NOT NULL DEFAULT 0,
  creado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, contrato_linea_id) REFERENCES contrato_lineas (tenant_id, id)
);
CREATE INDEX contrato_usos_documento_idx ON contrato_usos (tenant_id, documento_id);
CREATE INDEX contrato_usos_linea_idx ON contrato_usos (tenant_id, contrato_linea_id);
CREATE INDEX contrato_usos_causa_idx ON contrato_usos (tenant_id, causa_id) WHERE causa_id IS NOT NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['contratos', 'contrato_lineas', 'contrato_usos'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
-- Como las demás con sucursal (067): se ve si es de todas o de alguna de las suyas.
CREATE POLICY limite_sucursal ON contratos AS RESTRICTIVE FOR SELECT
  USING ((SELECT sucursales_visibles()) IS NULL OR cardinality(sucursal_ids) = 0 OR sucursal_ids && (SELECT sucursales_visibles()));
GRANT SELECT, INSERT, UPDATE ON contratos TO erpia_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON contrato_lineas TO erpia_app;
GRANT SELECT, INSERT ON contrato_usos TO erpia_app;

ALTER TABLE pedido_lineas ADD COLUMN contrato_linea_id uuid, ADD FOREIGN KEY (tenant_id, contrato_linea_id) REFERENCES contrato_lineas (tenant_id, id);
ALTER TABLE venta_lineas ADD COLUMN contrato_linea_id uuid, ADD FOREIGN KEY (tenant_id, contrato_linea_id) REFERENCES contrato_lineas (tenant_id, id);
ALTER TABLE cotizacion_lineas ADD COLUMN contrato_linea_id uuid, ADD FOREIGN KEY (tenant_id, contrato_linea_id) REFERENCES contrato_lineas (tenant_id, id);
ALTER TABLE orden_compra_lineas ADD COLUMN contrato_linea_id uuid, ADD FOREIGN KEY (tenant_id, contrato_linea_id) REFERENCES contrato_lineas (tenant_id, id);

ALTER TABLE adjuntos DROP CONSTRAINT adjuntos_entidad_check,
  ADD CONSTRAINT adjuntos_entidad_check CHECK (entidad IN ('compra', 'orden_compra', 'proveedor', 'cliente', 'pedido', 'asiento', 'activo', 'orden_servicio', 'contrato'));
ALTER TABLE campos_propios DROP CONSTRAINT campos_propios_entidad_check,
  ADD CONSTRAINT campos_propios_entidad_check CHECK (entidad IN ('producto', 'cliente', 'proveedor', 'pedido', 'orden_compra', 'activo', 'contrato'));

DO $$
DECLARE
  e uuid;
  antes text := COALESCE(current_setting('app.tenant_id', true), '');
BEGIN
  FOR e IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.tenant_id', e::text, true);
    UPDATE roles SET permisos = permisos || ARRAY['contratos.gestionar']
     WHERE tenant_id = e AND predeterminado AND nombre = 'Encargado' AND NOT permisos @> ARRAY['contratos.gestionar'];
  END LOOP;
  PERFORM set_config('app.tenant_id', antes, true);
END $$;
