-- Hito C7.1: monedas, tipos de cambio y diferencias de cambio. Las monedas son un catálogo fijo en el paquete de
-- dominio (CLP, USD, EUR y la UF con el código CLF): en la base son `text` con CHECK. Un tipo de cambio es
-- numeric(18,6), en pesos por unidad; un monto en moneda de origen es numeric(18,4); el monto en pesos sigue siendo
-- bigint. Todo lo existente queda en CLP y no cambia.

/* ----------------------------------------------------------------------------------------------- tipos de cambio */

-- Valor de cada moneda por día, por empresa (con RLS), por la misma razón que utm_empresa: ninguna empresa puede
-- cambiar un dato que usan las demás. Fuente: ingresado a mano, descargado de la CMF o importado desde un texto.
CREATE TABLE tipos_cambio (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  moneda text NOT NULL CHECK (moneda IN ('USD', 'EUR', 'CLF')),
  fecha date NOT NULL,
  valor numeric(18, 6) NOT NULL CHECK (valor > 0),
  fuente text NOT NULL CHECK (fuente IN ('manual', 'cmf', 'importado')),
  actualizado_por uuid REFERENCES usuarios(id),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, moneda, fecha)
);

/* ----------------------------------------------------------------------------------------------- libro */

-- Línea en moneda de origen: los tres datos o ninguno (NULL = pesos). El monto de origen va positivo, en el mismo
-- lado que el debe o el haber; el ajuste mensual de diferencias de cambio lleva monto de origen 0.
ALTER TABLE asiento_lineas
  ADD COLUMN moneda text CHECK (moneda IN ('CLP', 'USD', 'EUR', 'CLF')),
  ADD COLUMN monto_origen numeric(18, 4) CHECK (monto_origen >= 0),
  ADD COLUMN tipo_cambio numeric(18, 6) CHECK (tipo_cambio > 0),
  ADD CONSTRAINT asiento_lineas_origen_check CHECK (
    (moneda IS NULL AND monto_origen IS NULL AND tipo_cambio IS NULL)
    OR (moneda IS NOT NULL AND monto_origen IS NOT NULL AND tipo_cambio IS NOT NULL)
  );
CREATE INDEX asiento_lineas_moneda_idx ON asiento_lineas (tenant_id, cuenta_id, moneda) WHERE moneda IS NOT NULL;

/* ----------------------------------------------------------------------------------------------- proveedores */

-- Un proveedor extranjero no tiene RUT: se identifica por su país (ISO-2) y su identificador fiscal. Nunca entra al
-- RCV, al libro de compras del SII ni al F29.
ALTER TABLE proveedores
  ALTER COLUMN rut DROP NOT NULL,
  ALTER COLUMN dv DROP NOT NULL,
  ADD COLUMN extranjero boolean NOT NULL DEFAULT false,
  ADD COLUMN pais char(2) CHECK (pais ~ '^[A-Z]{2}$'),
  ADD COLUMN identificador_fiscal text CHECK (length(identificador_fiscal) <= 40),
  ADD COLUMN moneda text NOT NULL DEFAULT 'CLP' CHECK (moneda IN ('CLP', 'USD', 'EUR', 'CLF')),
  ADD CONSTRAINT proveedores_extranjero_check CHECK (extranjero = (rut IS NULL) AND (rut IS NULL) = (dv IS NULL)),
  ADD CONSTRAINT proveedores_extranjero_pais_check CHECK (NOT extranjero OR pais IS NOT NULL);
-- El índice único (tenant_id, rut) sigue sirviendo: los NULL de los extranjeros no chocan entre sí.
CREATE UNIQUE INDEX proveedores_extranjero_idx ON proveedores (tenant_id, pais, lower(identificador_fiscal))
  WHERE extranjero AND identificador_fiscal IS NOT NULL;

/* ----------------------------------------------------------------------------------------------- compras */

