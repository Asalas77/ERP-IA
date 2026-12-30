-- Ventas y compras recurrentes. Ver apps/api/src/recurrentes.

CREATE TABLE recurrentes (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 2 AND 100),
  genera text NOT NULL CHECK (genera IN ('pedido', 'factura', 'orden_compra', 'orden_servicio')),
  modo text NOT NULL DEFAULT 'borrador' CHECK (modo IN ('borrador', 'automatico')),
  cliente_id uuid,
  proveedor_id uuid,
  sucursal_id uuid NOT NULL,
  condicion text NOT NULL DEFAULT 'credito' CHECK (condicion IN ('contado', 'credito')),
  nota text CHECK (length(nota) <= 500),
  equipo text CHECK (length(equipo) <= 200),
  problema text CHECK (length(problema) <= 1000),
  frecuencia text NOT NULL CHECK (frecuencia IN ('semanal', 'mensual', 'trimestral', 'semestral', 'anual')),
  cada int NOT NULL DEFAULT 1 CHECK (cada BETWEEN 1 AND 24),
  dia int NOT NULL CHECK (dia BETWEEN 1 AND 31),
  desde date NOT NULL,
  hasta date CHECK (hasta >= desde),
  veces int CHECK (veces BETWEEN 1 AND 1000),
  generadas int NOT NULL DEFAULT 0,
  estado text NOT NULL DEFAULT 'activa' CHECK (estado IN ('activa', 'pausada', 'terminada')),
  -- La próxima fecha y su lugar en la serie; nula si ya terminó.
  indice int NOT NULL DEFAULT 0,
  proxima date,
  -- A nombre de quién se genera: quien la activó.
  responsable_id uuid NOT NULL REFERENCES usuarios(id),
  creado_por uuid NOT NULL REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, numero),
  FOREIGN KEY (tenant_id, cliente_id) REFERENCES clientes (tenant_id, id),
  FOREIGN KEY (tenant_id, proveedor_id) REFERENCES proveedores (tenant_id, id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id),
  CHECK (CASE WHEN genera = 'orden_compra' THEN proveedor_id IS NOT NULL AND cliente_id IS NULL ELSE cliente_id IS NOT NULL AND proveedor_id IS NULL END)
);

CREATE TABLE recurrente_lineas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  recurrente_id uuid NOT NULL,
  linea int NOT NULL,
  producto_id uuid NOT NULL,
  cantidad numeric(14,3) NOT NULL CHECK (cantidad > 0),
  -- Con IVA en venta y neto en compra; nulo: el que rija ese día.
  precio numeric(16,4) CHECK (precio >= 0),
  PRIMARY KEY (tenant_id, recurrente_id, linea),
  FOREIGN KEY (tenant_id, recurrente_id) REFERENCES recurrentes (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id)
);

-- Una fila por fecha: la restricción única es la que impide generar dos veces la misma.
CREATE TABLE recurrente_generaciones (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  recurrente_id uuid NOT NULL,
  fecha date NOT NULL,
  documento_tipo text CHECK (documento_tipo IN ('pedido', 'orden_compra', 'orden_servicio')),
  documento_id uuid,
  motivo text CHECK (length(motivo) <= 500),
  creado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, recurrente_id, fecha),
  FOREIGN KEY (tenant_id, recurrente_id) REFERENCES recurrentes (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX recurrentes_proxima_idx ON recurrentes (tenant_id, proxima) WHERE estado = 'activa';
CREATE INDEX recurrente_generaciones_documento_idx ON recurrente_generaciones (tenant_id, documento_id);

DO $$
DECLARE
  t text;
  e uuid;
  antes text := COALESCE(current_setting('app.tenant_id', true), '');
BEGIN
  FOREACH t IN ARRAY ARRAY['recurrentes', 'recurrente_lineas', 'recurrente_generaciones'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
  FOR e IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.tenant_id', e::text, true);
    UPDATE roles SET permisos = permisos || ARRAY['recurrentes.gestionar']
     WHERE tenant_id = e AND predeterminado AND nombre = 'Encargado' AND NOT permisos @> ARRAY['recurrentes.gestionar'];
  END LOOP;
  PERFORM set_config('app.tenant_id', antes, true);
END $$;
CREATE POLICY limite_sucursal ON recurrentes AS RESTRICTIVE FOR SELECT
  USING ((SELECT sucursales_visibles()) IS NULL OR sucursal_id = ANY ((SELECT sucursales_visibles())::uuid[]));
GRANT SELECT, INSERT, UPDATE ON recurrentes, recurrente_generaciones TO erpia_app;
GRANT SELECT, INSERT, DELETE ON recurrente_lineas TO erpia_app;
