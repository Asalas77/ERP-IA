import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { fechaDia, formatearMoneda, plural, textoTipoCambio } from '../../formato';
import Modal from '../../componentes/Modal';
import { ESTADOS_DIFERENCIAS, TIPOS_PARTIDA, type PartidaDiferencia, type RespuestaDiferencias } from '../monedas/tipos';
import { hoy, nombrePeriodo, numeroAsiento } from './tipos';

/** Monto con signo: los negativos entre paréntesis. */
const monto = (n: number | null | undefined) => {
  if (n === null || n === undefined) return '—';
  return n < 0 ? `(${formatearPesos(-n)})` : formatearPesos(n);
};
const periodoValido = (p: string | null) => !!p && /^\d{4}-(0[1-9]|1[0-2])$/.test(p);

/** Efecto en resultados de una partida: en la UF va a resultado por unidades de reajuste; en las demás, a diferencia de cambio. */
function efecto(p: PartidaDiferencia): string {
  if (p.resultado === 0) return '';
  if (p.moneda === 'CLF') return p.resultado > 0 ? 'reajuste a favor' : 'reajuste en contra';
  return p.resultado > 0 ? 'ganancia' : 'pérdida';
}

/** La API enlaza los créditos a /tesoreria/creditos/:id; en la web los créditos están en Créditos e inversiones. */
const enlacePartida = (p: PartidaDiferencia) => (p.tipo === 'credito' ? '/tesoreria/financiamiento' : p.enlace);

/**
 * Ajuste mensual de las diferencias de cambio no realizadas: cada cuenta de tesorería, documento de proveedor, factura
 * de exportación por cobrar y crédito en moneda extranjera o UF se lleva al tipo de cambio del último día del mes. Registra solo la diferencia
 * con el saldo en pesos actual, en un asiento por período.
 */
export default function DiferenciasCambio() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const editable = puede('contabilidad.ajustes');
  const [parametros, setParametros] = useSearchParams();
  const periodoParam = parametros.get('periodo');
  const periodo = periodoValido(periodoParam) ? periodoParam! : hoy().slice(0, 7);
  const [confirmando, setConfirmando] = useState(false);
  const [error, setError] = useState('');
  const [exito, setExito] = useState('');

  const consulta = useQuery({
    queryKey: ['contabilidad', 'diferencias-cambio', periodo],
    queryFn: async () => (await api.get<RespuestaDiferencias>(`/contabilidad/diferencias-cambio/${periodo}`)).data,
  });
  const d = consulta.data;
  const conAjuste = (d?.partidas ?? []).filter((p) => p.ajuste !== 0 || p.resultado !== 0);
  const [anio, mes] = periodo.split('-').map(Number);

  const cambiarPeriodo = (p: string) => {
    if (!periodoValido(p)) return;
    setError('');
    setExito('');
    setParametros({ periodo: p }, { replace: true });
  };

  const estado = d ? ESTADOS_DIFERENCIAS[d.estado] ?? ESTADOS_DIFERENCIAS.pendiente : null;
  const puedeRegistrar = !!d && !d.periodoCerrado && d.estado === 'pendiente' && conAjuste.length > 0;

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/contabilidad">Contabilidad</Link><Link to="/contabilidad/cierre">Cierre de mes</Link></p>
          <h1>Diferencias de cambio {estado && <span className={`insignia ${estado.tono}`}>{estado.texto}</span>}</h1>
          <p className="tenue">
            Al último día del mes, los saldos en moneda extranjera o UF se valorizan al tipo de cambio de cierre. Se registra solo la diferencia con el saldo en pesos actual,
            en los dos libros. Los tipos de cambio se mantienen en <Link to="/configuracion/monedas">Monedas</Link>.
          </p>
        </div>
        {editable && (
          <div className="acciones-linea">
            <button
              className="boton primario"
              onClick={() => setConfirmando(true)}
              disabled={!puedeRegistrar}
              title={d?.periodoCerrado ? 'El período está cerrado' : d && !puedeRegistrar ? 'No hay diferencias pendientes' : undefined}
            >
              Registrar
            </button>
          </div>
        )}
      </header>

      <section className="tarjeta filtros">
        <label className="filtro-fecha">
          <span>Período</span>
          <input type="month" value={periodo} max={hoy().slice(0, 7)} onChange={(e) => cambiarPeriodo(e.target.value)} required />
        </label>
        {d && <span className="tenue chico">Tipos de cambio al {fechaDia(d.fecha)}</span>}
      </section>

      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {error && <Aviso tipo="error">{error}</Aviso>}
      {exito && <Aviso tipo="exito">{exito}</Aviso>}
      {d?.advertencias.map((t, i) => <Aviso key={i} tipo="practica">{t}</Aviso>)}
      {d?.periodoCerrado && d.estado === 'pendiente' && conAjuste.length > 0 && (
        <Aviso tipo="practica">{nombrePeriodo(anio, mes)} está cerrado: para registrar sus diferencias, reábrelo en <Link to="/contabilidad/cierre">Cierre de mes</Link>.</Aviso>
      )}
      {!d && !consulta.error && <p className="tenue">Calculando las diferencias de {nombrePeriodo(anio, mes).toLowerCase()}…</p>}

      {d && (
        <>
          <section className="tarjeta cifras ajuste-cifras">
            <div>
              <span className="tenue chico">Efecto en resultados{d.total ? ` · ${d.total > 0 ? 'ganancia neta' : 'pérdida neta'}` : ''}</span>
              <strong>{monto(d.total)}</strong>
            </div>
            <div><span className="tenue chico">Partidas</span><strong>{d.partidas.length}</strong></div>
            {d.asientoId && (
              <div>
                <span className="tenue chico">Asiento</span>
                <Link to={`/contabilidad/asientos/${d.asientoId}`}>Ver el asiento{d.asiento ? ` ${numeroAsiento(d.asiento)}` : ' registrado'}</Link>
              </div>
            )}
          </section>
          {d.partidas.length === 0 ? (
            <section className="tarjeta"><p className="vacio tenue">No hay saldos en moneda extranjera ni en UF a esta fecha.</p></section>
          ) : (
            <div className="tarjetas-ajustes">
              {TIPOS_PARTIDA.map((t) => {
                const partidas = d.partidas.filter((p) => p.tipo === t.valor);
                if (!partidas.length) return null;
                return <TablaPartidas key={t.valor} titulo={t.texto} ayuda={t.ayuda} partidas={partidas} fecha={d.fecha} />;
              })}
            </div>
          )}
        </>
      )}

      {confirmando && d && (
        <DialogoRegistrar
          periodo={periodo}
          datos={d}
          alCerrar={() => setConfirmando(false)}
          alListo={async (r) => {
            qc.setQueryData(['contabilidad', 'diferencias-cambio', periodo], r);
            setExito(`Diferencias de cambio de ${nombrePeriodo(anio, mes).toLowerCase()} registradas (${plural(conAjuste.length, 'partida', 'partidas')}).`);
            setError('');
            await qc.invalidateQueries({ queryKey: ['contabilidad'], predicate: (q) => q.queryKey[1] !== 'diferencias-cambio' });
          }}
        />
      )}
    </div>
  );
}

