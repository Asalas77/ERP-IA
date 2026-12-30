import { type FormEvent, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import EditorPlantilla, { variablesDesconocidas } from '../../componentes/EditorPlantilla';
import { plural } from '../../formato';
import type { ConfiguracionAvisos, NivelAviso, PropuestaAviso } from './tipos';

const MAX_NIVELES = 8;
const [DIAS_ANTES, DIAS_DESPUES] = [30, 365];
/** Los avisos automáticos solo salen en horario de oficina. */
const HORAS = Array.from({ length: 12 }, (_, i) => i + 8);

const cuando = (dias: number) => (dias === 0 ? 'El día que vence' : `${plural(Math.abs(dias), 'día')} ${dias < 0 ? 'antes' : 'después'} de vencer`);

/** Un nivel mientras se edita: los días se escriben sin signo, y aparte si son antes o después. */
type Fila = Omit<NivelAviso, 'dias' | 'orden'> & { dias: string; antes: boolean };
const aFila = (n: NivelAviso): Fila => ({ id: n.id, nombre: n.nombre, asunto: n.asunto, mensaje: n.mensaje, activo: n.activo, dias: String(Math.abs(n.dias)), antes: n.dias < 0 });
const diasDe = (f: Fila) => (/^\d{1,3}$/.test(f.dias.trim()) ? Number(f.dias) * (f.antes ? -1 : 1) || 0 : NaN);

/** Cuándo sale cada aviso, qué dice y si salen solos. */
export default function NivelesAviso({ config: c }: { config: ConfiguracionAvisos }) {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const editable = puede('configuracion.editar');
  const inicial = { automatica: c.automatica, hora: c.hora, filas: [...c.niveles].sort((a, b) => a.dias - b.dias).map(aFila) };
  const [f, setF] = useState(inicial);
  const [mensaje, setMensaje] = useState<{ tipo: 'exito' | 'error'; texto: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [nuevo, setNuevo] = useState('');
  const igual = JSON.stringify(f) === JSON.stringify(inicial);
  const cambiar = (id: string, cambio: Partial<Fila>) => {
    setMensaje(null);
    setF({ ...f, filas: f.filas.map((x) => (x.id === id ? { ...x, ...cambio } : x)) });
  };

  const falla = (x: Fila) => {
    const dias = diasDe(x);
    if (Number.isNaN(dias) || dias < -DIAS_ANTES || dias > DIAS_DESPUES) return `Hasta ${DIAS_ANTES} días antes o ${DIAS_DESPUES} después`;
    return f.filas.some((y) => y.id !== x.id && diasDe(y) === dias) ? 'Otro aviso ya sale ese día' : undefined;
  };
  const revisar = () => {
    for (const x of f.filas) {
      const nombre = x.nombre.trim();
      if (!nombre) return 'Falta el nombre de un aviso';
      if (falla(x)) return `Revisa los días de «${nombre}»`;
      if (!x.asunto.trim() || !x.mensaje.trim()) return `Escribe el asunto y el mensaje de «${nombre}»`;
      if (variablesDesconocidas(`${x.asunto}\n${x.mensaje}`, c.variables).length) return `El texto de «${nombre}» usa una variable que no existe`;
    }
    return '';
  };
  /** Al activarlos, las deudas antiguas parten en el nivel que les toca hoy, que puede ser el último: se dice antes. */
  const aceptaPartir = async () => {
    const { data } = await api.get<{ datos: PropuestaAviso[] }>('/cobranza/avisos/propuesta');
    const listos = data.datos.filter((p) => !p.impedimento);
    if (!listos.length) return true;
    const porNivel = new Map<string, number>();
    for (const p of listos) porNivel.set(p.nivel.nombre, (porNivel.get(p.nivel.nombre) ?? 0) + 1);
    return confirmar({
      titulo: '¿Activar los avisos automáticos?',
      detalle: `En el próximo envío le escribiremos a ${plural(listos.length, 'cliente')}: ${[...porNivel].map(([nombre, n]) => `${n} con «${nombre}»`).join(', ')}. Si prefieres partir de a poco, avísales primero desde «Por enviar».`,
      accion: 'Activar',
    });
  };
  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    const texto = revisar();
    if (texto) return setMensaje({ tipo: 'error', texto });
    setMensaje(null);
    setOcupado(true);
    // El nivel más alto es el que lleva más días: el orden sale de ahí.
    const niveles = f.filas
      .map((x) => ({ id: x.id, nombre: x.nombre.trim(), dias: diasDe(x), asunto: x.asunto.trim(), mensaje: x.mensaje.trim(), activo: x.activo }))
      .sort((a, b) => a.dias - b.dias).map((n, i) => ({ ...n, orden: i + 1 }));
    try {
      if (f.automatica && !c.automatica && !(await aceptaPartir())) return;
      await api.put('/cobranza/avisos/configuracion', { automatica: f.automatica, hora: f.hora, niveles });
      const clave = ['cobranza', 'avisos', 'configuracion'];
      await qc.invalidateQueries({ queryKey: ['cobranza', 'avisos'] });
      const guardado = qc.getQueryData<ConfiguracionAvisos>(clave);
      if (guardado) setF({ automatica: guardado.automatica, hora: guardado.hora, filas: [...guardado.niveles].sort((a, b) => a.dias - b.dias).map(aFila) });
      setMensaje({ tipo: 'exito', texto: 'Cambios guardados. Valen desde el próximo aviso.' });
    } catch (err) {
      setMensaje({ tipo: 'error', texto: mensajeError(err) });
    } finally {
      setOcupado(false);
    }
  };
  const agregar = () => {
    const usados = f.filas.map(diasDe).filter((d) => !Number.isNaN(d));
    const ultimo = Math.max(0, ...usados);
    const id = crypto.randomUUID();
    setMensaje(null);
    setNuevo(id);
    setF({ ...f, filas: [...f.filas, { id, nombre: 'Nuevo aviso', dias: String(Math.min(DIAS_DESPUES, ultimo + 15)), antes: false, asunto: '', mensaje: '', activo: true }] });
  };

  if (!editable) {
    return (
      <section className="tarjeta">
        <h2>Niveles</h2>
        <p className="tenue">{c.automatica ? `Salen solos de lunes a viernes a las ${c.hora}:00.` : 'Los avisos automáticos están apagados.'} Los cambia quien puede editar la configuración.</p>
        <ul className="lista-simple">
          {inicial.filas.map((x) => (
            <li key={x.id}><details className="aviso-facturas"><summary>{x.nombre} <span className="tenue">· {cuando(diasDe(x))}</span></summary><p><strong>{x.asunto}</strong></p><p className="con-saltos">{x.mensaje}</p></details>{!x.activo && <span className="insignia neutra">Apagado</span>}</li>
          ))}
        </ul>
      </section>
    );
  }
  // Sin la validación del navegador: no puede señalar un campo que está dentro de un nivel plegado. La hace `revisar`.
  return (
    <form className="formulario" onSubmit={guardar} noValidate>
      <section className="tarjeta">
        <h2>Envío automático</h2>
        <label className={`casilla${!c.disponible && !f.automatica ? ' deshabilitada' : ''}`}>
          <input type="checkbox" checked={f.automatica} disabled={!c.disponible && !f.automatica} onChange={(e) => { setMensaje(null); setF({ ...f, automatica: e.target.checked }); }} />
          <span>Enviar los avisos solos<small className="tenue"> (de lunes a viernes)</small></span>
        </label>
        {f.automatica && (
          <div className="campo campo-hora">
            <label htmlFor="avisos-hora">A las</label>
            <select id="avisos-hora" value={f.hora} onChange={(e) => { setMensaje(null); setF({ ...f, hora: Number(e.target.value) }); }}>{HORAS.map((h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}</select>
          </div>
        )}
        <p className="tenue chico">Antes de cada envío se revisa de nuevo la deuda: si el cliente ya pagó, no sale. A quien no quieras avisarle, márcalo en su ficha de cobranza.</p>
      </section>
      <section className="tarjeta">
        <h2>Niveles</h2>
        <p className="tenue">Cada factura pasa por estos avisos según sus días desde el vencimiento.</p>
        <div>
          {f.filas.map((x) => (
            <details key={x.id} className="seccion-plegable" open={x.id === nuevo}>
              <summary>{x.nombre || 'Sin nombre'} <span className="tenue">· {Number.isNaN(diasDe(x)) ? 'sin días' : cuando(diasDe(x))}</span> {!x.activo && <span className="insignia neutra">Apagado</span>}</summary>
              <div className="formulario">
                <div className="nivel-datos">
                  <Campo etiqueta="Nombre" required maxLength={60} valor={x.nombre} alCambiar={(nombre) => cambiar(x.id, { nombre })} />
                  <Campo etiqueta="Días" required inputMode="numeric" maxLength={3} valor={x.dias} alCambiar={(dias) => cambiar(x.id, { dias })} error={falla(x)} />
                  <label className="campo">
                    <span className="etiqueta">Cuándo</span>
                    <select value={x.antes ? 'antes' : 'despues'} onChange={(e) => cambiar(x.id, { antes: e.target.value === 'antes' })}>
                      <option value="antes">Antes de vencer</option>
                      <option value="despues">Después de vencer</option>
                    </select>
                  </label>
                </div>
                <EditorPlantilla valor={{ asunto: x.asunto, mensaje: x.mensaje }} variables={c.variables} alCambiar={(t) => cambiar(x.id, t)} />
                <div className="nivel-pie">
                  <label className="casilla"><input type="checkbox" checked={x.activo} onChange={(e) => cambiar(x.id, { activo: e.target.checked })} /> Usar este aviso</label>
                  {f.filas.length > 1 && <button type="button" className="boton fantasma chico" onClick={() => { setMensaje(null); setF({ ...f, filas: f.filas.filter((y) => y.id !== x.id) }); }}>Quitar</button>}
                </div>
              </div>
            </details>
          ))}
        </div>
        {f.filas.length < MAX_NIVELES && <div><button type="button" className="boton secundario chico" onClick={agregar}>Agregar aviso</button></div>}
      </section>
      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      <div className="acciones">
        {!igual && <button type="button" className="boton secundario" disabled={ocupado} onClick={() => { setF(inicial); setMensaje(null); }}>Descartar</button>}
        <button className="boton primario" disabled={ocupado || igual}>{ocupado ? 'Guardando…' : igual ? 'Sin cambios' : 'Guardar'}</button>
      </div>
    </form>
  );
}
