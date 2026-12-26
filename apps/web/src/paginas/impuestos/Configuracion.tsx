import { FormEvent, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { hoy, MESES } from '../contabilidad/tipos';
import { aEntero } from '../tesoreria/comun';
import { TarjetasImpuestos } from './ConfigImpuestos';
import { FormSocios, TablaIpc, TablaTratamientos } from './ConfigRenta';
import { REGIMENES, type ConfiguracionTributaria, type RegimenTributario, type Utm } from './tipos';

/** "0,25" o "0.25" -> 0.25. */
const aDecimal = (t: string) => {
  const n = Number(t.trim().replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
};

/** Régimen tributario, tasa de PPM, tasas de impuestos, UTM por mes (remanente del F29) y, para la renta anual, IPC, socios y tratamiento de cuentas. */
export default function Configuracion() {
  const { puede } = useAuth();
  const gestionar = puede('impuestos.gestionar');
  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>Configuración tributaria</h1>
        <p className="tenue">Datos que usa ERP-IA para calcular los impuestos de tus documentos, el F29 y la renta anual. Si no estás seguro, confírmalos con tu contador.</p>
      </header>
      <FormRegimen gestionar={gestionar} />
      <TarjetasImpuestos gestionar={gestionar} />
      <TablaUtm gestionar={gestionar} />
      <h2 className="subtitulo">Renta anual</h2>
      <TablaIpc gestionar={gestionar} />
      <FormSocios gestionar={gestionar} />
      <TablaTratamientos gestionar={gestionar} />
    </div>
  );
}

function FormRegimen({ gestionar }: { gestionar: boolean }) {
  const qc = useQueryClient();
  const config = useQuery({
    queryKey: ['impuestos', 'configuracion'],
    queryFn: async () => (await api.get<ConfiguracionTributaria>('/impuestos/configuracion')).data,
  });
  const [regimen, setRegimen] = useState<RegimenTributario>('pro_pyme_general');
  const [tasa, setTasa] = useState('');
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');
  const [enviando, setEnviando] = useState(false);
  useEffect(() => {
    if (!config.data) return;
    setRegimen(config.data.regimenTributario);
    setTasa(config.data.tasaPpm.toLocaleString('es-CL', { maximumFractionDigits: 3 }));
  }, [config.data]);

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    const tasaPpm = aDecimal(tasa);
    if (!Number.isFinite(tasaPpm) || tasaPpm < 0 || tasaPpm >= 100) return setError('La tasa de PPM debe ser un porcentaje, por ejemplo 0,25');
    setError('');
    setAviso('');
    setEnviando(true);
    try {
      await api.put('/impuestos/configuracion', { regimenTributario: regimen, tasaPpm });
      await qc.invalidateQueries({ queryKey: ['impuestos', 'configuracion'] });
      setAviso('Cambios guardados. Se aplican al próximo cálculo del F29.');
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setEnviando(false);
    }
  };

  const ayuda = REGIMENES.find((r) => r.valor === regimen)?.ayuda;
  return (
    <section className="tarjeta">
      <h2>Régimen y PPM</h2>
      {config.error && <Aviso tipo="error">{mensajeError(config.error)}</Aviso>}
      <form className="formulario" onSubmit={guardar}>
        <div className="rejilla-2">
          <label className="campo">
            <span className="etiqueta">Régimen tributario</span>
            <select value={regimen} onChange={(e) => setRegimen(e.target.value as RegimenTributario)} disabled={!gestionar || !config.data}>
              {REGIMENES.map((r) => <option key={r.valor} value={r.valor}>{r.texto}</option>)}
            </select>
            {ayuda && <small className="campo-ayuda">{ayuda}</small>}
          </label>
          <label className="campo">
            <span className="etiqueta">Tasa de PPM (%)</span>
            <input value={tasa} onChange={(e) => setTasa(e.target.value)} inputMode="decimal" required disabled={!gestionar || !config.data} placeholder="0,25" />
            <small className="campo-ayuda">Código 115 del F29. En Pro Pyme general está rebajada a la mitad entre agosto de 2025 y diciembre de 2027 (Ley 21.755): 0,125 %, o 0,25 % si el año anterior vendiste más de 50.000 UF. Confírmala con tu contador.</small>
          </label>
        </div>
        {aviso && <Aviso tipo="exito">{aviso}</Aviso>}
        {error && <Aviso tipo="error">{error}</Aviso>}
        {gestionar && (
          <div className="acciones">
            <button className="boton primario" disabled={enviando || !config.data}>{enviando ? 'Guardando…' : 'Guardar'}</button>
          </div>
        )}
      </form>
    </section>
  );
}

