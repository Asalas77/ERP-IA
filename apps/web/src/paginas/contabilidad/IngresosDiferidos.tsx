import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { fechaDia, plural } from '../../formato';
import Modal from '../../componentes/Modal';
import { SelectorAuxiliar, SelectorCuenta, type Auxiliar } from './comun';
import {
  ESTADOS_INGRESO_DIFERIDO,
  hoy,
  leerMonto,
  nombrePeriodo,
  nombreTipoIngreso,
  TIPOS_INGRESO_DIFERIDO,
  type CuentaCorta,
  type IngresoDiferido,
  type Reconocimiento,
  type TipoIngresoDiferido,
} from './tipos';

const textoMes = (aaaamm: string) => {
  const [a, m] = aaaamm.split('-').map(Number);
  return nombrePeriodo(a, m).toLowerCase();
};

/** "Todo el 15-01-2027" o "Lineal en 3 meses desde enero 2027". */
const textoReconocimiento = (r: Reconocimiento) =>
  r.tipo === 'fecha' ? `Todo el ${fechaDia(r.fecha)}` : `Lineal en ${plural(r.meses, 'mes', 'meses')} desde ${textoMes(r.desde)}`;

/**
 * Ingresos diferidos: anticipos de clientes, tarjetas de regalo y otros cobros por adelantado. Al registrarlos se
 * cargan a caja o banco contra un pasivo; el ajuste mensual (en Ajustes IFRS) los reconoce como ingreso.
 */
