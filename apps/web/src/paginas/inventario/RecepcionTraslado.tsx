import { useState } from 'react';
import { parsearCantidad } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { cantidad, plural } from '../../formato';
import BuscadorCodigos from './BuscadorCodigos';
import SelectorUbicacion from '../../componentes/SelectorUbicacion';
import { aCampo, type LineaTraslado, type TrasladoDetalle } from './tipos';

/** Contar lo que llegó, con el lector o a mano. Lo que falta exige decir qué pasó y sale como merma. */
export default function RecepcionTraslado({ traslado: t, alRecibir }: { traslado: TrasladoDetalle; alRecibir(t: TrasladoDetalle): Promise<void> }) {
  const { confirmar } = useConfirmar();
  const [llego, setLlego] = useState<Record<number, string>>({});
  const [ubicaciones, setUbicaciones] = useState<Record<number, string>>({});
  const [motivos, setMotivos] = useState<Record<number, string>>({});
  /** Números de serie que no llegaron, por línea. */
  const [perdidas, setPerdidas] = useState<Record<number, string[]>>({});
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);

  const recibidaDe = (l: LineaTraslado) => ((llego[l.linea] ?? '').trim() === '' ? 0 : parsearCantidad(llego[l.linea]));
  const problemaDe = (l: LineaTraslado) => {
    const n = recibidaDe(l);
    if (n === null || n < 0) return 'Escribe cuánto llegó, o cero';
    if (n > l.cantidad) return `Se enviaron ${cantidad(l.cantidad, l.producto.unidad)}: lo demás ingrésalo como un ajuste`;
    return l.producto.unidad === 'UN' && !Number.isInteger(n) ? 'Debe ser un número entero' : null;
  };
  const faltaDe = (l: LineaTraslado) => Math.round(Math.max(0, l.cantidad - (recibidaDe(l) ?? 0)) * 1000) / 1000;
  const incompletas = t.lineas.filter((l) => faltaDe(l) > 0);

  /** Si lo que falta pudo ir sin número, no hace falta indicarlos todos. */
  const seriesPorIndicar = (l: LineaTraslado) => Math.max(0, faltaDe(l) - (l.cantidad - l.series.length));
  const perdidasDe = (l: LineaTraslado) => (faltaDe(l) > 0 ? (perdidas[l.linea] ?? []) : []);

  const recibir = async () => {
    const mala = t.lineas.find(problemaDe);
    if (mala) return setError(`Revisa lo que llegó de ${mala.producto.nombre}`);
    const sinMotivo = incompletas.find((l) => !motivos[l.linea]?.trim());
    if (sinMotivo) return setError(`Faltan ${cantidad(faltaDe(sinMotivo), sinMotivo.producto.unidad)} de ${sinMotivo.producto.nombre}: indica qué pasó`);
    const sinSerie = incompletas.find((l) => l.series.length > 0 && (perdidasDe(l).length < seriesPorIndicar(l) || perdidasDe(l).length > faltaDe(l)));
    if (sinSerie) return setError(`Marca los números de serie de ${sinSerie.producto.nombre} que no llegaron (${cantidad(faltaDe(sinSerie), sinSerie.producto.unidad)})`);
    if (
      incompletas.length &&
      !(await confirmar({
        titulo: '¿Recibir con faltantes?', accion: 'Recibir lo que llegó',
        detalle: `${incompletas.length === 1 ? 'Un producto llegó incompleto' : `${incompletas.length} productos llegaron incompletos`}. Lo que falta se registra como merma en ${t.destino.nombre} y el traslado queda cerrado.`,
      }))
    ) return;
    setError('');
    setOcupado(true);
    try {
      const { data } = await api.post<TrasladoDetalle>(`/inventario/traslados/${t.id}/recibir`, {
        lineas: t.lineas.map((l) => ({ linea: l.linea, recibida: recibidaDe(l), ...(ubicaciones[l.linea] ? { ubicacionId: ubicaciones[l.linea] } : {}), ...(faltaDe(l) > 0 ? { motivoDiferencia: motivos[l.linea].trim(), seriesFaltantes: perdidasDe(l) } : {}) })),
      });
      await alRecibir(data);
    } catch (e) {
      setError(mensajeError(e));
      setOcupado(false);
    }
  };

  return (
    <section className="tarjeta sin-relleno">
      <div className="tarjeta-titulo-relleno">
        <div className="tarjeta-encabezado">
          <h2>Recibir en {t.destino.nombre}</h2>
          <button type="button" className="boton secundario chico" onClick={() => setLlego(Object.fromEntries(t.lineas.map((l) => [l.linea, aCampo(l.cantidad)])))}>Llegó todo</button>
        </div>
        <BuscadorCodigos
          etiqueta="Contar con el lector"
          sucursalId={t.destino.id}
          alElegir={(p, n) => {
            const l = t.lineas.find((x) => x.producto.id === p.id);
            if (!l) return `${p.nombre} no viene en este traslado`;
            setLlego((x) => ({ ...x, [l.linea]: aCampo(Math.round(((parsearCantidad(x[l.linea] ?? '') ?? 0) + n) * 1000) / 1000) }));
            return null;
          }}
        />
      </div>
      <div className="tabla-ancha">
        <table className="tabla">
          <thead><tr><th scope="col">Producto</th><th scope="col" className="numero">Se envió</th><th scope="col" className="numero">Llegó</th><th scope="col">Falta</th></tr></thead>
          <tbody>
            {t.lineas.map((l) => {
              const problema = problemaDe(l);
              const falta = faltaDe(l);
              return (
                <tr key={l.linea}>
                  <td>
                    {l.producto.nombre}<div className="tenue chico">{l.producto.sku}</div>
                    <SelectorUbicacion compacto sucursalId={t.destino.id} valor={ubicaciones[l.linea] ?? ''} alCambiar={(u) => setUbicaciones({ ...ubicaciones, [l.linea]: u })} etiqueta={`Ubicación de ${l.producto.nombre}`} />
                  </td>
                  <td className="numero">{cantidad(l.cantidad, l.producto.unidad)}</td>
                  <td className="numero">
                    <input className="corto" inputMode="decimal" placeholder="0" aria-label={`Cantidad que llegó de ${l.producto.nombre}`} aria-invalid={problema ? true : undefined} value={llego[l.linea] ?? ''} onChange={(e) => setLlego({ ...llego, [l.linea]: e.target.value })} />
                  </td>
                  <td>
                    {problema ? (
                      <span className="chico texto-peligro">{problema}</span>
                    ) : falta === 0 ? (
                      <span className="insignia exito">Completo</span>
                    ) : (
                      <div className="falta-traslado">
                        <span className="texto-peligro">{cantidad(falta, l.producto.unidad)}</span>
                        <input aria-label={`Qué pasó con lo que falta de ${l.producto.nombre}`} placeholder="Qué pasó: roto, perdido…" maxLength={200} value={motivos[l.linea] ?? ''} onChange={(e) => setMotivos({ ...motivos, [l.linea]: e.target.value })} />
                        {l.series.length > 0 && (
                          <fieldset className="series-perdidas">
                            <legend className="chico tenue">Cuáles no llegaron</legend>
                            {l.series.map(({ numero }) => (
                              <label key={numero} className="chico">
                                <input
                                  type="checkbox"
                                  checked={perdidasDe(l).includes(numero)}
                                  onChange={(e) => setPerdidas((x) => ({ ...x, [l.linea]: e.target.checked ? [...perdidasDe(l), numero] : perdidasDe(l).filter((n) => n !== numero) }))}
                                />
                                {numero}
                              </label>
                            ))}
                          </fieldset>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="tarjeta-titulo-relleno">
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <span className="tenue chico">{incompletas.length ? `${plural(incompletas.length, 'producto')} por completar` : 'Todo completo'}</span>
          <button type="button" className="boton primario" disabled={ocupado} onClick={recibir}>{ocupado ? 'Recibiendo…' : 'Recibir mercadería'}</button>
        </div>
      </div>
    </section>
  );
}
