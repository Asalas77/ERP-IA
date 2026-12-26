import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { fechaDia, fechaHora, plural } from '../../formato';

type Sistema = 'crmv' | 'rrhh' | 'inventario';

interface Diferencia {
  campo: string;
  local: number;
  remoto: number;
}

interface Conexion {
  sistema: Sistema;
  activa: boolean;
  urlBase: string;
  tieneLlaveRemota: boolean;
  secretoRotadoEn: string | null;
  ultimoEventoRecibido: { evento: string; recibidoEn: string } | null;
  ultimaEntrega: string | null;
  pendientes: number;
  fallidos: number;
  ultimaCuadratura: { fecha: string; diferencias: Diferencia[]; error?: string; realizadaEn: string } | null;
}

interface Llave {
  id: string;
  nombre: string;
  sistema: Sistema | 'otro';
  prefijo: string;
  permisos: string[];
  ipsPermitidas: string[];
  limitePorMinuto: number;
  creadaEn: string;
  usadaEn: string | null;
  revocadaEn: string | null;
}

interface Resumen {
  conexiones: Conexion[];
  llaves: Llave[];
  alertas: { fallidos: number; pendientes: number };
}

interface EventoSaliente {
  id: string;
  evento: string;
  estado: 'pendiente' | 'entregado' | 'fallido' | 'muerto' | 'descartado';
  intentos: number;
  ultimoError: string | null;
  ultimoCodigo: number | null;
  creadoEn: string;
  entregadoEn: string | null;
}

interface EventoRecibido {
  eventoId: string;
  evento: string;
  recibidoEn: string;
  resultado: 'aplicado' | 'ignorado' | 'error';
  detalle: string | null;
}

type Mensaje = { tipo: 'exito' | 'error'; texto: string } | null;

const SISTEMAS: { valor: Sistema; nombre: string; descripcion: string }[] = [
  { valor: 'crmv', nombre: 'CRMV', descripcion: 'Clientes, cotizaciones y oportunidades de venta' },
  { valor: 'rrhh', nombre: 'RRHH', descripcion: 'Trabajadores, contratos y sueldos' },
  { valor: 'inventario', nombre: 'INVENTARIO', descripcion: 'Tomas de inventario y conteos físicos' },
];
const nombreSistema = (s: string) => SISTEMAS.find((x) => x.valor === s)?.nombre ?? 'Otro';

const NOMBRES_CAMPOS: Record<string, string> = {
  clientesActualizados: 'Clientes actualizados',
  productosActualizados: 'Productos actualizados',
  eventosEmitidos: 'Eventos enviados',
};

const ESTADOS_EVENTO: Record<EventoSaliente['estado'], { texto: string; clase: string }> = {
  pendiente: { texto: 'Por enviar', clase: 'neutra' },
  entregado: { texto: 'Entregado', clase: 'exito' },
  fallido: { texto: 'Sin entregar hace más de 24 h', clase: 'peligro' },
  muerto: { texto: 'Sin entregar: reintentos agotados', clase: 'peligro' },
  descartado: { texto: 'Descartado', clase: 'neutra' },
};

/** Conexiones con CRMV, RRHH e INVENTARIO, y llaves para que otros sistemas consulten ERP-IA. */
export default function ConfigIntegraciones() {
  const resumen = useQuery({ queryKey: ['integraciones'], queryFn: async () => (await api.get<Resumen>('/integraciones')).data });
  if (!resumen.data) {
    return <div className="pagina">{resumen.error ? <Aviso tipo="error">{mensajeError(resumen.error)}</Aviso> : <p className="tenue">Cargando…</p>}</div>;
  }
  const { conexiones, llaves, alertas } = resumen.data;

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>Integraciones</h1>
        <p className="tenue">
          Conecta ERP-IA con tus otros sistemas. Cada conexión es por empresa y se puede apagar en cualquier momento: apagarla no borra datos.
        </p>
      </header>
      {alertas.fallidos > 0 && (
        <Aviso tipo="error">
          {plural(alertas.fallidos, 'evento', 'eventos')} sin entregar tras 24 horas de reintentos: ya no se reintentan solos. Revisa que el otro sistema esté funcionando y usa «Reintentar pendientes».
        </Aviso>
      )}
      <div className="integraciones">
        {SISTEMAS.map((s) => (
          <TarjetaConexion key={s.valor} sistema={s} conexion={conexiones.find((c) => c.sistema === s.valor) ?? null} />
        ))}
      </div>
      <SeccionLlaves llaves={llaves} />
    </div>
  );
}

