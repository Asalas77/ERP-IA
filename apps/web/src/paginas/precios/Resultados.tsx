import { useQuery } from '@tanstack/react-query';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { cantidad, fechaDia } from '../../formato';
import { numero, porcentaje } from '../produccion/tipos';
import type { Resultados } from './tipos';

/** ¿Convino? Lo vendido con la promoción, lo que costó darla y si se vendió más que antes. */
export default function ResultadosPromocion({ id }: { id: string }) {
  const consulta = useQuery({ queryKey: ['precios', 'promocion', id, 'resultados'], queryFn: async () => (await api.get<Resultados>(`/precios/promociones/${id}/resultados`)).data });
  if (consulta.error) return <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>;
  const r = consulta.data;
  if (!r) return <section className="tarjeta"><p className="tenue">Cargando resultados…</p></section>;
  const { antes, durante } = r.comparacion;
  const conCosto = r.costo !== undefined;
  const cambio = antes && durante && antes.porDia > 0 ? (durante.porDia / antes.porDia - 1) * 100 : null;

  return (
    <section className="tarjeta" aria-label="Resultados">
      <h2>Resultados</h2>
      {r.ventas === 0 ? (
        <p className="tenue">Todavía no hay ventas con esta promoción.</p>
      ) : (
        <>
          <div className="cifras-clave">
            <Cifra rotulo="Vendido con la promoción" valor={formatearPesos(r.neto)} contexto={`sin IVA, en ${r.ventas.toLocaleString('es-CL')} ${r.ventas === 1 ? 'venta' : 'ventas'}`} />
            <Cifra rotulo="Descuento entregado" valor={formatearPesos(r.descuento)} contexto="con IVA, sobre el precio normal" />
            {conCosto && <Cifra rotulo="Margen" valor={formatearPesos(r.margen!)} contexto={`${porcentaje(r.margenPct)} de lo vendido`} peligro={r.margen! < 0} />}
            {durante && (
              <Cifra
                rotulo="Unidades por día"
                valor={numero(durante.porDia, 1)}
                contexto={antes ? `antes, ${numero(antes.porDia, 1)}${cambio === null ? '' : ` (${cambio >= 0 ? '+' : ''}${porcentaje(cambio)})`}` : 'sin ventas de antes para comparar'}
              />
            )}
          </div>
          {antes && durante && (
            <p className="tenue chico">
              Compara todo lo vendido de esos productos, con o sin promoción: del {fechaDia(antes.desde)} al {fechaDia(antes.hasta)} contra del {fechaDia(durante.desde)} al {fechaDia(durante.hasta)}, los mismos días de la semana.
            </p>
          )}
          <div className="tabla-desplazable">
            <table className="tabla compacta">
              <caption className="visualmente-oculto">Resultados por producto</caption>
              <thead>
                <tr>
                  <th scope="col">Producto</th><th scope="col" className="numero">Unidades</th><th scope="col" className="numero">Vendido sin IVA</th><th scope="col" className="numero">Descuento</th>
                  {conCosto && <th scope="col" className="numero">Margen</th>}<th scope="col" className="numero">Por día: antes</th><th scope="col" className="numero">Durante</th>
                </tr>
              </thead>
              <tbody>
                {r.productos.map((p) => (
                  <tr key={p.id}>
                    <td>{p.nombre}<div className="tenue chico">{p.sku}</div></td>
                    <td className="numero">{cantidad(p.unidades, p.unidad)}</td>
                    <td className="numero">{formatearPesos(p.neto)}</td>
                    <td className="numero">{formatearPesos(p.descuento)}</td>
                    {conCosto && <td className={`numero${p.margen! < 0 ? ' texto-peligro' : ''}`}>{formatearPesos(p.margen!)}<div className="chico">{porcentaje(p.margenPct)}</div></td>}
                    <td className="numero">{p.antesPorDia === null ? '—' : numero(p.antesPorDia, 2)}</td>
                    <td className="numero">{p.durantePorDia === null ? '—' : numero(p.durantePorDia, 2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {r.productos.length < r.totalProductos && <p className="tenue chico">Se muestran {r.productos.length} de {r.totalProductos} productos.</p>}
        </>
      )}
    </section>
  );
}

function Cifra({ rotulo, valor, contexto, peligro }: { rotulo: string; valor: string; contexto: string; peligro?: boolean }) {
  return (
    <div className="cifra-clave">
      <span className="cifra-rotulo">{rotulo}</span>
      <span className={`cifra-valor${peligro ? ' texto-peligro' : ''}`}>{valor}</span>
      <span className="cifra-contexto tenue">{contexto}</span>
    </div>
  );
}