function TablaPartidas({ titulo, ayuda, partidas, fecha }: { titulo: string; ayuda: string; partidas: PartidaDiferencia[]; fecha: string }) {
  const d = { fecha };
  const total = partidas.reduce((s, p) => s + p.resultado, 0);
  return (
    <section className="tarjeta sin-relleno">
      <div className="tarjeta-encabezado">
        <div>
          <h2>{titulo}</h2>
          <p className="tenue chico">{ayuda}</p>
        </div>
      </div>
      <div className="tabla-desplazable sin-marco">
        <table className="tabla compacta tabla-ajuste">
          <thead>
            <tr>
              <th scope="col">Partida</th>
              <th scope="col" className="numero">Saldo en origen</th>
              <th scope="col" className="numero">Tipo de cambio</th>
              <th scope="col" className="numero">Valor al cierre</th>
              <th scope="col" className="numero">Saldo en pesos</th>
              <th scope="col" className="numero">Ajuste</th>
              <th scope="col" className="numero">Resultado</th>
            </tr>
          </thead>
          <tbody>
            {partidas.map((p) => (
              <tr key={`${p.tipo}-${p.referencia}`}>
                <td>{enlacePartida(p) ? <Link to={enlacePartida(p)!}>{p.nombre}</Link> : p.nombre}</td>
                <td className="numero">{formatearMoneda(p.saldoOrigen, p.moneda)}</td>
                <td className="numero">
                  {textoTipoCambio(p.tipoCambio)}
                  {d.fecha !== p.fechaTipoCambio && <div className="tenue chico">del {fechaDia(p.fechaTipoCambio)}</div>}
                </td>
                <td className="numero">{monto(p.objetivoPesos)}</td>
                <td className="numero">{monto(p.saldoPesos)}</td>
                <td className="numero">{monto(p.ajuste)}</td>
                <td className="numero">
                  <strong>{monto(p.resultado)}</strong>
                  {efecto(p) && <div className="tenue chico">{efecto(p)}</div>}
                </td>
              </tr>
            ))}
          </tbody>
          {partidas.length > 1 && (
            <tfoot><tr><th scope="row" colSpan={6}>Total</th><th role="cell" className="numero">{monto(total)}</th></tr></tfoot>
          )}
        </table>
      </div>
    </section>
  );
}

function DialogoRegistrar({ periodo, datos, alCerrar, alListo }: { periodo: string; datos: RespuestaDiferencias; alCerrar(): void; alListo(r: RespuestaDiferencias): Promise<void> }) {
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const partidas = datos.partidas.filter((p) => p.ajuste !== 0 || p.resultado !== 0);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<RespuestaDiferencias>(`/contabilidad/diferencias-cambio/${periodo}/registrar`);
      await alListo(data);
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo="Registrar diferencias de cambio" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p>Se registra un asiento del período, en los dos libros, con un efecto neto en resultados de {monto(datos.total)}:</p>
        <ul className="lista-advertencias">
          {partidas.map((p) => (
            <li key={`${p.tipo}-${p.referencia}`}><strong>{p.nombre}</strong>: {monto(p.resultado)}{efecto(p) ? ` (${efecto(p)})` : ''}</li>
          ))}
        </ul>
        <p className="tenue chico">
          Si el período ya tenía un asiento de diferencias de cambio, se reversa y se crea de nuevo. En el libro tributario, el criterio (art. 41 de la LIR y régimen Pro Pyme) debe
          revisarlo el contador.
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
