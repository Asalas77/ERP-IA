-- Acceso por sucursal: una persona puede quedar limitada a algunas. Ver apps/api/src/permisos/sucursales.ts.
--
-- Las lecturas de una persona limitada fijan app.sucursales en su transacción y la política restrictiva `limite_sucursal` oculta lo de
-- las demás. Vacío o sin fijar es sin límite: así corren las escrituras (se validan antes) y los trabajos de la empresa. Es FOR SELECT,
-- pero PostgreSQL la aplica también a UPDATE y DELETE con WHERE y a RETURNING: por eso las escrituras van sin el límite.

ALTER TABLE membresias ADD COLUMN todas_sucursales boolean NOT NULL DEFAULT true;

CREATE TABLE membresia_sucursales (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  usuario_id uuid NOT NULL,
  sucursal_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, usuario_id, sucursal_id),
  FOREIGN KEY (usuario_id, tenant_id) REFERENCES membresias (usuario_id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id) ON DELETE CASCADE
);
ALTER TABLE membresia_sucursales ENABLE ROW LEVEL SECURITY;
ALTER TABLE membresia_sucursales FORCE ROW LEVEL SECURITY;
CREATE POLICY aislamiento_tenant ON membresia_sucursales
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, DELETE ON membresia_sucursales TO erpia_app;

-- Las sucursales con que entrará quien se invita; nulo: todas.
ALTER TABLE invitaciones ADD COLUMN sucursal_ids uuid[] CHECK (sucursal_ids IS NULL OR cardinality(sucursal_ids) > 0);

/* ----------------------------------------------------------------------------------------------- la sucursal de lo que no la tenía */

-- Un documento, una devolución y un turno se leen también por su cuenta (listados, buscador, descarga del PDF). Con la columna, su
-- límite cuesta lo mismo que el de las demás tablas. La pone siempre la base, desde la venta, la guía o la caja de donde salen.
ALTER TABLE turnos_caja ADD COLUMN sucursal_id uuid;
ALTER TABLE devoluciones ADD COLUMN sucursal_id uuid;
ALTER TABLE documentos ADD COLUMN sucursal_id uuid;

CREATE FUNCTION sucursal_de_turno() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT sucursal_id INTO NEW.sucursal_id FROM cajas WHERE tenant_id = NEW.tenant_id AND id = NEW.caja_id;
  RETURN NEW;
END $$;
CREATE FUNCTION sucursal_de_devolucion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT sucursal_id INTO NEW.sucursal_id FROM ventas WHERE tenant_id = NEW.tenant_id AND id = NEW.venta_id;
  RETURN NEW;
END $$;
CREATE FUNCTION sucursal_de_documento() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.venta_id IS NOT NULL THEN
    SELECT sucursal_id INTO NEW.sucursal_id FROM ventas WHERE tenant_id = NEW.tenant_id AND id = NEW.venta_id;
  ELSIF NEW.devolucion_id IS NOT NULL THEN
    SELECT sucursal_id INTO NEW.sucursal_id FROM devoluciones WHERE tenant_id = NEW.tenant_id AND id = NEW.devolucion_id;
  ELSE
    SELECT sucursal_id INTO NEW.sucursal_id FROM despachos WHERE tenant_id = NEW.tenant_id AND id = NEW.despacho_id;
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE
  e uuid;
  antes text := COALESCE(current_setting('app.tenant_id', true), '');
