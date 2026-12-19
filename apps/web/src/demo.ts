/// <reference types="vite/client" />
/**
 * Cuentas de la empresa de demostración (npm run seed:demo) para entrar con un clic. Solo en desarrollo
 * (import.meta.env.DEV): el build de producción no trae el botón ni las claves.
 */
export const DEMO_HABILITADA = import.meta.env.DEV;
export const DEMO_DUENA = { email: 'duena@demo.erpia.test', password: 'demo-erpia-2026' };
export const DEMO_CAJERO = { email: 'cajero@demo.erpia.test', password: 'demo-erpia-2026' };