function SecretoUnaVez({ titulo, valor, alCerrar }: { titulo: string; valor: string; alCerrar(): void }) {
  const [copiado, setCopiado] = useState(false);
  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(valor);
      setCopiado(true);
    } catch {
      setCopiado(false);
    }
  };
  return (
    <Aviso tipo="exito">
      <strong>{titulo}</strong>
      <div className="secreto-unico">
        <code>{valor}</code>
        <button type="button" className="boton secundario chico" onClick={copiar}>{copiado ? 'Copiado' : 'Copiar'}</button>
      </div>
      <div>Guárdalo ahora: no se vuelve a mostrar.</div>
      <button type="button" className="boton fantasma chico" onClick={alCerrar}>Ya lo guardé</button>
    </Aviso>
  );
}

function estadoConexion(c: Conexion | null): { texto: string; clase: string } {
  if (!c) return { texto: 'Sin configurar', clase: 'neutra' };
  if (!c.activa) return { texto: 'Apagada', clase: 'neutra' };
  if (c.fallidos > 0 || c.ultimaCuadratura?.error) return { texto: 'Con errores', clase: 'peligro' };
  return { texto: 'Activa', clase: 'exito' };
}

function TarjetaConexion({ sistema, conexion }: { sistema: (typeof SISTEMAS)[number]; conexion: Conexion | null }) {
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const [editando, setEditando] = useState(false);
  const [secreto, setSecreto] = useState<string | null>(null);
  const [mensaje, setMensaje] = useState<Mensaje>(null);
  const [ocupado, setOcupado] = useState(false);
  const estado = estadoConexion(conexion);
  const refrescar = () => qc.invalidateQueries({ queryKey: ['integraciones'] });

  const accion = async (ruta: string, exito: (datos: any) => string) => {
    setOcupado(true);
    setMensaje(null);
    try {
      const { data } = await api.post(`/integraciones/conexiones/${sistema.valor}/${ruta}`);
      if (data?.secreto) setSecreto(data.secreto);
      setMensaje({ tipo: 'exito', texto: exito(data) });
      await Promise.all([refrescar(), qc.invalidateQueries({ queryKey: ['integraciones', sistema.valor] })]);
    } catch (err) {
      setMensaje({ tipo: 'error', texto: mensajeError(err) });
    } finally {
      setOcupado(false);
    }
  };
  const rotar = async () => {
    const seguir = await confirmar({
      titulo: `¿Crear un secreto nuevo para ${sistema.nombre}?`,
      detalle: `El actual seguirá valiendo 24 horas, para que alcances a cambiarlo en ${sistema.nombre}.`,
      accion: 'Crear secreto',
    });
    if (!seguir) return;
    void accion('rotar-secreto', () => 'Secreto nuevo creado');
  };

  return (
    <section className="tarjeta">
      <div className="tarjeta-encabezado">
        <div>
          <h2>{sistema.nombre}</h2>
          <p className="tenue chico">{sistema.descripcion}</p>
        </div>
        <span className={`insignia ${estado.clase}`}>{estado.texto}</span>
      </div>

      {secreto && <SecretoUnaVez titulo={`Secreto de firma para ${sistema.nombre}. Cópialo en la configuración de ${sistema.nombre}.`} valor={secreto} alCerrar={() => setSecreto(null)} />}

      {conexion && !editando && (
        <>
          <dl className="datos-integracion">
            <dt>Dirección</dt>
            <dd className="texto-cortado" title={conexion.urlBase}>{conexion.urlBase}</dd>
            <dt>Llave de {sistema.nombre}</dt>
            <dd>{conexion.tieneLlaveRemota ? 'Guardada' : 'Falta (se necesita para la cuadratura)'}</dd>
            <dt>Último evento recibido</dt>
            <dd>{conexion.ultimoEventoRecibido ? `${conexion.ultimoEventoRecibido.evento} · ${fechaHora(conexion.ultimoEventoRecibido.recibidoEn)}` : 'Ninguno todavía'}</dd>
            <dt>Última entrega</dt>
            <dd>{conexion.ultimaEntrega ? fechaHora(conexion.ultimaEntrega) : 'Ninguna todavía'}</dd>
            <dt>Por enviar</dt>
            <dd>
              {conexion.pendientes} {conexion.fallidos > 0 && <span className="texto-peligro">· {conexion.fallidos} sin entregar hace más de 24 h</span>}
            </dd>
            <dt>Última cuadratura</dt>
            <dd><Cuadratura c={conexion.ultimaCuadratura} /></dd>
          </dl>
          {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
          <div className="acciones-linea">
            <button className="boton secundario chico" disabled={ocupado || !conexion.activa} onClick={() => accion('ping', () => 'Prueba enviada: revisa abajo si se entregó')}>
              Probar conexión
            </button>
            <button className="boton secundario chico" disabled={ocupado || conexion.pendientes + conexion.fallidos === 0} onClick={() => accion('reintentar', (d) => `${plural(d.reintentados, 'evento')} en camino`)}>
              Reintentar pendientes
            </button>
            <button className="boton fantasma chico" disabled={ocupado} onClick={rotar}>Rotar secreto</button>
            <button className="boton fantasma chico" onClick={() => setEditando(true)}>Editar</button>
          </div>
          <EventosConexion sistema={sistema.valor} />
        </>
      )}

      {(!conexion || editando) && (
        <FormConexion
          sistema={sistema}
          conexion={conexion}
          alGuardar={(nuevo) => {
            if (nuevo) setSecreto(nuevo);
            setEditando(false);
            void refrescar();
          }}
          alCancelar={conexion ? () => setEditando(false) : undefined}
        />
      )}
    </section>
  );
}

function Cuadratura({ c }: { c: Conexion['ultimaCuadratura'] }) {
  if (!c) return <>Todavía no se hace (corre cada noche a las 03:00)</>;
  if (c.error) return <span className="texto-peligro">Día {fechaDia(c.fecha)}: {c.error}</span>;
  if (!c.diferencias.length) return <>Día {fechaDia(c.fecha)}: sin diferencias</>;
  return (
    <>
      Día {fechaDia(c.fecha)}:
      <ul className="lista-simple">
        {c.diferencias.map((d) => (
          <li key={d.campo}>{NOMBRES_CAMPOS[d.campo] ?? d.campo}: {d.local} en ERP-IA y {d.remoto} en el otro sistema</li>
        ))}
      </ul>
    </>
  );
}

function FormConexion({
  sistema,
  conexion,
  alGuardar,
  alCancelar,
}: {
  sistema: (typeof SISTEMAS)[number];
  conexion: Conexion | null;
  alGuardar(secreto: string | null): void;
  alCancelar?: () => void;
}) {
  const [f, setF] = useState({ activa: conexion?.activa ?? true, urlBase: conexion?.urlBase ?? '', llaveRemota: '', borrarLlave: false });
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');

  const guardar = async (ev: FormEvent) => {
    ev.preventDefault();
    setErrores({});
    setError('');
    try {
      const { data } = await api.put<Conexion & { secreto?: string }>(`/integraciones/conexiones/${sistema.valor}`, {
        activa: f.activa,
        urlBase: f.urlBase,
        ...(f.borrarLlave ? { llaveRemota: null } : f.llaveRemota ? { llaveRemota: f.llaveRemota } : {}),
      });
      alGuardar(data.secreto ?? null);
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err));
    }
  };

  return (
    <form onSubmit={guardar}>
      {!conexion && <p className="tenue chico">Todavía no está conectado. Al guardar se crea el secreto con que se firman los avisos entre los dos sistemas.</p>}
      <div className="rejilla-2">
        <Campo
          etiqueta={`Dirección de ${sistema.nombre}`}
          type="url"
          required
          maxLength={300}
          placeholder="https://crmv.tuempresa.cl/api"
          valor={f.urlBase}
          alCambiar={(urlBase) => setF({ ...f, urlBase })}
          error={errores.urlBase}
          ayuda="Debe empezar con https://"
        />
        <Campo
          etiqueta={`Llave que te dio ${sistema.nombre}`}
          type="password"
          autoComplete="off"
          maxLength={500}
          valor={f.llaveRemota}
          alCambiar={(llaveRemota) => setF({ ...f, llaveRemota, borrarLlave: false })}
          error={errores.llaveRemota}
          ayuda={conexion?.tieneLlaveRemota ? 'Ya hay una guardada: déjalo vacío para mantenerla' : 'Opcional. Se guarda cifrada'}
        />
      </div>
      <div className="casillas">
        <label className="casilla">
          <input type="checkbox" checked={f.activa} onChange={(e) => setF({ ...f, activa: e.target.checked })} />
          Conexión activa (si la apagas, los avisos esperan hasta que la vuelvas a activar)
        </label>
        {conexion?.tieneLlaveRemota && (
          <label className="casilla">
            <input type="checkbox" checked={f.borrarLlave} onChange={(e) => setF({ ...f, borrarLlave: e.target.checked, llaveRemota: '' })} />
            Borrar la llave guardada
          </label>
        )}
      </div>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        {alCancelar && <button type="button" className="boton secundario" onClick={alCancelar}>Cancelar</button>}
        <button className="boton primario">{conexion ? 'Guardar cambios' : 'Conectar'}</button>
      </div>
    </form>
  );
}