-- Factura extranjera: sin DTE ni IVA, solo de proveedores extranjeros (puede venir en pesos). Con moneda distinta de CLP solo se permiten la
-- factura extranjera y la compra sin documento; los DTE chilenos siguen siempre en pesos. Los montos en pesos de
-- siempre se calculan desde los de origen al tipo de cambio del documento.
ALTER TABLE compras DROP CONSTRAINT compras_tipo_check;
ALTER TABLE compras
  ADD CONSTRAINT compras_tipo_check CHECK (tipo IN (
    'factura', 'factura_exenta', 'factura_compra', 'nota_debito', 'nota_credito', 'boleta_honorarios', 'boleta', 'sin_documento', 'factura_extranjera'
  )),
  ADD COLUMN moneda text NOT NULL DEFAULT 'CLP' CHECK (moneda IN ('CLP', 'USD', 'EUR', 'CLF')),
  ADD COLUMN tipo_cambio numeric(18, 6) CHECK (tipo_cambio > 0),
  ADD COLUMN neto_origen numeric(18, 4) CHECK (neto_origen >= 0),
  ADD COLUMN exento_origen numeric(18, 4) CHECK (exento_origen >= 0),
  ADD COLUMN total_origen numeric(18, 4) CHECK (total_origen >= 0),
  ADD CONSTRAINT compras_moneda_origen_check CHECK (
    (moneda = 'CLP' AND tipo_cambio IS NULL AND total_origen IS NULL)
    OR (moneda <> 'CLP' AND tipo_cambio IS NOT NULL AND total_origen IS NOT NULL AND tipo IN ('factura_extranjera', 'sin_documento'))
  );

-- Precio unitario y total de la línea en moneda de origen. El costo que entra al kardex va en pesos, al tipo de cambio
-- del documento (costo_unitario y total).
ALTER TABLE compra_lineas
  ADD COLUMN costo_unitario_origen numeric(18, 4) CHECK (costo_unitario_origen >= 0),
  ADD COLUMN total_origen numeric(18, 4) CHECK (total_origen >= 0);

-- Pago en la moneda del documento: monto_origen y tipo de cambio del día. `monto` sigue siendo lo que sale de la
-- tesorería en pesos. En la aplicación, `monto` es lo que se rebaja del documento en pesos (a su valor registrado, el
-- último ajustado) y `monto_origen`, en la moneda del documento.
ALTER TABLE pagos_proveedores
  ADD COLUMN moneda text NOT NULL DEFAULT 'CLP' CHECK (moneda IN ('CLP', 'USD', 'EUR', 'CLF')),
  ADD COLUMN monto_origen numeric(18, 4) CHECK (monto_origen > 0),
  ADD COLUMN tipo_cambio numeric(18, 6) CHECK (tipo_cambio > 0),
  ADD CONSTRAINT pagos_proveedores_origen_check CHECK ((moneda = 'CLP') = (monto_origen IS NULL) AND (monto_origen IS NULL) = (tipo_cambio IS NULL));
ALTER TABLE pago_aplicaciones ADD COLUMN monto_origen numeric(18, 4) CHECK (monto_origen > 0);

/* ----------------------------------------------------------------------------------------------- tesorería */

-- Una cuenta en moneda extranjera tiene su cuenta contable propia: sus líneas llevan el monto de origen.
ALTER TABLE cuentas_tesoreria
  ADD COLUMN moneda text NOT NULL DEFAULT 'CLP' CHECK (moneda IN ('CLP', 'USD', 'EUR'));

-- Movimiento de una cuenta en moneda extranjera: el monto en su moneda y el tipo de cambio; `monto` queda en pesos.
ALTER TABLE movimientos_banco
  ADD COLUMN monto_origen numeric(18, 4) CHECK (monto_origen <> 0),
  ADD COLUMN tipo_cambio numeric(18, 6) CHECK (tipo_cambio > 0),
  ADD CONSTRAINT movimientos_banco_moneda_origen_check CHECK ((monto_origen IS NULL) = (tipo_cambio IS NULL));

