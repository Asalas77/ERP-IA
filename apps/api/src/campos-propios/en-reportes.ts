import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { Q } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import type { Campo, Conjunto } from '../reportes-medida/catalogo';
import type { ClaveConjunto } from '../reportes-medida/definicion';
import { puedeConCampos } from './entidades';

/** Los campos propios en los reportes a medida: se agrupa y se filtra por ellos como por cualquier otro dato. */

export interface CampoPropio {
  id: string;
  entidad: 'producto' | 'cliente' | 'proveedor' | 'pedido';
  nombre: string;
  tipo: string;
  opciones: string[];
  activo: boolean;
}

/** Su clave en una definición: la acepta la misma regla de las claves del catálogo. */
export const claveDeCampo = (id: string) => `cp_${id.replace(/-/g, '')}`;
export const esClaveDeCampo = (clave: string) => /^cp_[0-9a-f]{32}$/.test(clave);

export const cargarCampos = (q: Q) =>
  q<CampoPropio>(`SELECT id, entidad, nombre, tipo, opciones, activo FROM campos_propios WHERE entidad IN ('producto', 'cliente', 'proveedor', 'pedido') ORDER BY creado_en, id`);

/** Los que esta persona puede ver, con el mismo permiso de la ficha donde se escriben. */
export const visibles = (s: Pick<Sesion, 'esDueno' | 'permisos'>, campos: CampoPropio[]) => campos.filter((x) => puedeConCampos(s, x.entidad, 'ver'));

/** El conjunto con los campos propios que usa una definición. Uno archivado sigue sirviendo en los reportes que ya lo tenían. */
export async function conCamposUsados(q: Q, s: Pick<Sesion, 'esDueno' | 'permisos'>, clave: ClaveConjunto, c: Conjunto, usados: string[]): Promise<Conjunto> {
  if (!usados.some(esClaveDeCampo)) return c;
  const campos = (await cargarCampos(q)).filter((x) => usados.includes(claveDeCampo(x.id)));
  if (campos.length < new Set(usados.filter(esClaveDeCampo)).size) throw new BadRequestException('El reporte usa un campo propio que ya no existe: quítalo');
  const oculto = campos.find((x) => !visibles(s, [x]).length);
  if (oculto) throw new ForbiddenException(`Tu rol no puede ver los datos propios ${DE[oculto.entidad]}`);
  return conCamposPropios(clave, c, campos);
}

const DE: Record<string, string> = { producto: 'del producto', cliente: 'del cliente', proveedor: 'del proveedor', pedido: 'del pedido' };

/** El id del registro en cada fila de hechos, si el conjunto lo tiene. */
function registroDe(clave: ClaveConjunto, c: Conjunto, entidad: string): string | undefined {
  if (entidad === 'pedido') return clave === 'pedidos' ? 'h.id' : undefined;
  return Object.hasOwn(c.dimensiones, entidad) ? c.dimensiones[entidad].sql : undefined;
}

/** El conjunto con los campos que le tocan. El id viene de la base y se escribe solo si es un UUID: nada de lo que escribe la persona llega al SQL. */
export function conCamposPropios(clave: ClaveConjunto, c: Conjunto, campos: CampoPropio[]): Conjunto {
  const dimensiones: Record<string, Campo> = {};
  const filtros: Record<string, Campo> = {};
  for (const x of campos) {
    const registro = registroDe(clave, c, x.entidad);
    if (!registro || !esClaveDeCampo(claveDeCampo(x.id))) continue;
    const valor = `(SELECT cv.valor FROM campos_valores cv WHERE cv.campo_id = '${x.id}' AND cv.registro_id = ${registro})`;
    const base = { nombre: `${x.nombre} (${x.entidad}${x.activo ? '' : ', archivado'})`, descripcion: `Campo propio ${DE[x.entidad]}` };
    // Un número no agrupa: casi cada registro tendría el suyo.
    if (x.tipo === 'numero') filtros[claveDeCampo(x.id)] = { ...base, tipo: 'numero', sql: `${valor}::numeric` };
    else if (x.tipo === 'si_no') dimensiones[claveDeCampo(x.id)] = { ...base, tipo: 'booleano', sql: `${valor}::boolean` };
    else if (x.tipo === 'fecha') dimensiones[claveDeCampo(x.id)] = { ...base, tipo: 'fecha', sql: valor };
    else dimensiones[claveDeCampo(x.id)] = { ...base, tipo: 'texto', sql: valor, ...(x.tipo === 'lista' ? { valores: Object.fromEntries(x.opciones.map((o) => [o, o])) } : {}) };
  }
  return { ...c, dimensiones: { ...c.dimensiones, ...dimensiones }, filtros: { ...c.filtros, ...filtros } };
}
