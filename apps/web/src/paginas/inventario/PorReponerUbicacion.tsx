import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { EstadoConsulta } from '../../componentes/Cargando';
import { cantidad } from '../../formato';
import type { PorReponer } from './ubicaciones-tipos';

const redondear = (n: number) => Math.round(n * 1000) / 1000;

/** Productos bajo su mínimo en la ubicación habitual y con reserva. */
export default function PorReponerUbicacion({ sucursalId }: { sucursalId: string }) {
  const qc = useQueryClient();
  const consulta = useQuery({
    queryKey: ['ubicaciones', 'reponer', sucursalId],
    queryFn: async () => (await api.get<{ datos: PorReponer[] }>('/ubicaciones/reponer', { params: { sucursalId } })).data.datos,
  });
  const [ids, setIds] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState('');

  const reponer = async (f: PorReponer) => {
    let falta = f.sugerido;
    const lineas = f.desde.flatMap((d) => {
      const n = redondear(Math.min(falta, d.cantidad));
      falta = redondear(falta - n);
      return n > 0 ? [{ productoId: f.producto.id, desdeId: d.ubicacion.id, haciaId: f.habitual.id, cantidad: n }] : [];
    });
    const id = ids[f.producto.id] ?? crypto.randomUUID();
    setIds((x) => ({ ...x, [f.producto.id]: id }));
    setError('');
    setOcupado(f.producto.id);
    try {
      await api.post('/ubicaciones/mover', { id, sucursalId, lineas });
      setIds((x) => ({ ...x, [f.producto.id]: crypto.randomUUID() }));
      await qc.invalidateQueries({ queryKey: ['ubicaciones'] });
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado('');
    }
  };

  if (!consulta.data) return <EstadoConsulta consulta={consulta} />;
  return (
    <>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {consulta.data.length === 0 ? (
        <p className="vacio tenue">No hay nada por reponer. Define el mínimo de cada producto en su ficha.</p>
      ) : (
        <section className="tarjeta sin-relleno">
          <div className="tabla-ancha">
            <table className="tabla">
              <thead><tr><th scope="col">Producto</th><th scope="col">Ubicación habitual</th><th scope="col" className="numero">Hay</th><th scope="col">Tomar de</th><th scope="col"><span className="visualmente-oculto">Acciones</span></th></tr></thead>
              <tbody>
                {consulta.data.map((f) => (
                  <tr key={f.producto.id}>
                    <td>{f.producto.nombre}<div className="tenue chico">{f.producto.sku}</div></td>
                    <td><strong>{f.habitual.codigo}</strong><div className="tenue chico">mínimo {cantidad(f.minimo, f.producto.unidad)}</div></td>
                    <td className="numero">{cantidad(f.cantidad, f.producto.unidad)}</td>
                    <td>{f.desde.map((d) => <div key={d.ubicacion.id} className="chico">{d.ubicacion.codigo}: {cantidad(d.cantidad, f.producto.unidad)}</div>)}</td>
                    <td><button type="button" className="boton primario" disabled={ocupado === f.producto.id || f.sugerido <= 0} onClick={() => reponer(f)}>Reponer {cantidad(f.sugerido, f.producto.unidad)}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
