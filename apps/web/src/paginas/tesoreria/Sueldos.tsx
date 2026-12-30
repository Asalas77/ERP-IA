import { type FormEvent, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { formatearPesos, parsearMonto } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import Modal from '../../componentes/Modal';
import { fechaDia } from '../../formato';
import { hoy } from '../contabilidad/tipos';
import { nombreMes } from '../impuestos/tipos';
import { SelectorCuentaTesoreria } from './comun';

type Tipo = 'liquido' | 'imposiciones';
interface Pago { id: string; tipo: Tipo; aQuien: string | null; fecha: string; monto: number; cuenta: string; anulado: boolean; motivo: string | null; conciliado: boolean }
interface Sueldo {
  id: string; periodo: string; fecha: string; detalle: string | null; haberes: number; liquido: number; impuestoUnico: number; aportes: number; imposiciones: number; costo: number;
  anulado: boolean; motivo: string | null; creadoPor: string; porPagar: Record<Tipo, number>; pagos: Pago[];
}
interface Respuesta { anio: number; datos: Sueldo[]; costo: number; porPagar: number }

const NOMBRE: Record<Tipo, string> = { liquido: 'Sueldos', imposiciones: 'Imposiciones' };

/** Sueldos del mes: los totales de las liquidaciones, y lo que se va pagando de ellos. */
export default function Sueldos() {
  const { preguntar } = useConfirmar();
  const qc = useQueryClient();
  const [parametros, setParametros] = useSearchParams();
  const anioHoy = Number(hoy().slice(0, 4));
  const anio = Number(parametros.get('anio')) || anioHoy;
  const [anotando, setAnotando] = useState(false);
  const [pagando, setPagando] = useState<{ sueldo: Sueldo; tipo: Tipo } | null>(null);
  const [mensaje, setMensaje] = useState<{ tipo: 'exito' | 'error'; texto: string } | null>(null);
  const consulta = useQuery({ queryKey: ['sueldos', anio], queryFn: async () => (await api.get<Respuesta>('/sueldos', { params: { anio } })).data, placeholderData: keepPreviousData });
  const d = consulta.data;

  const listo = async (texto: string) => {
    setAnotando(false);
    setPagando(null);
    await qc.invalidateQueries({ queryKey: ['sueldos'] });
    setMensaje({ tipo: 'exito', texto });
  };
  const anular = async (ruta: string, titulo: string, detalle: string) => {
    const motivo = await preguntar({ titulo, detalle, etiqueta: 'Motivo', ejemplo: 'Monto equivocado', accion: 'Anular', peligro: true });
    if (!motivo) return;
    setMensaje(null);
    try {
      await api.post(ruta, { motivo });
      await listo('Quedó anulado.');
    } catch (e) {
      setMensaje({ tipo: 'error', texto: mensajeError(e) });
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Sueldos</h1>
          <p className="tenue">Anota los totales de las liquidaciones del mes y lo que vas pagando. La app no calcula las liquidaciones ni declara en Previred.</p>
        </div>
        <button className="boton primario" onClick={() => { setMensaje(null); setAnotando(true); }}>Anotar sueldos</button>
      </header>
      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      <label className="campo">
        <span>Año</span>
        <select value={anio} onChange={(e) => setParametros({ anio: e.target.value }, { replace: true })}>{Array.from({ length: 5 }, (_, i) => anioHoy - i).map((a) => <option key={a} value={a}>{a}</option>)}</select>
      </label>
      {d && (
        <section className="tarjeta propinas-cifras">
          <div><span className="tenue">Por pagar</span><strong>{formatearPesos(d.porPagar)}</strong></div>
          <div><span className="tenue">Costo para la empresa en {d.anio}</span><strong>{formatearPesos(d.costo)}</strong></div>
        </section>
      )}
      {d && !d.datos.length && <p className="vacio tenue">No hay sueldos anotados en {d.anio}.</p>}
      {d?.datos.map((s) => (
        <section key={s.id} className={`tarjeta${s.anulado ? ' inactiva' : ''}`}>
          <div className="tarjeta-encabezado">
            <h2>{nombreMes(s.periodo)}{s.detalle && ` · ${s.detalle}`}</h2>
            {s.anulado ? <span className="texto-peligro chico">Anulado: {s.motivo}</span> : s.porPagar.liquido + s.porPagar.imposiciones === 0 ? <span className="insignia exito">Pagado</span> : <span className="insignia practica">Por pagar</span>}
          </div>
          <dl className="semana-cifras">
            <div><dt>Haberes</dt><dd>{formatearPesos(s.haberes)}</dd></div>
            <div><dt>Líquido</dt><dd>{formatearPesos(s.liquido)}</dd>{s.porPagar.liquido > 0 && <dd className="chico">Faltan {formatearPesos(s.porPagar.liquido)}</dd>}</div>
            <div><dt>Imposiciones</dt><dd>{formatearPesos(s.imposiciones)}</dd>{s.porPagar.imposiciones > 0 && <dd className="chico">Faltan {formatearPesos(s.porPagar.imposiciones)}</dd>}</div>
            {s.impuestoUnico > 0 && <div><dt>Impuesto único</dt><dd>{formatearPesos(s.impuestoUnico)}</dd><dd className="chico tenue">Se paga con el F29</dd></div>}
            <div><dt>Costo empresa</dt><dd>{formatearPesos(s.costo)}</dd></div>
          </dl>
          {s.pagos.length > 0 && (
            <ul className="lista-simple">
              {s.pagos.map((p) => (
                <li key={p.id} className={p.anulado ? 'inactiva' : ''}>
                  <span>
                    <strong>{formatearPesos(p.monto)}</strong> · {NOMBRE[p.tipo]}{p.aQuien && ` de ${p.aQuien}`} · {fechaDia(p.fecha)} desde {p.cuenta}
                    {p.conciliado && <span className="tenue"> · conciliado</span>}
                    {p.anulado && <span className="texto-peligro"> · anulado: {p.motivo}</span>}
                  </span>
                  {!p.anulado && <button className="boton fantasma chico" onClick={() => void anular(`/sueldos/pagos/${p.id}/anular`, `¿Anular el pago de ${formatearPesos(p.monto)}?`, 'El monto vuelve a quedar por pagar.')}>Anular</button>}
                </li>
              ))}
            </ul>
          )}
          {!s.anulado && (
            <div className="acciones">
              {!s.pagos.some((p) => !p.anulado) && <button className="boton fantasma" onClick={() => void anular(`/sueldos/${s.id}/anular`, `¿Anular los sueldos de ${nombreMes(s.periodo)}?`, 'Se quitan del resultado del mes.')}>Anular</button>}
              {(['imposiciones', 'liquido'] as const).map((tipo) => s.porPagar[tipo] > 0 && (
                <button key={tipo} className="boton secundario" onClick={() => { setMensaje(null); setPagando({ sueldo: s, tipo }); }}>Pagar {NOMBRE[tipo].toLowerCase()}</button>
              ))}
            </div>
          )}
        </section>
      ))}
      {anotando && <Anotar anotados={d?.datos.filter((s) => !s.anulado).map((s) => s.periodo) ?? []} alCerrar={() => setAnotando(false)} alGuardar={() => listo('Sueldos anotados. Ya están en el resultado del mes.')} />}
      {pagando && <Pagar {...pagando} alCerrar={() => setPagando(null)} alGuardar={() => listo('Pago anotado.')} />}
    </div>
  );
}

function Anotar({ anotados, alCerrar, alGuardar }: { anotados: string[]; alCerrar(): void; alGuardar(): Promise<void> }) {
  const [id] = useState(() => crypto.randomUUID());
  const mesHoy = hoy().slice(0, 7);
  const [f, setF] = useState({ periodo: mesHoy, haberes: '', liquido: '', impuestoUnico: '', aportes: '', detalle: '' });
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const cambiar = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const n = (t: string) => (t.trim() ? parsearMonto(t) : 0);
  const [haberes, liquido, impuesto, aportes] = [f.haberes, f.liquido, f.impuestoUnico, f.aportes].map(n);
  const completos = haberes !== null && liquido !== null && impuesto !== null && aportes !== null && haberes > 0 && liquido > 0;
  const imposiciones = completos ? haberes - liquido - impuesto + aportes : 0;

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (!completos) return setError('Revisa los montos: van en pesos, por ejemplo 1.250.000');
    if (liquido + impuesto > haberes) return setError('El líquido más el impuesto único no puede superar los haberes');
    setEnviando(true);
    setError('');
    try {
      await api.post('/sueldos', { id, periodo: f.periodo, haberes, liquido, impuestoUnico: impuesto, aportes, ...(f.detalle.trim() ? { detalle: f.detalle.trim() } : {}) });
      await alGuardar();
    } catch (err) {
      setError(mensajeError(err, 'No pudimos anotarlos. Inténtalo de nuevo: no se anotarán dos veces.'));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo="Anotar sueldos" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">Suma las liquidaciones del mes, o pídele los totales a quien las hace.</p>
        <Campo etiqueta="Mes" type="month" required max={mesHoy} valor={f.periodo} alCambiar={cambiar('periodo')} />
        {anotados.includes(f.periodo) && <Aviso tipo="practica">Ya hay sueldos anotados de {nombreMes(f.periodo)}. Esto se suma a ellos.</Aviso>}
        <Campo etiqueta="Total de haberes" inputMode="numeric" required valor={f.haberes} alCambiar={cambiar('haberes')} ayuda="Sueldo base, gratificación, horas extra y bonos, antes de los descuentos" />
        <Campo etiqueta="Total líquido" inputMode="numeric" required valor={f.liquido} alCambiar={cambiar('liquido')} ayuda="Lo que recibe el personal" />
        <Campo etiqueta="Impuesto único" inputMode="numeric" valor={f.impuestoUnico} alCambiar={cambiar('impuestoUnico')} ayuda="Solo si a alguien se le descontó: pasa al F29 del mes" />
        <Campo etiqueta="Aportes de la empresa" inputMode="numeric" valor={f.aportes} alCambiar={cambiar('aportes')} ayuda="Seguro de cesantía, seguro de invalidez y mutual, según la planilla de Previred" />
        <Campo etiqueta="Detalle" valor={f.detalle} alCambiar={cambiar('detalle')} maxLength={120} placeholder="Opcional: equipo de cocina" />
        {completos && imposiciones >= 0 && <p>Imposiciones por pagar: <strong>{formatearPesos(imposiciones)}</strong> · Costo para la empresa: <strong>{formatearPesos(haberes + aportes)}</strong></p>}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Anotando…' : 'Anotar sueldos'}</button>
        </div>
      </form>
    </Modal>
  );
}

function Pagar({ sueldo: s, tipo, alCerrar, alGuardar }: { sueldo: Sueldo; tipo: Tipo; alCerrar(): void; alGuardar(): Promise<void> }) {
  const { puede } = useAuth();
  const [id] = useState(() => crypto.randomUUID());
  const [monto, setMonto] = useState(String(s.porPagar[tipo]));
  const [fecha, setFecha] = useState(hoy());
  const [aQuien, setAQuien] = useState('');
  const [cuentaId, setCuentaId] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const valor = parsearMonto(monto);
    if (!valor || valor < 1) return setError('Revisa el monto: va en pesos, por ejemplo 450.000');
    setEnviando(true);
    setError('');
    try {
      await api.post(`/sueldos/${s.id}/pagos`, { id, tipo, monto: valor, fecha, ...(aQuien.trim() ? { aQuien: aQuien.trim() } : {}), ...(cuentaId ? { cuentaTesoreriaId: cuentaId } : {}) });
      await alGuardar();
    } catch (err) {
      setError(mensajeError(err, 'No pudimos anotar el pago. Inténtalo de nuevo: no se anotará dos veces.'));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={`Pagar ${NOMBRE[tipo].toLowerCase()} de ${nombreMes(s.periodo)}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">Quedan {formatearPesos(s.porPagar[tipo])}. La app no transfiere: haz el pago en tu banco y anótalo aquí.{tipo === 'liquido' && ' Si haces una transferencia por persona, anota un pago por cada una y el banco los reconocerá solo.'}</p>
        <Campo etiqueta="Monto" inputMode="numeric" required valor={monto} alCambiar={setMonto} />
        <Campo etiqueta="Fecha" type="date" required max={hoy()} valor={fecha} alCambiar={setFecha} />
        {tipo === 'liquido' && <Campo etiqueta="A quién" valor={aQuien} alCambiar={setAQuien} maxLength={80} placeholder="Opcional, si pagas persona por persona" />}
        {puede('tesoreria.ver') && <SelectorCuentaTesoreria etiqueta="Desde" valor={cuentaId} alCambiar={setCuentaId} opcional="Banco principal" />}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Anotando…' : 'Anotar pago'}</button>
        </div>
      </form>
    </Modal>
  );
}
