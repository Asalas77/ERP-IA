import { FormEvent, useEffect, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { fechaHora, rutVisible } from '../../formato';
import { leerMonto, numeroAsiento } from '../contabilidad/tipos';
import Modal from '../pos/Modal';
import { AdvertenciasRenta, anioActual, ConfirmarEnLinea, montoConSigno, SelectorAnio, useAnio } from './comun-renta';
import { nombreMes } from './tipos';
import {
  ESTADOS_DETERMINACION,
  NOMBRES_REGIMEN,
  SECCIONES_RENTA,
  textoFactor,
  textoPorcentaje,
  type AjusteRenta,
  type Determinacion,
  type LineaRenta,
} from './tipos-renta';

type Pestana = 'determinacion' | 'cm' | 'registros' | 'conciliacion';

/** "12,5" -> 12.5; vacío o inválido -> NaN. */
const leerDecimal = (t: string) => (t.trim() ? Number(t.trim().replace(/\./g, '').replace(',', '.')) : NaN);

/** Permisos de la página: escribir el borrador, y contabilizar o reabrir (cierre contable). */
interface Permisos {
  gestionar: boolean;
  cerrar: boolean;
  verAsientos: boolean;
}

/** El ajuste manual (tipo reemplazo) de una clave, si existe. */
const reemplazoDe = (d: Determinacion, clave: string) => d.ajustes.find((a) => a.tipo === 'reemplazo' && a.clave === clave);

/**
 * Renta anual: determinación de la renta líquida imponible desde el libro tributario, corrección monetaria, registros
 * del régimen (o atribución en el transparente) y conciliación con el resultado financiero. Todo por validar con el contador.
 */
export default function Renta() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const { anio, parametros, cambiar } = useAnio();
  const permisos: Permisos = { gestionar: puede('impuestos.gestionar'), cerrar: puede('contabilidad.cerrar'), verAsientos: puede('contabilidad.ver') };
  const [dialogo, setDialogo] = useState<'aprobar' | 'contabilizar' | 'reabrir' | null>(null);
  const [error, setError] = useState('');
  const [exito, setExito] = useState('');
  const [ocupado, setOcupado] = useState(false);

  const consulta = useQuery({
    queryKey: ['impuestos', 'renta', anio],
    queryFn: async () => (await api.get<Determinacion>(`/renta/${anio}`)).data,
  });
  const d = consulta.data;
  const borrador = d?.estado === 'borrador';
  const editable = !!d && borrador && permisos.gestionar;

  const semi = d?.regimen === 'semi_integrado';
  const transparente = d?.regimen === 'pro_pyme_transparente';
  const pestanas: { valor: Pestana; texto: string }[] = [
    { valor: 'determinacion', texto: 'Determinación' },
    ...(d?.correccionMonetaria.aplica || semi ? [{ valor: 'cm' as const, texto: 'Corrección monetaria' }] : []),
    ...(d?.registros.aplica || transparente ? [{ valor: 'registros' as const, texto: transparente ? 'Atribución' : 'Registros' }] : []),
    { valor: 'conciliacion', texto: 'Conciliación' },
  ];
  const leida = parametros.get('ver') as Pestana | null;
  const pestana: Pestana = pestanas.some((p) => p.valor === leida) ? leida! : 'determinacion';

  const refrescar = () => qc.invalidateQueries({ queryKey: ['impuestos'] });

  /** Escribe en la API y refresca. Devuelve true si salió bien. */
  const ejecutar = async (accion: () => Promise<unknown>, mensaje?: string) => {
    setError('');
    setExito('');
    setOcupado(true);
    try {
      await accion();
      await refrescar();
      if (mensaje) setExito(mensaje);
      return true;
    } catch (e) {
      setError(mensajeError(e));
      return false;
    } finally {
      setOcupado(false);
    }
  };

  const recalcular = () =>
    ejecutar(async () => {
      const { data } = await api.post<Determinacion>(`/renta/${anio}/calcular`);
      qc.setQueryData(['impuestos', 'renta', anio], data);
    }, d?.guardada ? 'Determinación recalculada.' : 'Borrador guardado.');

  const estado = d ? ESTADOS_DETERMINACION[d.estado] : null;
  const cerrarDialogo = () => setDialogo(null);

  return (
    <div className="pagina pagina-ancha imprimible">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga no-imprimir"><Link to="/impuestos">Impuestos</Link></p>
          <h1>
            Renta anual {anio} {estado && <span className={`insignia ${estado.tono}`}>{estado.texto}</span>}
            {d && !d.guardada && <span className="insignia neutra">Sin guardar</span>}
          </h1>
          <p className="tenue">
            Año tributario {anio + 1}. Renta líquida imponible desde el libro tributario, impuesto de primera categoría y PPM.
            {d && <> Régimen: <strong>{NOMBRES_REGIMEN[d.regimen]}</strong>.</>}
          </p>
          {d && (
            <p className="tenue chico">
              Calculada el {fechaHora(d.calculadaEn)}
              {d.aprobadaEn && <> · Aprobada el {fechaHora(d.aprobadaEn)}{d.aprobadaPor && ` por ${d.aprobadaPor}`}</>}
            </p>
          )}
        </div>
        <div className="acciones-linea no-imprimir">
          <SelectorAnio anio={anio} alCambiar={(a) => { setError(''); setExito(''); cambiar({ anio: String(a) }); }} />
          {d && (
            <>
              <button className="boton secundario" onClick={() => window.print()}>Imprimir</button>
              {editable && (
                <button className="boton secundario" onClick={recalcular} disabled={ocupado}>
                  {ocupado ? 'Calculando…' : d.guardada ? 'Recalcular' : 'Guardar borrador'}
                </button>
              )}
              {editable && (
                <button
                  className="boton primario"
                  onClick={() => setDialogo('aprobar')}
                  disabled={ocupado || anio >= anioActual()}
                  title={anio >= anioActual() ? 'Solo se aprueba cuando el año terminó' : undefined}
                >
                  Aprobar
                </button>
              )}
              {d.estado === 'aprobada' && permisos.cerrar && !transparente && (
                <button className="boton primario" onClick={() => setDialogo('contabilizar')} disabled={ocupado}>Contabilizar</button>
              )}
              {d.estado !== 'borrador' && permisos.cerrar && (
                <button className="boton secundario" onClick={() => setDialogo('reabrir')} disabled={ocupado}>Reabrir</button>
              )}
            </>
          )}
        </div>
      </header>

      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {error && <Aviso tipo="error">{error}</Aviso>}
      {exito && <Aviso tipo="exito">{exito}</Aviso>}
      {consulta.isLoading && <p className="tenue">Calculando la renta de {anio}…</p>}

      {d && (
        <>
          {/* El IPC faltante tiene su propio aviso, con el enlace para ingresarlo. */}
          <AdvertenciasRenta advertencias={d.advertencias.filter((a) => !a.startsWith('Falta el IPC'))} />
          {d.ipcFaltantes.length > 0 && (
            <Aviso tipo="practica">
              Falta el IPC de {d.ipcFaltantes.map(nombreMes).join(', ')}: los factores de esos meses quedan en 0.{' '}
              <Link to="/impuestos/configuracion">Ingrésalo en Configuración tributaria</Link>.
            </Aviso>
          )}
          {d.estado === 'aprobada' && (
            <Aviso tipo="info">
              La determinación está aprobada y congelada: para cambiarla, reábrela.
              {!transparente && ' Al contabilizarla se registra la provisión del impuesto' + (semi ? ' y la corrección monetaria' : '') + ' al 31 de diciembre.'}
            </Aviso>
          )}
          {(d.asientoProvision || d.asientoCm) && (
            <section className="tarjeta datos-fijos">
              {d.asientoProvision && <EnlaceAsiento texto="Provisión del impuesto" asiento={d.asientoProvision} ver={permisos.verAsientos} />}
              {d.asientoCm && <EnlaceAsiento texto="Corrección monetaria (libro tributario)" asiento={d.asientoCm} ver={permisos.verAsientos} />}
            </section>
          )}

          <div className="segmentos pestanas no-imprimir" role="tablist" aria-label="Renta anual">
            {pestanas.map((p) => (
              <button key={p.valor} role="tab" aria-selected={pestana === p.valor} className={pestana === p.valor ? 'activo' : ''} onClick={() => cambiar({ ver: p.valor === 'determinacion' ? '' : p.valor })}>
                {p.texto}
              </button>
            ))}
          </div>

          {pestana === 'determinacion' && <PestanaDeterminacion d={d} editable={editable} ejecutar={ejecutar} ocupado={ocupado} />}
          {pestana === 'cm' && <PestanaCorreccion d={d} editable={editable} ejecutar={ejecutar} ocupado={ocupado} />}
          {pestana === 'registros' && (transparente ? <PestanaAtribucion d={d} /> : <PestanaRegistros d={d} editable={editable} ejecutar={ejecutar} ocupado={ocupado} />)}
          {pestana === 'conciliacion' && <PestanaConciliacion d={d} />}
        </>
      )}

      {d && dialogo === 'aprobar' && (
        <DialogoAccion
          titulo={`Aprobar la renta de ${anio}`}
          boton="Aprobar"
          alCerrar={cerrarDialogo}
          alConfirmar={() => ejecutar(() => api.post(`/renta/${anio}/aprobar`), 'Determinación aprobada.')}
        >
          <p>Se congela el cálculo con sus ajustes{d.registros.aplica ? ' y se guardan los saldos finales de los registros' : ''}. El año siguiente toma de aquí la pérdida de arrastre{d.registros.aplica ? ' y los saldos iniciales' : ''}.</p>
          <ResumenCifras d={d} />
          <p className="tenue chico">Para cambiarla después, hay que reabrirla (con el permiso de cierre contable).</p>
        </DialogoAccion>
      )}
      {d && dialogo === 'contabilizar' && (
        <DialogoAccion
          titulo={`Contabilizar la renta de ${anio}`}
          boton="Contabilizar"
          alCerrar={cerrarDialogo}
          alConfirmar={() => ejecutar(() => api.post(`/renta/${anio}/contabilizar`), 'Determinación contabilizada.')}
        >
          <p>Se registran al 31 de diciembre de {anio}:</p>
          <ul className="lista-advertencias">
            <li>La provisión del impuesto en los dos libros: impuesto a la renta {formatearPesos(d.impuesto)}, contra el PPM y el impuesto por pagar (o por recuperar).</li>
            {semi && <li>La corrección monetaria, solo en el libro tributario ({montoConSigno(d.correccionMonetaria.total)} de efecto en la renta).</li>}
          </ul>
          <p className="tenue chico">Si diciembre de {anio} está cerrado, primero hay que reabrirlo en Contabilidad › Cierre.</p>
        </DialogoAccion>
      )}
      {d && dialogo === 'reabrir' && <DialogoReabrir anio={anio} contabilizada={d.estado === 'contabilizada'} alCerrar={cerrarDialogo} ejecutar={ejecutar} />}
    </div>
  );
}

