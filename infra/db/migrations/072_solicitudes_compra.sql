-- Solicitudes de compra y cotización a proveedores. Ver apps/api/src/solicitudes-compra.

CREATE TABLE cotizaciones_compra (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  sucursal_id uuid NOT NULL,
  estado text NOT NULL DEFAULT 'borrador' CHECK (estado IN ('borrador', 'enviada', 'adjudicada', 'anulada')),
  limite date,
  nota text CHECK (length(nota) <= 500),
  creada_por uuid NOT NULL REFERENCES usuarios(id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, numero),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id)
);

CREATE TABLE solicitudes_compra (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  sucursal_id uuid NOT NULL,
  estado text NOT NULL DEFAULT 'enviada' CHECK (estado IN ('enviada', 'en_cotizacion', 'atendida', 'rechazada', 'anulada')),
  para date,
  motivo text CHECK (length(motivo) <= 500),
  motivo_rechazo text CHECK (length(motivo_rechazo) <= 500),
  solicitante_id uuid NOT NULL REFERENCES usuarios(id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, numero),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id)
);

CREATE TABLE solicitud_compra_lineas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  solicitud_id uuid NOT NULL,
  linea int NOT NULL,
  producto_id uuid,
  descripcion text NOT NULL CHECK (length(descripcion) BETWEEN 1 AND 200),
  cantidad numeric(14,3) NOT NULL CHECK (cantidad > 0),
  PRIMARY KEY (tenant_id, solicitud_id, linea),
  FOREIGN KEY (tenant_id, solicitud_id) REFERENCES solicitudes_compra (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id)
);

CREATE TABLE cotizacion_compra_lineas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  cotizacion_id uuid NOT NULL,
  linea int NOT NULL,
  producto_id uuid,
  descripcion text NOT NULL CHECK (length(descripcion) BETWEEN 1 AND 200),
  cantidad numeric(14,3) NOT NULL CHECK (cantidad > 0),
  solicitud_id uuid,
  PRIMARY KEY (tenant_id, cotizacion_id, linea),
  FOREIGN KEY (tenant_id, cotizacion_id) REFERENCES cotizaciones_compra (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id),
  FOREIGN KEY (tenant_id, solicitud_id) REFERENCES solicitudes_compra (tenant_id, id)
);

CREATE TABLE cotizacion_compra_proveedores (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  cotizacion_id uuid NOT NULL,
  proveedor_id uuid NOT NULL,
  enviada_en timestamptz,
  respondida_en timestamptz,
  validez date,
  nota text CHECK (length(nota) <= 500),
  PRIMARY KEY (tenant_id, cotizacion_id, proveedor_id),
  FOREIGN KEY (tenant_id, cotizacion_id) REFERENCES cotizaciones_compra (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, proveedor_id) REFERENCES proveedores (tenant_id, id)
);

CREATE TABLE cotizacion_compra_ofertas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  cotizacion_id uuid NOT NULL,
  proveedor_id uuid NOT NULL,
  linea int NOT NULL,
  precio numeric(16,4) NOT NULL CHECK (precio >= 0),
  cantidad numeric(14,3) NOT NULL CHECK (cantidad > 0),
  plazo_dias int CHECK (plazo_dias BETWEEN 0 AND 3650),
  PRIMARY KEY (tenant_id, cotizacion_id, proveedor_id, linea),
  FOREIGN KEY (tenant_id, cotizacion_id, proveedor_id) REFERENCES cotizacion_compra_proveedores (tenant_id, cotizacion_id, proveedor_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, cotizacion_id, linea) REFERENCES cotizacion_compra_lineas (tenant_id, cotizacion_id, linea) ON DELETE CASCADE
);

-- Las órdenes que salieron de una cotización (adjudicación) o de una solicitud atendida directamente.
CREATE TABLE cotizacion_compra_ordenes (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  cotizacion_id uuid NOT NULL,
  orden_compra_id uuid NOT NULL,
  proveedor_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, cotizacion_id, orden_compra_id),
  FOREIGN KEY (tenant_id, cotizacion_id) REFERENCES cotizaciones_compra (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, orden_compra_id) REFERENCES ordenes_compra (tenant_id, id)
);
CREATE TABLE solicitud_compra_ordenes (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  solicitud_id uuid NOT NULL,
  orden_compra_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, solicitud_id, orden_compra_id),
  FOREIGN KEY (tenant_id, solicitud_id) REFERENCES solicitudes_compra (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, orden_compra_id) REFERENCES ordenes_compra (tenant_id, id)
);
CREATE INDEX cotizacion_compra_lineas_solicitud_idx ON cotizacion_compra_lineas (tenant_id, solicitud_id);

