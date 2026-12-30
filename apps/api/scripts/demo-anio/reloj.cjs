/* global Buffer, setInterval */
const fs = require('fs'); const D = Date; let d = 0; const b = Buffer.alloc(8); const f = fs.openSync('/reloj/desfase', 'r');
const leer = () => { fs.readSync(f, b, 0, 8, 0); d = Number(b.readBigInt64LE()) * 1000; }; leer(); setInterval(leer, 3).unref();
class F extends D { constructor(...a) { if (a.length) super(...a); else super(D.now() + d); } static now() { return D.now() + d; } }
Object.defineProperty(F, 'name', { value: 'Date' });
globalThis.Date = new Proxy(F, { apply: () => new F().toString() });
