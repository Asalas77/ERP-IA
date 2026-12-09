-- Hito C4: impuestos mensuales. Régimen tributario y tasa de PPM de la empresa, UTM por mes, declaraciones (propuesta
-- de F29 con sus líneas y documentos de origen), importaciones y cuadraturas del Registro de Compras y Ventas (RCV) del
-- SII, e importaciones del informe de boletas de honorarios electrónicas recibidas.
-- ERP-IA nunca guarda la clave tributaria del usuario: el F29 se presenta en sii.cl y aquí se anotan el folio y el pago.

/* ----------------------------------------------------------------------------------------------- tablas existentes */

ALTER TABLE tenants
  ADD COLUMN regimen_tributario text NOT NULL DEFAULT 'pro_pyme_general'
    CHECK (regimen_tributario IN ('pro_pyme_general', 'pro_pyme_transparente', 'semi_integrado')),
  -- Tasa de PPM en porcentaje (0,250 = 0,25 % de los ingresos brutos).
  ADD COLUMN tasa_ppm numeric(5, 3) NOT NULL DEFAULT 0.250 CHECK (tasa_ppm BETWEEN 0 AND 100);

-- El SII permite registrar una factura recibida en un período posterior al de su emisión (dentro de los plazos
-- legales). NULL: el mes de su fecha de emisión.
ALTER TABLE compras
  ADD COLUMN periodo_tributario char(7) CHECK (periodo_tributario ~ '^\d{4}-(0[1-9]|1[0-2])$');
CREATE INDEX compras_periodo_tributario_idx ON compras (tenant_id, periodo_tributario) WHERE periodo_tributario IS NOT NULL;

/* ----------------------------------------------------------------------------------------------- UTM */

-- UTM de cada mes, por empresa (con RLS): el valor lo ingresa quien gestiona los impuestos. Se eligió una tabla por
-- empresa en vez de una global para que ninguna empresa pueda cambiar un dato que usan las demás. Nace vacía: sin
-- UTM el remanente del F29 no se reajusta y se avisa.
CREATE TABLE utm_empresa (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  periodo char(7) NOT NULL CHECK (periodo ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  valor bigint NOT NULL CHECK (valor > 0),
  actualizado_por uuid REFERENCES usuarios(id),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, periodo)
);

/* ----------------------------------------------------------------------------------------------- declaraciones */

CREATE TABLE declaraciones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  formulario text NOT NULL CHECK (formulario IN ('F29')),
  periodo char(7) NOT NULL CHECK (periodo ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  estado text NOT NULL DEFAULT 'borrador' CHECK (estado IN ('borrador', 'presentada', 'pagada', 'rectificada')),
  -- Arreglo de LineaF29 (ver apps/api/src/impuestos/f29.ts).
  lineas jsonb NOT NULL DEFAULT '[]',
  advertencias jsonb NOT NULL DEFAULT '[]',
  calculada_en timestamptz NOT NULL DEFAULT now(),
  folio bigint CHECK (folio > 0),
  presentada_en date,
  presentada_por uuid REFERENCES usuarios(id),
  pagada_en date,
  monto_pagado bigint CHECK (monto_pagado >= 0),
  cuenta_tesoreria_id uuid,
  asiento_id uuid,
  -- Declaración que esta rectifica: queda 'rectificada' cuando esta se presenta.
  rectifica_id uuid,
  creada_por uuid REFERENCES usuarios(id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, cuenta_tesoreria_id) REFERENCES cuentas_tesoreria (tenant_id, id),
  FOREIGN KEY (tenant_id, asiento_id) REFERENCES asientos (tenant_id, id),
  FOREIGN KEY (tenant_id, rectifica_id) REFERENCES declaraciones (tenant_id, id),
  CHECK (estado = 'borrador' OR estado = 'rectificada' OR (folio IS NOT NULL AND presentada_en IS NOT NULL)),
  CHECK (estado <> 'pagada' OR (pagada_en IS NOT NULL AND monto_pagado IS NOT NULL))
);
-- Por período y formulario: a lo más un borrador y a lo más una presentada o pagada vigente. Así una rectificación
-- (borrador con rectifica_id) convive con la declaración que corrige hasta que se presenta.
CREATE UNIQUE INDEX declaraciones_borrador_idx ON declaraciones (tenant_id, formulario, periodo) WHERE estado = 'borrador';
CREATE UNIQUE INDEX declaraciones_vigente_idx ON declaraciones (tenant_id, formulario, periodo) WHERE estado IN ('presentada', 'pagada');