-- Un tipo de aprobación y un tipo de correo nuevos.
ALTER TABLE flujos_aprobacion DROP CONSTRAINT flujos_aprobacion_tipo_check,
  ADD CONSTRAINT flujos_aprobacion_tipo_check CHECK (tipo IN ('orden_compra', 'pedido', 'pago_proveedor', 'nomina_pago', 'movimiento_stock', 'solicitud_compra'));
ALTER TABLE aprobaciones DROP CONSTRAINT aprobaciones_tipo_check,
  ADD CONSTRAINT aprobaciones_tipo_check CHECK (tipo IN ('orden_compra', 'pedido', 'pago_proveedor', 'nomina_pago', 'movimiento_stock', 'solicitud_compra'));
ALTER TABLE correos_enviados DROP CONSTRAINT correos_enviados_tipo_check,
  ADD CONSTRAINT correos_enviados_tipo_check CHECK (tipo IN ('documento', 'cotizacion', 'orden_compra', 'estado_cuenta', 'aviso_cobranza', 'alerta', 'solicitud_cotizacion'));
ALTER TABLE plantillas_correo DROP CONSTRAINT plantillas_correo_tipo_check,
  ADD CONSTRAINT plantillas_correo_tipo_check CHECK (tipo IN ('documento', 'cotizacion', 'orden_compra', 'estado_cuenta', 'solicitud_cotizacion'));
CREATE OR REPLACE FUNCTION se_ve_correo(tipo_correo text, documento uuid) RETURNS boolean LANGUAGE plpgsql STABLE PARALLEL SAFE COST 1 AS $$
BEGIN
  RETURN CASE tipo_correo
    WHEN 'documento' THEN EXISTS (SELECT 1 FROM documentos WHERE id = documento)
    WHEN 'cotizacion' THEN EXISTS (SELECT 1 FROM cotizaciones WHERE id = documento)
    WHEN 'orden_compra' THEN EXISTS (SELECT 1 FROM ordenes_compra WHERE id = documento)
    WHEN 'solicitud_cotizacion' THEN EXISTS (SELECT 1 FROM cotizaciones_compra WHERE id = documento)
    ELSE tipo_correo IN ('estado_cuenta', 'aviso_cobranza') END;
END $$;

DO $$
DECLARE
  t text;
  e uuid;
  antes text := COALESCE(current_setting('app.tenant_id', true), '');
BEGIN
  FOREACH t IN ARRAY ARRAY['cotizaciones_compra', 'solicitudes_compra', 'solicitud_compra_lineas', 'cotizacion_compra_lineas', 'cotizacion_compra_proveedores',
                           'cotizacion_compra_ofertas', 'cotizacion_compra_ordenes', 'solicitud_compra_ordenes'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
  FOR e IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.tenant_id', e::text, true);
    UPDATE roles SET permisos = permisos || ARRAY['compras.solicitar']
     WHERE tenant_id = e AND predeterminado AND nombre IN ('Encargado', 'Bodega') AND NOT permisos @> ARRAY['compras.solicitar'];
  END LOOP;
  PERFORM set_config('app.tenant_id', antes, true);
END $$;
CREATE POLICY limite_sucursal ON cotizaciones_compra AS RESTRICTIVE FOR SELECT
  USING ((SELECT sucursales_visibles()) IS NULL OR sucursal_id = ANY ((SELECT sucursales_visibles())::uuid[]));
CREATE POLICY limite_sucursal ON solicitudes_compra AS RESTRICTIVE FOR SELECT
  USING ((SELECT sucursales_visibles()) IS NULL OR sucursal_id = ANY ((SELECT sucursales_visibles())::uuid[]));
GRANT SELECT, INSERT, UPDATE ON cotizaciones_compra, solicitudes_compra, cotizacion_compra_proveedores TO erpia_app;
GRANT SELECT, INSERT, DELETE ON solicitud_compra_lineas, cotizacion_compra_lineas, cotizacion_compra_proveedores, cotizacion_compra_ofertas TO erpia_app;
GRANT SELECT, INSERT ON cotizacion_compra_ordenes, solicitud_compra_ordenes TO erpia_app;
