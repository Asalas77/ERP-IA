import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import Adjuntos from '../../componentes/Adjuntos';
import CamposPropios from '../../componentes/CamposPropios';
import { Aviso, Campo } from '../../componentes/Campos';
import { fechaDia } from '../../formato';
import { useCentrosCosto } from '../contabilidad/comun';
import { hoy } from '../contabilidad/tipos';
import { SeccionRevisiones } from '../ifrs/RevisionesActivo';
import Modal from '../../componentes/Modal';
import {
  aBorradorComponente,
  EditorComponentes,
  leerComponentes,
  porMes,
  useSucursales,
  validarComponentes,
  type BorradorComponente,
} from './comun';
import { ESTADOS_ACTIVO, nombreMetodo, nombrePeriodoMes, textoVida, type ActivoDetalle } from './tipos';

/** Ficha de un activo fijo: datos, componentes y la tabla de depreciación por mes en los dos libros. */
export default function Activo() {
  const { id } = useParams();
  const { puede } = useAuth();
  const qc = useQueryClient();
  const [dialogo, setDialogo] = useState<'editar' | 'baja' | null>(null);
  const consulta = useQuery({
    queryKey: ['activos', 'ficha', id],
    queryFn: async () => (await api.get<ActivoDetalle>(`/activos/${id}`)).data,
  });
  const a = consulta.data;

  if (consulta.error) {
    return (
      <div className="pagina">
        <p className="miga"><Link to="/activos">Activos fijos</Link></p>
        <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>
      </div>
    );
  }
  if (!a) return <div className="pagina tenue">Cargando…</div>;

  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['activos'] });
    await qc.invalidateQueries({ queryKey: ['contabilidad'] });
  };
  const estado = ESTADOS_ACTIVO[a.estado] ?? { texto: a.estado, tono: 'neutra' as const };
  const meses = porMes(a.depreciaciones);
  const conDepreciaciones = a.depreciaciones.some((d) => !d.proyeccion);
  const gestionar = puede('activos.gestionar') && a.estado === 'en_uso';
  let acumIfrs = 0;
  let acumTrib = 0;

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/activos">Activos fijos</Link></p>
          <h1>{a.descripcion} <span className={`insignia ${estado.tono}`}>{estado.texto}</span></h1>
          <p className="tenue">{a.codigo} · {a.clase.nombre}{a.sucursal ? ` · ${a.sucursal.nombre}` : ''}</p>
        </div>
        {gestionar && (
          <div className="acciones-linea">
            <button className="boton secundario" onClick={() => setDialogo('editar')}>Editar</button>
            <button className="boton peligro" onClick={() => setDialogo('baja')}>Dar de baja</button>
          </div>
        )}
      </header>

      {a.estado === 'dado_de_baja' && (
        <Aviso tipo="info">
          Dado de baja el {a.fechaBaja ? fechaDia(a.fechaBaja) : '—'}{a.motivoBaja ? `: ${a.motivoBaja}` : ''}.
          {a.asientoBajaId && <> <Link to={`/contabilidad/asientos/${a.asientoBajaId}`}>Ver asiento de la baja</Link></>}
        </Aviso>
      )}

      <section className="tarjeta datos-fijos">
        <div><span className="tenue chico">Fecha de alta</span><strong>{fechaDia(a.fechaAlta)}</strong></div>
        <div><span className="tenue chico">Valor neto de compra</span><strong>{formatearPesos(a.valorCompra)}</strong></div>
        <div><span className="tenue chico">Dep. acumulada IFRS</span><strong>{formatearPesos(a.depreciacionIfrs)}</strong></div>
        <div><span className="tenue chico">Dep. acumulada tributaria</span><strong>{formatearPesos(a.depreciacionTributaria)}</strong></div>
        <div><span className="tenue chico">Valor libro IFRS</span><strong>{formatearPesos(a.valorLibroIfrs)}</strong></div>
        <div><span className="tenue chico">Valor libro tributario</span><strong>{formatearPesos(a.valorLibroTributario)}</strong></div>
        <div><span className="tenue chico">Depreciación tributaria</span><strong>{nombreMetodo(a.metodoTributario)}</strong></div>
        <div><span className="tenue chico">Centro de costo</span><strong>{a.centroCosto ? a.centroCosto.nombre : '—'}</strong></div>
        <div>
          <span className="tenue chico">Origen</span>
          {a.compraId ? (
            <Link to={`/compras/${a.compraId}`}>Compra{a.linea ? `, línea ${a.linea}` : ''}</Link>
          ) : a.asientoAltaId ? (
            <Link to={`/contabilidad/asientos/${a.asientoAltaId}`}>Asiento del alta</Link>
          ) : (
            <strong>Alta manual</strong>
          )}
        </div>
      </section>

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado">
          <div>
            <h2>Componentes</h2>
            <p className="tenue chico">La depreciación IFRS se calcula por componente; la tributaria, sobre el activo completo.</p>
          </div>
        </div>
        <table className="tabla compacta">
          <thead><tr><th scope="col">Componente</th><th scope="col" className="numero">Valor</th><th scope="col">Vida útil financiera</th><th scope="col" className="numero">Valor residual</th></tr></thead>
          <tbody>
            {a.componentes.map((c) => (
              <tr key={c.id}>
                <td>{c.nombre}</td>
                <td className="numero">{formatearPesos(c.valor)}</td>
                <td>{textoVida(c.vidaUtilFinancieraMeses)}</td>
                <td className="numero">{formatearPesos(c.valorResidual)}</td>
              </tr>
            ))}
            {a.componentes.length === 0 && <tr><td colSpan={4} className="tenue centrado">Sin componentes.</td></tr>}
          </tbody>
        </table>
      </section>

      <SeccionRevisiones activo={a} gestionar={gestionar} />

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado">
          <div>
            <h2>Depreciación por mes</h2>
            <p className="tenue chico">Lo que aparece en gris es una proyección: aún no se ha generado.</p>
          </div>
        </div>
        {meses.length === 0 ? (
          <p className="vacio tenue">Sin depreciación: el activo deprecia desde el mes siguiente al del alta.</p>
        ) : (
          <div className="tabla-desplazable sin-marco tabla-depreciacion-alta">
            <table className="tabla compacta tabla-depreciacion">
              <thead>
                <tr>
                  <th scope="col">Mes</th>
                  <th scope="col" className="numero">IFRS</th>
                  <th scope="col" className="numero">Acumulada IFRS</th>
                  <th scope="col" className="numero">Tributaria</th>
                  <th scope="col" className="numero">Acumulada tributaria</th>
                  <th scope="col">Asiento</th>
                </tr>
              </thead>
              <tbody>
                {meses.map((m) => {
                  acumIfrs += m.ifrs;
                  acumTrib += m.tributario;
                  return (
                    <tr key={m.periodo} className={m.proyeccion ? 'fila-proyeccion' : undefined}>
                      <td>
                        {nombrePeriodoMes(m.periodo)}
                        {m.proyeccion && <span className="visualmente-oculto"> (proyección)</span>}
                      </td>
                      <td className="numero">{formatearPesos(m.ifrs)}</td>
                      <td className="numero">{formatearPesos(acumIfrs)}</td>
                      <td className="numero">{formatearPesos(m.tributario)}</td>
                      <td className="numero">{formatearPesos(acumTrib)}</td>
                      <td>
                        {m.asientoIds.length
                          ? m.asientoIds.map((x, i) => <Link key={x} to={`/contabilidad/asientos/${x}`}>{i ? ' · ' : ''}Ver asiento</Link>)
                          : m.proyeccion ? <span className="tenue chico">Proyección</span> : <span className="tenue">—</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <CamposPropios entidad="activo" id={a.id} />
      <Adjuntos entidad="activo" id={a.id} />

      {dialogo === 'editar' && <DialogoEditar activo={a} completo={!conDepreciaciones} alCerrar={() => setDialogo(null)} alListo={refrescar} />}
      {dialogo === 'baja' && <DialogoBaja activo={a} alCerrar={() => setDialogo(null)} alListo={refrescar} />}
    </div>
  );
}

/** Con depreciaciones ya generadas, la API solo deja cambiar la descripción, la sucursal y el centro de costo. */
function DialogoEditar({ activo, completo, alCerrar, alListo }: { activo: ActivoDetalle; completo: boolean; alCerrar(): void; alListo(): Promise<void> }) {
  const sucursales = useSucursales();
  const centros = useCentrosCosto();
  const [descripcion, setDescripcion] = useState(activo.descripcion);
  const [sucursalId, setSucursalId] = useState(activo.sucursal?.id ?? '');
  const [centroCostoId, setCentroCostoId] = useState(activo.centroCosto?.id ?? '');
  const [componentes, setComponentes] = useState<BorradorComponente[]>(activo.componentes.map(aBorradorComponente));
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const errorComponentes = completo ? validarComponentes(componentes, activo.valorCompra) || (componentes.length ? '' : 'El activo necesita al menos un componente') : '';

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (errorComponentes) return setError(errorComponentes);
    setError('');
    setEnviando(true);
    try {
      await api.patch(`/activos/${activo.id}`, {
        descripcion: descripcion.trim(),
        sucursalId: sucursalId || undefined,
        centroCostoId: centroCostoId || null,
        ...(completo ? { componentes: leerComponentes(componentes) } : {}),
      });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Editar ${activo.codigo}`} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={enviar}>
        <Campo etiqueta="Descripción" valor={descripcion} alCambiar={setDescripcion} required minLength={2} maxLength={200} />
        <div className="rejilla-2">
          <label className="campo">
            <span className="etiqueta">Sucursal</span>
            <select value={sucursalId} onChange={(e) => setSucursalId(e.target.value)} required>
              {!sucursalId && <option value="">Elige la sucursal…</option>}
              {sucursales.data?.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
            </select>
          </label>
          <label className="campo">
            <span className="etiqueta">Centro de costo</span>
            <select value={centroCostoId} onChange={(e) => setCentroCostoId(e.target.value)}>
              <option value="">Ninguno</option>
              {centros.data?.map((c) => <option key={c.id} value={c.id}>{c.codigo} · {c.nombre}{c.activo ? '' : ' (inactivo)'}</option>)}
            </select>
          </label>
        </div>
        {completo ? (
          <>
            <h3 className="subtitulo">Componentes</h3>
            <EditorComponentes lista={componentes} alCambiar={setComponentes} valorActivo={activo.valorCompra} vidaPorDefecto={String(activo.componentes[0]?.vidaUtilFinancieraMeses ?? '')} />
          </>
        ) : (
          <p className="tenue chico">El activo ya tiene depreciaciones generadas: los componentes no se pueden cambiar.</p>
        )}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando || !!errorComponentes}>{enviando ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </form>
    </Modal>
  );
}

function DialogoBaja({ activo, alCerrar, alListo }: { activo: ActivoDetalle; alCerrar(): void; alListo(): Promise<void> }) {
  const [fecha, setFecha] = useState(hoy());
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      await api.post(`/activos/${activo.id}/baja`, { fecha, motivo: motivo.trim() });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Dar de baja ${activo.codigo}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">
          Se registra un asiento: sale el activo por {formatearPesos(activo.valorCompra)}, se cancela su depreciación acumulada y el valor libro (hoy{' '}
          {formatearPesos(activo.valorLibroIfrs)} en IFRS y {formatearPesos(activo.valorLibroTributario)} tributario) queda como pérdida. No deprecia desde el mes de la baja.
        </p>
        <Aviso tipo="info">Si lo vendiste con factura, la venta aún no se registra aquí: consúltalo con tu contador.</Aviso>
        <div className="rejilla-2">
          <Campo etiqueta="Fecha de baja" type="date" valor={fecha} alCambiar={setFecha} required min={activo.fechaAlta} max={hoy()} />
          <Campo etiqueta="Motivo" valor={motivo} alCambiar={setMotivo} required minLength={3} maxLength={300} placeholder="Ej.: equipo dañado sin reparación" />
        </div>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton peligro" disabled={enviando}>{enviando ? 'Registrando…' : 'Dar de baja'}</button>
        </div>
      </form>
    </Modal>
  );
}

