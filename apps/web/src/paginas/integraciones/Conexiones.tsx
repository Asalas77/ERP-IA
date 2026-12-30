import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { fechaDia, fechaHora, plural } from '../../formato';
import { ESTADOS_ENVIO, SecretoUnaVez } from './comun';
import { type Conexion, type EventoRecibido, type EventoSaliente, type Mensaje, type Resumen, type Sistema, SISTEMAS } from './tipos';

const NOMBRES_CAMPOS: Record<string, string> = {
  clientesActualizados: 'Clientes actualizados',
  productosActualizados: 'Productos actualizados',
  eventosEmitidos: 'Eventos enviados',
};

/** Las conexiones con CRMV, RRHH e INVENTARIO. */
export default function Conexiones({ conexiones }: { conexiones: Resumen['conexiones'] }) {
  const fallidos = conexiones.reduce((t, c) => t + c.fallidos, 0);
  return (
    <>
      <p className="tenue">Cada conexión es por empresa y se puede apagar en cualquier momento: apagarla no borra datos.</p>
      {fallidos > 0 && (
        <Aviso tipo="error">
          {plural(fallidos, 'evento', 'eventos')} sin entregar tras 24 horas de reintentos: ya no se reintentan solos. Revisa que el otro sistema esté funcionando y usa «Reintentar pendientes».
        </Aviso>
      )}
      <div className="integraciones">
        {SISTEMAS.map((s) => <TarjetaConexion key={s.valor} sistema={s} conexion={conexiones.find((c) => c.sistema === s.valor) ?? null} />)}
      </div>
    </>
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
    <form className="formulario" onSubmit={guardar}>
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
                <td><span className={`insignia ${ESTADOS_ENVIO[e.estado].clase}`}>{ESTADOS_ENVIO[e.estado].texto}</span></td>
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