/* ----------------------------------------------------------------------------------------------- RCV */

CREATE TABLE rcv_importaciones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  tipo text NOT NULL CHECK (tipo IN ('compras', 'ventas')),
  periodo char(7) NOT NULL CHECK (periodo ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  nombre_archivo text NOT NULL CHECK (length(nombre_archivo) BETWEEN 1 AND 200),
  filas integer NOT NULL CHECK (filas >= 0),
  importada_por uuid REFERENCES usuarios(id),
  importada_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX rcv_importaciones_periodo_idx ON rcv_importaciones (tenant_id, tipo, periodo, importada_en DESC);

-- Lo que dice el SII, una fila por documento. Las boletas del RCV de ventas llegan resumidas: folio NULL y cantidad.
CREATE TABLE rcv_documentos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  importacion_id uuid NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('compras', 'ventas')),
  periodo char(7) NOT NULL,
  fila integer,
  tipo_dte smallint NOT NULL,
  rut_contraparte text,
  razon_social text CHECK (length(razon_social) <= 200),
  folio bigint,
  cantidad integer NOT NULL DEFAULT 1 CHECK (cantidad >= 0),
  fecha date,
  exento bigint NOT NULL DEFAULT 0,
  neto bigint NOT NULL DEFAULT 0,
  iva bigint NOT NULL DEFAULT 0,
  iva_no_recuperable bigint NOT NULL DEFAULT 0,
  total bigint NOT NULL DEFAULT 0,
  estado_sii text NOT NULL DEFAULT 'registro' CHECK (estado_sii IN ('registro', 'pendiente', 'reclamado', 'no_incluir')),
  FOREIGN KEY (tenant_id, importacion_id) REFERENCES rcv_importaciones (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX rcv_documentos_periodo_idx ON rcv_documentos (tenant_id, tipo, periodo);

CREATE TABLE rcv_cuadraturas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  tipo text NOT NULL CHECK (tipo IN ('compras', 'ventas')),
  periodo char(7) NOT NULL,
  importacion_id uuid,
  calculada_en timestamptz NOT NULL DEFAULT now(),
  resultado jsonb NOT NULL,
  FOREIGN KEY (tenant_id, importacion_id) REFERENCES rcv_importaciones (tenant_id, id)
);
CREATE INDEX rcv_cuadraturas_periodo_idx ON rcv_cuadraturas (tenant_id, tipo, periodo, calculada_en DESC);

/* ----------------------------------------------------------------------------------------------- honorarios */

CREATE TABLE honorarios_importaciones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nombre_archivo text NOT NULL CHECK (length(nombre_archivo) BETWEEN 1 AND 200),
  filas integer NOT NULL,
  nuevas integer NOT NULL,
  existentes integer NOT NULL,
  anuladas integer NOT NULL,
  importada_por uuid REFERENCES usuarios(id),
  importada_en timestamptz NOT NULL DEFAULT now()
);

/* ----------------------------------------------------------------------------------------------- seguridad */

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['utm_empresa', 'declaraciones', 'rcv_importaciones', 'rcv_documentos', 'rcv_cuadraturas', 'honorarios_importaciones'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON utm_empresa, declaraciones TO erpia_app;
GRANT SELECT, INSERT ON rcv_importaciones, rcv_cuadraturas, honorarios_importaciones TO erpia_app;
GRANT SELECT, INSERT, DELETE ON rcv_documentos TO erpia_app;

/* ----------------------------------------------------------------------------------------------- roles existentes */

-- Los roles predeterminados de las empresas existentes reciben los permisos de impuestos.
ALTER TABLE roles NO FORCE ROW LEVEL SECURITY;
UPDATE roles SET permisos = permisos || ARRAY['impuestos.ver', 'impuestos.gestionar']
 WHERE predeterminado AND NOT es_dueno AND nombre = 'Contador' AND NOT ('impuestos.ver' = ANY (permisos));
UPDATE roles SET permisos = permisos || ARRAY['impuestos.ver']
 WHERE predeterminado AND NOT es_dueno AND nombre = 'Encargado' AND NOT ('impuestos.ver' = ANY (permisos));
ALTER TABLE roles FORCE ROW LEVEL SECURITY;