export default function IngresosDiferidos() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const editable = puede('contabilidad.ajustes');
  const [nuevo, setNuevo] = useState(false);
  const [anulando, setAnulando] = useState<IngresoDiferido | null>(null);
  const [verAnulados, setVerAnulados] = useState(false);
  const [exito, setExito] = useState('');
  const consulta = useQuery({
    queryKey: ['contabilidad', 'ingresos-diferidos'],
    queryFn: async () => (await api.get<IngresoDiferido[]>('/contabilidad/ingresos-diferidos')).data,
  });
  const lista = (consulta.data ?? []).filter((i) => verAnulados || i.estado !== 'anulado');
  const pendienteTotal = (consulta.data ?? []).filter((i) => i.estado === 'vigente').reduce((s, i) => s + i.pendiente, 0);
  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['contabilidad'] });
  };

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/contabilidad">Contabilidad</Link><Link to="/contabilidad/ajustes">Ajustes IFRS</Link></p>
          <h1>Ingresos diferidos</h1>
          <p className="tenue">
            Cobros recibidos antes de entregar el bien o el servicio: todavía no son venta. Se registran contra un pasivo y se reconocen como ingreso mes a mes desde{' '}
            <Link to="/contabilidad/ajustes">Ajustes IFRS</Link>.
          </p>
        </div>
        {editable && (
          <div className="acciones-linea">
            <button className="boton primario" onClick={() => { setExito(''); setNuevo(true); }}>Nuevo ingreso diferido</button>
          </div>
        )}
      </header>

      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {exito && <Aviso tipo="exito">{exito}</Aviso>}

      {consulta.data && (
        <section className="tarjeta filtros">
          <label className="casilla">
            <input type="checkbox" checked={verAnulados} onChange={(e) => setVerAnulados(e.target.checked)} />
            <span>Mostrar anulados</span>
          </label>
          <span className="tenue chico">Por reconocer: <strong>{formatearPesos(pendienteTotal)}</strong></span>
        </section>
      )}

      <section className="tarjeta sin-relleno">
        {!consulta.data ? (
          <p className="cargando tenue">{consulta.isLoading ? 'Cargando…' : ''}</p>
        ) : lista.length === 0 ? (
          <p className="vacio tenue">{consulta.data.length ? 'No hay ingresos diferidos vigentes.' : 'Aún no hay ingresos diferidos.'}</p>
        ) : (
          <div className="tabla-desplazable sin-marco">
            <table className="tabla compacta">
              <thead>
                <tr>
                  <th scope="col">Fecha</th><th scope="col">Descripción</th><th scope="col">Tipo</th><th scope="col">Reconocimiento</th><th scope="col" className="numero">Monto</th><th scope="col" className="numero">Reconocido</th>
                  <th scope="col" className="numero">Pendiente</th><th scope="col">Estado</th><th />
                </tr>
              </thead>
              <tbody>
                {lista.map((i) => {
                  const estado = ESTADOS_INGRESO_DIFERIDO[i.estado] ?? ESTADOS_INGRESO_DIFERIDO.vigente;
                  return (
                    <tr key={i.id}>
                      <td>{fechaDia(i.fecha)}</td>
                      <td>
                        {i.descripcion}
                        {i.cliente && <div className="tenue chico">{i.cliente.razonSocial}</div>}
                        <div className="tenue chico">Ingreso: <span className="codigo-cuenta">{i.cuentaIngreso.codigo}</span> {i.cuentaIngreso.nombre}</div>
                      </td>
                      <td>{nombreTipoIngreso(i.tipo)}</td>
                      <td>{textoReconocimiento(i.reconocimiento)}</td>
                      <td className="numero">{formatearPesos(i.monto)}</td>
                      <td className="numero">{formatearPesos(i.reconocido)}</td>
                      <td className="numero">{formatearPesos(i.pendiente)}</td>
                      <td><span className={`insignia ${estado.tono}`}>{estado.texto}</span></td>
                      <td className="acciones-linea">
                        {i.asientoId && <Link to={`/contabilidad/asientos/${i.asientoId}`} className="boton fantasma chico">Asiento</Link>}
                        {editable && i.estado === 'vigente' && i.reconocido === 0 && (
                          <button type="button" className="boton fantasma chico" onClick={() => { setExito(''); setAnulando(i); }}>Anular</button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {nuevo && (
        <DialogoNuevo
          alCerrar={() => setNuevo(false)}
          alListo={async (i) => {
            setExito(`Ingreso diferido «${i.descripcion}» registrado por ${formatearPesos(i.monto)}.`);
            await refrescar();
          }}
        />
      )}
      {anulando && (
        <DialogoAnular
          ingreso={anulando}
          alCerrar={() => setAnulando(null)}
          alListo={async () => {
            setExito(`Ingreso diferido «${anulando.descripcion}» anulado: su asiento quedó reversado.`);
            await refrescar();
          }}
        />
      )}
    </div>
  );
}

function DialogoNuevo({ alCerrar, alListo }: { alCerrar(): void; alListo(i: IngresoDiferido): Promise<void> }) {
  const [descripcion, setDescripcion] = useState('');
  const [tipo, setTipo] = useState<TipoIngresoDiferido>('anticipo_cliente');
  const [cliente, setCliente] = useState<Auxiliar | null>(null);
  const [montoTexto, setMontoTexto] = useState('');
  const [fecha, setFecha] = useState(hoy());
  const [cuentaCobro, setCuentaCobro] = useState<CuentaCorta | null>(null);
  const [cuentaIngreso, setCuentaIngreso] = useState<CuentaCorta | null>(null);
  const [modo, setModo] = useState<'fecha' | 'lineal'>('fecha');
  const [fechaReconocer, setFechaReconocer] = useState(hoy());
  const [desde, setDesde] = useState(hoy().slice(0, 7));
  const [meses, setMeses] = useState('3');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const monto = leerMonto(montoTexto);
    const nMeses = Number(meses);
    if (!descripcion.trim()) return setError('Escribe una descripción');
    if (!Number.isFinite(monto) || monto <= 0) return setError('El monto debe ser mayor que 0');
    if (!cuentaCobro) return setError('Elige la cuenta donde entró el cobro (caja o banco)');
    if (!cuentaIngreso) return setError('Elige la cuenta de ingreso donde se reconocerá');
    if (modo === 'lineal' && (!Number.isInteger(nMeses) || nMeses < 1 || nMeses > 120)) return setError('Los meses deben ser un número entero entre 1 y 120');
    const reconocimiento: Reconocimiento = modo === 'fecha' ? { tipo: 'fecha', fecha: fechaReconocer } : { tipo: 'lineal', desde, meses: nMeses };
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<IngresoDiferido>('/contabilidad/ingresos-diferidos', {
        descripcion: descripcion.trim(),
        tipo,
        clienteId: cliente?.id,
        monto,
        fecha,
        cuentaCobroId: cuentaCobro.id,
        cuentaIngresoId: cuentaIngreso.id,
        reconocimiento,
      });
      await alListo(data);
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo="Nuevo ingreso diferido" alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={enviar}>
        <div className="rejilla-2">
          <Campo etiqueta="Descripción" valor={descripcion} alCambiar={setDescripcion} required maxLength={200} placeholder="Ej.: anticipo pedido de mobiliario" />
          <div className="campo">
            <label htmlFor="tipo-ingreso">Tipo</label>
            <select id="tipo-ingreso" value={tipo} onChange={(e) => setTipo(e.target.value as TipoIngresoDiferido)}>
              {TIPOS_INGRESO_DIFERIDO.map((t) => <option key={t.valor} value={t.valor}>{t.texto}</option>)}
            </select>
          </div>
          <SelectorAuxiliar tipo="cliente" valor={cliente} alCambiar={setCliente} />
          <Campo etiqueta="Monto cobrado ($)" valor={montoTexto} alCambiar={setMontoTexto} inputMode="numeric" required />
          <Campo etiqueta="Fecha del cobro" type="date" valor={fecha} alCambiar={setFecha} max={hoy()} required />
          <SelectorCuenta etiqueta="Cuenta del cobro (caja o banco)" valor={cuentaCobro} alCambiar={setCuentaCobro} requerido />
          <SelectorCuenta etiqueta="Cuenta de ingreso" valor={cuentaIngreso} alCambiar={setCuentaIngreso} requerido />
        </div>
        <fieldset className="fieldset-plano">
          <legend>Reconocimiento del ingreso</legend>
          <div className="segmentos" role="radiogroup" aria-label="Forma de reconocimiento">
            <button type="button" role="radio" aria-checked={modo === 'fecha'} className={modo === 'fecha' ? 'activo' : ''} onClick={() => setModo('fecha')}>Todo en una fecha</button>
            <button type="button" role="radio" aria-checked={modo === 'lineal'} className={modo === 'lineal' ? 'activo' : ''} onClick={() => setModo('lineal')}>Lineal en meses</button>
          </div>
          {modo === 'fecha' ? (
            <Campo etiqueta="Fecha de entrega o de uso" type="date" valor={fechaReconocer} alCambiar={setFechaReconocer} min={fecha} required ayuda="Todo el monto se reconoce como ingreso en el mes de esta fecha." />
          ) : (
            <div className="rejilla-2">
              <div className="campo">
                <label htmlFor="desde-ingreso">Desde el mes</label>
                <input id="desde-ingreso" type="month" value={desde} min={fecha.slice(0, 7)} onChange={(e) => e.target.value && setDesde(e.target.value)} required />
              </div>
              <Campo etiqueta="Meses" type="number" valor={meses} alCambiar={setMeses} min={1} max={120} step={1} required ayuda="Se reconoce una parte igual cada mes." />
            </div>
          )}
        </fieldset>
        <p className="tenue chico">
          Se registra un asiento en ambos libros: Debe la cuenta del cobro y Haber «Ingresos diferidos y anticipos de clientes». La emisión del documento tributario (boleta o
          factura del anticipo) no se hace aquí.
        </p>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Registrando…' : 'Registrar'}</button>
        </div>
      </form>
    </Modal>
  );
}

function DialogoAnular({ ingreso, alCerrar, alListo }: { ingreso: IngresoDiferido; alCerrar(): void; alListo(): Promise<void> }) {
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      await api.post(`/contabilidad/ingresos-diferidos/${ingreso.id}/anular`);
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo="Anular ingreso diferido" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p>
          ¿Anular «{ingreso.descripcion}» por {formatearPesos(ingreso.monto)}? Se reversa el asiento del cobro. Solo se puede mientras no se haya reconocido nada como ingreso.
        </p>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton peligro" disabled={enviando}>{enviando ? 'Anulando…' : 'Anular'}</button>
        </div>
      </form>
    </Modal>
  );
}
