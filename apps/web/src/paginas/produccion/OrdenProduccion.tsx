import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { cantidad, fechaDia, fechaHora } from '../../formato';
import Modal from '../../componentes/Modal';
import {
  ESTADOS_ORDEN_PRODUCCION,
  leerNumero,
  pesosConSigno,
  pesosUnitarios,
  porcentaje,
  SENTIDOS,
  sentidoDe,
  type OrdenProduccionDetalle,
  type RecetaDetalle,
} from './tipos';

/** Una orden de producción: sus consumos teóricos, iniciarla, terminarla con lo real o anularla; terminada, el estándar contra el real. */
export default function OrdenProduccion() {
  const { id } = useParams();
  const { puede } = useAuth();
  const operar = puede('produccion.operar');
  const qc = useQueryClient();
  const consulta = useQuery({
    queryKey: ['orden-produccion', id],
    queryFn: async () => (await api.get<OrdenProduccionDetalle>(`/produccion/ordenes/${id}`)).data,
  });
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [dialogo, setDialogo] = useState<null | 'terminar' | 'anular'>(null);
  const [advertencias, setAdvertencias] = useState<string[]>([]);
  const o = consulta.data;

  if (consulta.error) {
    return (
      <div className="pagina">
        <p className="miga"><Link to="/produccion">Órdenes de producción</Link></p>
        <Aviso tipo="error">{mensajeError(consulta.error, 'No encontramos la orden')}</Aviso>
      </div>
    );
  }
  if (!o) return <div className="pagina tenue">Cargando…</div>;
  const estado = ESTADOS_ORDEN_PRODUCCION[o.estado] ?? { texto: o.estado, tono: 'neutra' as const };
  const abierta = o.estado === 'planificada' || o.estado === 'en_proceso';
  const terminada = o.estado === 'terminada';
  const u = o.producto.unidad;

  const guardarRespuesta = async (data: OrdenProduccionDetalle) => {
    qc.setQueryData(['orden-produccion', id], data);
    await qc.invalidateQueries({ queryKey: ['ordenes-produccion'] });
  };
  const iniciar = async () => {
    setError('');
    setOcupado(true);
    try {
      await guardarRespuesta((await api.post<OrdenProduccionDetalle>(`/produccion/ordenes/${o.id}/iniciar`)).data);
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/produccion">Órdenes de producción</Link></p>
          <h1>Orden de producción N° {o.numero} <span className={`insignia ${estado.tono}`}>{estado.texto}</span></h1>
          <p className="tenue">
            {o.producto.nombre} · {cantidad(o.cantidadPlanificada, u)} planificadas para el {fechaDia(o.fecha)} · {o.sucursal.nombre}
            {puede('recetas.ver') && <> · <Link to={`/recetas/${o.producto.id}`}>receta versión {o.receta.version}</Link></>}
          </p>
          <p className="tenue chico">
            Creada por {o.creadaPor} el {fechaHora(o.creadaEn)}
            {o.iniciadaEn ? ` · Iniciada el ${fechaHora(o.iniciadaEn)}` : ''}
            {o.terminadaEn ? ` · Terminada el ${fechaHora(o.terminadaEn)}${o.terminadaPor ? ` por ${o.terminadaPor}` : ''}` : ''}
            {o.anuladaEn ? ` · Anulada el ${fechaHora(o.anuladaEn)}` : ''}
          </p>
        </div>
        {operar && abierta && (
          <div className="acciones-linea">
            {o.estado === 'planificada' && <button className="boton secundario" onClick={iniciar} disabled={ocupado}>Iniciar</button>}
            <button className="boton secundario" onClick={() => setDialogo('anular')}>Anular</button>
            <button className="boton primario" onClick={() => setDialogo('terminar')}>Terminar</button>
          </div>
        )}
      </header>

      {error && <Aviso tipo="error">{error}</Aviso>}
      {advertencias.length > 0 && (
        <Aviso tipo="practica">
          <strong>La orden quedó terminada, con advertencias:</strong>
          <ul className="resultado-sugeridas">{advertencias.map((a, i) => <li key={i}>{a}</li>)}</ul>
        </Aviso>
      )}
      {o.estado === 'anulada' && <Aviso tipo="info">La orden se anuló sin mover stock{o.motivoAnulacion ? `. Motivo: ${o.motivoAnulacion}` : '.'}</Aviso>}
      {terminada && o.lote && (
        <p className="tenue">
          Entró al lote {o.lote.id && puede('stock.ajustar') ? <Link to={`/inventario/lotes/${o.lote.id}`}>{o.lote.codigo}</Link> : o.lote.codigo}
          {o.lote.vencimiento ? `, que vence el ${fechaDia(o.lote.vencimiento)}` : ''}
        </p>
      )}
      {o.nota && <p className="tenue">Nota: {o.nota}</p>}

      {terminada ? <ResultadoOrden orden={o} /> : <ConsumosTeoricos orden={o} />}

      {dialogo === 'terminar' && (
        <DialogoTerminar
          orden={o}
          alCerrar={() => setDialogo(null)}
          alListo={async (data) => {
            setDialogo(null);
            setAdvertencias(data.advertencias ?? []);
            await guardarRespuesta(data);
          }}
        />
      )}
      {dialogo === 'anular' && (
        <DialogoAnular
          orden={o}
          alCerrar={() => setDialogo(null)}
          alListo={async (data) => {
            setDialogo(null);
            await guardarRespuesta(data);
          }}
        />
      )}
    </div>
  );
}

function ConsumosTeoricos({ orden: o }: { orden: OrdenProduccionDetalle }) {
  return (
    <section className="tarjeta sin-relleno">
      <div className="tarjeta-titulo-relleno">
        <h2>Consumos teóricos</h2>
        <p className="tenue chico">
          Lo que debería usarse para {cantidad(o.cantidadPlanificada, o.producto.unidad)}, según la receta. Al terminar se indica lo que se usó de verdad.
        </p>
      </div>
      <div className="tabla-desplazable">
        <table className="tabla">
          <caption className="visualmente-oculto">Consumos teóricos de la orden {o.numero}</caption>
          <thead><tr><th scope="col">Insumo</th><th scope="col" className="numero">Cantidad teórica</th><th scope="col" className="numero">Stock en {o.sucursal.nombre}</th><th scope="col" className="numero">Costo estándar unitario</th><th scope="col" className="numero">Costo teórico</th></tr></thead>
          <tbody>
            {o.consumos.map((c) => {
              const falta = c.stock < c.cantidadTeorica;
              return (
                <tr key={c.linea}>
                  <td><strong>{c.producto.nombre}</strong><div className="tenue chico">{c.producto.sku}</div></td>
                  <td className="numero">{cantidad(c.cantidadTeorica, c.producto.unidad)}</td>
                  <td className={`numero${falta ? ' texto-peligro' : ''}`}>
                    {cantidad(c.stock, c.producto.unidad)}
                    {falta && <div className="chico"><span aria-hidden="true">▲ </span>no alcanza</div>}
                  </td>
                  <td className="numero">{pesosUnitarios(c.costoEstandarUnitario)}</td>
                  <td className="numero">{formatearPesos(c.costoTeorico)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <dl className="totales">
        <dt><strong>Costo estándar</strong></dt><dd><strong>{formatearPesos(o.costoEstandar)}</strong></dd>
        <dt>Por {cantidad(1, o.producto.unidad)}</dt><dd>{pesosUnitarios(o.costoEstandarUnitario)}</dd>
      </dl>
    </section>
  );
}

/** Variación con su sentido en texto y símbolo, no solo en color. */
function Variacion({ monto, pct }: { monto: number; pct?: number | null }) {
  const s = SENTIDOS[sentidoDe(monto)];
  return (
    <span className={s.clase}>
      <span aria-hidden="true">{s.icono} </span>
      {pesosConSigno(monto, formatearPesos)}
      <span className="chico"> {s.texto.toLowerCase()}{pct !== undefined && pct !== null ? ` (${porcentaje(Math.abs(pct))})` : ''}</span>
    </span>
  );
}

/** Orden terminada: el estándar contra el real por insumo y la variación separada en consumo, precio y rendimiento. */
function ResultadoOrden({ orden: o }: { orden: OrdenProduccionDetalle }) {
  const u = o.producto.unidad;
  const v = o.variaciones;
  return (
    <>
      <section className="cifras-clave" aria-label="Resultado de la orden">
        <div className="cifra-clave">
          <span className="cifra-rotulo">Producido</span>
          <span className="cifra-valor">{cantidad(o.cantidadProducida ?? 0, u)}</span>
          <span className="cifra-contexto tenue">
            de {cantidad(o.cantidadPlanificada, u)} planificadas
            {o.cantidadPlanificada > 0 && o.cantidadProducida !== null ? ` · rendimiento ${porcentaje(Math.round((o.cantidadProducida / o.cantidadPlanificada) * 1000) / 10)}` : ''}
          </span>
        </div>
        <div className="cifra-clave">
          <span className="cifra-rotulo">Costo real</span>
          <span className="cifra-valor">{o.costoReal !== null ? formatearPesos(o.costoReal) : '—'}</span>
          <span className="cifra-contexto tenue">{o.costoRealUnitario !== null ? `${pesosUnitarios(o.costoRealUnitario)} por ${cantidad(1, u)}, al costo del kardex` : ''}</span>
        </div>
        <div className="cifra-clave">
          <span className="cifra-rotulo">Estándar de lo producido</span>
          <span className="cifra-valor">{o.costoEstandarProducido !== null ? formatearPesos(o.costoEstandarProducido) : '—'}</span>
          <span className="cifra-contexto tenue">{pesosUnitarios(o.costoEstandarUnitario)} por {cantidad(1, u)}</span>
        </div>
        <div className="cifra-clave">
          <span className="cifra-rotulo">Variación</span>
          <span className="cifra-valor">{o.variacion !== null ? <Variacion monto={o.variacion} /> : '—'}</span>
          <span className="cifra-contexto tenue">{o.variacionPct !== null ? `${porcentaje(Math.abs(o.variacionPct))} sobre el estándar. ` : ''}Más costo que el estándar es desfavorable.</span>
        </div>
      </section>

      {v && (
        <section className="tarjeta">
          <h2>De dónde sale la variación</h2>
          <table className="tabla compacta">
            <caption className="visualmente-oculto">Separación de la variación</caption>
            <tbody>
              <tr>
                <th scope="row">Consumo<div className="tenue chico">Se usó más o menos insumo que lo teórico, al costo real.</div></th>
                <td className="numero"><Variacion monto={v.consumo} /></td>
              </tr>
              <tr>
                <th scope="row">Precio<div className="tenue chico">Los insumos costaron distinto que en el estándar.</div></th>
                <td className="numero"><Variacion monto={v.precio} /></td>
              </tr>
              <tr>
                <th scope="row">Rendimiento<div className="tenue chico">Salió más o menos que lo planificado.</div></th>
                <td className="numero"><Variacion monto={v.rendimiento} /></td>
              </tr>
              <tr>
                <th scope="row"><strong>Total</strong></th>
                <td className="numero"><strong>{o.variacion !== null ? <Variacion monto={o.variacion} /> : '—'}</strong></td>
              </tr>
            </tbody>
          </table>
          <p className="tenue chico">
            La variación es de gestión: el elaborado entra al inventario a su costo real y el asiento no lleva una cuenta de variación.
            {o.asientoId ? <> <Link to={`/contabilidad/asientos/${o.asientoId}`}>Ver el asiento de la orden</Link>.</> : ' La orden no generó asiento (sin costo).'}
          </p>
        </section>
      )}

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-titulo-relleno"><h2>Estándar contra real por insumo</h2></div>
        <div className="tabla-desplazable">
          <table className="tabla compacta">
            <caption className="visualmente-oculto">Consumo teórico y real por insumo</caption>
            <thead>
              <tr>
                <th scope="col">Insumo</th>
                <th scope="col" className="numero">Teórico</th>
                <th scope="col" className="numero">Real</th>
                <th scope="col" className="numero">Costo estándar</th>
                <th scope="col" className="numero">Costo del kardex</th>
                <th scope="col" className="numero">Costo teórico</th>
                <th scope="col" className="numero">Costo real</th>
                <th scope="col" className="numero">Variación de consumo</th>
              </tr>
            </thead>
            <tbody>
              {o.consumos.map((c) => (
                <tr key={c.linea}>
                  <td>{c.producto.nombre}</td>
                  <td className="numero">{cantidad(c.cantidadTeorica, c.producto.unidad)}</td>
                  <td className="numero">{c.cantidadReal !== null ? cantidad(c.cantidadReal, c.producto.unidad) : '—'}</td>
                  <td className="numero">{pesosUnitarios(c.costoEstandarUnitario)}</td>
                  <td className="numero">{c.costoUnitario !== null ? pesosUnitarios(c.costoUnitario) : '—'}</td>
                  <td className="numero">{formatearPesos(c.costoTeorico)}</td>
                  <td className="numero">{c.costoReal !== null ? formatearPesos(c.costoReal) : '—'}</td>
                  <td className="numero">{c.variacionConsumo !== null ? <Variacion monto={c.variacionConsumo} /> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

/**
 * Terminar: cantidad producida y cantidad real por insumo, prellenadas con lo planificado. Antes de confirmar se ve en
 * vivo el costo real estimado, el unitario y la variación. El costo de cada insumo se estima con su costo de hoy (el de
 * la receta vigente); el definitivo lo pone la API con el costo promedio del kardex al terminar.
 */
function DialogoTerminar({ orden: o, alCerrar, alListo }: { orden: OrdenProduccionDetalle; alCerrar(): void; alListo(data: OrdenProduccionDetalle): Promise<void> }) {
  const { puede } = useAuth();
  const [producida, setProducida] = useState(String(o.cantidadPlanificada));
  const [reales, setReales] = useState<Record<string, string>>(Object.fromEntries(o.consumos.map((c) => [c.producto.id, String(c.cantidadTeorica)])));
  const [nota, setNota] = useState('');
  const [lote, setLote] = useState({ codigo: o.lote?.codigo ?? '', vencimiento: o.lote?.vencimiento ?? '' });
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const costosHoy = useQuery({
    queryKey: ['receta', o.producto.id],
    queryFn: async () => (await api.get<RecetaDetalle>(`/recetas/${o.producto.id}`)).data,
    enabled: puede('recetas.ver'),
    retry: false,
  });
  const costoDe = (productoId: string, estandar: number) => costosHoy.data?.receta?.insumos.find((i) => i.producto.id === productoId)?.costoUnitario ?? estandar;
  const conCostoHoy = !!costosHoy.data?.receta;

  const u = o.producto.unidad;
  const cantProducida = leerNumero(producida);
  const producidaValida = cantProducida > 0 && (u !== 'UN' || Number.isInteger(cantProducida));
  const filas = o.consumos.map((c) => {
    const real = leerNumero(reales[c.producto.id] ?? '');
    const valida = real >= 0;
    const costo = costoDe(c.producto.id, c.costoEstandarUnitario);
    return { c, real, valida, costo, costoReal: valida ? real * costo : 0, falta: valida && real > c.stock };
  });
  const costoReal = Math.round(filas.reduce((t, f) => t + f.costoReal, 0));
  const unitario = producidaValida ? costoReal / cantProducida : null;
  const estandarProducido = producidaValida ? Math.round(o.costoEstandarUnitario * cantProducida) : null;
  const variacion = estandarProducido !== null ? costoReal - estandarProducido : null;
  const consumo = Math.round(filas.reduce((t, f) => t + (f.valida ? (f.real - f.c.cantidadTeorica) * f.costo : 0), 0));
  const rendimiento = producidaValida ? Math.round(o.costoEstandarUnitario * (o.cantidadPlanificada - cantProducida)) : 0;
  const precio = variacion !== null ? variacion - consumo - rendimiento : 0;
  const quedanNegativos = filas.filter((f) => f.falta);

  const terminar = async (e: FormEvent) => {
    e.preventDefault();
    if (!producidaValida) return setError(u === 'UN' ? 'La cantidad producida debe ser un número entero mayor que cero' : 'La cantidad producida debe ser mayor que cero');
    const mala = filas.find((f) => !f.valida);
    if (mala) return setError(`Revisa la cantidad real de «${mala.c.producto.nombre}»: puede ser cero, pero no negativa.`);
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<OrdenProduccionDetalle>(`/produccion/ordenes/${o.id}/terminar`, {
        cantidadProducida: cantProducida,
        consumos: filas.map((f) => ({ productoId: f.c.producto.id, cantidadReal: f.real })),
        nota: nota.trim() || undefined,
        ...(o.lote ? { lote: { codigo: lote.codigo, vencimiento: lote.vencimiento || null } } : {}),
      });
      await alListo(data);
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={`Terminar la orden N° ${o.numero}`} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={terminar}>
        <Campo
          etiqueta={`Cantidad producida de ${o.producto.nombre} (${cantidad(2, u).split(' ')[1]})`}
          type="number"
          min={u === 'UN' ? 1 : 0.001}
          step={u === 'UN' ? 1 : 'any'}
          valor={producida}
          alCambiar={setProducida}
          error={producida && !producidaValida ? 'Debe ser mayor que cero' : undefined}
          ayuda={`Planificado: ${cantidad(o.cantidadPlanificada, u)}.`}
          required
        />
        <div className="tabla-desplazable vista-previa-consumos">
          <table className="tabla compacta">
            <caption className="visualmente-oculto">Cantidad real usada de cada insumo</caption>
            <thead><tr><th scope="col">Insumo</th><th scope="col" className="numero">Teórico</th><th scope="col" className="numero">Real usado</th><th scope="col" className="numero">Costo estimado</th></tr></thead>
            <tbody>
              {filas.map(({ c, valida, costoReal: costoFila, falta }) => (
                <tr key={c.linea}>
                  <td>
                    {c.producto.nombre}
                    {falta && <div className="chico texto-peligro"><span aria-hidden="true">▲ </span>el stock quedará negativo</div>}
                  </td>
                  <td className="numero">{cantidad(c.cantidadTeorica, c.producto.unidad)}</td>
                  <td className="numero">
                    <input
                      type="number"
                      min={0}
                      step="any"
                      className="corto"
                      aria-label={`Cantidad real usada de ${c.producto.nombre}, en ${cantidad(2, c.producto.unidad).split(' ')[1]}`}
                      aria-invalid={!valida || undefined}
                      value={reales[c.producto.id] ?? ''}
                      onChange={(e) => setReales({ ...reales, [c.producto.id]: e.target.value })}
                    />
                  </td>
                  <td className="numero">{valida ? formatearPesos(Math.round(costoFila)) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <dl className="resumen-receta" aria-live="polite">
          <div><dt>Costo real</dt><dd>{formatearPesos(costoReal)}</dd></div>
          <div><dt>Por {cantidad(1, u)}</dt><dd>{unitario !== null ? pesosUnitarios(unitario) : '—'}</dd></div>
          <div><dt>Estándar de lo producido</dt><dd>{estandarProducido !== null ? formatearPesos(estandarProducido) : '—'}</dd></div>
          <div><dt>Variación</dt><dd>{variacion !== null ? <Variacion monto={variacion} /> : '—'}</dd></div>
        </dl>
        {variacion !== null && variacion !== 0 && (
          <p className="tenue chico">
            Consumo {pesosConSigno(consumo, formatearPesos)} · precio {pesosConSigno(precio, formatearPesos)} · rendimiento {pesosConSigno(rendimiento, formatearPesos)}.
          </p>
        )}
        <p className="tenue chico">
          {conCostoHoy ? 'Estimado con el costo de hoy de cada insumo.' : 'Estimado con el costo estándar de cada insumo.'} El costo definitivo es el
          promedio del kardex al terminar. {quedanNegativos.length > 0 ? 'Se puede terminar aunque el stock quede negativo.' : ''}
        </p>
        {o.lote && (
          <div className="rejilla-2">
            <Campo etiqueta="Lote de lo producido" required maxLength={40} valor={lote.codigo} alCambiar={(codigo) => setLote({ ...lote, codigo })} />
            <Campo etiqueta="Vence" type="date" valor={lote.vencimiento} alCambiar={(vencimiento) => setLote({ ...lote, vencimiento })} ayuda="Déjala vacía si no vence" />
          </div>
        )}
        <Campo etiqueta="Nota (opcional)" valor={nota} alCambiar={setNota} maxLength={500} />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Terminando…' : 'Terminar orden'}</button>
        </div>
      </form>
    </Modal>
  );
}

function DialogoAnular({ orden: o, alCerrar, alListo }: { orden: OrdenProduccionDetalle; alCerrar(): void; alListo(data: OrdenProduccionDetalle): Promise<void> }) {
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const anular = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<OrdenProduccionDetalle>(`/produccion/ordenes/${o.id}/anular`, { motivo: motivo.trim() || undefined });
      await alListo(data);
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Anular la orden N° ${o.numero}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={anular}>
        <p>La orden queda anulada y no mueve stock ni genera asiento. No se puede deshacer.</p>
        <Campo etiqueta="Motivo (opcional)" valor={motivo} alCambiar={setMotivo} maxLength={300} />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton peligro" disabled={enviando}>{enviando ? 'Anulando…' : 'Anular orden'}</button>
        </div>
      </form>
    </Modal>
  );
}
