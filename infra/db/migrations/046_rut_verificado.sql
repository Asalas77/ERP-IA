-- Verificación del RUT de la empresa. Escribir un RUT no prueba que sea de uno, así que mientras nadie lo demuestre
-- puede haber más de una empresa con el mismo. El RUT queda para una sola cuando se verifica:
--   sii:      el SII aceptó un documento suyo, y solo acepta los firmados por alguien autorizado por la empresa;
--   operador: quien administra la instalación revisó los antecedentes (npm run verificar-rut).

ALTER TABLE tenants
  ADD COLUMN rut_verificado_en timestamptz,
  ADD COLUMN rut_verificado_por text CHECK (rut_verificado_por IN ('sii', 'operador')),
  -- La empresa la creó ERP-IA en API_SII. Si ya existía ahí, puede ser de otra persona: no se conecta sin verificar.
  ADD COLUMN api_sii_creada boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT tenants_rut_verificado_completo CHECK ((rut_verificado_en IS NULL) = (rut_verificado_por IS NULL));

UPDATE tenants SET api_sii_creada = true WHERE api_sii_key_cifrada IS NOT NULL;

ALTER TABLE tenants DROP CONSTRAINT tenants_rut_key;
CREATE INDEX tenants_rut ON tenants (rut);
CREATE UNIQUE INDEX tenants_rut_verificado ON tenants (rut) WHERE rut_verificado_en IS NOT NULL;

-- Deja el RUT verificado para una empresa. Las demás con el mismo RUT dejan de facturar. Devuelve:
--   verificado, ya_verificado, de_otra (lo tiene verificado otra empresa) o no_existe.
CREATE FUNCTION verificar_rut(p_tenant uuid, p_por text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_rut integer;
  v_en timestamptz;
  e record;
  antes text := COALESCE(current_setting('app.tenant_id', true), '');
BEGIN
  SELECT rut INTO v_rut FROM tenants WHERE id = p_tenant;
  IF NOT FOUND THEN RETURN 'no_existe'; END IF;
  -- Siempre en el mismo orden, para que dos verificaciones del mismo RUT no se bloqueen entre sí.
  PERFORM 1 FROM tenants WHERE rut = v_rut ORDER BY id FOR UPDATE;
  SELECT rut_verificado_en INTO v_en FROM tenants WHERE id = p_tenant;
  IF v_en IS NOT NULL THEN RETURN 'ya_verificado'; END IF;
  IF EXISTS (SELECT 1 FROM tenants WHERE rut = v_rut AND rut_verificado_en IS NOT NULL) THEN RETURN 'de_otra'; END IF;

  UPDATE tenants SET rut_verificado_en = now(), rut_verificado_por = p_por WHERE id = p_tenant;
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  INSERT INTO audit_logs (tenant_id, entidad, entidad_id, accion, cambios)
    VALUES (p_tenant, 'empresa', p_tenant, 'verificar_rut', jsonb_build_object('por', p_por));

  FOR e IN SELECT id FROM tenants WHERE rut = v_rut AND id <> p_tenant AND (facturacion_activa OR api_sii_key_cifrada IS NOT NULL) LOOP
    UPDATE tenants SET facturacion_activa = false, api_sii_key_cifrada = NULL WHERE id = e.id;
    PERFORM set_config('app.tenant_id', e.id::text, true);
    INSERT INTO audit_logs (tenant_id, entidad, entidad_id, accion, cambios)
      VALUES (e.id, 'empresa', e.id, 'desconectar_facturacion', '{"motivo": "El RUT se verificó para otra empresa"}');
  END LOOP;
  PERFORM set_config('app.tenant_id', antes, true);
  RETURN 'verificado';
END $$;

-- Deshace una verificación equivocada: el RUT vuelve a quedar libre y la empresa deja de facturar hasta probar que es suyo.
CREATE FUNCTION quitar_verificacion_rut(p_tenant uuid) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE antes text := COALESCE(current_setting('app.tenant_id', true), '');
BEGIN
  UPDATE tenants SET rut_verificado_en = NULL, rut_verificado_por = NULL, api_sii_creada = false, facturacion_activa = false, api_sii_key_cifrada = NULL
   WHERE id = p_tenant AND rut_verificado_en IS NOT NULL;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  INSERT INTO audit_logs (tenant_id, entidad, entidad_id, accion) VALUES (p_tenant, 'empresa', p_tenant, 'quitar_verificacion_rut');
  PERFORM set_config('app.tenant_id', antes, true);
  RETURN true;
END $$;

-- Las empresas que ya tienen documentos aceptados por el SII quedan verificadas.
DO $$
DECLARE e uuid; antes text := COALESCE(current_setting('app.tenant_id', true), '');
BEGIN
  FOR e IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.tenant_id', e::text, true);
    IF EXISTS (SELECT 1 FROM documentos WHERE tenant_id = e AND estado IN ('aceptado', 'aceptado_con_reparos')) THEN
      PERFORM verificar_rut(e, 'sii');
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', antes, true);
END $$;
