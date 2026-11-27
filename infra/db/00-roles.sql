-- Rol con el que se conecta la API. No es dueño de las tablas ni tiene BYPASSRLS, así que queda sujeto a Row Level Security.
-- La clave sirve solo para desarrollo: en producción el rol se crea con una clave propia.
CREATE ROLE erpia_app LOGIN PASSWORD 'erpia_app';
