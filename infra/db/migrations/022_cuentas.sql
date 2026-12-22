-- Cuentas: cambio obligatorio de contraseña e invitaciones con aceptación (ver apps/api/src/usuarios/usuarios.service.ts
-- y apps/api/src/auth/cuenta.service.ts).

-- La persona entra con una contraseña temporal (la definió quien la invitó o la generó un restablecimiento) y debe
-- cambiarla antes de usar el sistema. Mientras esté en true, la API solo atiende /auth/yo, /auth/cambiar-clave y el
-- cierre de sesión.
ALTER TABLE usuarios ADD COLUMN debe_cambiar_clave boolean NOT NULL DEFAULT false;

-- Invitación de una persona a una empresa. No da acceso hasta que la persona la acepta (entonces se crea la membresía).
-- Si el correo no tenía cuenta, la invitación crea la cuenta (crea_cuenta) y se acepta sola en el primer ingreso: quien
-- entra con la contraseña temporal es la persona invitada. Para quien invita, los dos casos se ven iguales.
CREATE TABLE invitaciones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  usuario_id uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  -- Nombre con que la invitó la empresa (el de la cuenta puede ser otro y no se le muestra a quien invita).
  nombre text NOT NULL,
  rol_id uuid NOT NULL,
  invitado_por uuid REFERENCES usuarios(id),
  crea_cuenta boolean NOT NULL DEFAULT false,
  estado text NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'aceptada', 'rechazada', 'cancelada')),
  creado_en timestamptz NOT NULL DEFAULT now(),
  respondido_en timestamptz,
  FOREIGN KEY (tenant_id, rol_id) REFERENCES roles (tenant_id, id) ON DELETE CASCADE
);

-- Una sola invitación pendiente por persona y empresa.
CREATE UNIQUE INDEX invitaciones_pendiente_unica ON invitaciones (tenant_id, usuario_id) WHERE estado = 'pendiente';
CREATE INDEX invitaciones_usuario ON invitaciones (usuario_id) WHERE estado = 'pendiente';

-- RLS con dos políticas (se suman): la empresa ve sus invitaciones (app.tenant_id) y la persona invitada ve las suyas
-- (app.usuario_id, que fija el código solo para las consultas de "mis invitaciones").
ALTER TABLE invitaciones ENABLE ROW LEVEL SECURITY;
ALTER TABLE invitaciones FORCE ROW LEVEL SECURITY;
CREATE POLICY aislamiento_tenant ON invitaciones
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY invitado ON invitaciones
  USING (usuario_id = NULLIF(current_setting('app.usuario_id', true), '')::uuid)
  WITH CHECK (usuario_id = NULLIF(current_setting('app.usuario_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON invitaciones TO erpia_app;
