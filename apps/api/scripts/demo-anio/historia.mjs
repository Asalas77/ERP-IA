// Un año de operación de las tres empresas de demo. Mueve el reloj que comparten la API y PostgreSQL, y usa solo la API.
import fs from 'node:fs'; import { llamar, firmar, randomUUID as uid } from './api.mjs';
const SEC = process.env.SEC, CLAVE = process.env.DEMO_CLAVE, HASTA = process.env.HASTA ?? '2026-12-30', DESDE = '2026-01-02';
/* reloj */
const fd = fs.openSync('/reloj/desfase', 'r+'), buf = Buffer.alloc(8); let ahora = 0;
const tz = (d) => { const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Santiago', timeZoneName: 'longOffset' }).formatToParts(d).find((x) => x.type === 'timeZoneName').value; return p.slice(3); };
const enChile = (f, min) => { const h = String(Math.floor(min / 60)).padStart(2, '0'), m = String(Math.floor(min % 60)).padStart(2, '0'); return Date.parse(`${f}T${h}:${m}:${String(Math.floor(min * 60 % 60)).padStart(2, '0')}${tz(new Date(`${f}T15:00:00Z`))}`); };
async function poner(ms) { if (ms <= ahora) return; ahora = ms; buf.writeBigInt64LE(BigInt(Math.floor((ms - Date.now()) / 1000))); fs.writeSync(fd, buf, 0, 8, 0); await new Promise((r) => setTimeout(r, 5)); }
/* azar fijo */
let sem = 20260102; const az = () => ((sem = (Math.imul(sem, 1664525) + 1013904223) >>> 0) / 4294967296);
const ent = (a, b) => a + Math.floor(az() * (b - a + 1)), de = (l) => l[Math.floor(az() * l.length)], si = (p) => az() < p;
const pesado = (l, w) => { let t = l.reduce((s, x) => s + w(x), 0) * az(); for (const x of l) if ((t -= w(x)) <= 0) return x; return l.at(-1); };
const mas = (f, n) => new Date(Date.parse(f + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const dow = (f) => new Date(f + 'T12:00:00Z').getUTCDay(), habil = (f) => { while ([0, 6].includes(dow(f))) f = mas(f, 1); return f; };
const FERIADOS = new Set(['2026-04-03', '2026-05-01', '2026-05-21', '2026-09-18', '2026-09-19', '2026-12-25']);
const fallas = new Map(); let n = 0;
async function pedir(t, m, r, c, suave) { n++; const x = await llamar(t, m, r, c); if (x.e < 400) return x.c; const k = `${m} ${r.replace(/[0-9a-f-]{36}/g, ':id')} ${x.e} ${JSON.stringify(x.c?.errores ?? x.c?.mensaje).slice(0, 170)}`; fallas.set(k, (fallas.get(k) ?? 0) + 1); if (suave) return null; throw new Error(k + ' ' + JSON.stringify(c).slice(0, 300)); }
const dv = (r) => { let s = 0, m = 2; for (const c of String(r).split('').reverse()) { s += c * m; m = m === 7 ? 2 : m + 1; } const d = 11 - (s % 11); return d === 11 ? '0' : d === 10 ? 'K' : String(d); };
const rut = (x) => `${x}-${dv(x)}`;
const { MINI, FERRE, RESTO, PLATOS, INSUMOS, RECETAS } = JSON.parse(fs.readFileSync(new URL('./catalogo.json', import.meta.url), 'utf8'));

/* temporadas: factor de venta por mes y día */
const MES = { mini: [1, .95, 1.02, .98, 1, .97, 1, 1.02, 1.28, 1.05, 1.08, 1.38], ferre: [1.05, .9, 1.08, 1, .92, .85, .85, .95, 1, 1.12, 1.18, 1.1], resto: [.92, .82, 1, 1, 1.08, .95, 1.02, 1, 1.32, 1.08, 1.12, 1.4] };
const DIA = { mini: [.85, .9, .92, .95, 1, 1.25, 1.2], ferre: [0, 1.05, 1, 1, 1, 1.1, .85], resto: [.95, 0, .75, .85, 1, 1.5, 1.6] };
const factor = (r, f) => MES[r][+f.slice(5, 7) - 1] * DIA[r][dow(f)] * (.94 + .16 * ((Date.parse(f) - Date.parse(DESDE)) / 314e8)) * (.85 + az() * .3);

const login = await pedir(null, 'POST', '/auth/login', { email: 'duena@demo.erpia.test', password: CLAVE });
const pl = JSON.parse(Buffer.from(login.accessToken.split('.')[1], 'base64url')); const token = (p, tid) => firmar({ sub: p.sub, tid, tv: p.tv, fam: p.fam }, SEC);
const yo = await pedir(login.accessToken, 'GET', '/auth/yo');
const E = {};
for (const [r, nom] of [['mini', 'Minimarket'], ['ferre', 'Ferreter'], ['resto', 'Restaurante']]) { const x = yo.empresas.find((e) => e.razonSocial.includes(nom)); E[r] = { r, tid: x.id, t: token(pl, x.id), pagos: [], tarjetas: {}, banco: [], saldo: 0, prov: {}, folio: 4000 + ent(1, 900), clientes: [], cobrar: [] }; }

async function persona(e, nombre, rol) {
  const email = `${nombre.normalize('NFD').replace(/[^\w ]/g, '').toLowerCase().replace(/ /g, '.')}@demo.erpia.test`, k = uid() + 'aA1';
  const rolId = (await pedir(e.t, 'GET', '/roles')).find((x) => x.nombre === rol).id;
  await pedir(e.t, 'POST', '/usuarios', { nombre, email, password: k + 't', rolId });
  let l = await pedir(null, 'POST', '/auth/login', { email, password: k + 't' }); await pedir(l.accessToken, 'POST', '/auth/cambiar-clave', { actual: k + 't', nueva: k });
  l = await pedir(null, 'POST', '/auth/login', { email, password: k }); const p = JSON.parse(Buffer.from(l.accessToken.split('.')[1], 'base64url')); return { nombre, id: p.sub, t: token(p, e.tid) };
}
const cargar = async (e) => { const v = e.p; e.p = new Map((await pedir(e.t, 'GET', '/productos?limite=200')).datos.map((p) => [p.nombre, { ...p, peso: v?.get(p.nombre)?.peso, costoNeto: v?.get(p.nombre)?.costoNeto }])); };
async function proveedor(e, nombre, giro, cat) { const p = await pedir(e.t, 'POST', '/proveedores', { rut: rut(ent(76000000, 77990000)), razonSocial: nombre, giro, direccion: 'Camino Industrial ' + ent(100, 9000), comuna: de(['Quilicura', 'Pudahuel', 'San Bernardo', 'Renca']), ciudad: 'Santiago' }); e.prov[cat] = { id: p.id, nombre }; }
const costo = (p) => Math.round((p.costoNeto ?? p.precio * .555) * (.98 + az() * .05));

async function preparar(e, lista) {
  const cats = await pedir(e.t, 'GET', '/categorias'); e.suc = (await pedir(e.t, 'GET', '/sucursales')).map((s) => ({ ...s, stock: new Map() })); await cargar(e);
  for (const [nombre, cat, precio, codigo, tipo, unidad, peso, extra = {}] of lista) {
    let p = e.p.get(nombre);
    if (!p) p = await pedir(e.t, 'POST', '/productos', { nombre, categoriaId: cats.find((c) => c.nombre === cat)?.id, precio, tipo, unidad, codigosBarra: codigo ? [codigo] : [], stockMinimo: Math.ceil(peso * 1.2), costo: Math.round(precio * .6), ...extra });
  }
  await cargar(e); for (const [nombre, , , , , , peso] of lista) if (e.p.get(nombre)) e.p.get(nombre).peso = peso;
  e.banco1 = (await pedir(e.t, 'GET', '/tesoreria/cuentas')).datos[0].id; e.gasto = Object.fromEntries((await pedir(e.t, 'GET', '/categorias-gasto')).map((g) => [g.nombre, g.id])); e.clase = Object.fromEntries((await pedir(e.t, 'GET', '/activos/clases')).map((g) => [g.codigo, g.id]));
  await pedir(e.t, 'POST', '/contabilidad/cuentas', { codigo: '6.1.01.050', nombre: 'Remuneraciones', tipo: 'gasto', imputable: true }, true);
  const plan = await pedir(e.t, 'GET', '/contabilidad/cuentas'); e.cta = {}; const rec = (l) => { for (const c of l) { e.cta[c.codigo] = c.id; if (c.hijas ?? c.hijos) rec(c.hijas ?? c.hijos); } }; rec(plan.datos ?? plan);
}
/* compras */
async function compra(e, f, cat, tipo, lineas, o = {}) {
  const pr = e.prov[cat]; const c = await pedir(e.t, 'POST', '/compras', { proveedorId: pr.id, tipo, folio: (e.folio += ent(3, 40)), fechaEmision: f, fechaVencimiento: mas(f, o.dias ?? 30), sucursalId: o.suc ?? e.suc[0].id, lineas, ...(o.orden ? { ordenCompraId: o.orden } : {}), ...(o.ila ? { impuestoCosto: o.ila } : {}) }, true);
  if (!c) return; let x = c; if (c.estado !== 'aceptada') x = await pedir(e.t, 'POST', `/compras/${c.id}/aceptar`, {}, true); if (!x) return;
  const d = await pedir(e.t, 'GET', `/compras/${c.id}`); e.pagos.push({ id: c.id, prov: pr, monto: d.saldo ?? d.totales?.total ?? d.total, dia: habil(mas(f, o.dias ?? 30)) });
}
async function reponer(e, f, s, cat, prods, semanas) {
  const mult = MES[e.r][+f.slice(5, 7) - 1]; const l = [];
  for (const p of prods) { const hay = s.stock.get(p.id) ?? 0, meta = p.peso * semanas * mult; if (hay < meta * .55) { let q = Math.ceil(meta - hay); if (q < 1) continue; l.push({ p, q, c: costo(p) }); } }
  if (!l.length) return;
  const linea = ({ p, q, c }) => ({ descripcion: p.nombre, productoId: p.id, cantidad: q, costoUnitario: c, ...(p.controlLotes ? { lotes: [{ codigo: `L-${f.slice(5).replace('-', '')}${ent(10, 99)}`, vencimiento: mas(f, ent(18, 32)), cantidad: q }] } : {}) });
  const ila = Math.round(l.filter((x) => x.p.codigoImpuestoAdicional).reduce((t, x) => t + x.q * x.c, 0) * .205);
  if (si(.55) && !l.some((x) => x.p.controlLotes) && !ila) {
    const oc = await pedir(e.t, 'POST', '/ordenes-compra', { proveedorId: e.prov[cat].id, sucursalId: s.id, fechaEntrega: f, lineas: l.map((x) => ({ productoId: x.p.id, cantidad: x.q, costoUnitario: x.c })) });
    if (oc.estado === 'por_aprobar') await pedir(e.t, 'POST', `/ordenes-compra/${oc.id}/aprobar`, {});
    await pedir(e.t, 'POST', `/ordenes-compra/${oc.id}/recepciones`, { documento: `Guía ${ent(1000, 9000)}`, lineas: l.map((x) => ({ productoId: x.p.id, cantidad: x.q })) });
    await compra(e, f, cat, 'factura', l.map(linea), { orden: oc.id, suc: s.id });
  } else await compra(e, f, cat, 'factura', l.map(linea), { suc: s.id, ila });
  for (const x of l) s.stock.set(x.p.id, (s.stock.get(x.p.id) ?? 0) + x.q);
}
/* ventas */
const cinco = (n) => { const r = n % 10; return r <= 5 ? n - r : n + 10 - r; };
async function vender(e, v, c, s, lineas, o = {}) {
  const cuerpo = (total) => { const con = total + (o.propina ? Math.round(total * .1 / 10) * 10 : 0), m = o.medio ?? pesado([['debito', .5], ['efectivo', .3], ['credito', .2]], (x) => x[1])[0], ef = cinco(con); return { id: uid(), cajaId: c.id, lineas, totalMostrado: total, ...(o.propina ? { propina: con - total } : {}), ...(o.extra ?? {}), pagos: o.credito ? [] : [m === 'efectivo' ? { medio: m, monto: ef, recibido: Math.max(ef, Math.ceil(ef / 10000) * 10000) } : { medio: m, monto: con }] }; };
  let x = await llamar(v.t, 'POST', '/ventas', cuerpo(20)); n++; if (x.c?.codigo === 'total_cambio') { const k = cuerpo(x.c.total); x = { c: await pedir(v.t, 'POST', '/ventas', k, true) }; if (x.c && !o.credito && k.pagos[0].medio !== 'efectivo') e.hoyT = (e.hoyT ?? 0) + k.pagos[0].monto; } else if (x.e >= 400) { const kk = `venta ${x.e} ${JSON.stringify(x.c).slice(0, 200)}`; fallas.set(kk, (fallas.get(kk) ?? 0) + 1); return null; }
  return x.c;
}
const cartola = (e, f, glosa, monto) => e.banco.push({ f, glosa, monto });
async function abrir(e, v, c) { await pedir(v.t, 'POST', `/cajas/${c.id}/turnos`, { fondoInicial: 50000 }); c.turno = (await pedir(e.t, 'GET', `/cajas/${c.id}/turno`)).turno.id; }
async function cerrar(e, v, c, f) {
  let t = (await pedir(e.t, 'GET', `/cajas/${c.id}/turno`)).turno; const dep = Math.floor((t.esperado.efectivo - 50000) / 1000) * 1000;
  if (dep > 15000) { await pedir(e.t, 'POST', `/turnos/${t.id}/movimientos`, { tipo: 'retiro', monto: dep, motivo: 'Depósito al banco' }); cartola(e, habil(mas(f, 1)), 'DEPOSITO EFECTIVO SUCURSAL', dep); t = (await pedir(e.t, 'GET', `/cajas/${c.id}/turno`)).turno; }
  const d = { ...t.esperado }; if (si(.12)) d.efectivo = Math.max(0, d.efectivo + de([-2000, -1000, -500, 500, 1000, -100, 10])); await pedir(v.t, 'POST', `/turnos/${t.id}/cerrar`, { declarado: d });
}
function abonos(e, f) { if (e.hoyT) { cartola(e, habil(mas(f, 1)), 'ABONO TRANSBANK REDCOMPRA', Math.round(e.hoyT * .9845)); e.hoyT = 0; } }
/* oficina */
async function pagar(e, f) {
  for (const p of e.pagos.filter((x) => x.dia <= f)) { const r = await pedir(e.t, 'POST', '/pagos-proveedores', { proveedorId: p.prov.id, fecha: f, medio: 'transferencia', cuentaTesoreriaId: e.banco1, aplicaciones: [{ compraId: p.id, monto: p.monto }] }, true); if (r) cartola(e, f, `TRANSF A ${p.prov.nombre.toUpperCase()}`, -p.monto); }
  e.pagos = e.pagos.filter((x) => x.dia > f);
}
async function conciliar(e, f) {
  const l = e.banco.filter((x) => x.f <= f).sort((a, b) => (a.f < b.f ? -1 : 1)); if (!l.length) return; e.banco = e.banco.filter((x) => x.f > f);
  const dm = (x) => x.split('-').reverse().join('-'); const filas = [['Fecha', 'Descripción', 'Cargos', 'Abonos', 'Saldo'], ...l.map((x) => { e.saldo += x.monto; return [dm(x.f), x.glosa, x.monto < 0 ? String(-x.monto) : '', x.monto > 0 ? String(x.monto) : '', String(e.saldo)]; })];
  await pedir(e.t, 'POST', `/tesoreria/cuentas/${e.banco1}/cartolas`, { nombreArchivo: `cartola-${f}.csv`, filas }, true);
  const todos = async (q) => (await pedir(e.t, 'GET', `/tesoreria/cuentas/${e.banco1}/movimientos?limite=500&${q}`)).datos;
  const ids = (await todos('estado=propuesto')).map((m) => m.conciliacion.id); if (ids.length) await pedir(e.t, 'POST', '/tesoreria/conciliaciones/confirmar', { ids }, true);
  const CTA = [[/REMUNERACIONES/, '2.1.03.003'], [/COMISION MANTENCION/, '6.1.03.001'], [/APORTE/, '3.1.01.001']];
  for (const m of await todos('estado=pendiente')) { const c = CTA.find(([x]) => x.test(m.glosa)); if (c) await pedir(e.t, 'POST', `/tesoreria/movimientos/${m.id}/conciliar`, { cuentaId: e.cta[c[1]], glosa: m.glosa, aprender: true }, true); else if (/F29/.test(m.glosa)) await pedir(e.t, 'POST', `/tesoreria/movimientos/${m.id}/ignorar`, { motivo: 'Ya quedó registrado al pagar el F29' }, true); }
}
async function f29(e, f) {
  const per = mas(f.slice(0, 8) + '01', -1).slice(0, 7); const d = await pedir(e.t, 'POST', `/impuestos/f29/${per}/calcular`, {}, true); if (!d) return;
  const p = await pedir(e.t, 'POST', `/impuestos/f29/${per}/presentar`, { folio: ent(7e9, 8e9), fecha: f }, true); if (!p) return; const monto = p.totalAPagar ?? p.lineas?.find((l) => l.codigo === 91)?.monto ?? 0;
  if (monto > 0 && (await pedir(e.t, 'POST', `/impuestos/f29/${per}/pagar`, { fecha: f, monto, cuentaTesoreriaId: e.banco1 }, true))) cartola(e, f, 'PAGO IMPUESTOS SII F29', -monto);
}
const FIJOS = { mini: { arr: 620000, luz: 145000, sueldo: 1380000 }, ferre: { arr: 650000, luz: 88000, sueldo: 1620000 }, resto: { arr: 950000, luz: 265000, sueldo: 3050000 } };
async function oficina(e, f) {
  const d = +f.slice(8), k = FIJOS[e.r], g = (nom, desc, m, cat, tipo = 'factura', dias = 7) => compra(e, f, cat, tipo, [{ descripcion: desc, categoriaGastoId: e.gasto[nom], cantidad: 1, costoUnitario: Math.round(m) }], { dias });
  const mes = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'][+f.slice(5, 7) - 1];
  if (d === 5) await g('Arriendo', `Arriendo del local, ${mes}`, k.arr, 'arriendo');
  if (d === 12) await g('Servicios básicos', `Luz y agua, ${mes}`, k.luz * (.85 + az() * .35), 'servicios');
  if (d === 15) await g('Servicios básicos', `Internet y telefonía, ${mes}`, 38990, 'telefonia');
  if (d === 26) await g('Honorarios', `Asesoría contable, ${mes}`, 130000, 'contador', 'boleta_honorarios');
  if (d === 8 && [2, 4, 8, 11].includes(+f.slice(5, 7) - 1)) await g('Publicidad', 'Campaña en redes sociales', ent(60, 160) * 1000, 'publicidad');
  if (d === 17 && si(.35)) await g('Mantención y reparaciones', de(['Reparación de refrigerador', 'Mantención eléctrica', 'Gasfitería del baño', 'Cambio de cerradura']), ent(35, 140) * 1000, 'mantencion');
  if (d === 28) { const s = Math.round(k.sueldo * (1 + (+f.slice(5, 7) > 6 ? .04 : 0)) * ([9, 12].includes(+f.slice(5, 7)) ? 1.12 : 1) / 1000) * 1000; const l = (a, debe, haber) => ({ cuentaId: e.cta[a], debe, haber }); await pedir(e.t, 'POST', '/contabilidad/asientos', { fecha: f, glosa: `Remuneraciones y leyes sociales, ${mes}`, lineas: [l('6.1.01.050', s, 0), l('2.1.03.003', 0, s)] }, true); cartola(e, habil(mas(f, 1)), 'PAGO REMUNERACIONES', -s); cartola(e, f, 'COMISION MANTENCION CTA CTE', -7900); }
  if (d === 19) await f29(e, f); await pagar(e, f); if (dow(f) === 1 || f === HASTA) await conciliar(e, f);
  if (d === 27 && f > '2026-02') { const p = mas(f.slice(0, 8) + '01', -1); await pedir(e.t, 'POST', `/contabilidad/periodos/${p.slice(0, 4)}/${+p.slice(5, 7)}/cerrar`, {}, true); }
}
export { E, poner, enChile, az, ent, de, si, pesado, mas, dow, habil, FERIADOS, fallas, pedir, rut, MINI, FERRE, RESTO, PLATOS, INSUMOS, RECETAS, MES, factor, persona, cargar, proveedor, preparar, compra, reponer, vender, abrir, cerrar, abonos, oficina, cartola, DESDE, HASTA, uid, costo, cinco };
export const cuenta = () => n;
