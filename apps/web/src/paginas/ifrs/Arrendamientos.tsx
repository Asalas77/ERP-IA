import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { fechaDia, plural } from '../../formato';
import { AdvertenciasIfrs, ESTADOS_ARRIENDO, monto, montoMoneda, nombreTipoArriendo, TRATAMIENTOS } from './comun';
import { DialogoArrendamiento } from './FormArrendamiento';
import type { ArrendamientoResumen } from './tipos';

/**
 * Arrendamientos (NIIF 16; sección 20 de la NIIF para las pymes): contratos de arriendo de locales, bodegas, vehículos
 * y equipos. Con derecho de uso, el ajuste IFRS del mes registra el activo, el pasivo, la depreciación y el interés, y
 * saca la cuota del gasto en el libro IFRS; el libro tributario sigue igual.
 */
export default function Arrendamientos() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const navegar = useNavigate();
  const editable = puede('contabilidad.ajustes');
  const [nuevo, setNuevo] = useState(false);
  const [verTerminados, setVerTerminados] = useState(false);
  const consulta = useQuery({
    queryKey: ['ifrs', 'arrendamientos'],
    queryFn: async () => (await api.get<ArrendamientoResumen[]>('/arrendamientos')).data,
  });
  const todos = consulta.data ?? [];
  const lista = todos.filter((a) => verTerminados || a.estado === 'vigente');
  const vigentes = todos.filter((a) => a.estado === 'vigente');
  const totalDerecho = vigentes.reduce((s, a) => s + (a.derechoUsoNeto ?? 0), 0);
  const totalPasivo = vigentes.reduce((s, a) => s + (a.pasivo ?? 0), 0);

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/contabilidad">Contabilidad</Link><Link to="/contabilidad/ajustes">Ajustes IFRS</Link></p>
          <h1>Arrendamientos</h1>
          <p className="tenue">
            Contratos de arriendo con su tabla de amortización. Los que van con derecho de uso se registran cada mes en <Link to="/contabilidad/ajustes">Ajustes IFRS</Link>,
            solo en el libro IFRS.
          </p>
        </div>
        {editable && (
          <div className="acciones-linea">
            <button className="boton primario" onClick={() => setNuevo(true)}>Nuevo contrato</button>
          </div>
        )}
      </header>

      <AdvertenciasIfrs nota="El tratamiento de los arriendos (derecho de uso o gasto, tasa incremental, plazo con renovaciones) es una propuesta: revísalo con tu contador." />
      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}

      {consulta.data && (
        <section className="tarjeta filtros">
          <label className="casilla">
            <input type="checkbox" checked={verTerminados} onChange={(e) => setVerTerminados(e.target.checked)} />
            <span>Mostrar terminados</span>
          </label>
          <span className="tenue chico">
            {plural(vigentes.length, 'contrato vigente', 'contratos vigentes')} · derecho de uso neto <strong>{monto(totalDerecho)}</strong> · pasivo <strong>{monto(totalPasivo)}</strong>
          </span>
        </section>
      )}

      <section className="tarjeta sin-relleno">
        {!consulta.data ? (
          <p className="cargando tenue">{consulta.isLoading ? 'Cargando…' : ''}</p>
        ) : lista.length === 0 ? (
          <p className="vacio tenue">{todos.length ? 'No hay contratos vigentes.' : 'Aún no hay contratos de arriendo.'}</p>
        ) : (
          <div className="tabla-desplazable sin-marco">
            <table className="tabla compacta">
              <thead>
                <tr>
                  <th scope="col">Código</th><th scope="col">Descripción</th><th scope="col">Inicio</th><th scope="col" className="numero">Plazo</th><th scope="col" className="numero">Cuota</th><th scope="col">Tratamiento</th>
                  <th scope="col" className="numero">Derecho de uso neto</th><th scope="col" className="numero">Pasivo</th><th scope="col">Estado</th>
                </tr>
              </thead>
              <tbody>
                {lista.map((a) => {
                  const estado = ESTADOS_ARRIENDO[a.estado] ?? ESTADOS_ARRIENDO.vigente;
                  return (
                    <tr key={a.id} className="fila-enlace" onClick={() => navegar(`/contabilidad/arrendamientos/${a.id}`)}>
                      <td><Link to={`/contabilidad/arrendamientos/${a.id}`} onClick={(e) => e.stopPropagation()}>{a.codigo}</Link></td>
                      <td>
                        {a.descripcion}
                        <div className="tenue chico">{nombreTipoArriendo(a.tipo)}{a.proveedor ? ` · ${a.proveedor.nombre}` : ''}</div>
                      </td>
                      <td>{fechaDia(a.fechaInicio)}</td>
                      <td className="numero">{plural(a.plazoMeses, 'mes', 'meses')}</td>
                      <td className="numero">{montoMoneda(a.cuota, a.moneda)}</td>
                      <td>{TRATAMIENTOS[a.tratamiento]?.texto ?? a.tratamiento}</td>
                      <td className="numero">{a.derechoUsoNeto === null ? <span className="tenue">—</span> : monto(a.derechoUsoNeto)}</td>
                      <td className="numero">{a.pasivo === null ? <span className="tenue">—</span> : monto(a.pasivo)}</td>
                      <td><span className={`insignia ${estado.tono}`}>{estado.texto}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {nuevo && (
        <DialogoArrendamiento
          alCerrar={() => setNuevo(false)}
          alListo={async (a) => {
            await qc.invalidateQueries({ queryKey: ['ifrs', 'arrendamientos'] });
            navegar(`/contabilidad/arrendamientos/${a.id}`);
          }}
        />
      )}
    </div>
  );
}
