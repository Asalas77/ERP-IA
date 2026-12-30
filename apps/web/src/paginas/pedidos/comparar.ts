import type { CampoFicha } from '../../componentes/EdicionSimultanea';
import { cantidad, fechaDia } from '../../formato';
import { aCampo } from './comun';
import type { PedidoDetalle } from './tipos';

/** Lo que se edita de un pedido en borrador, como lo lee una persona. */
export interface ValoresPedido {
  cliente: { id: string; nombre: string };
  sucursal: { id: string; nombre?: string };
  condicion: PedidoDetalle['condicion'];
  fechaEntrega: string | null;
  ordenCliente: string | null;
  entrega: PedidoDetalle['entrega'];
  nota: string | null;
  lineas: { nombre: string; unidad: string; cantidad: number | null; descuento: number | null }[];
}

export const valoresDe = (p: PedidoDetalle): ValoresPedido => ({
  cliente: { id: p.cliente.id, nombre: p.cliente.razonSocial }, sucursal: { id: p.sucursalId, nombre: p.sucursal }, condicion: p.condicion, fechaEntrega: p.fechaEntrega, ordenCliente: p.ordenCliente,
  entrega: p.entrega, nota: p.nota, lineas: p.lineas.map((l) => ({ nombre: l.descripcion, unidad: l.unidad, cantidad: l.cantidad, descuento: l.descuentoPorcentaje })),
});

/** El cuerpo de `PUT /pedidos/:id` que lo deja como está. */
export const cuerpoDe = (p: PedidoDetalle) => ({
  sucursalId: p.sucursalId, clienteId: p.cliente.id, condicion: p.condicion, fechaEntrega: p.fechaEntrega, ordenCliente: p.ordenCliente ?? '', nota: p.nota ?? '',
  entrega: { direccion: p.entrega.direccion ?? '', comuna: p.entrega.comuna ?? '', ciudad: p.entrega.ciudad ?? '' },
  lineas: p.lineas.map((l) => ({ productoId: l.productoId, cantidad: l.cantidad, descuentoPorcentaje: l.descuentoPorcentaje })),
});

const condicion = (c: PedidoDetalle['condicion']) => (c === 'credito' ? 'Crédito' : 'Contado');
const lineas = (v: ValoresPedido) => v.lineas.map((l) => `${cantidad(l.cantidad ?? 0, l.unidad)} de ${l.nombre}${l.descuento ? ` (descuento ${aCampo(l.descuento)} %)` : ''}`);

export function camposPedido(mio: ValoresPedido): CampoFicha<PedidoDetalle>[] {
  const campo = (dato: string, clave: string, de: (v: ValoresPedido) => CampoFicha<PedidoDetalle>['mio']): CampoFicha<PedidoDetalle> => ({ dato, en: (p) => de(valoresDe(p)), mio: de(mio), claves: [clave] });
  return [
    campo('Cliente', 'clienteId', (v) => v.cliente),
    campo('Sale de', 'sucursalId', (v) => v.sucursal),
    campo('Forma de pago', 'condicion', (v) => condicion(v.condicion)),
    campo('Fecha de entrega', 'fechaEntrega', (v) => v.fechaEntrega && fechaDia(v.fechaEntrega)),
    campo('Orden de compra del cliente', 'ordenCliente', (v) => v.ordenCliente),
    campo('Dirección de entrega', 'entrega.direccion', (v) => v.entrega.direccion),
    campo('Comuna', 'entrega.comuna', (v) => v.entrega.comuna),
    campo('Ciudad', 'entrega.ciudad', (v) => v.entrega.ciudad),
    campo('Nota', 'nota', (v) => v.nota),
    campo('Productos', 'lineas', lineas),
  ];
}