function EventosConexion({ sistema }: { sistema: Sistema }) {
  const [abierto, setAbierto] = useState(false);
  const enviados = useQuery({
    queryKey: ['integraciones', sistema, 'eventos'],
    queryFn: async () => (await api.get<{ datos: EventoSaliente[] }>(`/integraciones/conexiones/${sistema}/eventos`, { params: { limite: 20 } })).data.datos,
    enabled: abierto,
  });
  const recibidos = useQuery({
    queryKey: ['integraciones', sistema, 'recibidos'],
    queryFn: async () => (await api.get<{ datos: EventoRecibido[] }>(`/integraciones/conexiones/${sistema}/recibidos`, { params: { limite: 20 } })).data.datos,
    enabled: abierto,
  });
  return (
    <details className="eventos-integracion" onToggle={(e) => setAbierto((e.target as HTMLDetailsElement).open)}>
      <summary>Eventos recientes</summary>
      <h3>Enviados</h3>
      {enviados.data?.length ? (
        <table className="tabla compacta">
          <thead><tr><th scope="col">Evento</th><th scope="col">Creado</th><th scope="col">Estado</th><th scope="col" className="numero">Intentos</th><th scope="col">Último error</th></tr></thead>
          <tbody>
            {enviados.data.map((e) => (
              <tr key={e.id}>
                <td>{e.evento}</td>
                <td>{fechaHora(e.creadoEn)}</td>
                <td><span className={`insignia ${ESTADOS_EVENTO[e.estado].clase}`}>{ESTADOS_EVENTO[e.estado].texto}</span></td>
                <td className="numero">{e.intentos}</td>
                <td className="tenue chico">{e.estado === 'entregado' ? '' : e.ultimoError}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="tenue chico">{enviados.isLoading ? 'Cargando…' : 'No hay eventos enviados.'}</p>
      )}
      <h3>Recibidos</h3>
      {recibidos.data?.length ? (
        <table className="tabla compacta">
          <thead><tr><th scope="col">Evento</th><th scope="col">Recibido</th><th scope="col">Resultado</th><th scope="col">Detalle</th></tr></thead>
          <tbody>
            {recibidos.data.map((r) => (
              <tr key={r.eventoId}>
                <td>{r.evento}</td>
                <td>{fechaHora(r.recibidoEn)}</td>
                <td>
                  <span className={`insignia ${r.resultado === 'aplicado' ? 'exito' : r.resultado === 'error' ? 'peligro' : 'neutra'}`}>
                    {r.resultado === 'aplicado' ? 'Aplicado' : r.resultado === 'error' ? 'Con error' : 'Ignorado'}
                  </span>
                </td>
                <td className="tenue chico">{r.detalle}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="tenue chico">{recibidos.isLoading ? 'Cargando…' : 'No hay eventos recibidos.'}</p>
      )}
    </details>
  );
}

function SeccionLlaves({ llaves }: { llaves: Llave[] }) {
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const [creando, setCreando] = useState(false);
  const [nueva, setNueva] = useState<string | null>(null);
  const [error, setError] = useState('');

  const revocar = async (l: Llave) => {
    const seguir = await confirmar({
      titulo: `¿Revocar la llave «${l.nombre}»?`,
      detalle: 'El sistema que la usa dejará de conectarse de inmediato. No se puede deshacer.',
      accion: 'Revocar llave',
      peligro: true,
    });
    if (!seguir) return;
    setError('');
    try {
      await api.post(`/integraciones/llaves/${l.id}/revocar`);
      await qc.invalidateQueries({ queryKey: ['integraciones'] });
    } catch (err) {
      setError(mensajeError(err));
    }
  };

  return (
    <section className="tarjeta">
      <div className="tarjeta-encabezado">
        <div>
          <h2>Llaves</h2>
          <p className="tenue chico">Con una llave, otro sistema consulta o actualiza datos de esta empresa en ERP-IA. Cada llave tiene solo los permisos que elijas.</p>
        </div>
        {!creando && <button className="boton primario chico" onClick={() => setCreando(true)}>Crear llave</button>}
      </div>
      {nueva && <SecretoUnaVez titulo="Llave creada. Pégala en la configuración del otro sistema." valor={nueva} alCerrar={() => setNueva(null)} />}
      {error && <Aviso tipo="error">{error}</Aviso>}
      {creando && (
        <FormLlave
          alCrear={(llave) => {
            setNueva(llave);
            setCreando(false);
            void qc.invalidateQueries({ queryKey: ['integraciones'] });
          }}
          alCancelar={() => setCreando(false)}
        />
      )}
      {llaves.length ? (
        <table className="tabla">
          <thead>
            <tr><th scope="col">Nombre</th><th scope="col">Sistema</th><th scope="col">Llave</th><th scope="col" className="solo-escritorio">Permisos</th><th scope="col">Último uso</th><th scope="col">Estado</th><th /></tr>
          </thead>
          <tbody>
            {llaves.map((l) => (
              <tr key={l.id} className={l.revocadaEn ? 'inactiva' : ''}>
                <td><strong>{l.nombre}</strong></td>
                <td>{nombreSistema(l.sistema)}</td>
                <td><code>erpia_live_{l.prefijo}…</code></td>
                <td className="solo-escritorio tenue chico">{l.permisos.join(', ')}{l.ipsPermitidas.length > 0 && ` · solo desde ${l.ipsPermitidas.join(', ')}`}</td>
                <td>{l.usadaEn ? fechaHora(l.usadaEn) : <span className="tenue">Nunca</span>}</td>
                <td>{l.revocadaEn ? <span className="insignia neutra">Revocada</span> : <span className="insignia exito">Vigente</span>}</td>
                <td>{!l.revocadaEn && <button className="boton fantasma chico" onClick={() => revocar(l)}>Revocar</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        !creando && <p className="tenue">Todavía no hay llaves.</p>
      )}
    </section>
  );
}

function FormLlave({ alCrear, alCancelar }: { alCrear(llave: string): void; alCancelar(): void }) {
  const catalogo = useQuery({
    queryKey: ['integraciones', 'permisos'],
    queryFn: async () => (await api.get<{ clave: string; descripcion: string }[]>('/integraciones/permisos')).data,
    staleTime: Infinity,
  });
  const [f, setF] = useState({ nombre: '', sistema: 'crmv', ips: '', limite: '120' });
  const [permisos, setPermisos] = useState<Set<string>>(new Set());
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');

  const alternar = (clave: string) => {
    const s = new Set(permisos);
    if (s.has(clave)) s.delete(clave);
    else s.add(clave);
    setPermisos(s);
  };

  const crear = async (ev: FormEvent) => {
    ev.preventDefault();
    setErrores({});
    setError('');
    try {
      const { data } = await api.post<{ llave: string }>('/integraciones/llaves', {
        nombre: f.nombre,
        sistema: f.sistema,
        permisos: [...permisos],
        ipsPermitidas: f.ips.split(/[\s,;]+/).filter(Boolean),
        limitePorMinuto: Number(f.limite) || 120,
      });
      alCrear(data.llave);
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err));
    }
  };

  const errorIps = Object.entries(errores).find(([k]) => k.startsWith('ipsPermitidas'))?.[1];
  return (
    <form className="form-llave" onSubmit={crear}>
      <div className="rejilla-2">
        <Campo etiqueta="Nombre" required minLength={2} maxLength={60} placeholder="CRMV producción" valor={f.nombre} alCambiar={(nombre) => setF({ ...f, nombre })} error={errores.nombre} />
        <div className="campo">
          <label htmlFor="sistema-llave">Sistema que la usará</label>
          <select id="sistema-llave" value={f.sistema} onChange={(e) => setF({ ...f, sistema: e.target.value })}>
            {SISTEMAS.map((s) => <option key={s.valor} value={s.valor}>{s.nombre}</option>)}
            <option value="otro">Otro</option>
          </select>
        </div>
        <Campo
          etiqueta="IP de origen permitidas"
          valor={f.ips}
          alCambiar={(ips) => setF({ ...f, ips })}
          error={errorIps}
          placeholder="200.1.2.3, 200.1.2.0/24"
          ayuda="Opcional. Si la dejas vacía, se acepta desde cualquier IP"
        />
        <Campo etiqueta="Máximo de peticiones por minuto" inputMode="numeric" valor={f.limite} alCambiar={(v) => setF({ ...f, limite: v.replace(/\D/g, '') })} error={errores.limitePorMinuto} />
      </div>
      <fieldset className="grupo-permisos">
        <legend>Permisos</legend>
        <div className="casillas">
          {catalogo.data?.map((p) => (
            <label key={p.clave} className="casilla">
              <input type="checkbox" checked={permisos.has(p.clave)} onChange={() => alternar(p.clave)} />
              <span>{p.descripcion} <span className="tenue chico">({p.clave})</span></span>
            </label>
          ))}
        </div>
        {errores.permisos && <small className="campo-error">{errores.permisos}</small>}
      </fieldset>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alCancelar}>Cancelar</button>
        <button className="boton primario" disabled={!permisos.size}>Crear llave</button>
      </div>
    </form>
  );
}
