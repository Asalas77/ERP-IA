import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { fechaDia, formatearMoneda, leerDecimalMoneda } from '../../formato';
import { aEntradas, aEscritos, EditorLotes, errorLotes, type LoteEscrito } from '../inventario/EditorLotes';
import { type ImportacionDetalle, type LineaProrrateo } from './tipos';
import { aTexto, claveLinea } from './ImportacionPiezas';

/* ------------------------------------------------------------------ costeo */

export function TablaCosteo({ importacion: d, editable, ocupado, alGuardarPesos }: {
  importacion: ImportacionDetalle;
  editable: boolean;
  ocupado: boolean;
  alGuardarPesos(pesos: { compraId: string; linea: number; peso: number | null }[]): Promise<boolean>;
}) {
  const lineas = d.prorrateo.lineas;
  const [pesos, setPesos] = useState<Record<string, string>>({});
  useEffect(() => {
    setPesos(Object.fromEntries(d.prorrateo.lineas.map((l) => [claveLinea(l), aTexto(l.peso)])));
  }, [d.prorrateo.lineas]);
  const cambiados = lineas.filter((l) => (pesos[claveLinea(l)] ?? '') !== aTexto(l.peso));
  const pesoInvalido = cambiados.some((l) => {
    const t = pesos[claveLinea(l)] ?? '';
    return t.trim() !== '' && !(leerDecimalMoneda(t) > 0);
  });

  if (lineas.length === 0) return <p className="vacio tenue">Sin productos todavía: vincula la factura del proveedor con sus líneas clasificadas como producto.</p>;

  const verPeso = d.criterio === 'peso';
  const total = (campo: keyof Pick<LineaProrrateo, 'costoFob' | 'fleteSeguro' | 'derechos' | 'gastos' | 'costoTotal'>) => lineas.reduce((s, l) => s + l[campo], 0);
  return (
    <>
      <div className="tabla-desplazable sin-marco">
        <table className="tabla compacta">
          <thead>
            <tr>
              <th scope="col">Producto</th>
              <th scope="col" className="numero">Cantidad</th>
              {verPeso && <th scope="col" className="numero">Peso (kg)</th>}
              <th scope="col" className="numero">Costo FOB</th>
              <th scope="col" className="numero">Flete y seguro</th>
              <th scope="col" className="numero">Derechos</th>
              <th scope="col" className="numero">Gastos</th>
              <th scope="col" className="numero">Costo total</th>
              <th scope="col" className="numero">Costo unitario</th>
              <th scope="col" className="numero">Anterior</th>
            </tr>
          </thead>
          <tbody>
            {lineas.map((l) => (
              <tr key={claveLinea(l)}>
                <td>
                  <Link to={`/productos/${l.productoId}`}><strong>{l.producto.nombre}</strong></Link>
                  <div className="tenue chico">{l.producto.sku} · {formatearMoneda(l.valorOrigen, d.moneda)} en origen</div>
                </td>
                <td className="numero">{l.cantidad.toLocaleString('es-CL')}</td>
                {verPeso && (
                  <td className="numero">
                    {editable ? (
                      <input
                        className="corto"
                        inputMode="decimal"
                        aria-label={`Peso de ${l.producto.nombre} en kg`}
                        value={pesos[claveLinea(l)] ?? ''}
                        onChange={(e) => setPesos({ ...pesos, [claveLinea(l)]: e.target.value })}
                      />
                    ) : l.peso != null ? l.peso.toLocaleString('es-CL') : <span className="texto-peligro">Falta</span>}
                  </td>
                )}
                <td className="numero">{formatearPesos(l.costoFob)}</td>
                <td className="numero">{formatearPesos(l.fleteSeguro)}</td>
                <td className="numero">{formatearPesos(l.derechos)}</td>
                <td className="numero">{formatearPesos(l.gastos)}</td>
                <td className="numero"><strong>{formatearPesos(l.costoTotal)}</strong></td>
                <td className="numero"><strong>{formatearPesos(Math.round(l.costoUnitario))}</strong></td>
                <td className="numero">
                  {l.costoUnitarioAnterior != null ? formatearPesos(Math.round(l.costoUnitarioAnterior)) : <span className="tenue">—</span>}
                  {l.variacion != null && l.variacion !== 0 && (
                    <div className={`chico ${l.variacion > 0 ? 'texto-peligro' : 'texto-exito'}`}>{l.variacion > 0 ? '+' : ''}{l.variacion.toLocaleString('es-CL', { maximumFractionDigits: 1 })} %</div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
          {lineas.length > 1 && (
            <tfoot>
              <tr>
                <th scope="row" colSpan={verPeso ? 3 : 2}>Total</th>
                <th role="cell" className="numero">{formatearPesos(total('costoFob'))}</th>
                <th role="cell" className="numero">{formatearPesos(total('fleteSeguro'))}</th>
                <th role="cell" className="numero">{formatearPesos(total('derechos'))}</th>
                <th role="cell" className="numero">{formatearPesos(total('gastos'))}</th>
                <th role="cell" className="numero">{formatearPesos(total('costoTotal'))}</th>
                <th colSpan={2} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {editable && cambiados.length > 0 && (
        <div className="acciones encabezado-tabla">
          {pesoInvalido && <span className="texto-peligro chico">Los pesos deben ser números mayores que cero.</span>}
          <button
            className="boton primario chico"
            disabled={ocupado || pesoInvalido}
            onClick={() => alGuardarPesos(cambiados.map((l) => {
              const t = pesos[claveLinea(l)] ?? '';
              return { compraId: l.compraId, linea: l.linea, peso: t.trim() ? leerDecimalMoneda(t) : null };
            }))}
          >
            Guardar pesos
          </button>
        </div>
      )}
    </>
  );
}

/** Con qué lotes entrará cada producto que los controla. Se guardan antes de costear. */
export function SeccionLotes({ importacion: d, editable, ocupado, alGuardar }: {
  importacion: ImportacionDetalle;
  editable: boolean;
  ocupado: boolean;
  alGuardar(lotes: { compraId: string; linea: number; lotes: ReturnType<typeof aEntradas> }[]): Promise<boolean>;
}) {
  const lineas = d.prorrateo.lineas.filter((l) => l.producto.controlLotes);
  const [cambios, setCambios] = useState<Record<string, LoteEscrito[]>>({});
  const unidades = (l: LineaProrrateo) => Math.round(l.cantidad * (l.producto.packCantidad ?? 1) * 1000) / 1000;
  const cambiadas = lineas.filter((l) => cambios[claveLinea(l)]);
  const malas = cambiadas.some((l) => cambios[claveLinea(l)].length > 0 && errorLotes(cambios[claveLinea(l)], unidades(l)));
  return (
    <section className="tarjeta">
      <h2>Lotes</h2>
      {editable && <p className="tenue chico">Indica en qué lotes llega cada producto. Entran al costear; lo que no indiques queda sin lote.</p>}
      {lineas.map((l) => (
        <div key={claveLinea(l)}>
          <strong>{l.producto.nombre}</strong> <span className="tenue">· {l.cantidad.toLocaleString('es-CL')}</span>
          {editable ? (
            <EditorLotes
              lotes={cambios[claveLinea(l)] ?? aEscritos(l.lotes)}
              alCambiar={(lotes) => setCambios({ ...cambios, [claveLinea(l)]: lotes })}
              total={unidades(l)}
              unidad={l.producto.packCantidad ? 'UN' : l.producto.unidad}
              de={l.producto.nombre}
            />
          ) : l.lotes?.length ? (
            l.lotes.map((x) => <div key={x.codigo} className="tenue chico">Lote {x.codigo}{x.vencimiento ? `, vence ${fechaDia(x.vencimiento)}` : ''}: {x.cantidad.toLocaleString('es-CL')}</div>)
          ) : (
            <div className="tenue chico">Sin lotes indicados</div>
          )}
        </div>
      ))}
      {editable && cambiadas.length > 0 && (
        <div className="acciones">
          <button type="button" className="boton secundario" disabled={ocupado} onClick={() => setCambios({})}>Descartar</button>
          <button
            type="button"
            className="boton primario"
            disabled={ocupado || malas}
            onClick={async () => {
              if (await alGuardar(cambiadas.map((l) => ({ compraId: l.compraId, linea: l.linea, lotes: aEntradas(cambios[claveLinea(l)]) })))) setCambios({});
            }}
          >
            Guardar lotes
          </button>
        </div>
      )}
    </section>
  );
}
