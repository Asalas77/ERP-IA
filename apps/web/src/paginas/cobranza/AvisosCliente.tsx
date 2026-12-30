import { type FormEvent, useState } from 'react';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { NotaCorreo } from '../../componentes/Correos';
import { HistorialAvisos } from './Avisos';
import type { FichaCliente } from './tipos';

const POR_PAGINA = 5;

/** Adónde llegan los avisos de cobranza de un cliente, si los recibe, y los que ya se le enviaron. */
export default function AvisosCliente({ cliente: c, alCambiar }: { cliente: FichaCliente['cliente']; alCambiar(): Promise<void> }) {
  const { yo, puede } = useAuth();
  const editable = puede('clientes.editar');
  const [correo, setCorreo] = useState(c.correoCobranza ?? '');
  const [sinAvisos, setSinAvisos] = useState(c.sinAvisos ?? false);
  const [desde, setDesde] = useState(0);
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [mensaje, setMensaje] = useState<{ tipo: 'exito' | 'error'; texto: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const igual = correo.trim() === (c.correoCobranza ?? '') && sinAvisos === (c.sinAvisos ?? false);
  if (!yo?.correoDisponible) return <NotaCorreo que="avisos de cobranza" />;

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setErrores({});
    setMensaje(null);
    setOcupado(true);
    try {
      await api.patch(`/cobranza/clientes/${c.id}/avisos`, { correoCobranza: correo.trim() || null, sinAvisos });
      await alCambiar();
      setMensaje({ tipo: 'exito', texto: 'Cambios guardados' });
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setMensaje({ tipo: 'error', texto: mensajeError(err) });
    } finally {
      setOcupado(false);
    }
  };

  return (
    <section className="tarjeta sin-relleno">
      <div className="tarjeta-encabezado encabezado-tabla">
        <div>
          <h2>Avisos de cobranza</h2>
          <p className="tenue chico">Los correos que recibe cuando sus facturas están por vencer o ya vencieron.</p>
        </div>
      </div>
      <form className="avisos-cliente" onSubmit={guardar}>
        <fieldset className="sin-borde" disabled={!editable}>
          <Campo etiqueta="Correo para cobranza" type="email" autoComplete="off" maxLength={80} valor={correo} alCambiar={(v) => { setCorreo(v); setMensaje(null); }} error={errores.correoCobranza} ayuda="Si lo dejas vacío, se usa el correo de su ficha." />
          <label className="casilla">
            <input type="checkbox" checked={sinAvisos} onChange={(e) => { setSinAvisos(e.target.checked); setMensaje(null); }} />
            <span>No enviar avisos<small className="tenue"> (ni los automáticos ni los que se envían a mano)</small></span>
          </label>
          {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
          {editable && !igual && <div className="acciones"><button className="boton primario" disabled={ocupado}>{ocupado ? 'Guardando…' : 'Guardar'}</button></div>}
        </fieldset>
      </form>
      <h3 className="subtitulo encabezado-tabla">Avisos enviados</h3>
      <HistorialAvisos clienteId={c.id} desde={desde} porPagina={POR_PAGINA} alCambiar={setDesde} vacio="Todavía no se le ha enviado ningún aviso." />
    </section>
  );
}
