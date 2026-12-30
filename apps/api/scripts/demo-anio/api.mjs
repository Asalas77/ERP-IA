import { createHmac, randomUUID } from 'node:crypto';
export const API = process.env.API_URL ?? 'http://127.0.0.1:3140/api';
const b = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
export function firmar(p, sec) { const x = `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ exp: 1893456000, ...p })}`; return `${x}.${createHmac('sha256', sec).update(x).digest('base64url')}`; }
export async function llamar(t, m, r, c) { const x = await fetch(API + r, { method: m, headers: { 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: c === undefined ? undefined : JSON.stringify(c) }); const s = await x.text(); return { e: x.status, c: s ? JSON.parse(s) : null }; }
export { randomUUID };
