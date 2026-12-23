import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { fecha } from '../../formato';

interface Uso {
  mes: string;
  consultas: number;
  usd: number;
}
interface Config {
  disponible: boolean;
  activo: boolean;
  topeUsdMes: number;
  activadoPor: string | null;
  activadoEn: string | null;
  mes: Uso;
  anteriores: Uso[];
}

const CLAVE = ['asistente', 'config'];
const dolares = (n: number) => `US$ ${n.toLocaleString('es-CL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const nombreMes = (m: string) => new Date(Number(m.slice(0, 4)), Number(m.slice(5)) - 1, 1).toLocaleDateString('es-CL', { month: 'long', year: 'numeric' });

/** /configuracion/asistente: qué datos salen de la empresa, activarlo, su tope y su gasto. */
export default function Asistente() {
  const config = useQuery({ queryKey: CLAVE, queryFn: async () => (await api.get<Config>('/asistente/config')).data });
  const c = config.data;
  return (
    <div className="pagina angosta">
      <header className="pagina-encabezado">
        <h1>Asistente con IA</h1>
        <p className="tenue">Responde preguntas sobre el negocio con los datos que cada persona puede ver. No cambia nada por su cuenta.</p>
      </header>
      {config.error && <Aviso tipo="error">{mensajeError(config.error)}</Aviso>}
      {config.isLoading && <p className="tenue">Cargando…</p>}
      {c && !c.disponible && <Aviso>Falta la credencial del asistente en el servidor. Mientras tanto no funciona: pídela a quien administra el servidor.</Aviso>}
      <section className="tarjeta asistente-explica">
        <h2>Qué datos salen de la empresa</h2>
        <p>Para responder, el sistema envía información a <strong>Anthropic</strong>, la empresa estadounidense que ofrece el modelo de inteligencia artificial Claude. En cada pregunta se envía:</p>
        <ul>
          <li>La pregunta y lo anterior de esa conversación.</li>
          <li>El resultado de lo que consulta para responder. Puede incluir montos y nombres de productos, clientes, proveedores y vendedores.</li>
          <li>El nombre y rubro de la empresa, sus sucursales y el nombre de pila de quien pregunta.</li>
        </ul>
        <p>
          Según su documentación, Anthropic conserva estos datos 30 días con este modelo y no los usa para entrenar sin permiso expreso. Lo que sus sistemas marquen por seguridad puede guardarlo hasta 2 años. Fuentes:{' '}
          <a href="https://platform.claude.com/docs/en/manage-claude/api-and-data-retention" target="_blank" rel="noreferrer">retención de datos de la API</a> y{' '}
          <a href="https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data" target="_blank" rel="noreferrer">plazos de conservación</a> (en inglés).
        </p>
        <p className="tenue">En este sistema, cada persona ve solo sus propias conversaciones y puede eliminarlas. Eliminarlas aquí no adelanta el plazo de Anthropic.</p>
      </section>
      {c && <Formulario key={`${c.activo}-${c.topeUsdMes}`} config={c} />}
      {c && (
        <section className="tarjeta">
          <h2>Gasto</h2>
          <p><strong>{dolares(c.mes.usd)}</strong> de {dolares(c.topeUsdMes)} en {nombreMes(c.mes.mes)}, con {c.mes.consultas.toLocaleString('es-CL')} {c.mes.consultas === 1 ? 'pregunta' : 'preguntas'}.</p>
          <progress className="asistente-gasto" max={c.topeUsdMes} value={Math.min(c.mes.usd, c.topeUsdMes)} aria-label="Gasto del mes respecto del tope" />
          <p className="tenue chico">Es una estimación con los precios publicados por Anthropic, sin impuestos. El cobro exacto está en la cuenta de Anthropic del servidor.</p>
          {c.anteriores.length > 0 && (
            <table className="tabla compacta">
              <thead><tr><th scope="col">Mes</th><th scope="col" className="numero">Preguntas</th><th scope="col" className="numero">Gasto</th></tr></thead>
              <tbody>{c.anteriores.map((m) => <tr key={m.mes}><td>{nombreMes(m.mes)}</td><td className="numero">{m.consultas.toLocaleString('es-CL')}</td><td className="numero">{dolares(m.usd)}</td></tr>)}</tbody>
            </table>
          )}
        </section>
      )}
    </div>
  );
}

function Formulario({ config: c }: { config: Config }) {
  const qc = useQueryClient();
  const [activo, setActivo] = useState(c.activo);
  const [tope, setTope] = useState(String(c.topeUsdMes));
  const [error, setError] = useState<unknown>(null);
  const [ocupado, setOcupado] = useState(false);
  const bloqueado = !c.disponible && !c.activo;
  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setOcupado(true);
    try {
      qc.setQueryData(CLAVE, (await api.put<Config>('/asistente/config', { activo, topeUsdMes: Number(tope) })).data);
      void qc.invalidateQueries({ queryKey: ['asistente', 'estado'] });
    } catch (err) {
      setError(err);
    } finally {
      setOcupado(false);
    }
  };
  return (
    <form className="tarjeta formulario" onSubmit={guardar}>
      <h2>Uso en esta empresa</h2>
      <label className={`casilla ${bloqueado ? 'deshabilitada' : ''}`}>
        <input type="checkbox" checked={activo} disabled={bloqueado} onChange={(e) => setActivo(e.target.checked)} />
        <span>Activar el asistente y enviar a Anthropic los datos descritos arriba</span>
      </label>
      {c.activo && c.activadoEn && <p className="tenue chico">Activado{c.activadoPor && ` por ${c.activadoPor}`} el {fecha(c.activadoEn)}.</p>}
      <Campo etiqueta="Tope de gasto por mes, en dólares" type="number" min={1} max={10000} step="0.01" required valor={tope} alCambiar={setTope} error={erroresDeCampos(error).topeUsdMes} />
      <p className="tenue chico">Al llegar al tope, el asistente deja de responder hasta el mes siguiente. La respuesta en curso puede pasarlo por poco.</p>
      {!!error && <Aviso tipo="error">{mensajeError(error)}</Aviso>}
      <div className="acciones"><button type="submit" className="boton primario" disabled={ocupado || (activo === c.activo && Number(tope) === c.topeUsdMes)}>{ocupado ? 'Guardando…' : 'Guardar'}</button></div>
    </form>
  );
}
