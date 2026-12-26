import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { plural } from '../../formato';
import CambioMasivo from './CambioMasivo';
import { useListasPrecios } from './SelectorLista';
import { textoAjuste } from './tipos';

/** Listas de precios del negocio y quiénes compran con cada una. */
export default function Listas() {
  const navegar = useNavigate();
  const [cambiando, setCambiando] = useState(false);
  const [mensaje, setMensaje] = useState('');
  const listas = useListasPrecios();

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Listas de precios</h1>
          <p className="tenue">Precios distintos al de góndola para algunos clientes o sucursales: mayoristas, convenios, reparto.</p>
        </div>
        <div className="acciones-linea">
          <button className="boton secundario" onClick={() => { setMensaje(''); setCambiando(true); }}>Cambiar precios de góndola</button>
          <Link to="/precios/listas/nueva" className="boton primario"><IconoMas tam={16} /> Nueva lista</Link>
        </div>
      </header>

      {mensaje && <Aviso tipo="exito">{mensaje}</Aviso>}
      {listas.error && <Aviso tipo="error">{mensajeError(listas.error)}</Aviso>}
      <section className="tarjeta sin-relleno">
        {listas.isLoading && <p className="cargando tenue">Cargando…</p>}
        {listas.data?.length === 0 && (
          <div className="vacio">
            <p className="tenue">Todavía no hay listas: todos pagan el precio de góndola. Crea una, por ejemplo «Mayorista», y asígnala a un cliente o a una sucursal.</p>
            <Link to="/precios/listas/nueva" className="boton secundario">Crear la primera lista</Link>
          </div>
        )}
        {!!listas.data?.length && (
          <div className="tabla-desplazable">
            <table className="tabla">
              <caption className="visualmente-oculto">Listas de precios y quiénes las usan</caption>
              <thead><tr><th scope="col">Lista</th><th scope="col">Precio</th><th scope="col" className="numero">Precios propios</th><th scope="col">La usan</th></tr></thead>
              <tbody>
                {listas.data.map((l) => (
                  <tr key={l.id} className={`fila-enlace${l.activa ? '' : ' inactiva'}`} onClick={() => navegar(`/precios/listas/${l.id}`)}>
                    <td>
                      <Link to={`/precios/listas/${l.id}`} onClick={(e) => e.stopPropagation()}><strong>{l.nombre}</strong></Link>
                      {!l.activa && <> <span className="insignia neutra">Inactiva</span></>}
                    </td>
                    <td>{textoAjuste(l.ajustePorcentaje)}</td>
                    <td className="numero">{l.preciosPropios.toLocaleString('es-CL')}</td>
                    <td>
                      {[l.clientes && plural(l.clientes, 'cliente'), l.sucursales && plural(l.sucursales, 'sucursal', 'sucursales')].filter(Boolean).join(' · ') || <span className="tenue">Nadie todavía</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {cambiando && (
        <CambioMasivo
          alCerrar={() => setCambiando(false)}
          alAplicar={(total) => { setCambiando(false); setMensaje(`Listo: ${plural(total, 'precio de góndola cambió', 'precios de góndola cambiaron')}. Recuerda cambiar las etiquetas.`); }}
        />
      )}
    </div>
  );
}