-- Traspaso entre dos cuentas de tesorería (por ejemplo, comprar o vender dólares): cada lado en su moneda. `monto` es
-- lo que sale en pesos y `monto_entrada`, lo que entra; la diferencia es diferencia de cambio realizada.
ALTER TABLE traspasos_tesoreria DROP CONSTRAINT traspasos_tesoreria_tipo_check;
ALTER TABLE traspasos_tesoreria
  ADD CONSTRAINT traspasos_tesoreria_tipo_check CHECK (tipo IN (
    'fondo_caja_chica', 'entrega_fondo', 'devolucion_fondo', 'reembolso_fondo', 'reposicion_caja_chica', 'entre_cuentas'
  )),
  ADD COLUMN cuenta_destino_id uuid,
  ADD COLUMN moneda_salida text CHECK (moneda_salida IN ('CLP', 'USD', 'EUR')),
  ADD COLUMN monto_origen_salida numeric(18, 4) CHECK (monto_origen_salida > 0),
  ADD COLUMN tipo_cambio_salida numeric(18, 6) CHECK (tipo_cambio_salida > 0),
  ADD COLUMN moneda_entrada text CHECK (moneda_entrada IN ('CLP', 'USD', 'EUR')),
  ADD COLUMN monto_origen_entrada numeric(18, 4) CHECK (monto_origen_entrada > 0),
  ADD COLUMN tipo_cambio_entrada numeric(18, 6) CHECK (tipo_cambio_entrada > 0),
  ADD COLUMN monto_entrada bigint CHECK (monto_entrada > 0),
  ADD CONSTRAINT traspasos_destino_fk FOREIGN KEY (tenant_id, cuenta_destino_id) REFERENCES cuentas_tesoreria (tenant_id, id),
  ADD CONSTRAINT traspasos_entre_cuentas_check CHECK (
    (tipo = 'entre_cuentas') = (cuenta_destino_id IS NOT NULL AND monto_entrada IS NOT NULL AND moneda_salida IS NOT NULL AND moneda_entrada IS NOT NULL)
  );

-- Créditos en UF o en dólares. La tabla de amortización se calcula en la moneda de origen; `capital` del crédito es su
-- valor en pesos al desembolso. En cada cuota, capital, interés y cuota en pesos son una estimación al tipo de cambio
-- inicial hasta que se paga; al pagarla quedan: capital = valor registrado que se rebaja (el último ajustado),
-- interés = en pesos al valor del día, reajuste = diferencia del capital contra el valor del día, y cuota = lo pagado.
ALTER TABLE creditos_bancarios
  ADD COLUMN moneda text NOT NULL DEFAULT 'CLP' CHECK (moneda IN ('CLP', 'USD', 'CLF')),
  ADD COLUMN capital_origen numeric(18, 4) CHECK (capital_origen > 0),
  ADD COLUMN tipo_cambio numeric(18, 6) CHECK (tipo_cambio > 0),
  ADD CONSTRAINT creditos_moneda_check CHECK ((moneda = 'CLP') = (capital_origen IS NULL) AND (capital_origen IS NULL) = (tipo_cambio IS NULL));

-- El CHECK original (cuota = capital + interes) se busca por su definición: su nombre lo puso Postgres.
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'credito_cuotas'::regclass AND contype = 'c'
             AND pg_get_constraintdef(oid) LIKE '%cuota = (capital + interes)%' LOOP
    EXECUTE format('ALTER TABLE credito_cuotas DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE credito_cuotas
  ADD COLUMN capital_origen numeric(18, 4) CHECK (capital_origen >= 0),
  ADD COLUMN interes_origen numeric(18, 4) CHECK (interes_origen >= 0),
  ADD COLUMN cuota_origen numeric(18, 4) CHECK (cuota_origen >= 0),
  ADD COLUMN tipo_cambio numeric(18, 6) CHECK (tipo_cambio > 0),
  ADD COLUMN reajuste bigint NOT NULL DEFAULT 0,
  ADD CONSTRAINT credito_cuotas_reajuste_check CHECK (cuota = capital + interes + reajuste);

/* ----------------------------------------------------------------------------------------------- ajuste mensual */

-- Ajuste mensual de las diferencias de cambio no realizadas: una fila por período y empresa, como los ajustes IFRS. Las
-- partidas (jsonb) guardan lo calculado al registrar; el `ajuste` de las partidas de proveedores y créditos forma el
-- valor registrado de cada documento o crédito mientras su asiento siga vigente.
CREATE TABLE diferencias_cambio (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  periodo char(7) NOT NULL CHECK (periodo ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  fecha date NOT NULL,
  estado text NOT NULL DEFAULT 'registrado' CHECK (estado IN ('registrado')),
  partidas jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(partidas) = 'array'),
  total bigint NOT NULL DEFAULT 0,
  asiento_id uuid,
  registrado_por uuid REFERENCES usuarios(id),
  registrado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, periodo),
  FOREIGN KEY (tenant_id, asiento_id) REFERENCES asientos (tenant_id, id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tipos_cambio', 'diferencias_cambio'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON tipos_cambio, diferencias_cambio TO erpia_app;
