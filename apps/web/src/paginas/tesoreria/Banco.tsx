import { FormEvent, useState } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { aPesos, esPesos, fechaDia, formatearMoneda, leerDecimalMoneda, plural, siglaMoneda, textoTipoCambio } from '../../formato';
import { CampoTipoCambio } from '../monedas/comun';
import { SelectorCuenta } from '../contabilidad/comun';
import type { CuentaCorta } from '../contabilidad/tipos';
import { hoy } from '../compras/tipos';
import Modal from '../../componentes/Modal';
import { aEntero, MontoConSigno, porcentaje, useCuentasTesoreria } from './comun';
import ImportarCartola from './ImportarCartola';
import { ESTADOS_MOVIMIENTO, nombreBanco, REGLAS_CALCE, TIPOS_REFERENCIA, type Candidato, type Movimiento, type PaginaMovimientos } from './tipos';
import { useParametros } from '../../parametros';

type Dialogo = null | 'importar' | 'manual' | { conciliar: Movimiento };

/** Movimientos de una cuenta bancaria y su conciliación con lo registrado en el sistema. */
export default function Banco() {
  const { id = '' } = useParams();
  const { puede } = useAuth();
  const conciliar = puede('tesoreria.conciliar');
  const qc = useQueryClient();
  const { confirmar: confirmarAccion, preguntar } = useConfirmar();
  const cuentas = useCuentasTesoreria();
  const cuenta = cuentas.data?.find((c) => c.id === id);
  const [estado, setEstado] = useState('');
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [dialogo, setDialogo] = useState<Dialogo>(null);
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');
  const [ocupado, setOcupado] = useState(false);

  const filtros = { estado: estado || undefined, desde: desde || undefined, hasta: hasta || undefined };
  const movimientos = useInfiniteQuery({
    queryKey: ['tesoreria', 'movimientos', id, filtros],
    queryFn: async ({ pageParam }) =>
      (await api.get<PaginaMovimientos>(`/tesoreria/cuentas/${id}/movimientos`, { params: { ...filtros, cursor: pageParam || undefined } })).data,
    initialPageParam: '',
    getNextPageParam: (ultima) => ultima.siguiente || undefined,
  });
  const lista = movimientos.data?.pages.flatMap((p) => p.datos) ?? [];

  const refrescar = () => qc.invalidateQueries({ queryKey: ['tesoreria'] });
  const ejecutar = async (accion: () => Promise<string | void>) => {
    setError('');
    setAviso('');
    setOcupado(true);
    try {
      const texto = await accion();
      if (texto) setAviso(texto);
      await refrescar();
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };

  const { bancoConfianza } = useParametros();
  const calzar = () =>
    ejecutar(async () => {
      const { data } = await api.post<{ propuestas: number }>(`/tesoreria/cuentas/${id}/calzar`);
      return data.propuestas ? `Encontramos ${plural(data.propuestas, 'propuesta', 'propuestas')} de conciliación. Revísalas abajo.` : 'No encontramos nuevas coincidencias.';
    });

  /** Trae todas las propuestas de la cuenta (no solo las de la página visible) y confirma las de confianza alta. */
  const confirmarSeguras = () =>
    ejecutar(async () => {
      const ids: string[] = [];
      let cursor: string | undefined;
      do {
        const { data } = await api.get<PaginaMovimientos>(`/tesoreria/cuentas/${id}/movimientos`, { params: { estado: 'propuesto', cursor } });
        for (const m of data.datos) if (m.conciliacion?.estado === 'propuesta' && m.conciliacion.confianza * 100 >= bancoConfianza - 1e-9) ids.push(m.conciliacion.id);
        cursor = data.siguiente || undefined;
      } while (cursor);
      if (!ids.length) return `No hay propuestas con confianza de ${bancoConfianza} % o más.`;
      if (!(await confirmarAccion({ titulo: `¿Confirmar ${plural(ids.length, 'propuesta', 'propuestas')}?`, detalle: `Son las que tienen una confianza de ${bancoConfianza} % o más.`, accion: 'Confirmar' }))) return;
      await api.post('/tesoreria/conciliaciones/confirmar', { ids });
      return `${plural(ids.length, 'movimiento conciliado', 'movimientos conciliados')}.`;
    });

  const confirmar = (m: Movimiento) => ejecutar(async () => void (await api.post('/tesoreria/conciliaciones/confirmar', { ids: [m.conciliacion!.id] })));
  const descartar = (m: Movimiento) => ejecutar(async () => void (await api.post(`/tesoreria/conciliaciones/${m.conciliacion!.id}/descartar`)));
  const deshacer = async (m: Movimiento) => {
    const seguir = await confirmarAccion({
      titulo: '¿Deshacer la conciliación?',
      detalle: 'Si generó un asiento, se reversa, y el movimiento vuelve a quedar pendiente.',
      accion: 'Deshacer conciliación',
      peligro: true,
    });
    if (!seguir) return;
    ejecutar(async () => void (await api.post(`/tesoreria/conciliaciones/${m.conciliacion!.id}/deshacer`)));
  };
  const ignorar = async (m: Movimiento) => {
    const motivo = await preguntar({ titulo: '¿Ignorar este movimiento?', etiqueta: 'Motivo', ejemplo: 'Traspaso entre cuentas propias', accion: 'Ignorar movimiento' });
    if (!motivo) return;
    ejecutar(async () => void (await api.post(`/tesoreria/movimientos/${m.id}/ignorar`, { motivo })));
  };

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/tesoreria">Tesorería</Link></p>
          <h1>{cuenta?.nombre ?? 'Cuenta bancaria'}</h1>
          {cuenta && (
            <p className="tenue">
              {nombreBanco(cuenta.banco)}{cuenta.numero ? ` · N° ${cuenta.numero}` : ''}
              {!esPesos(cuenta.moneda) && ` · Cuenta en ${siglaMoneda(cuenta.moneda)} · Saldo ${formatearMoneda(cuenta.saldoOrigen ?? 0, cuenta.moneda)}`} · Saldo contable{' '}
              {formatearPesos(cuenta.saldoContable)}
              {cuenta.saldoCartola !== null ? ` · Saldo cartola ${formatearPesos(cuenta.saldoCartola)}` : ''}
            </p>
          )}
        </div>
        <div className="acciones-linea">
          <Link to={`/tesoreria/cuentas/${id}/conciliacion`} className="boton secundario">Informe de conciliación</Link>
          {conciliar && <button className="boton primario" onClick={() => setDialogo('importar')}>Importar cartola</button>}
        </div>
      </header>

      {conciliar && (
        <section className="tarjeta barra-banco">
          <p className="tenue chico">Verde: conciliado. Amarillo: hay una propuesta que revisar. Blanco: falta encontrar con qué calza.</p>
          <div className="acciones-linea">
            <button className="boton secundario chico" onClick={() => setDialogo('manual')}>Agregar movimiento a mano</button>
            <button className="boton secundario chico" onClick={calzar} disabled={ocupado}>Volver a buscar coincidencias</button>
            <button className="boton primario chico" onClick={confirmarSeguras} disabled={ocupado}>Confirmar las de {bancoConfianza} % o más</button>
          </div>
        </section>
      )}

      {aviso && <Aviso tipo="exito">{aviso}</Aviso>}
      {(error || movimientos.error) && <Aviso tipo="error">{error || mensajeError(movimientos.error)}</Aviso>}

      <section className="tarjeta filtros">
        <select aria-label="Estado" value={estado} onChange={(e) => setEstado(e.target.value)}>
          <option value="">Todos los estados</option>
          {Object.entries(ESTADOS_MOVIMIENTO).map(([k, v]) => <option key={k} value={k}>{v.texto}</option>)}
        </select>
        <label className="filtro-fecha"><span>Desde</span><input type="date" value={desde} max={hasta || undefined} onChange={(e) => setDesde(e.target.value)} /></label>
        <label className="filtro-fecha"><span>Hasta</span><input type="date" value={hasta} min={desde || undefined} onChange={(e) => setHasta(e.target.value)} /></label>
      </section>

      <section className="tarjeta sin-relleno">
        {movimientos.isSuccess && lista.length === 0 ? (
          <p className="vacio tenue">{estado || desde || hasta ? 'No hay movimientos con esos filtros.' : 'Todavía no hay movimientos. Importa la cartola del banco para empezar.'}</p>
        ) : (
          <div className="tabla-desplazable sin-marco">
            <table className="tabla tabla-movimientos">
              <thead>
                <tr><th scope="col">Fecha</th><th scope="col">Glosa</th><th scope="col" className="numero">Monto</th><th scope="col" className="numero solo-escritorio">Saldo</th><th scope="col">Conciliación</th><th /></tr>
              </thead>
              <tbody>
                {lista.map((m) => (
                  <FilaMovimiento key={m.id} m={m} moneda={cuenta?.moneda} conciliar={conciliar} ocupado={ocupado}
                    alConfirmar={() => confirmar(m)} alDescartar={() => descartar(m)} alDeshacer={() => deshacer(m)} alIgnorar={() => ignorar(m)}
                    alConciliar={() => setDialogo({ conciliar: m })} />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {movimientos.hasNextPage && (
          <div className="pie-tabla">
            <button className="boton secundario" onClick={() => movimientos.fetchNextPage()} disabled={movimientos.isFetchingNextPage}>
              {movimientos.isFetchingNextPage ? 'Cargando…' : 'Ver más movimientos'}
            </button>
          </div>
        )}
      </section>

      {dialogo === 'importar' && <ImportarCartola cuentaId={id} alCerrar={() => setDialogo(null)} alImportar={refrescar} />}
      {dialogo === 'manual' && <MovimientoManual cuentaId={id} moneda={cuenta?.moneda ?? 'CLP'} alCerrar={() => setDialogo(null)} alGuardar={async () => { setDialogo(null); await refrescar(); }} />}
      {dialogo && typeof dialogo === 'object' && (
        <ConciliarManual movimiento={dialogo.conciliar} alCerrar={() => setDialogo(null)} alConciliar={async () => { setDialogo(null); await refrescar(); }} />
      )}
    </div>
  );
}

function FilaMovimiento({ m, moneda, conciliar, ocupado, alConfirmar, alDescartar, alDeshacer, alIgnorar, alConciliar }: {
  m: Movimiento; moneda?: string; conciliar: boolean; ocupado: boolean;
  alConfirmar(): void; alDescartar(): void; alDeshacer(): void; alIgnorar(): void; alConciliar(): void;
}) {
  const c = m.conciliacion;
  const e = ESTADOS_MOVIMIENTO[m.estado] ?? { texto: m.estado, tono: 'neutra' as const };
  return (
    <tr className={`mov-${m.estado}`}>
      <td className="sin-salto">{fechaDia(m.fecha)}</td>
      <td>
        {m.glosa}
        {m.documento && <div className="tenue chico">Doc. {m.documento}</div>}
      </td>
      <td className="numero">
        <MontoConSigno monto={m.monto} />
        {m.montoOrigen != null && <div className="tenue chico">{formatearMoneda(m.montoOrigen, moneda)}{m.tipoCambio ? ` a ${textoTipoCambio(m.tipoCambio)}` : ''}</div>}
      </td>
      <td className="numero solo-escritorio tenue">{m.saldo === null ? '—' : formatearPesos(m.saldo)}</td>
      <td className="celda-conciliacion">
        <span className={`insignia ${e.tono}`}>{e.texto}</span>
        {c && c.estado !== 'descartada' && (
          <div className="chico">
            {TIPOS_REFERENCIA[c.referencia.tipo] ?? c.referencia.tipo}: {c.referencia.texto}
            <div className="tenue">
              {REGLAS_CALCE[c.regla] ?? c.regla}{c.estado === 'propuesta' ? ` · confianza ${porcentaje(c.confianza)}` : ''}
              {c.asientoId && <> · <Link to={`/contabilidad/asientos/${c.asientoId}`}>ver asiento</Link></>}
            </div>
          </div>
        )}
      </td>
      <td className="numero">
        {conciliar && (
          <div className="acciones-fila">
            {m.estado === 'propuesto' && c?.estado === 'propuesta' && (
              <>
                <button className="boton primario chico" onClick={alConfirmar} disabled={ocupado}>Confirmar</button>
                <button className="boton fantasma chico" onClick={alDescartar} disabled={ocupado}>Descartar</button>
              </>
            )}
            {(m.estado === 'pendiente' || m.estado === 'propuesto') && (
              <>
                <button className="boton secundario chico" onClick={alConciliar} disabled={ocupado}>Conciliar a mano</button>
                <button className="boton fantasma chico" onClick={alIgnorar} disabled={ocupado}>Ignorar</button>
              </>
            )}
            {m.estado === 'conciliado' && c && <button className="boton fantasma chico" onClick={alDeshacer} disabled={ocupado}>Deshacer</button>}
          </div>
        )}
      </td>
    </tr>
  );
}

/** Conciliación manual: elegir un pago, cobro o cheque registrado, o registrar el movimiento contra una cuenta contable. */
function ConciliarManual({ movimiento, alCerrar, alConciliar }: { movimiento: Movimiento; alCerrar(): void; alConciliar(): Promise<void> }) {
  const [modo, setModo] = useState<'documento' | 'cuenta'>('documento');
  const candidatos = useQuery({
    queryKey: ['tesoreria', 'candidatos', movimiento.id],
    queryFn: async () => (await api.get<{ datos: Candidato[] }>(`/tesoreria/movimientos/${movimiento.id}/candidatos`)).data.datos,
  });
  const [elegido, setElegido] = useState<Candidato | null>(null);
  const [cuenta, setCuenta] = useState<CuentaCorta | null>(null);
  const [glosa, setGlosa] = useState(movimiento.glosa);
  const [aprender, setAprender] = useState(true);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    let cuerpo: object;
    if (modo === 'documento') {
      if (!elegido) return setError('Elige con qué documento calza el movimiento');
      cuerpo = { referencia: { tipo: elegido.tipo, id: elegido.id } };
    } else {
      if (!cuenta) return setError('Elige la cuenta contable');
      cuerpo = { cuentaId: cuenta.id, glosa: glosa.trim(), aprender };
    }
    setError('');
    setEnviando(true);
    try {
      await api.post(`/tesoreria/movimientos/${movimiento.id}/conciliar`, cuerpo);
      await alConciliar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo="Conciliar a mano" alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">
          {fechaDia(movimiento.fecha)} · {movimiento.glosa} · <MontoConSigno monto={movimiento.monto} />
        </p>
        <div className="segmentos" role="radiogroup" aria-label="Cómo conciliar">
          <button type="button" role="radio" aria-checked={modo === 'documento'} className={modo === 'documento' ? 'activo' : ''} onClick={() => setModo('documento')}>Elegir un documento</button>
          <button type="button" role="radio" aria-checked={modo === 'cuenta'} className={modo === 'cuenta' ? 'activo' : ''} onClick={() => setModo('cuenta')}>Registrar contra una cuenta</button>
        </div>
        {modo === 'documento' ? (
          candidatos.isLoading ? (
            <p className="tenue">Buscando pagos, cobros y cheques parecidos…</p>
          ) : candidatos.data?.length ? (
            <ul className="lista-candidatos">
              {candidatos.data.map((c) => (
                <li key={`${c.tipo}-${c.id}`}>
                  <label className={`candidato${elegido === c ? ' elegido' : ''}`}>
                    <input type="radio" name="candidato" checked={elegido === c} onChange={() => setElegido(c)} />
                    <span>
                      <strong>{TIPOS_REFERENCIA[c.tipo] ?? c.tipo}</strong> · {c.texto}
                      <span className="tenue chico"> · {fechaDia(c.fecha)}</span>
                    </span>
                    <span className="numero">{formatearPesos(c.monto)}</span>
                  </label>
                </li>
              ))}
            </ul>
          ) : (
            <p className="tenue">No encontramos pagos, cobros ni cheques sin conciliar parecidos a este movimiento. Puedes registrarlo contra una cuenta.</p>
          )
        ) : (
          <>
            <SelectorCuenta etiqueta="Cuenta contable" valor={cuenta} alCambiar={setCuenta} requerido />
            <Campo etiqueta="Glosa del asiento" valor={glosa} alCambiar={setGlosa} required maxLength={200} />
            <label className="casilla">
              <input type="checkbox" checked={aprender} onChange={(e) => setAprender(e.target.checked)} />
              Recordar: la próxima vez que llegue un movimiento con una glosa parecida, proponer esta misma cuenta
            </label>
            <p className="tenue chico">Se crea un asiento entre el banco y esta cuenta por {formatearPesos(Math.abs(movimiento.monto))}.</p>
          </>
        )}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>Conciliar</button>
        </div>
      </form>
    </Modal>
  );
}

function MovimientoManual({ cuentaId, moneda, alCerrar, alGuardar }: { cuentaId: string; moneda: string; alCerrar(): void; alGuardar(): Promise<void> }) {
  const enOrigen = !esPesos(moneda);
  const [tipoCambio, setTipoCambio] = useState(NaN);
  const [fecha, setFecha] = useState(hoy());
  const [glosa, setGlosa] = useState('');
  const [sentido, setSentido] = useState<'abono' | 'cargo'>('abono');
  const [monto, setMonto] = useState('');
  const [documento, setDocumento] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    const valor = enOrigen ? leerDecimalMoneda(monto) : aEntero(monto);
    if (!(valor > 0)) return setError('Indica un monto mayor que cero');
    setError('');
    setEnviando(true);
    const firmado = sentido === 'cargo' ? -valor : valor;
    try {
      // En una cuenta en moneda extranjera se manda el monto en esa moneda y su tipo de cambio; la API calcula los pesos.
      const importe = enOrigen ? { montoOrigen: firmado, tipoCambio: tipoCambio > 0 ? tipoCambio : undefined } : { monto: firmado };
      await api.post(`/tesoreria/cuentas/${cuentaId}/movimientos`, { fecha, glosa: glosa.trim(), ...importe, documento: documento.trim() || undefined });
      await alGuardar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo="Agregar movimiento a mano" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={guardar}>
        <p className="tenue chico">Para un movimiento que aparece en el banco pero no vino en la cartola.</p>
        <div className="segmentos" role="radiogroup" aria-label="Tipo de movimiento">
          <button type="button" role="radio" aria-checked={sentido === 'abono'} className={sentido === 'abono' ? 'activo' : ''} onClick={() => setSentido('abono')}>Abono (entra dinero)</button>
          <button type="button" role="radio" aria-checked={sentido === 'cargo'} className={sentido === 'cargo' ? 'activo' : ''} onClick={() => setSentido('cargo')}>Cargo (sale dinero)</button>
        </div>
        <div className="rejilla-2">
          <Campo etiqueta="Fecha" type="date" valor={fecha} alCambiar={setFecha} required />
          {enOrigen ? (
            <Campo etiqueta={`Monto (${siglaMoneda(moneda)})`} inputMode="decimal" valor={monto} alCambiar={setMonto} required
              ayuda={tipoCambio > 0 && leerDecimalMoneda(monto) > 0 ? `Equivale a ${formatearPesos(aPesos(leerDecimalMoneda(monto), tipoCambio))}` : undefined} />
          ) : (
            <Campo etiqueta="Monto" inputMode="numeric" valor={monto} alCambiar={setMonto} required />
          )}
        </div>
        {enOrigen && <CampoTipoCambio moneda={moneda} fecha={fecha} alCambiar={setTipoCambio} />}
        <Campo etiqueta="Glosa" valor={glosa} alCambiar={setGlosa} required maxLength={200} />
        <Campo etiqueta="N° de documento (opcional)" valor={documento} alCambiar={setDocumento} maxLength={40} />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>Agregar</button>
        </div>
      </form>
    </Modal>
  );
}
