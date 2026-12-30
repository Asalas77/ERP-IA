import { formatearPesos } from '@erpia/dominio';
import { useAuth } from '../../auth';
import { useConfirmar } from '../../componentes/Confirmar';
import { type ResultadoEdicion, useGuardarFicha } from '../../componentes/EdicionSimultanea';
import { enCurso } from '../aprobaciones/tipos';
import { camposPedido, valoresDe } from './comparar';
import { datosError } from './comun';
import { ESTADOS_PEDIDO, type PedidoDetalle } from './tipos';

interface SobreLimite {
  limite: number;
  deuda: number;
  guiasPorFacturar: number;
  pedidosPorEntregar: number;
  pedido: number;
  mensaje: string;
}

/** Por qué un pedido que otra persona cambió ya no se puede guardar. */
export const yaNoEsBorrador = (p: PedidoDetalle) => (p.estado === 'borrador' ? (enCurso(p.aprobacion) ? 'El pedido está esperando aprobación: no se puede cambiar.' : null) : `El pedido ya no es un borrador: quedó ${ESTADOS_PEDIDO[p.estado].texto.toLowerCase()} y no se puede cambiar.`);

/**
 * Confirma un pedido tal como se vio: si otra persona lo cambió entre medio, muestra qué cambió y no lo confirma. Si pasa del
 * límite de crédito, muestra los números y deja autorizarlo, o pedírselo a un encargado.
 */
export function useConfirmarPedido() {
  const { puede } = useAuth();
  const { confirmar } = useConfirmar();
  const guardarFicha = useGuardarFicha();
  return async (visto: PedidoDetalle): Promise<ResultadoEdicion<PedidoDetalle>> => {
    const enviar = (cuerpo: object) =>
      guardarFicha<PedidoDetalle>({
        que: 'este pedido', metodo: 'post', ruta: `/pedidos/${visto.id}/confirmar`, cuerpo, abierta: visto, campos: camposPedido(valoresDe(visto)),
        impedimento: yaNoEsBorrador, soloVer: 'Tu confirmación no se hizo: revisa cómo quedó.',
      });
    try {
      return await enviar({});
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
      return await enviar({ autorizarSobreLimite: true });
    }
  };
}
