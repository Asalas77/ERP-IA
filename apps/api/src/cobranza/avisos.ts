import { formatearPesos } from '@erpia/dominio';
import { textoAHtml, tablaHtml } from '../correo/html';
import { fechaCorta, textoAtraso } from '../correo/pdf/documentos';
import { nombreEmpresa } from '../correo/documentos';
import { completar, enUnaLinea, type TextoCorreo } from '../correo/plantillas';
import type { Q } from '../comun/db.service';
import { diasEntre, hoyEnChile, proximaHoraEnChile } from '../comun/fechas';
import { parametros } from '../parametros/parametros';
import { saldosAFavor } from './credito';

/**
 * A quién corresponde avisarle hoy y qué se le dice. Cada factura pasa por niveles según sus días desde el vencimiento; un
 * cliente recibe un solo correo, el del nivel más alto entre las facturas que todavía no se avisan en el suyo.
 */

export const VARIABLES_AVISO = ['cliente', 'empresa', 'facturas', 'saldo', 'vencido', 'dias'];
/** Los avisos automáticos salen entre estas horas de Chile, de lunes a viernes. La app no conoce los feriados. */
const [DESDE_HORA, HASTA_HORA] = [8, 20];

function diaYHora(instante: Date): { dia: string; hora: number } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/Santiago', hourCycle: 'h23', weekday: 'short', hour: '2-digit' }).formatToParts(instante).map((x) => [x.type, x.value]),
  );
  return { dia: p.weekday, hora: Number(p.hour) };
}
const habil = (dia: string) => dia !== 'Sat' && dia !== 'Sun';

export function enHorarioDeAviso(instante: Date): boolean {
  const { dia, hora } = diaYHora(instante);
  return habil(dia) && hora >= DESDE_HORA && hora < HASTA_HORA;
}

/** Próximo día hábil, después de `desde`, en que en Chile son las `hora`:00. */
export function proximoEnvio(hora: number, desde: Date = new Date()): Date {
  let instante = proximaHoraEnChile(hora, desde);
  while (!habil(diaYHora(instante).dia)) instante = proximaHoraEnChile(hora, instante);
  return instante;
}

export interface Nivel {
  id: string;
  orden: number;
  nombre: string;
  dias: number;
  asunto: string;
  mensaje: string;
  activo: boolean;
}

export async function nivelesDe(q: Q): Promise<Nivel[]> {
  const filas = await q<Nivel>(`SELECT id, orden, nombre, dias, asunto, mensaje, activo FROM cobranza_niveles WHERE NOT eliminado ORDER BY dias`);
  return filas.map((n) => ({ id: n.id, orden: Number(n.orden), nombre: n.nombre, dias: Number(n.dias), asunto: n.asunto, mensaje: n.mensaje, activo: n.activo }));
}

export interface FacturaAvisable {
  ventaId: string;
  numero: number;
  folio: number | null;
  vence: string;
  saldo: number;
  /** Negativo si todavía no vence. */
  diasAtraso: number;
}
interface CuentaAvisable {
  facturas: FacturaAvisable[];
  /** Lo que el cliente tiene a favor y no alcanza a cubrir otra factura. */
  aFavor: number;
}

/**
 * Lo que se le puede cobrar a cada cliente: sus ventas a crédito con saldo, menos las cedidas al factoring y las que ya cubre su
 * saldo a favor, que se cuenta desde la que vence primero.
 */