type Ejecutar = (accion: () => Promise<unknown>, mensaje?: string) => Promise<boolean>;

function EnlaceAsiento({ texto, asiento, ver }: { texto: string; asiento: { id: string; numero: number; anio: number }; ver: boolean }) {
  return (
    <div>
      <span className="tenue chico">{texto}</span>
      {ver ? <Link to={`/contabilidad/asientos/${asiento.id}`}>Asiento {numeroAsiento(asiento)}</Link> : <strong>Asiento {numeroAsiento(asiento)}</strong>}
    </div>
  );
}

/** Confirmación de una acción del flujo (aprobar, contabilizar), en un diálogo. */
function DialogoAccion({ titulo, boton, children, alCerrar, alConfirmar }: { titulo: string; boton: string; children: ReactNode; alCerrar(): void; alConfirmar(): Promise<boolean> }) {
  const [enviando, setEnviando] = useState(false);
  const confirmar = async (e: FormEvent) => {
    e.preventDefault();
    setEnviando(true);
    await alConfirmar();
    alCerrar();
  };
  return (
    <Modal titulo={titulo} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={confirmar}>
        {children}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Procesando…' : boton}</button>
        </div>
      </form>
    </Modal>
  );
}

function DialogoReabrir({ anio, contabilizada, alCerrar, ejecutar }: { anio: number; contabilizada: boolean; alCerrar(): void; ejecutar: Ejecutar }) {
  const [motivo, setMotivo] = useState('');
  const [enviando, setEnviando] = useState(false);
  const valido = motivo.trim().length >= 5;
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (!valido) return;
    setEnviando(true);
    await ejecutar(() => api.post(`/renta/${anio}/reabrir`, { motivo: motivo.trim() }), 'Determinación reabierta: vuelve a ser borrador.');
    alCerrar();
  };
  return (
    <Modal titulo={`Reabrir la renta de ${anio}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p>
          La determinación vuelve a borrador y se borran los registros guardados del año.
          {contabilizada && ' Los asientos de la provisión y de la corrección monetaria se reversan.'}
        </p>
        <p className="tenue chico">Si el año {anio + 1} ya tiene una determinación aprobada, hay que reabrir esa primero.</p>
        <Campo etiqueta="Motivo" valor={motivo} alCambiar={setMotivo} required minLength={5} maxLength={300} ayuda="Queda en la auditoría. Mínimo 5 caracteres." />
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton peligro" disabled={enviando || !valido}>{enviando ? 'Reabriendo…' : 'Reabrir'}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Las cifras principales: RLI, impuesto, PPM y resultado. */
function ResumenCifras({ d }: { d: Determinacion }) {
  const transparente = d.regimen === 'pro_pyme_transparente';
  return (
    <div className="cifras cifras-4">
      <div><span className="tenue chico">Renta líquida imponible</span><strong>{formatearPesos(d.rli)}</strong></div>
      <div><span className="tenue chico">Impuesto ({textoPorcentaje(d.tasa)})</span><strong>{formatearPesos(d.impuesto)}</strong></div>
      <div><span className="tenue chico">PPM reajustados</span><strong>{formatearPesos(d.ppm.reajustado)}</strong></div>
      <div className={d.resultado > 0 ? 'con-aviso' : undefined}>
        <span className="tenue chico">{transparente ? 'Resultado' : d.resultado > 0 ? 'A pagar' : d.resultado < 0 ? 'A devolver' : 'Resultado'}</span>
        <strong>{formatearPesos(Math.abs(d.resultado))}</strong>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ Determinación */

function PestanaDeterminacion({ d, editable, ejecutar, ocupado }: { d: Determinacion; editable: boolean; ejecutar: Ejecutar; ocupado: boolean }) {
  const [agregando, setAgregando] = useState(false);
  const [reemplazando, setReemplazando] = useState<{ clave: string; glosa: string; actual: number } | null>(null);
  const quitar = (ajusteId: string) => ejecutar(() => api.delete(`/renta/${d.anio}/ajustes/${ajusteId}`), 'Ajuste quitado.');
  const transparente = d.regimen === 'pro_pyme_transparente';

  const secciones = SECCIONES_RENTA.map((s) => ({ ...s, lineas: d.lineas.filter((l) => l.seccion === s.seccion) })).filter((s) => s.lineas.length > 0 || s.seccion === 'agregado' || s.seccion === 'deduccion');

  return (
    <>
      <ResumenCifras d={d} />

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado encabezado-tabla">
          <div>
            <h2>Determinación de la renta líquida imponible</h2>
            <p className="tenue chico">Montos como efecto en la renta: los positivos la aumentan y los negativos la disminuyen.</p>
          </div>
          {editable && (
            <div className="acciones-linea no-imprimir">
              <button className="boton secundario chico" onClick={() => setAgregando(true)} disabled={ocupado}>Agregar línea manual</button>
            </div>
          )}
        </div>
        <table className="tabla compacta tabla-renta">
          <thead>
            <tr>
              <th>Concepto</th>
              <th>Origen</th>
              <th className="numero col-monto">Calculado</th>
              <th className="numero col-monto">Efecto en la renta</th>
              {editable && <th className="no-imprimir" />}
            </tr>
          </thead>
          {secciones.map((s) => (
            <tbody key={s.seccion}>
              <tr className="fila-seccion">
                <th colSpan={editable ? 5 : 4}>
                  {s.titulo} <span className="tenue chico">· {s.ayuda}</span>
                </th>
              </tr>
              {s.lineas.length === 0 && (
                <tr><td colSpan={editable ? 5 : 4} className="tenue chico">Sin líneas. Marca cuentas en Configuración tributaria o agrega una línea manual.</td></tr>
              )}
              {s.lineas.map((l) => (
                <FilaRenta
                  key={l.clave}
                  linea={l}
                  editable={editable}
                  ocupado={ocupado}
                  alReemplazar={() => setReemplazando({ clave: l.clave, glosa: l.glosa, actual: l.monto })}
                  alQuitar={quitar}
                />
              ))}
            </tbody>
          ))}
          <tbody>
            <FilaTotal texto="Subtotal: renta antes de pérdidas" monto={d.subtotal} columnas={editable ? 5 : 4} />
          </tbody>
        </table>
      </section>

      <div className="rejilla-2 rejilla-renta">
        <section className="tarjeta sin-relleno">
          <h2 className="encabezado-tabla">Pérdida de arrastre e impuesto</h2>
          <table className="tabla compacta tabla-renta">
            <tbody>
              <tr><td>Subtotal</td><td className="numero">{montoConSigno(d.subtotal)}</td></tr>
              <tr>
                <td>Pérdida de arrastre inicial <span className="tenue chico">{d.perdidaDesdeAnterior ? '(de la determinación del año anterior)' : '(ingresada a mano)'}</span></td>
                <td className="numero">{formatearPesos(d.perdidaArrastreInicial)}</td>
              </tr>
              <tr><td>Pérdida imputada</td><td className="numero">{d.perdidaImputada ? `− ${formatearPesos(d.perdidaImputada)}` : formatearPesos(0)}</td></tr>
              <tr className="fila-calculada"><td><strong>Renta líquida imponible</strong></td><td className="numero"><strong>{formatearPesos(d.rli)}</strong></td></tr>
              <tr><td>Pérdida de arrastre final <span className="tenue chico">(pasa al año siguiente)</span></td><td className="numero">{formatearPesos(d.perdidaArrastreFinal)}</td></tr>
              <tr><td>Tasa {d.tasaPorDefecto ? <span className="tenue chico">(la del régimen)</span> : <span className="insignia neutra">Cambiada</span>}</td><td className="numero">{textoPorcentaje(d.tasa)}</td></tr>
              <tr className="fila-calculada"><td><strong>Impuesto de primera categoría</strong></td><td className="numero"><strong>{formatearPesos(d.impuesto)}</strong></td></tr>
              <tr><td>PPM nominales</td><td className="numero">{formatearPesos(d.ppm.nominal)}</td></tr>
              <tr><td>PPM reajustados</td><td className="numero">− {formatearPesos(d.ppm.reajustado)}</td></tr>
              <tr className="fila-calculada">
                <td><strong>{d.resultado > 0 ? 'Resultado: a pagar' : d.resultado < 0 ? 'Resultado: a devolver' : 'Resultado'}</strong></td>
                <td className="numero"><strong>{formatearPesos(Math.abs(d.resultado))}</strong></td>
              </tr>
            </tbody>
          </table>
          {transparente && <p className="tenue chico encabezado-tabla">En el régimen transparente la empresa no paga primera categoría: la renta se atribuye a los socios.</p>}
        </section>

        <FormParametros d={d} editable={editable} ejecutar={ejecutar} />
      </div>

      <TablaPpm d={d} />

      {agregando && <DialogoLinea anio={d.anio} alCerrar={() => setAgregando(false)} ejecutar={ejecutar} />}
      {reemplazando && (
        <DialogoReemplazo
          anio={d.anio}
          clave={reemplazando.clave}
          titulo={`Cambiar el monto de «${reemplazando.glosa}»`}
          actual={reemplazando.actual}
          ayuda="Efecto en la renta, con signo: negativo si la disminuye."
          alCerrar={() => setReemplazando(null)}
          ejecutar={ejecutar}
        />
      )}
    </>
  );
}

function FilaRenta({ linea: l, editable, ocupado, alReemplazar, alQuitar }: { linea: LineaRenta; editable: boolean; ocupado: boolean; alReemplazar(): void; alQuitar(id: string): void }) {
  const reemplazada = l.montoCalculado !== undefined && l.montoCalculado !== null;
  return (
    <tr>
      <td>
        {l.glosa}
        {l.detalle && <div className="tenue chico">{l.detalle}</div>}
        {l.motivo && <div className="chico"><span className="tenue">Motivo:</span> {l.motivo}</div>}
      </td>
      <td>
        {l.origen === 'manual' ? <span className="insignia neutra">Manual</span> : reemplazada ? <span className="insignia practica">Ajustada</span> : <span className="tenue chico">Automática</span>}
      </td>
      <td className="numero tenue">{reemplazada ? montoConSigno(l.montoCalculado!) : ''}</td>
      <td className="numero">{montoConSigno(l.monto)}</td>
      {editable && (
        <td className="numero no-imprimir">
          <div className="acciones-fila">
            {l.origen === 'automatica' && l.seccion !== 'base' && !reemplazada && (
              <button type="button" className="boton fantasma chico" onClick={alReemplazar} disabled={ocupado}>Cambiar monto</button>
            )}
            {l.ajusteId && <ConfirmarEnLinea texto={reemplazada ? 'Volver al calculado' : 'Quitar'} pregunta="¿Quitar el ajuste?" ocupado={ocupado} alConfirmar={() => alQuitar(l.ajusteId!)} />}
          </div>
        </td>
      )}
    </tr>
  );
}

function FilaTotal({ texto, monto, columnas }: { texto: string; monto: number; columnas: number }) {
  return (
    <tr className="fila-calculada">
      <td colSpan={3}><strong>{texto}</strong></td>
      <td className="numero"><strong>{montoConSigno(monto)}</strong></td>
      {columnas > 4 && <td className="no-imprimir" />}
    </tr>
  );
}

/** Tasa y pérdida de arrastre inicial. */
function FormParametros({ d, editable, ejecutar }: { d: Determinacion; editable: boolean; ejecutar: Ejecutar }) {
  const [tasa, setTasa] = useState('');
  const [perdida, setPerdida] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  useEffect(() => {
    setTasa(d.tasa.toLocaleString('es-CL', { maximumFractionDigits: 2, useGrouping: false }));
    setPerdida(d.perdidaArrastreInicial ? d.perdidaArrastreInicial.toLocaleString('es-CL') : '0');
  }, [d.tasa, d.perdidaArrastreInicial]);

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const cuerpo: { tasa?: number; perdidaArrastreInicial?: number } = {};
    const t = leerDecimal(tasa);
    if (!Number.isFinite(t) || t < 0 || t > 50) return setError('La tasa debe estar entre 0 y 50 %');
    if (t !== d.tasa) cuerpo.tasa = t;
    if (!d.perdidaDesdeAnterior) {
      const p = leerMonto(perdida);
      if (!Number.isFinite(p) || p < 0) return setError('La pérdida de arrastre debe ser un monto en pesos, 0 o más');
      if (p !== d.perdidaArrastreInicial) cuerpo.perdidaArrastreInicial = p;
    }
    if (!Object.keys(cuerpo).length) return setError('No hay cambios que guardar');
    setError('');
    setEnviando(true);
    await ejecutar(() => api.put(`/renta/${d.anio}/parametros`, cuerpo), 'Parámetros guardados.');
    setEnviando(false);
  };

  return (
    <section className="tarjeta">
      <h2>Parámetros</h2>
      <form className="formulario" onSubmit={enviar}>
        <Campo
          etiqueta="Tasa de primera categoría (%)"
          valor={tasa}
          alCambiar={setTasa}
          inputMode="decimal"
          disabled={!editable}
          ayuda={d.tasaPorDefecto ? 'Es la tasa del régimen. Cámbiala solo si tu contador lo indica.' : 'Tasa cambiada a mano: no es la del régimen.'}
        />
        <Campo
          etiqueta="Pérdida de arrastre inicial"
          valor={perdida}
          alCambiar={setPerdida}
          inputMode="numeric"
          disabled={!editable || d.perdidaDesdeAnterior}
          ayuda={d.perdidaDesdeAnterior ? `Viene de la determinación aprobada de ${d.anio - 1}: no se edita.` : 'Pérdida tributaria de años anteriores, según tu último F22. Debe reajustarse por IPC.'}
        />
        {error && <Aviso tipo="error">{error}</Aviso>}
        {editable && (
          <div className="acciones">
            <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar parámetros'}</button>
          </div>
        )}
      </form>
    </section>
  );
}

function TablaPpm({ d }: { d: Determinacion }) {
  return (
    <section className="tarjeta sin-relleno">
      <div className="encabezado-tabla">
        <h2>PPM del año</h2>
        <p className="tenue chico">
          {d.ppm.fuente === 'f29'
            ? 'Desde los F29 presentados o pagados (código 62), reajustados por IPC hasta noviembre.'
            : 'No hay F29 presentados: se usa el saldo de la cuenta de PPM al 31 de diciembre, sin reajuste.'}
        </p>
      </div>
      {d.ppm.meses.length > 0 ? (
        <table className="tabla compacta tabla-renta">
          <thead><tr><th>Mes</th><th className="numero">Nominal</th><th className="numero">Factor</th><th className="numero">Reajustado</th></tr></thead>
          <tbody>
            {d.ppm.meses.map((m) => (
              <tr key={m.periodo}>
                <td>{nombreMes(m.periodo)}</td>
                <td className="numero">{formatearPesos(m.nominal)}</td>
                <td className="numero">{textoFactor(m.factor)}</td>
                <td className="numero">{formatearPesos(m.reajustado)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr><th>Total</th><th className="numero">{formatearPesos(d.ppm.nominal)}</th><th /><th className="numero">{formatearPesos(d.ppm.reajustado)}</th></tr>
          </tfoot>
        </table>
      ) : (
        <p className="encabezado-tabla tenue">Total: {formatearPesos(d.ppm.nominal)}</p>
      )}
    </section>
  );
}

function DialogoLinea({ anio, alCerrar, ejecutar }: { anio: number; alCerrar(): void; ejecutar: Ejecutar }) {
  const [seccion, setSeccion] = useState<'agregado' | 'deduccion'>('agregado');
  const [glosa, setGlosa] = useState('');
  const [monto, setMonto] = useState('');
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const valor = leerMonto(monto);
    if (!Number.isFinite(valor) || valor <= 0) return setError('Escribe un monto en pesos mayor que 0');
    if (glosa.trim().length < 2) return setError('Escribe una glosa');
    if (motivo.trim().length < 5) return setError('El motivo debe tener al menos 5 caracteres');
    setError('');
    setEnviando(true);
    // El monto es el efecto en la renta: las deducciones van con signo negativo.
    const ok = await ejecutar(
      () => api.post(`/renta/${anio}/ajustes`, { tipo: 'linea', seccion, glosa: glosa.trim(), monto: seccion === 'deduccion' ? -valor : valor, motivo: motivo.trim() }),
      'Línea agregada.',
    );
    if (ok) alCerrar();
    else setEnviando(false);
  };
  return (
    <Modal titulo="Agregar línea manual" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <label className="campo">
          <span className="etiqueta">Sección</span>
          <select value={seccion} onChange={(e) => setSeccion(e.target.value as 'agregado' | 'deduccion')}>
            <option value="agregado">Agregado: aumenta la renta</option>
            <option value="deduccion">Deducción: disminuye la renta</option>
          </select>
        </label>
        <Campo etiqueta="Glosa" valor={glosa} alCambiar={setGlosa} required maxLength={120} placeholder="Ej.: Gastos sin documentación" />
        <Campo etiqueta="Monto" valor={monto} alCambiar={setMonto} required inputMode="numeric" placeholder="0" ayuda="En pesos, sin signo: la sección define si suma o resta." />
        <Campo etiqueta="Motivo" valor={motivo} alCambiar={setMotivo} required minLength={5} maxLength={300} ayuda="Por qué se agrega. Queda en la auditoría." />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Agregando…' : 'Agregar'}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Reemplaza el monto automático de una clave (una línea, las existencias de la CM o el movimiento del DDAN). */
function DialogoReemplazo({ anio, clave, titulo, actual, ayuda, alCerrar, ejecutar }: { anio: number; clave: string; titulo: string; actual: number; ayuda: string; alCerrar(): void; ejecutar: Ejecutar }) {
  const [monto, setMonto] = useState(actual ? actual.toLocaleString('es-CL') : '');
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const valor = leerMonto(monto);
    if (!Number.isFinite(valor)) return setError('Escribe un monto en pesos (puede ser negativo)');
    if (motivo.trim().length < 5) return setError('El motivo debe tener al menos 5 caracteres');
    setError('');
    setEnviando(true);
    const ok = await ejecutar(() => api.post(`/renta/${anio}/ajustes`, { tipo: 'reemplazo', clave, monto: valor, motivo: motivo.trim() }), 'Monto ajustado.');
    if (ok) alCerrar();
    else setEnviando(false);
  };
  return (
    <Modal titulo={titulo} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">Monto actual: <strong>{montoConSigno(actual)}</strong>. El cálculo automático se sigue mostrando al lado, y el ajuste se mantiene al recalcular.</p>
        <Campo etiqueta="Monto nuevo" valor={monto} alCambiar={setMonto} required inputMode="numeric" ayuda={ayuda} />
        <Campo etiqueta="Motivo" valor={motivo} alCambiar={setMotivo} required minLength={5} maxLength={300} ayuda="Por qué cambia. Queda en la auditoría." />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Un monto que se ingresa con un ajuste de reemplazo (existencias, DDAN): muestra el ajuste y permite cambiarlo o quitarlo. */
function MontoManual({ d, clave, titulo, monto, ayuda, editable, ejecutar, ocupado }: { d: Determinacion; clave: string; titulo: string; monto: number; ayuda: string; editable: boolean; ejecutar: Ejecutar; ocupado: boolean }) {
  const [abierto, setAbierto] = useState(false);
  const ajuste: AjusteRenta | undefined = reemplazoDe(d, clave);
  return (
    <>
      {ajuste && <div className="chico"><span className="tenue">Motivo:</span> {ajuste.motivo}{ajuste.usuario && <span className="tenue"> · {ajuste.usuario}</span>}</div>}
      {editable && (
        <div className="acciones-fila no-imprimir">
          <button type="button" className="boton fantasma chico" onClick={() => setAbierto(true)} disabled={ocupado}>{ajuste ? 'Cambiar' : 'Ingresar'}</button>
          {ajuste && <ConfirmarEnLinea texto="Quitar" pregunta="¿Quitar el ajuste?" ocupado={ocupado} alConfirmar={() => ejecutar(() => api.delete(`/renta/${d.anio}/ajustes/${ajuste.id}`), 'Ajuste quitado.')} />}
        </div>
      )}
      {abierto && <DialogoReemplazo anio={d.anio} clave={clave} titulo={titulo} actual={monto} ayuda={ayuda} alCerrar={() => setAbierto(false)} ejecutar={ejecutar} />}
    </>
  );
}

/* ------------------------------------------------------------------ Corrección monetaria */

function PestanaCorreccion({ d, editable, ejecutar, ocupado }: { d: Determinacion; editable: boolean; ejecutar: Ejecutar; ocupado: boolean }) {
  const cm = d.correccionMonetaria;
  if (!cm.aplica) return <p className="vacio tenue">La corrección monetaria solo se calcula en el régimen semi integrado.</p>;
  const sumaAumentos = cm.aumentos.reduce((t, a) => t + a.correccion, 0);
  const sumaDisminuciones = cm.disminuciones.reduce((t, a) => t + a.correccion, 0);
  const sumaActivos = cm.activos.reduce((t, a) => t + a.correccion, 0);
  return (
    <>
      <div className="cifras cifras-4">
        <div><span className="tenue chico">Capital propio inicial</span><strong>{formatearPesos(cm.cptInicial)}</strong></div>
        <div><span className="tenue chico">Factor inicial</span><strong>{textoFactor(cm.factorInicial)}</strong></div>
        <div><span className="tenue chico">Activo fijo y existencias</span><strong>{montoConSigno(sumaActivos + cm.existencias)}</strong></div>
        <div className="con-aviso"><span className="tenue chico">Efecto en la renta</span><strong>{montoConSigno(cm.total)}</strong></div>
      </div>

      <section className="tarjeta sin-relleno">
        <h2 className="encabezado-tabla">Resumen</h2>
        <table className="tabla compacta tabla-renta">
          <thead><tr><th>Concepto</th><th className="numero col-monto">Corrección</th><th className="numero col-monto">Efecto en la renta</th></tr></thead>
          <tbody>
            <tr>
              <td>Capital propio tributario inicial <span className="tenue chico">({formatearPesos(cm.cptInicial)} × {textoFactor(cm.factorInicial)})</span></td>
              <td className="numero">{montoConSigno(cm.cmCpt)}</td>
              <td className="numero">{montoConSigno(-cm.cmCpt)}</td>
            </tr>
            <tr><td>Aumentos de capital</td><td className="numero">{montoConSigno(sumaAumentos)}</td><td className="numero">{montoConSigno(-sumaAumentos)}</td></tr>
            <tr><td>Retiros (disminuciones)</td><td className="numero">{montoConSigno(sumaDisminuciones)}</td><td className="numero">{montoConSigno(sumaDisminuciones)}</td></tr>
            <tr><td>Activo fijo</td><td className="numero">{montoConSigno(sumaActivos)}</td><td className="numero">{montoConSigno(sumaActivos)}</td></tr>
            <tr>
              <td>
                Existencias <span className="tenue chico">(costo de reposición, se ingresa a mano)</span>
                <MontoManual d={d} clave="cm_existencias" titulo="Corrección de las existencias" monto={cm.existencias} ayuda="Diferencia entre el costo de reposición y el valor tributario: positiva si aumenta el activo." editable={editable} ejecutar={ejecutar} ocupado={ocupado} />
              </td>
              <td className="numero">{montoConSigno(cm.existencias)}</td>
              <td className="numero">{montoConSigno(cm.existencias)}</td>
            </tr>
            <tr className="fila-calculada"><td colSpan={2}><strong>Total: efecto en la renta</strong></td><td className="numero"><strong>{montoConSigno(cm.total)}</strong></td></tr>
          </tbody>
        </table>
      </section>

      <div className="rejilla-2 rejilla-renta">
        <TablaMovimientosCm titulo="Aumentos de capital" filas={cm.aumentos} vacio="Sin aportes de capital en el año." />
        <TablaMovimientosCm titulo="Retiros de socios" filas={cm.disminuciones} vacio="Sin retiros en el año." />
      </div>

      <section className="tarjeta sin-relleno">
        <div className="encabezado-tabla">
          <h2>Activo fijo</h2>
          <p className="tenue chico">Valor neto tributario al inicio del año por el factor inicial, o costo de las altas del año por el factor de su mes.</p>
        </div>
        <table className="tabla compacta tabla-renta">
          <thead><tr><th>Código</th><th>Activo</th><th className="numero">Base</th><th className="numero">Factor</th><th className="numero">Corrección</th></tr></thead>
          <tbody>
            {cm.activos.length === 0 && <tr><td colSpan={5} className="tenue centrado">Sin activos fijos vigentes.</td></tr>}
            {cm.activos.map((a) => (
              <tr key={a.activoId}>
                <td>{a.codigo}</td>
                <td>{a.descripcion}</td>
                <td className="numero">{formatearPesos(a.base)}</td>
                <td className="numero">{textoFactor(a.factor)}</td>
                <td className="numero">{montoConSigno(a.correccion)}</td>
              </tr>
            ))}
          </tbody>
          {cm.activos.length > 1 && (
            <tfoot><tr><th colSpan={4}>Total</th><th className="numero">{montoConSigno(sumaActivos)}</th></tr></tfoot>
          )}
        </table>
      </section>

      <TablaFactores d={d} />
    </>
  );
}

function TablaMovimientosCm({ titulo, filas, vacio }: { titulo: string; filas: CorreccionFila[]; vacio: string }) {
  return (
    <section className="tarjeta sin-relleno">
      <h2 className="encabezado-tabla">{titulo}</h2>
      <table className="tabla compacta tabla-renta">
        <thead><tr><th>Mes</th><th className="numero">Monto</th><th className="numero">Factor</th><th className="numero">Corrección</th></tr></thead>
        <tbody>
          {filas.length === 0 && <tr><td colSpan={4} className="tenue centrado">{vacio}</td></tr>}
          {filas.map((f) => (
            <tr key={f.periodo}>
              <td>{nombreMes(f.periodo)}</td>
              <td className="numero">{formatearPesos(f.monto)}</td>
              <td className="numero">{textoFactor(f.factor)}</td>
              <td className="numero">{montoConSigno(f.correccion)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

type CorreccionFila = Determinacion['correccionMonetaria']['aumentos'][number];

function TablaFactores({ d }: { d: Determinacion }) {
  return (
    <section className="tarjeta sin-relleno">
      <div className="encabezado-tabla">
        <h2>Factores de actualización {d.anio}</h2>
        <p className="tenue chico">IPC de noviembre dividido por el IPC del mes anterior al movimiento. Los IPC se ingresan en <Link to="/impuestos/configuracion">Configuración tributaria</Link>.</p>
      </div>
      <table className="tabla compacta tabla-renta">
        <thead><tr><th>Mes del movimiento</th><th className="numero">Factor</th></tr></thead>
        <tbody>
          {d.factores.map((f) => (
            <tr key={f.periodo}>
              <td>{nombreMes(f.periodo)}{d.ipcFaltantes.length > 0 && f.factor === 0 && f.periodo.slice(5) !== '12' && <span className="insignia practica">Falta IPC</span>}</td>
              <td className="numero">{textoFactor(f.factor)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/* ------------------------------------------------------------------ Registros y atribución */

function PestanaRegistros({ d, editable, ejecutar, ocupado }: { d: Determinacion; editable: boolean; ejecutar: Ejecutar; ocupado: boolean }) {
  const r = d.registros;
  const [editando, setEditando] = useState(false);
  if (!r.aplica) return <p className="vacio tenue">Los registros no aplican a este régimen.</p>;
  const ddan = r.registros.find((x) => x.registro === 'DDAN');
  const movimientoDdan = reemplazoDe(d, 'ddan_movimiento')?.monto ?? 0;
  return (
    <>
      <div className="cifras cifras-4">
        <div><span className="tenue chico">Capital propio tributario final</span><strong>{formatearPesos(r.cptFinal)}</strong></div>
        <div><span className="tenue chico">Capital reajustado</span><strong>{formatearPesos(r.capitalReajustado)}</strong></div>
        <div><span className="tenue chico">Retiros reajustados</span><strong>{formatearPesos(r.retirosReajustados)}</strong></div>
        <div className={r.sinImputar ? 'con-aviso' : undefined}><span className="tenue chico">Retiros sin imputar</span><strong>{formatearPesos(r.sinImputar)}</strong></div>
      </div>

      <section className="tarjeta">
        <div className="encabezado-tabla">
          <h2>Saldos iniciales</h2>
          <p className="tenue chico">
            {r.saldosDesdeAnterior
              ? `Vienen de los registros aprobados de ${d.anio - 1}: no se editan.`
              : `No hay registros aprobados de ${d.anio - 1}: ingresa los saldos al 31 de diciembre de ${d.anio - 1} según tu contador.`}
          </p>
        </div>
        {editable && !r.saldosDesdeAnterior && !editando && (
          <button className="boton secundario chico" onClick={() => setEditando(true)} disabled={ocupado}>Editar saldos iniciales</button>
        )}
        {editando && <FormSaldosIniciales d={d} alCerrar={() => setEditando(false)} ejecutar={ejecutar} />}
      </section>

      <div className="rejilla-2 rejilla-renta">
        {r.registros.map((reg) => (
          <section key={reg.registro} className="tarjeta sin-relleno">
            <h2 className="encabezado-tabla">{reg.registro} <span className="tenue chico">{NOMBRES_REGISTRO[reg.registro]}</span></h2>
            <table className="tabla compacta tabla-renta">
              <tbody>
                <tr><td>Saldo inicial</td><td className="numero">{formatearPesos(reg.saldoInicial)}</td></tr>
                <tr><td>Reajuste</td><td className="numero">{montoConSigno(reg.reajuste)}</td></tr>
                {reg.movimientos.map((m, i) => (
                  <tr key={i}><td>{m.glosa}</td><td className="numero">{montoConSigno(m.monto)}</td></tr>
                ))}
                <tr className="fila-calculada"><td><strong>Saldo final</strong></td><td className="numero"><strong>{formatearPesos(reg.saldoFinal)}</strong></td></tr>
              </tbody>
            </table>
            {reg.registro === 'DDAN' && ddan && (
              <div className="encabezado-tabla">
                <span className="tenue chico">Movimiento del año (manual): {montoConSigno(movimientoDdan)}</span>
                <MontoManual d={d} clave="ddan_movimiento" titulo="Movimiento del DDAN" monto={movimientoDdan} ayuda="Diferencia entre la depreciación acelerada y la normal del año: con signo." editable={editable} ejecutar={ejecutar} ocupado={ocupado} />
              </div>
            )}
          </section>
        ))}
      </div>
    </>
  );
}

const NOMBRES_REGISTRO: Record<string, string> = {
  RAI: 'Rentas afectas a impuestos',
  REX: 'Rentas exentas e ingresos no renta',
  SAC: 'Saldo acumulado de créditos',
  DDAN: 'Diferencia entre depreciación acelerada y normal',
};

function FormSaldosIniciales({ d, alCerrar, ejecutar }: { d: Determinacion; alCerrar(): void; ejecutar: Ejecutar }) {
  const inicial = (r: string) => d.registros.registros.find((x) => x.registro === r)?.saldoInicial ?? 0;
  const [valores, setValores] = useState<Record<string, string>>({
    rai: inicial('RAI').toLocaleString('es-CL'),
    rex: inicial('REX').toLocaleString('es-CL'),
    sac: inicial('SAC').toLocaleString('es-CL'),
    ddan: inicial('DDAN').toLocaleString('es-CL'),
  });
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const cuerpo = Object.fromEntries(Object.entries(valores).map(([k, v]) => [k, leerMonto(v)]));
    if (Object.values(cuerpo).some((n) => !Number.isFinite(n) || n < 0)) return setError('Los saldos deben ser montos en pesos, 0 o más');
    setError('');
    setEnviando(true);
    const ok = await ejecutar(() => api.put(`/renta/${d.anio}/saldos-registros`, cuerpo), 'Saldos iniciales guardados.');
    if (ok) alCerrar();
    else setEnviando(false);
  };
  const campo = (clave: string, etiqueta: string) => (
    <Campo etiqueta={etiqueta} valor={valores[clave]} alCambiar={(v) => setValores({ ...valores, [clave]: v })} inputMode="numeric" required />
  );
  return (
    <form className="formulario" onSubmit={enviar}>
      <div className="form-en-linea">
        {campo('rai', 'RAI')}
        {campo('rex', 'REX')}
        {campo('sac', 'SAC')}
        {d.regimen === 'semi_integrado' && campo('ddan', 'DDAN')}
      </div>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones-linea">
        <button type="button" className="boton secundario chico" onClick={alCerrar}>Cancelar</button>
        <button className="boton primario chico" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar saldos'}</button>
      </div>
    </form>
  );
}

function PestanaAtribucion({ d }: { d: Determinacion }) {
  const suma = d.atribucion.reduce((t, a) => t + a.porcentaje, 0);
  const total = d.atribucion.reduce((t, a) => t + a.monto, 0);
  return (
    <section className="tarjeta sin-relleno">
      <div className="encabezado-tabla">
        <h2>Atribución de la renta a los socios</h2>
        <p className="tenue chico">
          En el régimen transparente la renta líquida imponible ({formatearPesos(d.rli)}) se atribuye a los socios según su participación. Los socios se editan en{' '}
          <Link to="/impuestos/configuracion">Configuración tributaria</Link>.
        </p>
      </div>
      <table className="tabla compacta tabla-renta">
        <thead><tr><th>Socio</th><th>RUT</th><th className="numero">Participación</th><th className="numero">Renta atribuida</th></tr></thead>
        <tbody>
          {d.atribucion.length === 0 && <tr><td colSpan={4} className="tenue centrado">No hay socios registrados.</td></tr>}
          {d.atribucion.map((a) => (
            <tr key={a.socioId}>
              <td>{a.nombre}</td>
              <td>{rutVisible(a.rut)}</td>
              <td className="numero">{textoPorcentaje(a.porcentaje, 4)}</td>
              <td className="numero">{formatearPesos(a.monto)}</td>
            </tr>
          ))}
        </tbody>
        {d.atribucion.length > 0 && (
          <tfoot>
            <tr><th colSpan={2}>Total</th><th className="numero">{textoPorcentaje(suma, 4)}</th><th className="numero">{formatearPesos(total)}</th></tr>
          </tfoot>
        )}
      </table>
    </section>
  );
}

/* ------------------------------------------------------------------ Conciliación */

function PestanaConciliacion({ d }: { d: Determinacion }) {
  const c = d.conciliacion;
  return (
    <>
      <div className="cifras cifras-4">
        <div><span className="tenue chico">Resultado financiero (IFRS)</span><strong>{montoConSigno(c.resultadoIfrs)}</strong></div>
        <div><span className="tenue chico">Resultado tributario</span><strong>{montoConSigno(c.resultadoTributario)}</strong></div>
        <div><span className="tenue chico">Renta líquida imponible</span><strong>{formatearPesos(c.rli)}</strong></div>
        <div><span className="tenue chico">Tasa efectiva</span><strong>{c.tasaEfectiva === null ? '—' : textoFactor(c.tasaEfectiva)}</strong></div>
      </div>

      <section className="tarjeta sin-relleno">
        <div className="encabezado-tabla">
          <h2>Diferencias entre libros por cuenta</h2>
          <p className="tenue chico">Cuentas de resultado con saldo distinto en el libro IFRS y en el tributario, sin asientos de cierre ni impuestos.</p>
        </div>
        <table className="tabla compacta tabla-renta">
          <thead><tr><th>Cuenta</th><th className="numero">IFRS</th><th className="numero">Tributario</th><th className="numero">Diferencia</th></tr></thead>
          <tbody>
            <tr className="fila-calculada"><td>Resultado antes de impuestos</td><td className="numero">{montoConSigno(c.resultadoIfrs)}</td><td className="numero">{montoConSigno(c.resultadoTributario)}</td><td className="numero">{montoConSigno(c.resultadoTributario - c.resultadoIfrs)}</td></tr>
            {c.diferencias.length === 0 && <tr><td colSpan={4} className="tenue centrado">Los dos libros tienen los mismos saldos de resultado.</td></tr>}
            {c.diferencias.map((x) => (
              <tr key={x.cuentaId}>
                <td><span className="codigo-cuenta">{x.codigo}</span> {x.nombre}</td>
                <td className="numero">{montoConSigno(x.ifrs)}</td>
                <td className="numero">{montoConSigno(x.tributario)}</td>
                <td className="numero">{montoConSigno(x.diferencia)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="tarjeta sin-relleno">
        <h2 className="encabezado-tabla">Gasto por impuesto</h2>
        <table className="tabla compacta tabla-renta">
          <tbody>
            <tr><td>Resultado tributario</td><td className="numero">{montoConSigno(c.resultadoTributario)}</td></tr>
            <tr><td>Ajustes a la renta (agregados, deducciones, pérdidas y otros)</td><td className="numero">{montoConSigno(c.rli - c.resultadoTributario)}</td></tr>
            <tr className="fila-calculada"><td><strong>Renta líquida imponible</strong></td><td className="numero"><strong>{formatearPesos(c.rli)}</strong></td></tr>
            <tr><td>Impuesto corriente</td><td className="numero">{formatearPesos(c.impuestoCorriente)}</td></tr>
            <tr><td>Impuesto diferido del año <span className="tenue chico">(libro IFRS)</span></td><td className="numero">{montoConSigno(c.impuestoDiferido)}</td></tr>
            <tr className="fila-calculada"><td><strong>Gasto total por impuesto</strong></td><td className="numero"><strong>{montoConSigno(c.impuestoCorriente + c.impuestoDiferido)}</strong></td></tr>
            <tr>
              <td>Tasa efectiva <span className="tenue chico">(gasto total ÷ resultado IFRS antes de impuestos)</span></td>
              <td className="numero">{c.tasaEfectiva === null ? <span className="tenue">No aplica: resultado IFRS sin utilidad</span> : textoFactor(c.tasaEfectiva)}</td>
            </tr>
          </tbody>
        </table>
      </section>
    </>
  );
}
