/// <reference types="vite/client" />
/**
 * Cuentas de la empresa de demostración (npm run seed:demo) para entrar con un clic. Aparecen en desarrollo y en una versión
 * compilada con VITE_DEMO=si, para revisar la app con datos de prueba. Sin eso, el build no trae el botón ni las claves: son
 * públicas, así que nunca se activa en una instalación con datos reales.
 */
export const DEMO_HABILITADA = import.meta.env.DEV || import.meta.env.VITE_DEMO === 'si';
/** La de seed-demo.mjs, o la que se dio al cargar la demo en ese servidor (DEMO_CLAVE). */
const CLAVE: string = import.meta.env.VITE_DEMO_CLAVE || 'demo-erpia-2026';
export const DEMO_DUENA = { email: 'duena@demo.erpia.test', password: CLAVE };
export const DEMO_CAJERO = { email: 'cajero@demo.erpia.test', password: CLAVE };
