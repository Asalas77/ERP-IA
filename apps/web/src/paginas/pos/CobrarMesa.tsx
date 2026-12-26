import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import Modal from '../../componentes/Modal';
import type { CuentaMesa, ListaMesas } from '../mesas/tipos';

/** La cuenta con lo que se puede cobrar, o el motivo por el que todavía no. */
export async function leerCuenta(id: string): Promise<CuentaMesa> {
  const { data } = await api.get<CuentaMesa>(`/mesas/cuentas/${id}`);
  if (data.estado !== 'abierta') throw new Error(`La cuenta de la mesa ${data.mesa.nombre} ya se cerró`);
  if (data.pedidos.some((p) => p.avance === 'por_aprobar')) throw new Error(`La mesa ${data.mesa.nombre} tiene un pedido por aprobar: revísalo en Mesas antes de cobrar`);
  if (!porCobrar(data).length) throw new Error(`La mesa ${data.mesa.nombre} no tiene nada por cobrar`);
  return data;
}
export const porCobrar = (c: CuentaMesa) => c.pedidos.filter((p) => !p.cobrado && (p.avance === 'por_pagar' || p.avance === 'en_preparacion' || p.avance === 'listo'));

/** Elige la mesa que va a pagar y la carga en el carrito. */
export default function CobrarMesa({ sucursalId, alElegir, alCerrar }: { sucursalId: string; alElegir(c: CuentaMesa): void; alCerrar(): void }) {
  const [error, setError] = useState('');
  const lista = useQuery({ queryKey: ['mesas', sucursalId], queryFn: async () => (await api.get<ListaMesas>('/mesas', { params: { sucursalId } })).data, staleTime: 0 });
  const abiertas = lista.data?.mesas.filter((m) => m.cuenta && (m.cuenta.total > 0 || m.cuenta.porAprobar > 0)) ?? [];
  const elegir = async (id: string) => {
    setError('');
    try {
      alElegir(await leerCuenta(id));
    } catch (e) {
      setError(e instanceof Error && !('response' in e) ? e.message : mensajeError(e));
    }
  };
  return (
    <Modal titulo="Cobrar una mesa" alCerrar={alCerrar}>
      {(error || lista.error) && <div className="aviso aviso-error" role="alert">{error || mensajeError(lista.error)}</div>}
      <ul className="lista-simple">
        {abiertas.map(({ id, nombre, cuenta: c }) => (
          <li key={id}>
            <span>
              <strong>Mesa {nombre}</strong> · {formatearPesos(c!.total)}
              {c!.llamado === 'cuenta' && <span className="insignia practica">Pide la cuenta</span>}
              {c!.porAprobar > 0 && <div className="chico tenue">Tiene un pedido por aprobar</div>}
            </span>
            <button className="boton primario chico" disabled={c!.porAprobar > 0} onClick={() => elegir(c!.id)}>Cobrar</button>
          </li>
        ))}
      </ul>
      {lista.data && !abiertas.length && <p className="tenue">No hay mesas con pedidos por cobrar.</p>}
    </Modal>
  );
}
