import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { PERMISOS_INTEGRACION } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { fechaHora, plural } from '../../formato';
import { SecretoUnaVez } from './comun';
import FormLlave from './FormLlave';
import { type Llave, type Mensaje, nombreSistema } from './tipos';

/** Las llaves con que otros sistemas leen o escriben en esta empresa. */
export default function Llaves({ llaves }: { llaves: Llave[] }) {
  const qc = useQueryClient();
  const [creando, setCreando] = useState(false);
  const [nueva, setNueva] = useState<string | null>(null);
  const botonCrear = useRef<HTMLButtonElement>(null);
  const alBoton = () => setTimeout(() => botonCrear.current?.focus());

  return (
    <>
      <div className="integraciones-intro">
        <p className="tenue">Con una llave, otro sistema consulta o cambia datos de esta empresa. Cada llave hace solo lo que le permitas, y lo que escriba queda a nombre de su responsable.</p>
        {!creando && <button ref={botonCrear} type="button" className="boton primario" onClick={() => setCreando(true)}>Crear llave</button>}
      </div>
      {nueva && <SecretoUnaVez titulo="Llave creada. Pégala en la configuración del otro sistema." valor={nueva} alCerrar={() => { setNueva(null); alBoton(); }} />}
      {creando && (
        <section className="tarjeta">
          <h2>Nueva llave</h2>
          <FormLlave
            alGuardar={(l) => {
              setNueva(l.llave ?? null);
              setCreando(false);
              void qc.invalidateQueries({ queryKey: ['integraciones'], exact: true });
            }}
            alCancelar={() => { setCreando(false); alBoton(); }}
          />
        </section>
      )}
      {llaves.length === 0 && !creando && <section className="tarjeta"><p className="vacio tenue">Todavía no hay llaves. Crea una cuando otro sistema necesite leer o escribir datos aquí.</p></section>}
      {llaves.map((l) => <TarjetaLlave key={l.id} llave={l} />)}
    </>
  );
}

function TarjetaLlave({ llave: l }: { llave: Llave }) {
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const [editando, setEditando] = useState(false);
  const [mensaje, setMensaje] = useState<Mensaje>(null);
  const [ocupado, setOcupado] = useState(false);
  const botonEditar = useRef<HTMLButtonElement>(null);
  const refrescar = () => qc.invalidateQueries({ queryKey: ['integraciones'], exact: true });
  const cerrar = () => {
    setEditando(false);
    setTimeout(() => botonEditar.current?.focus());
  };
  const revocar = async () => {
    const seguir = await confirmar({
      titulo: `¿Revocar la llave «${l.nombre}»?`, detalle: 'El sistema que la usa dejará de conectarse de inmediato. No se puede deshacer.', accion: 'Revocar llave', peligro: true,
    });
    if (!seguir) return;
    setMensaje(null);
    setOcupado(true);
    try {
      await api.post(`/integraciones/llaves/${l.id}/revocar`);
      setMensaje({ tipo: 'exito', texto: 'Llave revocada: ya no funciona.' });
      await refrescar();
    } catch (err) {
      setMensaje({ tipo: 'error', texto: mensajeError(err) });
    } finally {
      setOcupado(false);
    }
  };

  if (editando) {
    return (
      <section className="tarjeta">
        <h2>Editar {l.nombre}</h2>
        <FormLlave
          llave={l}
          alGuardar={() => {
            setMensaje({ tipo: 'exito', texto: 'Cambios guardados. Valen desde ahora, y la llave sigue siendo la misma.' });
            void refrescar().then(cerrar);
          }}
          alCancelar={cerrar}
        />
      </section>
    );
  }
  return (
    <section className={`tarjeta${l.revocadaEn ? ' inactiva' : ''}`} aria-label={`Llave ${l.nombre}`}>
      <div className="tarjeta-encabezado">
        <div className="integraciones-nombre">
          <h2>{l.nombre}</h2>
          <p className="tenue chico">{nombreSistema(l.sistema)} · <code>erpia_live_{l.prefijo}…</code></p>
        </div>
        <span className={`insignia ${l.revocadaEn ? 'neutra' : 'exito'}`}>{l.revocadaEn ? 'Revocada' : 'Vigente'}</span>
      </div>
      {!l.revocadaEn && l.responsable && !l.responsable.activo && (
        <Aviso tipo="error">{l.responsable.nombre} ya no tiene acceso a la empresa: esta llave no puede escribir hasta que elijas a otra persona responsable.</Aviso>
      )}
      <dl className="datos-integracion">
        <dt>Puede</dt>
        <dd>
          <details>
            <summary>{plural(l.permisos.length, 'permiso')}</summary>
            <ul className="integraciones-eventos">{l.permisos.map((p) => <li key={p}>{PERMISOS_INTEGRACION.find((x) => x.clave === p)?.descripcion ?? p}</li>)}</ul>
          </details>
        </dd>
        <dt>Responsable</dt>
        <dd>{l.responsable?.nombre ?? <span className="tenue">Sin responsable</span>}</dd>
        <dt>Se conecta desde</dt>
        <dd>{l.ipsPermitidas.length ? `Solo ${l.ipsPermitidas.join(', ')}` : 'Cualquier IP'}, hasta {l.limitePorMinuto.toLocaleString('es-CL')} peticiones por minuto</dd>
        <dt>Último uso</dt>
        <dd>{l.usadaEn ? fechaHora(l.usadaEn) : 'Nunca'}</dd>
      </dl>
      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      {!l.revocadaEn && (
        <div className="acciones-tarjeta">
          <button ref={botonEditar} type="button" className="boton secundario chico" disabled={ocupado} onClick={() => { setMensaje(null); setEditando(true); }}>Editar</button>
          <button type="button" className="boton fantasma chico peligro" disabled={ocupado} onClick={() => void revocar()}>Revocar</button>
        </div>
      )}
    </section>
  );
}