async function cuentasAvisables(q: Q, hoy: string, clienteIds: string[] | null): Promise<Map<string, CuentaAvisable>> {
  const filas = await q<{ id: string; cliente_id: string; numero: string; saldo: string; vence: string; moneda: string; folio: string | null }>(
    `SELECT v.id, v.cliente_id, v.numero, v.saldo, v.vencimiento::text AS vence, v.moneda, d.folio FROM ventas v LEFT JOIN documentos d ON d.venta_id = v.id
      WHERE v.condicion = 'credito' AND v.estado = 'pagada' AND v.estado_cobro = 'pendiente' AND v.saldo > 0 AND v.cliente_id IS NOT NULL
        AND ($1::uuid[] IS NULL OR v.cliente_id = ANY($1::uuid[]))
        AND NOT EXISTS (SELECT 1 FROM cesiones ce WHERE ce.venta_id = v.id AND ce.estado = 'vigente')
      ORDER BY v.vencimiento, v.numero`,
    [clienteIds],
  );
  const favor = await saldosAFavor(q, [...new Set(filas.map((f) => f.cliente_id))]);
  const cuentas = new Map<string, CuentaAvisable>();
  const agotado = new Set<string>();
  for (const f of filas) {
    let c = cuentas.get(f.cliente_id);
    if (!c) cuentas.set(f.cliente_id, (c = { facturas: [], aFavor: favor.get(f.cliente_id) ?? 0 }));
    const saldo = Number(f.saldo);
    // Los anticipos son en pesos: no pagan una factura en otra moneda.
    if (f.moneda === 'CLP' && !agotado.has(f.cliente_id)) {
      if (c.aFavor >= saldo) {
        c.aFavor -= saldo;
        continue;
      }
      agotado.add(f.cliente_id);
    }
    c.facturas.push({ ventaId: f.id, numero: Number(f.numero), folio: f.folio === null ? null : Number(f.folio), vence: f.vence, saldo, diasAtraso: diasEntre(f.vence, hoy) });
  }
  return cuentas;
}

const suma = (fs: { saldo: number }[]) => fs.reduce((t, f) => t + f.saldo, 0);
/** Qué facturas van en un aviso: después de vencer, todas las vencidas; antes, las que vencen dentro de esos días. */
const facturasDelNivel = (fs: FacturaAvisable[], dias: number) => fs.filter((f) => (dias < 0 ? f.diasAtraso <= 0 && f.diasAtraso >= dias : f.diasAtraso > 0 || f.diasAtraso >= dias));

export interface Propuesta {
  cliente: { id: string; razonSocial: string; email: string | null };
  nivel: Nivel;
  facturas: (FacturaAvisable & { nueva: boolean })[];
  total: number;
  /** Por qué no se le puede avisar ahora. */
  impedimento: string | null;
  /** El único impedimento es que se le avisó hace poco: una persona puede confirmarlo. */
  seguido: boolean;
  ultimoAviso: string | null;
}