BEGIN
  FOR e IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.tenant_id', e::text, true);
    UPDATE turnos_caja t SET sucursal_id = c.sucursal_id FROM cajas c WHERE t.tenant_id = e AND c.tenant_id = e AND c.id = t.caja_id;
    UPDATE devoluciones d SET sucursal_id = v.sucursal_id FROM ventas v WHERE d.tenant_id = e AND v.tenant_id = e AND v.id = d.venta_id;
    UPDATE documentos d SET sucursal_id = v.sucursal_id FROM ventas v WHERE d.tenant_id = e AND v.tenant_id = e AND v.id = d.venta_id;
    UPDATE documentos d SET sucursal_id = v.sucursal_id FROM devoluciones v WHERE d.tenant_id = e AND v.tenant_id = e AND v.id = d.devolucion_id;
    UPDATE documentos d SET sucursal_id = v.sucursal_id FROM despachos v WHERE d.tenant_id = e AND v.tenant_id = e AND v.id = d.despacho_id;
  END LOOP;
  PERFORM set_config('app.tenant_id', antes, true);
END $$;

ALTER TABLE turnos_caja ALTER COLUMN sucursal_id SET NOT NULL, ADD FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id);
ALTER TABLE devoluciones ALTER COLUMN sucursal_id SET NOT NULL, ADD FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id);
ALTER TABLE documentos ALTER COLUMN sucursal_id SET NOT NULL, ADD FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id);

CREATE TRIGGER turnos_caja_sucursal BEFORE INSERT OR UPDATE OF caja_id, sucursal_id ON turnos_caja FOR EACH ROW EXECUTE FUNCTION sucursal_de_turno();
CREATE TRIGGER devoluciones_sucursal BEFORE INSERT OR UPDATE OF venta_id, sucursal_id ON devoluciones FOR EACH ROW EXECUTE FUNCTION sucursal_de_devolucion();
CREATE TRIGGER documentos_sucursal BEFORE INSERT OR UPDATE OF venta_id, devolucion_id, despacho_id, sucursal_id ON documentos
  FOR EACH ROW EXECUTE FUNCTION sucursal_de_documento();

/* ----------------------------------------------------------------------------------------------- políticas */

-- Las sucursales de la persona en esta transacción ('{id,id}'); nulo si no tiene límite. '{}' no deja ver ninguna.
CREATE FUNCTION sucursales_visibles() RETURNS uuid[] LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT NULLIF(current_setting('app.sucursales', true), '')::uuid[]
$$;

-- Lo que no tiene sucursal propia y se lee sin pasar por su documento: se ve si se ve de dónde sale. Son funciones y no subconsultas
-- en la política para que a quien no tiene límite no le cambien el plan (con el límite apagado nunca se llaman).
CREATE FUNCTION se_ve_venta(p uuid) RETURNS boolean LANGUAGE plpgsql STABLE PARALLEL SAFE COST 1 AS $$
BEGIN RETURN EXISTS (SELECT 1 FROM ventas WHERE id = p); END $$;
CREATE FUNCTION se_ve_turno(p uuid) RETURNS boolean LANGUAGE plpgsql STABLE PARALLEL SAFE COST 1 AS $$
BEGIN RETURN EXISTS (SELECT 1 FROM turnos_caja WHERE id = p); END $$;
CREATE FUNCTION se_ve_cuenta_mesa(p uuid) RETURNS boolean LANGUAGE plpgsql STABLE PARALLEL SAFE COST 1 AS $$
BEGIN RETURN EXISTS (SELECT 1 FROM mesas_cuentas WHERE id = p); END $$;
-- Un cobro cubre ventas de varias sucursales: basta con ver una. El que no paga ninguna (un anticipo) es del cliente, salvo que sea por un pedido.
CREATE FUNCTION se_ve_cobro(p uuid, pedido uuid) RETURNS boolean LANGUAGE plpgsql STABLE PARALLEL SAFE COST 1 AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM cobro_aplicaciones a JOIN ventas v ON v.id = a.venta_id WHERE a.cobro_id = p) THEN RETURN true; END IF;
  IF pedido IS NOT NULL THEN RETURN EXISTS (SELECT 1 FROM pedidos WHERE id = pedido); END IF;
  RETURN NOT EXISTS (SELECT 1 FROM cobro_aplicaciones a WHERE a.cobro_id = p AND a.venta_id IS NOT NULL);
