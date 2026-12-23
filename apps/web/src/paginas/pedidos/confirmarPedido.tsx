import { formatearPesos } from '@erpia/dominio';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { useConfirmar } from '../../componentes/Confirmar';
import { datosError } from './comun';
import type { PedidoDetalle } from './tipos';

interface SobreLimite {
  limite: number;
  deuda: number;
  guiasPorFacturar: number;
  pedidosPorEntregar: number;
  pedido: number;
  mensaje: string;
}

/** Confirma un pedido; si pasa del límite de crédito, muestra los números y deja autorizarlo, o pedírselo a un encargado. */
export function useConfirmarPedido() {
  const { puede } = useAuth();
  const { confirmar } = useConfirmar();
  return async (id: string): Promise<PedidoDetalle> => {
    try {
      return (await api.post<PedidoDetalle>(`/pedidos/${id}/confirmar`, {})).data;
    } catch (e) {
      const d = datosError<SobreLimite>(e);
      if (d?.codigo !== 'sobre_limite') throw e;
      const propio = puede('credito.autorizar');
      const filas: [string, number][] = [
        ['Debe', d.deuda ?? 0], ['Entregado sin facturar', d.guiasPorFacturar ?? 0], ['Pedidos por entregar', d.pedidosPorEntregar ?? 0], ['Este pedido', d.pedido ?? 0], ['Límite de crédito', d.limite ?? 0],
      ];
      const seguir = await confirmar({
        titulo: propio ? '¿Autorizar este pedido?' : 'Este pedido necesita autorización', accion: propio ? 'Autorizar y confirmar' : 'Pedir autorización', peligro: propio,
        detalle: <>{d.mensaje}{filas.map(([nombre, monto]) => <span key={nombre} className="linea-dialogo">{nombre}: {formatearPesos(monto)}</span>)}{propio ? 'Queda registrado que tú lo autorizaste.' : 'Un encargado puede autorizarlo con su PIN o desde su sesión.'}</>,
      });
      if (!seguir) throw e;
      return (await api.post<PedidoDetalle>(`/pedidos/${id}/confirmar`, { autorizarSobreLimite: true })).data;
    }
  };
}