/** Los avisos que corresponden hoy, de todos los clientes o de algunos. */
export async function proponerAvisos(q: Q, clienteIds: string[] | null = null, hoy = hoyEnChile()): Promise<Propuesta[]> {
  const niveles = (await nivelesDe(q)).filter((n) => n.activo);
  const cuentas = await cuentasAvisables(q, hoy, clienteIds);
  if (!niveles.length || !cuentas.size) return [];
  const avisadas = new Map<string, { nivelId: string; dias: number }[]>();
  for (const f of await q<{ venta_id: string; nivel_id: string; dias: number }>(
    `SELECT f.venta_id, a.nivel_id, n.dias FROM cobranza_aviso_facturas f JOIN cobranza_avisos a ON a.id = f.aviso_id JOIN cobranza_niveles n ON n.id = a.nivel_id JOIN correos_enviados co ON co.id = a.correo_id
      WHERE co.estado IN ('pendiente', 'enviado') AND a.cliente_id = ANY($1::uuid[])`,
    [[...cuentas.keys()]],
  )) avisadas.set(f.venta_id, [...(avisadas.get(f.venta_id) ?? []), { nivelId: f.nivel_id, dias: Number(f.dias) }]);
  // La que ya fue en un aviso más severo no vuelve a uno anterior.
  const avisada = (ventaId: string, n: Nivel) => avisadas.get(ventaId)?.some((a) => a.nivelId === n.id || a.dias > n.dias) ?? false;
  const clientes = new Map(
    (
      await q<{ id: string; razon_social: string; email: string | null; sin_avisos: boolean; ultimo: Date | null }>(
        `SELECT c.id, c.razon_social, c.sin_avisos,
                COALESCE((SELECT k.correo FROM contactos k WHERE k.cliente_id = c.id AND k.activo AND k.correo IS NOT NULL AND 'cobranza' = ANY(k.usos) ORDER BY k.orden LIMIT 1), c.correo_cobranza, c.email) AS email,
                (SELECT max(COALESCE(co.enviado_en, a.creado_en)) FROM cobranza_avisos a JOIN correos_enviados co ON co.id = a.correo_id WHERE a.cliente_id = c.id AND co.estado IN ('pendiente', 'enviado')) AS ultimo
           FROM clientes c WHERE c.id = ANY($1::uuid[])`,
        [[...cuentas.keys()]],
      )
    ).map((c) => [c.id, c]),
  );
  const { cobranzaDiasEntreAvisos: minimo } = await parametros(q);

  const propuestas: Propuesta[] = [];
  for (const [clienteId, cuenta] of cuentas) {
    const c = clientes.get(clienteId);
    if (!c) continue;
    /** El nivel que le toca hoy. Una vencida que aún no llega al primer aviso de atraso no recibe el de «por vencer». */
    const suyo = (f: FacturaAvisable) => {
      const n = niveles.filter((x) => x.dias <= f.diasAtraso).at(-1);
      return n && n.dias < 0 && f.diasAtraso > 0 ? undefined : n;
    };
    const porAvisar = cuenta.facturas.filter((f) => {
      const n = suyo(f);
      return n && !avisada(f.ventaId, n);
    });
    if (!porAvisar.length) continue;
    const nivel = porAvisar.map((f) => suyo(f)!).reduce((a, b) => (b.dias > a.dias ? b : a));
    const nuevas = new Set(porAvisar.filter((f) => suyo(f)!.id === nivel.id).map((f) => f.ventaId));
    const facturas = facturasDelNivel(cuenta.facturas, nivel.dias).map((f) => ({ ...f, nueva: nuevas.has(f.ventaId) }));
    const hace = c.ultimo ? diasEntre(hoyEnChile(new Date(c.ultimo)), hoy) : null;
    const seguido = hace !== null && hace < minimo;
    const fijo = c.sin_avisos ? 'Pidió no recibir avisos' : !c.email ? 'No tiene un correo en su ficha' : null;
    propuestas.push({
      cliente: { id: clienteId, razonSocial: c.razon_social, email: c.email },
      nivel, facturas, total: suma(facturas),
      impedimento: fijo ?? (seguido ? `Se le avisó ${hace === 0 ? 'hoy' : hace === 1 ? 'ayer' : `hace ${hace} días`}: deben pasar al menos ${minimo}` : null),
      seguido: !fijo && seguido,
      ultimoAviso: c.ultimo ? new Date(c.ultimo).toISOString() : null,
    });
  }
  return propuestas.sort((a, b) => b.nivel.dias - a.nivel.dias || b.total - a.total);
}

const nombreFactura = (f: { numero: number; folio: number | null }) => (f.folio === null ? `Venta N° ${f.numero}` : `Factura N° ${f.folio}`);

/** El correo de un aviso, en texto y en HTML. Los datos del cliente y los textos de la empresa van escapados. */
export function redactarAviso(
  nivel: TextoCorreo & { dias: number },
  d: { cliente: string; empresa: string; facturas: FacturaAvisable[]; todas: FacturaAvisable[]; aFavor: number },
): { asunto: string; mensaje: string; html: string } {
  // Antes de vencer, los días que faltan para la primera; después, los de la más atrasada.
  const dias = Math.abs(Math.max(...d.facturas.map((f) => f.diasAtraso)));
  const valores: Record<string, string> = {
    cliente: d.cliente, empresa: d.empresa, saldo: formatearPesos(suma(d.todas)), vencido: formatearPesos(suma(d.todas.filter((f) => f.diasAtraso > 0))), dias: String(dias),
  };
  const favor = d.aFavor > 0 ? `Tienes ${formatearPesos(d.aFavor)} a tu favor, que todavía no están descontados.` : '';
  const total = formatearPesos(suma(d.facturas));
  const texto = [...d.facturas.map((f) => `- ${nombreFactura(f)}: ${formatearPesos(f.saldo)}, ${f.diasAtraso > 0 ? 'venció' : 'vence'} el ${fechaCorta(f.vence)}`), `Total: ${total}`, favor].filter(Boolean).join('\n');
  const tabla =
    tablaHtml(['Documento', 'Vencimiento', 'Saldo'], [...d.facturas.map((f) => [nombreFactura(f), `${fechaCorta(f.vence)} (${textoAtraso(f.diasAtraso)})`, formatearPesos(f.saldo)]), ['Total', '', total]], [2]) +
    (favor && `<p style="margin:8px 0 0;">${textoAHtml(favor)}</p>`);
  const cuantas = `${d.facturas.length} ${d.facturas.length === 1 ? 'factura' : 'facturas'}`;
  return {
    asunto: enUnaLinea(completar(nivel.asunto, (v) => (v === 'facturas' ? cuantas : valores[v]))).slice(0, 300),
    mensaje: completar(nivel.mensaje, (v) => (v === 'facturas' ? texto : valores[v])),
    html: completar(nivel.mensaje, (v) => (v === 'facturas' ? tabla : valores[v] === undefined ? undefined : textoAHtml(valores[v])), textoAHtml),
  };
}

