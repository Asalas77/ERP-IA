# Un año de datos para la demo

Hace que las tres empresas de la demo vivan 2026 día por día, usando solo la API: caja, ventas, compras, pagos, banco, impuestos y cierres. No escribe directo en la base, así que stock y contabilidad cuadran. Tarda unos 35 minutos.

1. `Dockerfile.db` es un PostgreSQL cuya hora se puede mover (`reloj.c`); `reloj.cjs` hace lo mismo con la API (`NODE_OPTIONS=--require`). Los dos leen el desfase, en segundos, de `/reloj/desfase`, en un volumen compartido, que se escribe con `poner.cjs`.
2. Con el reloj en el 2 de enero: migraciones y `seed-demo.mjs`.
3. `anio.mjs` genera el año hasta `HASTA`. Pide `SEC` (el `JWT_ACCESS_SECRET` de esa API), `DEMO_CLAVE` y `API_URL`.
4. `acabado.mjs` agrega las fotos de `fotos-demo` y los logos.

Solo para una instalación desechable: nunca contra una con datos reales.
