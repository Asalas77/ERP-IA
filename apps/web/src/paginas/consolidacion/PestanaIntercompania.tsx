import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { fechaDia } from '../../formato';
import { hoy } from '../contabilidad/tipos';
import { AdvertenciasConsolidacion, montoGrupo } from './comun';
import type { Grupo, Intercompania } from './tipos';

/**
 * Lo que hay entre las empresas consolidadas, detectado por RUT: cuentas por cobrar contra cuentas por pagar, y ventas
 * contra compras del año, con lo que se elimina y la diferencia entre lo que registró cada lado.
 */
export default function PestanaIntercompania({ grupo, hasta, cambiar }: { grupo: Grupo; hasta: string; cambiar(p: Record<string, string>): void }) {
  const consulta = useQuery({
    queryKey: ['consolidacion', 'intercompania', grupo.id, hasta],
    queryFn: async () => (await api.get<Intercompania>(`/consolidacion/grupos/${grupo.id}/intercompania`, { params: { hasta } })).data,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const d = consulta.data;
  const m = grupo.moneda;
  const anio = hasta.slice(0, 4);
  const diferencia = (n: number) => (n === 0 ? <span className="tenue">—</span> : <span className="insignia practica">{montoGrupo(n, m)}</span>);

  return (
    <>
      <section className="tarjeta filtros filtros-libro no-imprimir">
        <label className="filtro-fecha">
          <span>Al</span>
          <input type="date" value={hasta} max={hoy()} onChange={(ev) => ev.target.value && cambiar({ hasta: ev.target.value })} required />
        </label>
        <div className="espaciador" />
        <button className="boton secundario" onClick={() => window.print()} disabled={!d}>Imprimir</button>
      </section>

      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {consulta.isLoading && <p className="tenue">Buscando las operaciones entre empresas…</p>}

      {d && (
        <>
          <AdvertenciasConsolidacion advertencias={d.advertencias} />

          <section className="tarjeta sin-relleno" aria-label="Cuentas por cobrar y por pagar entre empresas">
            <h2 className="encabezado-tabla">Cuentas por cobrar y por pagar entre empresas <span className="tenue chico">· saldos al {fechaDia(d.hasta)}</span></h2>
            {d.saldos.length === 0 ? (
              <p className="vacio tenue">No hay saldos entre las empresas del grupo (clientes o proveedores con el RUT de otra empresa consolidada).</p>
            ) : (
              <div className="tabla-desplazable sin-marco">
                <table className="tabla compacta">
                  <thead>
                    <tr>
                      <th scope="col">Cobra</th>
                      <th scope="col">Paga</th>
                      <th scope="col" className="numero">Por cobrar (según quien cobra)</th>
                      <th scope="col" className="numero">Por pagar (según quien paga)</th>
                      <th scope="col" className="numero">Eliminado</th>
                      <th scope="col" className="numero">Diferencia</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.saldos.map((s, i) => (
                      <tr key={`${s.acreedora.empresaId}-${s.deudora.empresaId}-${i}`}>
                        <td>{s.acreedora.nombre}</td>
                        <td>{s.deudora.nombre}</td>
                        <td className="numero">{montoGrupo(s.porCobrar, m)}</td>
                        <td className="numero">{montoGrupo(s.porPagar, m)}</td>
                        <td className="numero">{montoGrupo(s.eliminado, m)}</td>
                        <td className="numero">{diferencia(s.diferencia)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="tenue chico nota-flujo">Se elimina el menor de los dos lados. Una diferencia suele ser un documento en tránsito o mal registrado.</p>
          </section>

          <section className="tarjeta sin-relleno" aria-label="Ventas y compras entre empresas">
            <h2 className="encabezado-tabla">Ventas y compras entre empresas <span className="tenue chico">· netas, del 01-01-{anio} al {fechaDia(d.hasta)}</span></h2>
            {d.transacciones.length === 0 ? (
              <p className="vacio tenue">No hay ventas entre las empresas del grupo en el período.</p>
            ) : (
              <div className="tabla-desplazable sin-marco">
                <table className="tabla compacta">
                  <thead>
                    <tr>
                      <th scope="col">Vende</th>
                      <th scope="col">Compra</th>
                      <th scope="col" className="numero">Ventas (según quien vende)</th>
                      <th scope="col" className="numero">Compras (según quien compra)</th>
                      <th scope="col" className="numero">Eliminado</th>
                      <th scope="col" className="numero">Diferencia</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.transacciones.map((t, i) => (
                      <tr key={`${t.vendedora.empresaId}-${t.compradora.empresaId}-${i}`}>
                        <td>{t.vendedora.nombre}</td>
                        <td>{t.compradora.nombre}</td>
                        <td className="numero">{montoGrupo(t.ventas, m)}</td>
                        <td className="numero">{montoGrupo(t.compras, m)}</td>
                        <td className="numero">{montoGrupo(t.eliminado, m)}</td>
                        <td className="numero">{diferencia(t.diferencia)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="tenue chico nota-flujo">
              Se elimina el monto de la venta (sin IVA). Si lo comprado sigue en el inventario de la otra empresa, elimina la utilidad no realizada con una
              eliminación manual.
            </p>
          </section>
        </>
      )}
    </>
  );
}