function TablaUtm({ gestionar }: { gestionar: boolean }) {
  const qc = useQueryClient();
  const anioActual = Number(hoy().slice(0, 4));
  const [anio, setAnio] = useState(anioActual);
  const [valores, setValores] = useState<Record<string, string>>({});
  const [guardando, setGuardando] = useState('');
  const [error, setError] = useState('');
  const utm = useQuery({
    queryKey: ['impuestos', 'utm'],
    queryFn: async () => {
      const { data } = await api.get<Utm[] | { datos: Utm[] }>('/impuestos/utm');
      return Array.isArray(data) ? data : data.datos;
    },
  });
  const guardados = Object.fromEntries((utm.data ?? []).map((u) => [u.periodo, u.valor]));

  const guardar = async (periodo: string) => {
    const valor = aEntero(valores[periodo] ?? '');
    if (valor <= 0) return setError('Escribe el valor de la UTM en pesos');
    setError('');
    setGuardando(periodo);
    try {
      await api.put('/impuestos/utm', { periodo, valor });
      await qc.invalidateQueries({ queryKey: ['impuestos', 'utm'] });
      setValores((v) => {
        const resto = { ...v };
        delete resto[periodo];
        return resto;
      });
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setGuardando('');
    }
  };

  return (
    <section className="tarjeta sin-relleno">
      <div className="tarjeta-encabezado encabezado-tabla">
        <div>
          <h2>Unidad Tributaria Mensual (UTM)</h2>
          <p className="tenue chico">Se usa para reajustar el remanente de crédito de un mes al siguiente. Los valores los publica el SII y se descargan solos desde el portal de indicadores (<Link to="/configuracion/monedas">Monedas</Link>); uno ingresado a mano no se cambia.</p>
        </div>
        <div className="acciones-linea selector-anio">
          <button className="boton fantasma chico" onClick={() => setAnio(anio - 1)} aria-label="Año anterior">←</button>
          <strong aria-live="polite">{anio}</strong>
          <button className="boton fantasma chico" onClick={() => setAnio(anio + 1)} disabled={anio > anioActual} aria-label="Año siguiente">→</button>
        </div>
      </div>
      {(error || utm.error) && <div className="encabezado-tabla"><Aviso tipo="error">{error || mensajeError(utm.error)}</Aviso></div>}
      <table className="tabla compacta">
        <thead><tr><th scope="col">Mes</th><th scope="col" className="numero">Valor</th>{gestionar && <th />}</tr></thead>
        <tbody>
          {MESES.map((nombre, i) => {
            const periodo = `${anio}-${String(i + 1).padStart(2, '0')}`;
            const guardado = guardados[periodo];
            const editado = valores[periodo];
            const cambiado = editado !== undefined && aEntero(editado) !== guardado;
            return (
              <tr key={periodo}>
                <td>{nombre} {anio}</td>
                <td className="numero">
                  {gestionar ? (
                    <input
                      className="monto corto"
                      inputMode="numeric"
                      aria-label={`UTM de ${nombre} ${anio}`}
                      placeholder="Sin valor"
                      value={editado ?? (guardado !== undefined ? guardado.toLocaleString('es-CL') : '')}
                      onChange={(e) => setValores({ ...valores, [periodo]: e.target.value })}
                      onKeyDown={(e) => e.key === 'Enter' && cambiado && guardar(periodo)}
                    />
                  ) : guardado !== undefined ? (
                    formatearPesos(guardado)
                  ) : (
                    <span className="tenue">Sin valor</span>
                  )}
                </td>
                {gestionar && (
                  <td className="numero">
                    {cambiado && (
                      <button className="boton secundario chico" onClick={() => guardar(periodo)} disabled={guardando === periodo}>
                        {guardando === periodo ? 'Guardando…' : 'Guardar'}
                      </button>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
