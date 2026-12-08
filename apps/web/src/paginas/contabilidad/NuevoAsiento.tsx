import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { fechaDia } from '../../formato';
import { SelectorAuxiliar, SelectorCuenta, textoCuenta, useCentrosCosto, type Auxiliar } from './comun';
import { hoy, leerMonto, LIBROS, type Asiento, type Cuenta, type Dimension, type Libro, type LineaNueva } from './tipos';

interface Linea {
  /** Identifica la línea en la lista aunque se quiten otras. */
  clave: number;
  cuenta: Cuenta | null;
  debe: string;
  haber: string;
  centroCostoId: string;
  auxiliar: Auxiliar | null;
  libro: Libro;
  glosa: string;
  dimensiones: Record<string, string>;
}
let siguienteClave = 0;
const lineaVacia = (): Linea => ({ clave: ++siguienteClave, cuenta: null, debe: '', haber: '', centroCostoId: '', auxiliar: null, libro: 'ambos', glosa: '', dimensiones: {} });

const monto = (t: string) => {
  const n = leerMonto(t);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** Suma del debe y del haber de las líneas que entran a un libro (las de "ambos" entran a los dos). */
function sumas(lineas: Linea[], libro: 'ifrs' | 'tributario') {
  const del = lineas.filter((l) => l.libro === 'ambos' || l.libro === libro);
  const debe = del.reduce((t, l) => t + monto(l.debe), 0);
  const haber = del.reduce((t, l) => t + monto(l.haber), 0);
  return { debe, haber, diferencia: debe - haber };
}

/** Totales y diferencia de un libro, como filas de la lista de totales. */
function FilasDiferencia({ s, nombre }: { s: { debe: number; haber: number; diferencia: number }; nombre?: string }) {
  return (
    <>
      <dt>{nombre ? `Debe ${nombre}` : 'Total debe'}</dt><dd>{formatearPesos(s.debe)}</dd>
      <dt>{nombre ? `Haber ${nombre}` : 'Total haber'}</dt><dd>{formatearPesos(s.haber)}</dd>
      <dt><strong>Diferencia{nombre ? ` ${nombre}` : ''}</strong></dt>
      <dd>
        {s.diferencia === 0 ? (
          <strong className="texto-exito">{s.debe ? 'Cuadra' : formatearPesos(0)}</strong>
        ) : (
          <strong className="texto-peligro">{formatearPesos(Math.abs(s.diferencia))} {s.diferencia > 0 ? 'falta en el haber' : 'falta en el debe'}</strong>
        )}
      </dd>
    </>
  );
}

/**
 * Asiento manual o de ajuste. Muestra la diferencia entre debe y haber mientras se escribe y no deja guardar si no
 * cuadra. Con "Repetir cada mes" queda como asiento recurrente (arriendos, cuotas, depreciación…).
 */
export default function NuevoAsiento() {
  const navegar = useNavigate();
  const qc = useQueryClient();
  const centros = useCentrosCosto();
  const dimensiones = useQuery({ queryKey: ['contabilidad', 'dimensiones'], queryFn: async () => (await api.get<Dimension[]>('/contabilidad/dimensiones')).data });
  const [fecha, setFecha] = useState(hoy());
  const [glosa, setGlosa] = useState('');
  const [tipo, setTipo] = useState<'manual' | 'ajuste'>('manual');
  const [lineas, setLineas] = useState<Linea[]>([lineaVacia(), lineaVacia()]);
  const [avanzado, setAvanzado] = useState(false);
  const [repetir, setRepetir] = useState(false);
  const [diaMes, setDiaMes] = useState('');
  const [hastaRepetir, setHastaRepetir] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const centrosActivos = centros.data?.filter((c) => c.activo) ?? [];
  const dimensionesActivas = (dimensiones.data ?? []).filter((d) => d.activa && d.valores.some((v) => v.activo));
  const dia = diaMes || String(Math.min(Number(fecha.slice(8, 10)) || 1, 28));

  const cambiar = (i: number, p: Partial<Linea>) => setLineas(lineas.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const elegirCuenta = (i: number, cuenta: Cuenta | null) =>
    cambiar(i, { cuenta, auxiliar: cuenta?.exigeAuxiliar === lineas[i].cuenta?.exigeAuxiliar ? lineas[i].auxiliar : null });

  const ifrs = sumas(lineas, 'ifrs');
  const tributario = sumas(lineas, 'tributario');
  const separaLibros = lineas.some((l) => l.libro !== 'ambos');

  // Lo que impide guardar, en palabras: se muestra bajo los totales.
  const problemas: string[] = [];
  const usadas = lineas.filter((l) => l.cuenta || l.debe || l.haber);
  if (usadas.length < 2) problemas.push('El asiento necesita al menos dos líneas.');
  usadas.forEach((l) => {
    const n = lineas.indexOf(l) + 1;
    if (!l.cuenta) problemas.push(`Línea ${n}: elige la cuenta.`);
    const d = monto(l.debe);
    const h = monto(l.haber);
    if ((d > 0) === (h > 0)) problemas.push(`Línea ${n}: escribe un monto en el debe o en el haber (solo en uno).`);
    if (l.cuenta?.exigeCentroCosto && !l.centroCostoId) problemas.push(`Línea ${n}: ${textoCuenta(l.cuenta)} exige centro de costo.`);
    if ((l.cuenta?.exigeAuxiliar === 'cliente' || l.cuenta?.exigeAuxiliar === 'proveedor') && !l.auxiliar) problemas.push(`Línea ${n}: elige el ${l.cuenta.exigeAuxiliar}.`);
  });
  if (ifrs.diferencia !== 0 || tributario.diferencia !== 0) problemas.push('El debe y el haber no cuadran.');
  if (ifrs.debe === 0 && tributario.debe === 0) problemas.push('El asiento no tiene montos.');

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (problemas.length) return setError(problemas[0]);
    setError('');
    setEnviando(true);
    const datosLineas: LineaNueva[] = usadas.map((l) => {
      const exige = l.cuenta!.exigeAuxiliar;
      const dims = Object.fromEntries(Object.entries(l.dimensiones).filter(([, v]) => v));
      return {
        cuentaId: l.cuenta!.id,
        debe: monto(l.debe),
        haber: monto(l.haber),
        libro: l.libro,
        centroCostoId: l.centroCostoId || null,
        ...(Object.keys(dims).length ? { dimensiones: dims } : {}),
        auxiliarTipo: l.auxiliar && exige ? exige : null,
        auxiliarId: l.auxiliar?.id ?? null,
        ...(l.glosa.trim() ? { glosa: l.glosa.trim() } : {}),
      };
    });
    try {
      if (repetir) {
        await api.post('/contabilidad/recurrentes', { glosa: glosa.trim(), diaMes: Number(dia), desde: fecha, hasta: hastaRepetir || undefined, lineas: datosLineas });
        await qc.invalidateQueries({ queryKey: ['contabilidad'] });
        navegar('/contabilidad/asientos');
      } else {
        const { data } = await api.post<Asiento>('/contabilidad/asientos', { fecha, glosa: glosa.trim(), tipo, lineas: datosLineas });
        await qc.invalidateQueries({ queryKey: ['contabilidad'] });
        navegar(`/contabilidad/asientos/${data.id}`);
      }
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/contabilidad">Contabilidad</Link><Link to="/contabilidad/asientos">Asientos</Link></p>
        <h1>Nuevo asiento</h1>
        <p className="tenue">Para lo que no se contabiliza solo: provisiones, ajustes, aportes de capital, préstamos… Solo se pueden usar cuentas imputables y activas.</p>
      </header>
      <form className="formulario" onSubmit={enviar}>
        <section className="tarjeta">
          <div className="rejilla-2">
            <Campo etiqueta={repetir ? 'Desde' : 'Fecha'} type="date" valor={fecha} alCambiar={setFecha} required />
            {!repetir && (
              <label className="campo">
                <span className="etiqueta">Tipo</span>
                <select value={tipo} onChange={(e) => setTipo(e.target.value === 'ajuste' ? 'ajuste' : 'manual')}>
                  <option value="manual">Manual</option>
                  <option value="ajuste">Ajuste</option>
                </select>
              </label>
            )}
          </div>
          <Campo etiqueta="Glosa" valor={glosa} alCambiar={setGlosa} required minLength={3} maxLength={200} placeholder="Ej.: provisión de vacaciones de marzo" />
        </section>

        <section className="tarjeta">
          <div className="tarjeta-encabezado">
            <h2>Líneas</h2>
            <label className="casilla chico">
              <input type="checkbox" checked={avanzado} onChange={(e) => setAvanzado(e.target.checked)} /> <span>Opciones avanzadas (libro, dimensiones y glosa por línea)</span>
            </label>
          </div>
          {lineas.map((l, i) => {
            const exige = l.cuenta?.exigeAuxiliar;
            return (
              <fieldset key={l.clave} className="linea-asiento">
                <legend className="visualmente-oculto">Línea {i + 1}</legend>
                <div className="linea-asiento-principal">
                  <SelectorCuenta etiqueta={i === 0 ? 'Cuenta' : `Cuenta de la línea ${i + 1}`} ocultarEtiqueta={i > 0} valor={l.cuenta} alCambiar={(c) => elegirCuenta(i, c)} />
                  <Campo
                    etiqueta="Debe"
                    aria-label={`Debe de la línea ${i + 1}`}
                    inputMode="numeric"
                    valor={l.debe}
                    alCambiar={(debe) => cambiar(i, { debe, haber: debe ? '' : l.haber })}
                    className="monto"
                    autoComplete="off"
                  />
                  <Campo
                    etiqueta="Haber"
                    aria-label={`Haber de la línea ${i + 1}`}
                    inputMode="numeric"
                    valor={l.haber}
                    alCambiar={(haber) => cambiar(i, { haber, debe: haber ? '' : l.debe })}
                    className="monto"
                    autoComplete="off"
                  />
                  {centrosActivos.length > 0 && (
                    <label className="campo">
                      <span className="etiqueta">Centro de costo{l.cuenta?.exigeCentroCosto ? ' *' : ''}</span>
                      <select value={l.centroCostoId} onChange={(e) => cambiar(i, { centroCostoId: e.target.value })} required={l.cuenta?.exigeCentroCosto} aria-label={`Centro de costo de la línea ${i + 1}`}>
                        <option value="">—</option>
                        {centrosActivos.map((c) => <option key={c.id} value={c.id}>{c.codigo} · {c.nombre}</option>)}
                      </select>
                    </label>
                  )}
                  <button
                    type="button"
                    className="boton fantasma chico"
                    onClick={() => setLineas(lineas.filter((_, j) => j !== i))}
                    disabled={lineas.length <= 2}
                    aria-label={`Quitar la línea ${i + 1}`}
                  >
                    Quitar
                  </button>
                </div>
                {(exige === 'cliente' || exige === 'proveedor') && (
                  <div className="linea-asiento-extra">
                    <SelectorAuxiliar tipo={exige} valor={l.auxiliar} alCambiar={(auxiliar) => cambiar(i, { auxiliar })} />
                  </div>
                )}
                {exige === 'banco' && <p className="tenue chico">Esta cuenta lleva el detalle por banco.</p>}
                {avanzado && (
                  <div className="linea-asiento-extra">
                    <label className="campo">
                      <span className="etiqueta">Libro</span>
                      <select value={l.libro} onChange={(e) => cambiar(i, { libro: e.target.value as Libro })}>
                        {LIBROS.map((x) => <option key={x.valor} value={x.valor}>{x.texto}</option>)}
                      </select>
                    </label>
                    {dimensionesActivas.map((d) => (
                      <label key={d.id} className="campo">
                        <span className="etiqueta">{d.nombre}</span>
                        <select value={l.dimensiones[d.id] ?? ''} onChange={(e) => cambiar(i, { dimensiones: { ...l.dimensiones, [d.id]: e.target.value } })}>
                          <option value="">—</option>
                          {d.valores.filter((v) => v.activo).map((v) => <option key={v.id} value={v.id}>{v.codigo} · {v.nombre}</option>)}
                        </select>
                      </label>
                    ))}
                    <Campo etiqueta="Glosa de la línea" valor={l.glosa} alCambiar={(g) => cambiar(i, { glosa: g })} maxLength={200} />
                  </div>
                )}
              </fieldset>
            );
          })}
          <div>
            <button type="button" className="boton secundario chico" onClick={() => setLineas([...lineas, lineaVacia()])}><IconoMas tam={14} /> Agregar línea</button>
          </div>
          <dl className="totales" aria-live="polite">
            {separaLibros ? (
              <>
                <FilasDiferencia s={ifrs} nombre="IFRS" />
                <FilasDiferencia s={tributario} nombre="tributario" />
              </>
            ) : (
              <FilasDiferencia s={ifrs} />
            )}
          </dl>
        </section>

        <section className="tarjeta">
          <label className="casilla">
            <input type="checkbox" checked={repetir} onChange={(e) => setRepetir(e.target.checked)} />
            <span>Repetir cada mes<small className="tenue"> (se genera solo, con las mismas líneas, hasta que lo desactives)</small></span>
          </label>
          {repetir && (
            <div className="rejilla-2">
              <Campo etiqueta="Día del mes" type="number" min={1} max={28} valor={dia} alCambiar={setDiaMes} required ayuda="Entre 1 y 28, para que exista en todos los meses." />
              <Campo etiqueta="Hasta (opcional)" type="date" valor={hastaRepetir} alCambiar={setHastaRepetir} min={fecha} />
              <p className="tenue chico">El primer asiento se registra el día {dia} a partir del {fechaDia(fecha)}{hastaRepetir ? ` y hasta el ${fechaDia(hastaRepetir)}` : ''}.</p>
            </div>
          )}
          {problemas.length > 0 && usadas.length > 0 && (
            <ul className="lista-errores tenue" aria-label="Falta para guardar">
              {problemas.slice(0, 5).map((p) => <li key={p}>{p}</li>)}
            </ul>
          )}
          {error && <Aviso tipo="error">{error}</Aviso>}
          <div className="acciones">
            <Link to="/contabilidad/asientos" className="boton secundario">Cancelar</Link>
            <button className="boton primario" disabled={enviando || problemas.length > 0}>
              {enviando ? 'Guardando…' : repetir ? 'Guardar asiento recurrente' : 'Guardar asiento'}
            </button>
          </div>
        </section>
      </form>
    </div>
  );
}