END $$;
-- Un pago a proveedor, si paga algo de sus sucursales. Los demás anticipos son de la empresa.
CREATE FUNCTION se_ve_pago(p uuid, orden uuid) RETURNS boolean LANGUAGE plpgsql STABLE PARALLEL SAFE COST 1 AS $$
BEGIN
  RETURN EXISTS (SELECT 1 FROM pago_aplicaciones a JOIN compras c ON c.id = a.compra_id WHERE a.pago_id = p)
      OR (orden IS NOT NULL AND EXISTS (SELECT 1 FROM ordenes_compra WHERE id = orden));
END $$;
-- Un correo, si se ve su documento. El de un estado de cuenta o un aviso de cobranza es del cliente.
CREATE FUNCTION se_ve_correo(tipo_correo text, documento uuid) RETURNS boolean LANGUAGE plpgsql STABLE PARALLEL SAFE COST 1 AS $$
BEGIN
  RETURN CASE tipo_correo
    WHEN 'documento' THEN EXISTS (SELECT 1 FROM documentos WHERE id = documento)
    WHEN 'cotizacion' THEN EXISTS (SELECT 1 FROM cotizaciones WHERE id = documento)
    WHEN 'orden_compra' THEN EXISTS (SELECT 1 FROM ordenes_compra WHERE id = documento)
    ELSE tipo_correo IN ('estado_cuenta', 'aviso_cobranza') END;
END $$;

DO $$
DECLARE x record;
BEGIN
  FOR x IN SELECT * FROM (VALUES
    ('ventas', 'propia'), ('documentos', 'propia'), ('devoluciones', 'propia'), ('cotizaciones', 'propia'), ('pedidos', 'propia'), ('despachos', 'propia'),
    ('cajas', 'propia'), ('turnos_caja', 'propia'), ('garantias_envases', 'propia'),
    ('stock', 'propia'), ('stock_lotes', 'propia'), ('movimientos_stock', 'propia'), ('movimientos_lote', 'propia'), ('series', 'propia'), ('movimientos_serie', 'propia'),
    ('ordenes_compra', 'propia'), ('recepciones', 'propia'), ('compras', 'propia'), ('importaciones', 'propia'), ('devoluciones_proveedor', 'propia'),
    ('ordenes_produccion', 'propia'), ('ordenes_servicio', 'propia'), ('activos', 'propia'), ('arrendamientos', 'propia'),
    ('mesas', 'propia'), ('mesas_cuentas', 'propia'), ('comandas', 'propia'), ('carta_agotados', 'propia'), ('propinas_entregas', 'propia'),
    ('traslados', 'traslado'), ('movimientos_caja', 'se_ve_turno(turno_id)'), ('ventas_sin_conexion', 'se_ve_venta(venta_id)'), ('castigos', 'se_ve_venta(venta_id)'),
    ('cesiones', 'se_ve_venta(venta_id)'), ('mesas_pedidos', 'se_ve_cuenta_mesa(cuenta_id)'), ('cobros', 'se_ve_cobro(id, pedido_id)'),
    ('pagos_proveedores', 'se_ve_pago(id, orden_compra_id)'), ('correos_enviados', 'se_ve_correo(tipo, documento_id)')) AS v(tabla, regla)
  LOOP
    -- Las subconsultas corren una vez por consulta, no por fila.
    EXECUTE format('CREATE POLICY limite_sucursal ON %I AS RESTRICTIVE FOR SELECT USING ((SELECT sucursales_visibles()) IS NULL OR %s)', x.tabla,
      CASE x.regla
        WHEN 'propia' THEN 'sucursal_id = ANY ((SELECT sucursales_visibles())::uuid[])'
        WHEN 'traslado' THEN 'origen_id = ANY ((SELECT sucursales_visibles())::uuid[]) OR destino_id = ANY ((SELECT sucursales_visibles())::uuid[])'
        ELSE x.regla END);
  END LOOP;
END $$;
