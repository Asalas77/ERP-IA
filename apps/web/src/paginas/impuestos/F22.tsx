import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { fechaDia } from '../../formato';
import { AdvertenciasRenta, DialogoPresentarAnual, montoConSigno, PorValidar, SelectorAnio, useAnio } from './comun-renta';
import { ESTADOS_DECLARACION_ANUAL, ESTADOS_DETERMINACION, NOMBRES_REGIMEN, SECCIONES_F22, type F22 as TipoF22 } from './tipos-renta';

/**
 * Propuesta del formulario 22 (renta anual) desde la determinación de renta del año comercial. Se presenta en sii.cl:
 * aquí se genera la declaración y se anota el folio. Todos los códigos están por validar con el contador.
 */
export default function F22() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const gestionar = puede('impuestos.gestionar');
  const { anio, cambiar } = useAnio();
  const [presentando, setPresentando] = useState(false);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);

  const consulta = useQuery({
    queryKey: ['impuestos', 'f22', anio],
    queryFn: async () => (await api.get<TipoF22>(`/impuestos/f22/${anio}`)).data,
  });
  const d = consulta.data;
  const refrescar = () => qc.invalidateQueries({ queryKey: ['impuestos'] });

  const generar = async () => {
    setError('');
    setOcupado(true);
    try {
      await api.post(`/impuestos/f22/${anio}/generar`);
      await refrescar();
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };

  const determinacionLista = d?.estadoDeterminacion === 'aprobada' || d?.estadoDeterminacion === 'contabilizada';
  const decl = d?.declaracion ?? null;
  const estadoDecl = decl ? ESTADOS_DECLARACION_ANUAL[decl.estado] ?? { texto: decl.estado, tono: 'neutra' as const } : null;
  const puedeGenerar = gestionar && determinacionLista && (!decl || decl.estado === 'borrador');

  return (
    <div className="pagina pagina-ancha imprimible">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga no-imprimir"><Link to="/impuestos">Impuestos</Link><Link to={`/impuestos/renta?anio=${anio}`}>Renta anual</Link></p>
          <h1>
            Formulario 22 · Año tributario {anio + 1} {estadoDecl && <span className={`insignia ${estadoDecl.tono}`}>{estadoDecl.texto}</span>}
          </h1>
          <p className="tenue">
            Declaración anual de renta del año comercial {anio}{d && <>, régimen {NOMBRES_REGIMEN[d.regimen]}</>}. Se presenta en sii.cl; aquí se anota el folio.
          </p>
        </div>
        <div className="acciones-linea no-imprimir">
          <SelectorAnio anio={anio} alCambiar={(a) => { setError(''); cambiar({ anio: String(a) }); }} />
          {d && <button className="boton secundario" onClick={() => window.print()}>Imprimir</button>}
          {puedeGenerar && (
            <button className="boton secundario" onClick={generar} disabled={ocupado}>{ocupado ? 'Generando…' : decl ? 'Volver a generar' : 'Generar declaración'}</button>
          )}
          {gestionar && decl?.estado === 'borrador' && <button className="boton primario" onClick={() => setPresentando(true)}>Marcar como presentada</button>}
        </div>
      </header>

      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {error && <Aviso tipo="error">{error}</Aviso>}
      {consulta.isLoading && <p className="tenue">Cargando…</p>}

      {d && (
        <>
          <AdvertenciasRenta advertencias={d.advertencias} />
          {!determinacionLista && (
            <Aviso tipo="info">
              {d.estadoDeterminacion === null
                ? `Aún no hay una determinación de renta guardada para ${anio}.`
                : `La determinación de renta de ${anio} está en ${ESTADOS_DETERMINACION[d.estadoDeterminacion].texto.toLowerCase()}.`}{' '}
              Para generar el F22, apruébala en <Link to={`/impuestos/renta?anio=${anio}`}>Renta anual</Link>. Lo que ves es una vista previa.
            </Aviso>
          )}
          {decl?.estado === 'borrador' && (
            <Aviso tipo="info">Revisa la propuesta con tu contador y preséntala en sii.cl. Luego vuelve y márcala como presentada con el folio que te entrega el SII.</Aviso>
          )}
          {decl && (decl.folio !== null || decl.presentadaEn) && (
            <section className="tarjeta datos-fijos">
              {decl.folio !== null && <div><span className="tenue chico">Folio SII</span><strong>{decl.folio}</strong></div>}
              {decl.presentadaEn && <div><span className="tenue chico">Presentada</span><strong>{fechaDia(decl.presentadaEn.slice(0, 10))}</strong></div>}
            </section>
          )}

          <div className="formulario-29">
            {SECCIONES_F22.map((s) => {
              const lineas = d.lineas.filter((l) => l.seccion === s.seccion);
              if (!lineas.length) return null;
              return (
                <section key={s.seccion} className="tarjeta sin-relleno seccion-f29">
                  <h2 className="encabezado-tabla">{s.titulo}</h2>
                  <table className="tabla compacta tabla-f29">
                    <thead>
                      <tr><th scope="col" className="col-codigo">Código</th><th scope="col">Glosa</th><th scope="col" className="numero col-monto">Monto</th></tr>
                    </thead>
                    <tbody>
                      {lineas.map((l, i) => (
                        <tr key={`${l.codigo ?? 'x'}-${i}`} className={s.seccion === 'resultado' ? 'fila-total-f29' : undefined}>
                          <td className="col-codigo">{l.codigo !== null ? <span className="codigo-f29">{l.codigo}</span> : <span className="tenue">—</span>}</td>
                          <td>{l.glosa} {l.validacion === 'por_validar' && <PorValidar />}</td>
                          <td className="numero col-monto">{l.monto < 0 ? montoConSigno(l.monto) : formatearPesos(l.monto)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              );
            })}
            {d.lineas.length === 0 && <p className="vacio tenue">La propuesta no tiene líneas.</p>}
          </div>
          <p className="tenue chico">El pago del F22 todavía no se registra en ERP-IA: regístralo en contabilidad o tesorería.</p>
        </>
      )}

      {presentando && (
        <DialogoPresentarAnual
          titulo={`Marcar como presentado el F22 del año tributario ${anio + 1}`}
          ruta={`/impuestos/f22/${anio}/presentar`}
          nota="Si al presentarla cambiaste algún monto, ajusta la determinación para que ERP-IA quede igual que el SII."
          alCerrar={() => setPresentando(false)}
          alListo={async () => { await refrescar(); }}
        />
      )}
    </div>
  );
}
