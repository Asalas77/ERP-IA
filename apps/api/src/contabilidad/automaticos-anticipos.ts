import type { Borrador, Contexto } from './automaticos';

/** Cuenta desde donde sale (o a donde entra) el dinero de una devolución: la del banco indicado, o la caja si es en efectivo. */
const dineroDe = (u: { cuenta_id: string | null }) => (u.cuenta_id ? { cuentaId: u.cuenta_id } : ('caja' as const));

/**
 * Uso del saldo a favor de un cliente. Aplicado a ventas: Debe anticipos de clientes / Haber clientes. Devuelto en dinero:
 * Debe anticipos de clientes / Haber el banco o la caja.
 */
export async function deUsoAnticipoCliente(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [u] = await ctx.q<{ numero: string; tipo: string; fecha: string; monto: string; cliente_id: string; razon_social: string; cuenta_id: string | null }>(
    `SELECT u.numero, u.tipo, u.fecha::text AS fecha, u.monto, u.cliente_id, c.razon_social, ct.cuenta_id
       FROM usos_anticipo_cliente u JOIN clientes c ON c.id = u.cliente_id LEFT JOIN cuentas_tesoreria ct ON ct.id = u.cuenta_tesoreria_id
      WHERE u.id = $1 AND u.estado = 'vigente'`,
    [id],
  );
  if (!u) return null;
  const cliente = { auxiliarTipo: 'cliente' as const, auxiliarId: u.cliente_id };
  const aplicado = u.tipo === 'aplicacion';
  const p = ctx.partida();
  await p.debe('anticipos_clientes', Number(u.monto), cliente);
  if (aplicado) await p.haber('clientes', Number(u.monto), cliente);
  else await p.haber(dineroDe(u), Number(u.monto));
  return { fecha: u.fecha, glosa: `Saldo a favor de ${u.razon_social} ${aplicado ? 'aplicado a sus facturas' : 'devuelto en dinero'} (uso N° ${u.numero})`, partida: p };
}

/**
 * Uso de un anticipo a proveedor. Aplicado a documentos: Debe proveedores (u honorarios por pagar) / Haber anticipos a
 * proveedores. Devuelto por el proveedor: Debe el banco o la caja / Haber anticipos a proveedores.
 */
export async function deUsoAnticipoProveedor(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [u] = await ctx.q<{ numero: string; tipo: string; fecha: string; monto: string; proveedor_id: string; razon_social: string; cuenta_id: string | null }>(
    `SELECT u.numero, u.tipo, u.fecha::text AS fecha, u.monto, u.proveedor_id, p.razon_social, ct.cuenta_id
       FROM usos_anticipo_proveedor u JOIN proveedores p ON p.id = u.proveedor_id LEFT JOIN cuentas_tesoreria ct ON ct.id = u.cuenta_tesoreria_id
      WHERE u.id = $1 AND u.estado = 'vigente'`,
    [id],
  );
  if (!u) return null;
  const proveedor = { auxiliarTipo: 'proveedor' as const, auxiliarId: u.proveedor_id };
  const aplicado = u.tipo === 'aplicacion';
  const p = ctx.partida();
  if (aplicado) {
    const partes = await ctx.q<{ honorarios: boolean; monto: string }>(
      `SELECT c.tipo = 'boleta_honorarios' AS honorarios, sum(l.monto) AS monto FROM usos_anticipo_proveedor_lineas l JOIN compras c ON c.id = l.compra_id
        WHERE l.uso_id = $1 GROUP BY 1 ORDER BY 1`,
      [id],
    );
    for (const x of partes) await p.debe(x.honorarios ? 'honorarios_por_pagar' : 'proveedores', Number(x.monto), proveedor);
  } else await p.debe(dineroDe(u), Number(u.monto));
  await p.haber('anticipos_proveedores', Number(u.monto), proveedor);
  return { fecha: u.fecha, glosa: `Anticipo a ${u.razon_social} ${aplicado ? 'aplicado a sus documentos' : 'devuelto en dinero'} (uso N° ${u.numero})`, partida: p };
}
