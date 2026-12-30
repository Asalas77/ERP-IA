// Fotos y logos sobre el año ya generado.
import fs from 'node:fs'; import { E, pedir, cargar } from './historia.mjs';
const D = '/fotos/', cr = JSON.parse(fs.readFileSync(D + 'creditos.json', 'utf8')); let n = 0;
for (const [r, e] of Object.entries(E)) { await cargar(e); for (const p of e.p.values()) { const f = cr.find((x) => x.producto === p.nombre); if (f && !p.foto && !(r === 'resto' && p.categoria?.nombre === 'Insumos')) { await pedir(e.t, 'PUT', `/productos/${p.id}/foto`, { archivoBase64: fs.readFileSync(D + f.archivo).toString('base64') }); n++; } }
  await pedir(e.t, 'PUT', '/empresa/marca/logo', { archivoBase64: fs.readFileSync(`/a/logo-${r}.png`).toString('base64') }, true); await pedir(e.t, 'PATCH', '/empresa/marca', { telefono: '+56 2 5555 0000', pie: { mini: 'Gracias por comprar en tu barrio.', ferre: 'Lunes a viernes de 9 a 19 h, sábado hasta las 14 h.', resto: 'Reservas por teléfono. Lunes cerrado.' }[r] }, true) ; }
console.log(n, 'fotos');
