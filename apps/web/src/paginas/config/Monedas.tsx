import { FormEvent, useMemo, useState } from 'react';
import { useQueryClient, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import type { DatosMoneda } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { fechaDia, fechaHora, leerDecimalMoneda, MONEDAS_RESPALDO, plural, siglaMoneda, textoTipoCambio } from '../../formato';
import { hoy, nombrePeriodo } from '../contabilidad/tipos';
import Modal from '../../componentes/Modal';
import { useMonedas } from '../monedas/comun';
import {
  FUENTES_TIPO_CAMBIO,
  type MonedaExtranjera,
  type ResultadoActualizacion,
  type ResultadoImportacion,
  type RespuestaTiposCambio,
  type TipoCambio,
} from '../monedas/tipos';

const periodoValido = (p: string | null) => !!p && /^\d{4}-(0[1-9]|1[0-2])$/.test(p);
const textoValor = (n: number) => n.toLocaleString('es-CL', { maximumFractionDigits: 6, useGrouping: false });
const extranjeras = (monedas: DatosMoneda[]) => monedas.filter((m) => m.codigo !== 'CLP');

/** Días del mes (AAAA-MM-DD), del más reciente al más antiguo, sin pasar de hoy. */
function diasDelMes(periodo: string): string[] {
  const [a, m] = periodo.split('-').map(Number);
  const ultimo = new Date(a, m, 0).getDate();
  const tope = hoy();
  const dias: string[] = [];
  for (let d = ultimo; d >= 1; d--) {
    const dia = `${periodo}-${String(d).padStart(2, '0')}`;
    if (dia <= tope) dias.push(dia);
  }
  return dias;
}

/** Monedas y tipos de cambio: una pestaña por moneda con los valores del mes, edición en línea, pegado desde Excel y descarga desde la CMF. */
export default function Monedas() {
  const { puede } = useAuth();
  const editable = puede('contabilidad.configurar');
  const qc = useQueryClient();
  const [parametros, setParametros] = useSearchParams();
  const catalogo = useMonedas();
  const lista = extranjeras(catalogo.monedas);
  const monedaParam = parametros.get('moneda');
  const moneda = lista.find((m) => m.codigo === monedaParam) ?? lista[0] ?? extranjeras(MONEDAS_RESPALDO)[0];
  const codigo = moneda.codigo as MonedaExtranjera;
  const periodoParam = parametros.get('periodo');
  const periodo = periodoValido(periodoParam) ? periodoParam! : hoy().slice(0, 7);
  const [pegando, setPegando] = useState(false);
  const [exito, setExito] = useState('');
  const [error, setError] = useState('');
  const [actualizando, setActualizando] = useState(false);

  const cambiar = (p: { moneda?: string; periodo?: string }) => {
    setExito('');
    setError('');
    setParametros({ moneda: p.moneda ?? codigo, periodo: p.periodo ?? periodo }, { replace: true });
  };

  const dias = useMemo(() => diasDelMes(periodo), [periodo]);
  const valores = useQuery({
    queryKey: ['tipos-cambio', codigo, periodo],
    queryFn: async () =>
      (await api.get<RespuestaTiposCambio>('/tipos-cambio', { params: { moneda: codigo, desde: `${periodo}-01`, hasta: dias[0] } })).data.datos,
    enabled: dias.length > 0,
  });
  const porFecha = new Map((valores.data ?? []).map((v) => [v.fecha.slice(0, 10), v]));
  const faltaHoy = catalogo.data?.faltaHoy ?? [];
  const nombre = (c: string) => catalogo.monedas.find((x) => x.codigo === c)?.nombre ?? c;

  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['tipos-cambio'] });
    await qc.invalidateQueries({ queryKey: ['monedas'] });
  };

  const actualizarCmf = async () => {
    setError('');
    setExito('');
    setActualizando(true);
    try {
      const { data } = await api.post<ResultadoActualizacion>('/tipos-cambio/actualizar', { periodo });
      const guardados = data.monedas.reduce((t, m) => t + m.guardados, 0);
      const respetados = data.monedas.reduce((t, m) => t + m.respetados, 0);
      const fallas = data.monedas.filter((m) => m.error);
      setExito(
        `${plural(guardados, 'valor descargado', 'valores descargados')} desde la CMF para ${nombrePeriodo(Number(data.periodo.slice(0, 4)), Number(data.periodo.slice(5, 7))).toLowerCase()}.` +
          (respetados ? ` Se respetaron ${plural(respetados, 'valor manual', 'valores manuales')}.` : ''),
      );
      if (fallas.length) setError(fallas.map((m) => `${nombre(m.moneda)}: ${m.error}`).join(' · '));
      await refrescar();
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setActualizando(false);
    }
  };

  const [a, m] = periodo.split('-').map(Number);

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Monedas y tipos de cambio</h1>
          <p className="tenue">
            Valor en pesos de cada moneda por día. Una operación usa el valor de su fecha o, si no hay, el último anterior. Las diferencias de cambio del mes se registran en{' '}
            <Link to="/contabilidad/diferencias-cambio">Diferencias de cambio</Link>.
          </p>
        </div>
        {editable && (
          <div className="acciones-linea">
            {catalogo.data?.descargaAutomatica && (
              <button className="boton secundario" onClick={actualizarCmf} disabled={actualizando}>{actualizando ? 'Actualizando…' : 'Actualizar desde la CMF'}</button>
            )}
            <button className="boton primario" onClick={() => setPegando(true)}>Pegar desde Excel</button>
          </div>
        )}
      </header>

      {catalogo.error && <Aviso tipo="error">{mensajeError(catalogo.error)}</Aviso>}
      {faltaHoy.length > 0 && (
        <Aviso tipo="practica">
          Falta el valor de hoy de {faltaHoy.map(nombre).join(', ')}: las operaciones de hoy usarán el último valor anterior. {!editable && 'Pídele a quien configura la contabilidad que lo ingrese.'}
        </Aviso>
      )}
      {error && <Aviso tipo="error">{error}</Aviso>}
      {exito && <Aviso tipo="exito">{exito}</Aviso>}

      <section className="tarjeta filtros">
        <div className="segmentos pestanas" role="tablist" aria-label="Moneda">
          {lista.map((x) => (
            <button key={x.codigo} role="tab" aria-selected={x.codigo === codigo} className={x.codigo === codigo ? 'activo' : ''} onClick={() => cambiar({ moneda: x.codigo })}>
              {x.nombre}
            </button>
          ))}
        </div>
        <label className="filtro-fecha">
          <span>Mes</span>
          <input type="month" value={periodo} max={hoy().slice(0, 7)} onChange={(e) => periodoValido(e.target.value) && cambiar({ periodo: e.target.value })} required />
        </label>
      </section>

      <section className="tarjeta sin-relleno" role="tabpanel" aria-label={`Valores del ${moneda.nombre}`}>
        <div className="tarjeta-encabezado">
          <h2>{moneda.nombre} · {nombrePeriodo(a, m)}</h2>
          {valores.data && <span className="tenue chico">{plural(valores.data.length, 'día con valor', 'días con valor')}</span>}
        </div>
        {valores.error && <Aviso tipo="error">{mensajeError(valores.error)}</Aviso>}
        {valores.isLoading && <p className="cargando tenue">Cargando…</p>}
        {dias.length === 0 && <p className="vacio tenue">Este mes todavía no empieza.</p>}
        {valores.data && dias.length > 0 && (
          <div className="tabla-desplazable sin-marco">
            <table className="tabla compacta">
              <thead><tr><th scope="col">Fecha</th><th scope="col" className="numero">Pesos por {siglaMoneda(codigo)}</th><th scope="col">Fuente</th><th scope="col" className="solo-escritorio">Actualizado</th></tr></thead>
              <tbody>
                {dias.map((dia) => (
                  <FilaValor key={dia} moneda={moneda} fecha={dia} valor={porFecha.get(dia)} editable={editable} alError={setError} alGuardar={refrescar} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {pegando && (
        <DialogoPegar
          moneda={moneda}
          alCerrar={() => setPegando(false)}
          alListo={async (texto) => {
            setPegando(false);
            setError('');
            setExito(texto);
            await refrescar();
          }}
        />
      )}
    </div>
  );
}

function FilaValor({ moneda, fecha, valor, editable, alError, alGuardar }: {
  moneda: DatosMoneda; fecha: string; valor: TipoCambio | undefined; editable: boolean; alError(e: string): void; alGuardar(): Promise<void>;
}) {
  const [editando, setEditando] = useState(false);
  const [texto, setTexto] = useState('');
  const [enviando, setEnviando] = useState(false);
  const fuente = valor ? FUENTES_TIPO_CAMBIO[valor.fuente] ?? FUENTES_TIPO_CAMBIO.manual : null;

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    const n = leerDecimalMoneda(texto);
    if (!Number.isFinite(n) || n <= 0) return alError(`${fechaDia(fecha)}: el valor debe ser un número mayor que cero`);
    alError('');
    setEnviando(true);
    try {
      await api.put('/tipos-cambio', { valores: [{ moneda: moneda.codigo, fecha, valor: n }] });
      setEditando(false);
      await alGuardar();
    } catch (err) {
      alError(`${fechaDia(fecha)}: ${mensajeError(err)}`);
    } finally {
      setEnviando(false);
    }
  };

  return (
    <tr>
      <td className="sin-salto">{fechaDia(fecha)}</td>
      <td className="numero">
        {editando ? (
          <form className="tasa-editable valor-editable" onSubmit={guardar}>
            <label className="visualmente-oculto" htmlFor={`tc-${fecha}`}>Valor del {moneda.nombre} el {fechaDia(fecha)}</label>
            <input id={`tc-${fecha}`} inputMode="decimal" value={texto} onChange={(e) => setTexto(e.target.value)} required disabled={enviando} autoFocus />
            <button className="boton primario chico" disabled={enviando}>Guardar</button>
            <button type="button" className="boton fantasma chico" onClick={() => setEditando(false)} disabled={enviando}>Cancelar</button>
          </form>
        ) : (
          <div className="tasa-editable valor-editable">
            {valor ? <span>{textoTipoCambio(valor.valor)}</span> : <span className="tenue">Sin valor</span>}
            {editable && (
              <button
                type="button"
                className="boton fantasma chico"
                onClick={() => { setTexto(valor ? textoValor(valor.valor) : ''); setEditando(true); }}
                aria-label={`${valor ? 'Cambiar' : 'Ingresar'} el valor del ${fechaDia(fecha)}`}
              >
                {valor ? 'Cambiar' : 'Ingresar'}
              </button>
            )}
          </div>
        )}
      </td>
      <td>{fuente ? <span className={`insignia ${fuente.tono}`}>{fuente.texto}</span> : <span className="tenue">—</span>}</td>
      <td className="solo-escritorio tenue chico">
        {valor?.actualizadoEn ? `${fechaHora(valor.actualizadoEn)}${valor.actualizadoPor ? ` · ${valor.actualizadoPor}` : ''}` : '—'}
      </td>
    </tr>
  );
}

/** Pegar fechas y valores desde Excel: la API revisa el texto (vista previa con los válidos y los errores por línea) y luego guarda los válidos. */
function DialogoPegar({ moneda, alCerrar, alListo }: { moneda: DatosMoneda; alCerrar(): void; alListo(texto: string): Promise<void> }) {
  const [texto, setTexto] = useState('');
  const [vista, setVista] = useState<ResultadoImportacion | null>(null);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const enviar = async (guardar: boolean) => {
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<ResultadoImportacion>('/tipos-cambio/importar', { moneda: moneda.codigo, texto, guardar });
      if (!guardar) {
        setVista(data);
        setEnviando(false);
        return;
      }
      await alListo(
        `${plural(data.guardados, 'valor importado', 'valores importados')} del ${moneda.nombre}.` +
          (data.respetados ? ` ${plural(data.respetados, 'fecha conservó su valor manual', 'fechas conservaron su valor manual')}.` : '') +
          (data.errores.length ? ` ${plural(data.errores.length, 'línea quedó fuera', 'líneas quedaron fuera')}.` : ''),
      );
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  const filas = vista
    ? [
        ...vista.validos.map((v) => ({ linea: v.linea, fecha: v.fecha, valor: v.valor as number | null, texto: '', mensaje: '' })),
        ...vista.errores.map((x) => ({ linea: x.linea, fecha: '', valor: null, texto: x.texto, mensaje: x.mensaje })),
      ].sort((x, y) => x.linea - y.linea)
    : [];

  return (
    <Modal titulo={`Pegar valores del ${moneda.nombre}`} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={(e) => { e.preventDefault(); void enviar(!!vista); }}>
        <label className="campo">
          <span className="etiqueta">Fecha y valor, una línea por día</span>
          <textarea
            rows={8}
            value={texto}
            onChange={(e) => { setTexto(e.target.value); setVista(null); }}
            placeholder={'02-01-2026;950,25\n03-01-2026;948,10'}
            spellCheck={false}
            required
          />
          <small className="campo-ayuda">Copia las dos columnas desde Excel o escribe «fecha;valor». Acepta coma decimal y fechas dd-mm-aaaa. No reemplaza los valores ingresados a mano.</small>
        </label>
        {vista && (
          <>
            <p className="chico">
              <strong>{plural(vista.validos.length, 'línea válida', 'líneas válidas')}</strong>
              {vista.errores.length > 0 && <span className="texto-peligro"> · {plural(vista.errores.length, 'línea con error', 'líneas con error')}</span>}
            </p>
            <div className="tabla-desplazable">
              <table className="tabla compacta">
                <thead><tr><th scope="col" className="numero">Línea</th><th scope="col">Fecha</th><th scope="col" className="numero">Valor</th><th scope="col">Revisión</th></tr></thead>
                <tbody>
                  {filas.length === 0 && <tr><td colSpan={4} className="tenue centrado">El texto no tiene líneas.</td></tr>}
                  {filas.map((f) => (
                    <tr key={`${f.linea}-${f.mensaje}`} className={f.mensaje ? 'fila-con-error' : undefined}>
                      <td className="numero">{f.linea}</td>
                      <td>{f.fecha ? fechaDia(f.fecha) : <span className="tenue">{f.texto}</span>}</td>
                      <td className="numero">{f.valor !== null ? textoTipoCambio(f.valor) : ''}</td>
                      <td>{f.mensaje ? <span className="texto-peligro chico">{f.mensaje}</span> : <span className="insignia exito">Válida</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          {vista ? (
            <button className="boton primario" disabled={enviando || !vista.validos.length}>
              {enviando ? 'Importando…' : `Importar ${plural(vista.validos.length, 'valor', 'valores')}`}
            </button>
          ) : (
            <button className="boton primario" disabled={enviando || !texto.trim()}>{enviando ? 'Revisando…' : 'Revisar'}</button>
          )}
        </div>
      </form>
    </Modal>
  );
}
