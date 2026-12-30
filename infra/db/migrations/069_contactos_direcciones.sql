-- Contactos de clientes y proveedores, y direcciones de entrega de clientes. La dirección tributaria sigue en la ficha.

CREATE TABLE contactos (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  cliente_id uuid,
  proveedor_id uuid,
  orden smallint NOT NULL,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 1 AND 80),
  cargo text CHECK (length(cargo) <= 60),
  correo text CHECK (length(correo) <= 200),
  telefono text CHECK (length(telefono) <= 40),
  usos text[] NOT NULL DEFAULT '{}' CHECK (usos <@ ARRAY['ventas', 'cobranza', 'compras', 'despacho']),
  activo boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  CHECK ((cliente_id IS NULL) <> (proveedor_id IS NULL)),
  FOREIGN KEY (tenant_id, cliente_id) REFERENCES clientes (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, proveedor_id) REFERENCES proveedores (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX contactos_cliente_idx ON contactos (tenant_id, cliente_id) WHERE cliente_id IS NOT NULL;
CREATE INDEX contactos_proveedor_idx ON contactos (tenant_id, proveedor_id) WHERE proveedor_id IS NOT NULL;

CREATE TABLE cliente_direcciones (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  cliente_id uuid NOT NULL,
  orden smallint NOT NULL,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 1 AND 60),
  direccion text NOT NULL CHECK (length(direccion) BETWEEN 1 AND 70),
  comuna text CHECK (length(comuna) <= 20),
  ciudad text CHECK (length(ciudad) <= 20),
  contacto_id uuid,
  indicaciones text CHECK (length(indicaciones) <= 300),
  principal boolean NOT NULL DEFAULT false,
  activa boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, cliente_id) REFERENCES clientes (tenant_id, id) ON DELETE CASCADE
);
-- Sin clave foránea a contactos: al reemplazar la lista, la app suelta las referencias que ya no existen.
CREATE INDEX cliente_direcciones_cliente_idx ON cliente_direcciones (tenant_id, cliente_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['contactos', 'cliente_direcciones'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON contactos, cliente_direcciones TO erpia_app;