/** El aviso de una propuesta, tal como quedará en la cola. */
export async function redactarPropuesta(q: Q, tenantId: string, p: Propuesta) {
  const cuenta = (await cuentasAvisables(q, hoyEnChile(), [p.cliente.id])).get(p.cliente.id)!;
  return redactarAviso(p.nivel, { cliente: p.cliente.razonSocial, empresa: await nombreEmpresa(q, tenantId), facturas: p.facturas, todas: cuenta.facturas, aFavor: cuenta.aFavor });
}

/**
 * Justo antes de enviar un aviso, mira la deuda otra vez: saca lo que ya se pagó y vuelve a escribir el correo con los montos de
 * ahora. Si se pagó lo que lo motivó, o el cliente ya no quiere avisos, dice por qué no sale.
 */
export async function revisarAviso(q: Q, tenantId: string, correoId: string): Promise<{ motivo: string } | { asunto: string; mensaje: string; html: string }> {
  const [a] = await q<{ id: string; cliente_id: string; razon_social: string; sin_avisos: boolean; dias: number; asunto: string; mensaje: string }>(
    `SELECT a.id, a.cliente_id, c.razon_social, c.sin_avisos, n.dias, n.asunto, n.mensaje FROM cobranza_avisos a JOIN clientes c ON c.id = a.cliente_id JOIN cobranza_niveles n ON n.id = a.nivel_id WHERE a.correo_id = $1`,
    [correoId],
  );
  if (!a) return { motivo: 'El aviso ya no existe' };
  if (a.sin_avisos) return { motivo: 'No se envió: el cliente pidió no recibir avisos' };
  const cuenta = (await cuentasAvisables(q, hoyEnChile(), [a.cliente_id])).get(a.cliente_id);
  const suyas = await q<{ venta_id: string; nueva: boolean }>(`SELECT venta_id, nueva FROM cobranza_aviso_facturas WHERE aviso_id = $1`, [a.id]);
  const nuevas = new Map(suyas.map((f) => [f.venta_id, f.nueva]));
  const facturas = (cuenta?.facturas ?? []).filter((f) => nuevas.has(f.ventaId));
  if (!facturas.some((f) => nuevas.get(f.ventaId))) return { motivo: 'No se envió: lo que se avisaba ya no está pendiente' };
  await q(`DELETE FROM cobranza_aviso_facturas WHERE aviso_id = $1 AND NOT (venta_id = ANY($2::uuid[]))`, [a.id, facturas.map((f) => f.ventaId)]);
  await q(`UPDATE cobranza_aviso_facturas f SET saldo = x.saldo FROM jsonb_to_recordset($2::jsonb) AS x("ventaId" uuid, saldo bigint) WHERE f.aviso_id = $1 AND f.venta_id = x."ventaId"`, [a.id, JSON.stringify(facturas)]);
  await q(`UPDATE cobranza_avisos SET total = $2 WHERE id = $1`, [a.id, suma(facturas)]);
  return redactarAviso(
    { asunto: a.asunto, mensaje: a.mensaje, dias: Number(a.dias) }, { cliente: a.razon_social, empresa: await nombreEmpresa(q, tenantId), facturas, todas: cuenta!.facturas, aFavor: cuenta!.aFavor },
  );
}
