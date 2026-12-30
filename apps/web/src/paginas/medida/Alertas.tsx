import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { fechaHora } from '../../formato';
import FormAlerta from './FormAlerta';
import { darFormato, textoOperador, type Alerta } from './tipos';

const cuando = (a: Alerta) => (a.frecuencia === 'hora' ? 'Cada hora' : `${a.frecuencia === 'dia' ? 'Todos los días' : 'Los lunes'} a las ${String(a.hora).padStart(2, '0')}:00`);

/** Las alertas de quien entra: qué vigilan, cómo van y si alguna dejó de correr. */
export default function Alertas() {
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const [editando, setEditando] = useState<Alerta | null>(null);
  const [ocupada, setOcupada] = useState('');
  const [mensaje, setMensaje] = useState<{ tipo: 'info' | 'error'; texto: string } | null>(null);
  const lista = useQuery({ queryKey: ['alertas'], queryFn: async () => (await api.get<{ datos: Alerta[]; maximoActivas: number }>('/alertas')).data });

  const hacer = async (a: Alerta, accion: () => Promise<string | null>) => {
    setOcupada(a.id);
    setMensaje(null);
    try {
      const texto = await accion();
      if (texto) setMensaje({ tipo: 'info', texto });
      await qc.invalidateQueries({ queryKey: ['alertas'] });
    } catch (e) {
      setMensaje({ tipo: 'error', texto: `${a.nombre}: ${mensajeError(e)}` });
    } finally {
      setOcupada('');
    }
  };
  const probar = (a: Alerta) => hacer(a, async () => {
    const { data } = await api.post<{ cumple: boolean; texto: string }>(`/alertas/${a.id}/probar`);
    return `${a.nombre}: ${data.cumple ? 'ahora avisaría.' : 'ahora no avisaría.'} ${data.texto}`;
  });
  const activar = (a: Alerta) => hacer(a, async () => { await api.post(`/alertas/${a.id}/activar`, { activa: !a.activa }); return null; });
  const eliminar = async (a: Alerta) => {
    if (await confirmar({ titulo: `¿Eliminar la alerta «${a.nombre}»?`, detalle: 'El reporte no se toca.', accion: 'Eliminar alerta', peligro: true })) await hacer(a, async () => { await api.delete(`/alertas/${a.id}`); return null; });
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>Mis alertas</h1>
        <p className="tenue">Revisan un reporte por ti y te avisan en la campana cuando se cumple lo que pediste.{lista.data && ` Puedes tener hasta ${lista.data.maximoActivas} activas.`}</p>
      </header>
      {lista.error && <Aviso tipo="error">{mensajeError(lista.error)}</Aviso>}
      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      <section className="tarjeta sin-relleno">
        {lista.isLoading && <p className="cargando tenue">Cargando…</p>}
        {lista.data?.datos.length === 0 && (
          <div className="vacio">
            <p className="tenue">No tienes alertas. Abre un reporte y pulsa «Avísame cuando…»: por ejemplo, cuando un producto deje menos de 10 % de margen.</p>
            <Link to="/reportes/medida" className="boton secundario">Ver reportes</Link>
          </div>
        )}
        {!!lista.data?.datos.length && (
          <div className="tabla-desplazable sin-marco">
            <table className="tabla">
              <caption className="visualmente-oculto">Mis alertas</caption>
              <thead><tr><th scope="col">Alerta</th><th scope="col">Estado</th><th scope="col">Última revisión</th><th scope="col"><span className="visualmente-oculto">Acciones</span></th></tr></thead>
              <tbody>
                {lista.data.datos.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <strong>{a.nombre}</strong>
                      <div className="tenue chico">{a.medidaNombre}: {textoOperador(a.operador)} {darFormato(a.umbral, a.medidaTipo)} · <Link to={`/reportes/medida/${a.reporteId}`}>{a.reporte}</Link></div>
                      <div className="tenue chico">{cuando(a)}{a.porCorreo && ' · también por correo'}</div>
                      {a.ultimoError && <div className="texto-peligro chico">{a.ultimoError}</div>}
                    </td>
                    <td>{!a.activa ? <span className="insignia neutra">Pausada</span> : a.enAlerta ? <span className="insignia practica">Se cumple</span> : <span className="insignia exito">Vigilando</span>}</td>
                    <td className="chico">{a.ultimaRevision ? fechaHora(a.ultimaRevision) : 'Aún no'}{a.activa && <div className="tenue">Próxima: {fechaHora(a.proximaRevision)}</div>}</td>
                    <td>
                      <div className="acciones-fila">
                        <button type="button" className="boton secundario chico" disabled={ocupada === a.id} onClick={() => void probar(a)}>Probar ahora</button>
                        <button type="button" className="boton fantasma chico" disabled={ocupada === a.id} onClick={() => void activar(a)}>{a.activa ? 'Pausar' : 'Reactivar'}</button>
                        <button type="button" className="boton fantasma chico" onClick={() => setEditando(a)}>Cambiar</button>
                        <button type="button" className="boton fantasma chico" disabled={ocupada === a.id} onClick={() => void eliminar(a)}>Eliminar</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {editando && <FormAlerta reporteId={editando.reporteId} alerta={editando} alCerrar={() => setEditando(null)} />}
    </div>
  );
}
