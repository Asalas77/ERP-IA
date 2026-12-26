import { type FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { enlaceWhatsapp, formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import Adjuntos from '../../componentes/Adjuntos';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import Relacionados from '../../componentes/Relacionados';
import { fechaDia, fechaHora } from '../../formato';
import Modal from '../../componentes/Modal';
import FormOrden from './FormOrden';
import HojaOrden from './HojaOrden';
import Repuestos from './Repuestos';
import { ABIERTOS, ESTADOS_SERVICIO, type OrdenDetalle, RESULTADOS } from './tipos';

export default function Orden() {
  const { id } = useParams();
  return id ? <Existente key={id} id={id} /> : <Nueva />;
}

const miga = <p className="miga no-imprimir"><Link to="/servicio">Servicio técnico</Link></p>;

function Nueva() {
  const navegar = useNavigate();
  const qc = useQueryClient();
  return (
    <div className="pagina">
      <header className="pagina-encabezado">{miga}<h1>Recibir equipo</h1></header>
      <section className="tarjeta">
        <FormOrden
          alCancelar={() => navegar('/servicio')}
          alGuardar={(o) => {
            qc.setQueryData(['servicio', 'orden', o.id], o);
            void qc.invalidateQueries({ queryKey: ['servicio', 'lista'] });
            navegar(`/servicio/${o.id}`, { replace: true });
          }}
        />
      </section>
    </div>
  );
}

function Existente({ id }: { id: string }) {
  const qc = useQueryClient();
  const { puede, yo } = useAuth();
  const { confirmar, preguntar } = useConfirmar();
  const consulta = useQuery({ queryKey: ['servicio', 'orden', id], queryFn: async () => (await api.get<OrdenDetalle>(`/servicio/ordenes/${id}`)).data });
  const [dialogo, setDialogo] = useState<null | 'editar' | 'cobrar' | 'entregar'>(null);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [sinGuardar, setSinGuardar] = useState(false);
  const o = consulta.data;
  if (!o) return <div className="pagina">{miga}{consulta.error ? <Aviso tipo="error">{mensajeError(consulta.error, 'No encontramos la orden')}</Aviso> : <p className="tenue">Cargando…</p>}</div>;

  const abierta = o.estado !== 'entregada' && o.estado !== 'anulada';
  const estado = ESTADOS_SERVICIO[o.estado];
  const avisar =
    o.estado === 'lista'
      ? enlaceWhatsapp(
          o.telefono,
          `Hola, ${o.contacto}. Tu equipo (${o.equipo}, orden N° ${o.numero}) está listo para retirar en ${[yo?.empresa.razonSocial, o.sucursal.direccion ?? o.sucursal.nombre].filter(Boolean).join(', ')}.${o.total > 0 && o.cobro !== 'cobrada' ? ` Total a pagar: ${formatearPesos(o.total)}.` : ''}`,
        )
      : null;
  const poner = (nueva: OrdenDetalle) => {
    qc.setQueryData(['servicio', 'orden', id], nueva);
    for (const clave of [['servicio', 'lista'], ['cotizaciones'], ['cotizacion'], ['productos'], ['producto']]) void qc.invalidateQueries({ queryKey: clave });
  };
  const hacer = async (ruta: string, cuerpo: object = {}) => {
    setError('');
    setOcupado(true);
    try {
      poner((await api.post<OrdenDetalle>(`/servicio/ordenes/${id}/${ruta}`, cuerpo)).data);
      setDialogo(null);
    } catch (e) {
      setError(mensajeError(e));
      setDialogo(null);
      // Pudo cobrarse o cambiar en otra parte: se vuelve a leer.
      void consulta.refetch();
    } finally {
      setOcupado(false);
    }
  };
  const anular = async () => {
    const motivo = await preguntar({ titulo: `¿Anular la orden N° ${o.numero}?`, etiqueta: 'Motivo', valor: '', accion: 'Anular orden', peligro: true, detalle: 'Úsalo si se recibió por error. Si el equipo vuelve sin arreglo, entrégalo como «Sin reparar».' });
    if (motivo) await hacer('anular', { motivo });
  };
  const retirar = async () => {
    if (await confirmar({ titulo: '¿Retirar el cobro de la caja?', detalle: `La cotización N° ${o.cotizacion?.numero} queda anulada y podrás corregir la orden.`, accion: 'Retirar' })) await hacer('cobro/retirar');
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion no-imprimir">
        <div>
          {miga}
          <h1>Orden N° {o.numero} <span className={`insignia ${estado.tono}`}>{estado.texto}</span></h1>
          <p className="tenue">{o.equipo} · {o.cliente?.razonSocial ?? o.contacto}</p>
        </div>
        <div className="acciones-linea">
          {abierta && o.cobro !== 'cobrada' && <button className="boton fantasma" disabled={ocupado} onClick={anular}>Anular</button>}
          <button className="boton secundario" onClick={() => window.print()}>Imprimir</button>
          {avisar && <a className="boton secundario" href={avisar} target="_blank" rel="noreferrer" title="Abre WhatsApp con el mensaje escrito, para que lo revises y lo envíes">Avisar por WhatsApp</a>}
          {abierta && o.cobro === 'por_enviar' && <button className="boton primario" disabled={ocupado || sinGuardar} onClick={() => setDialogo('cobrar')}>Enviar a la caja</button>}
          {abierta && (o.cobro === 'cobrada' || o.cobro === 'sin_cobro') && <button className={`boton ${o.estado === 'lista' ? 'primario' : 'secundario'}`} disabled={ocupado || sinGuardar} onClick={() => setDialogo('entregar')}>Entregar equipo</button>}
        </div>
      </header>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {abierta && o.cobro === 'en_caja' && (
        <Aviso tipo="info">
          {formatearPesos(o.total)} por cobrar. En la caja, elige «Vender cotización» y busca la N° {o.cotizacion?.numero}. Después podrás entregar el equipo.{' '}
          <button type="button" className="enlace-boton" onClick={() => consulta.refetch()}>Ya se cobró</button>{' · '}
          <button type="button" className="enlace-boton" onClick={retirar}>Retirar de la caja</button>
        </Aviso>
      )}
      <div className="no-imprimir pila-orden">
        <section className="tarjeta">
          <div className="titulo-con-accion">
            <h2>Equipo recibido</h2>
            {abierta && <button className="boton secundario chico" onClick={() => setDialogo('editar')}>Editar</button>}
          </div>
          <dl className="datos-orden">
            <div><dt>Problema</dt><dd className="con-saltos">{o.problema}</dd></div>
            {o.accesorios && <div><dt>Accesorios</dt><dd>{o.accesorios}</dd></div>}
            {o.numeroSerie && <div><dt>Número de serie</dt><dd>{o.serie && (puede('ventas.crear') || puede('stock.ajustar')) ? <Link to={`/inventario/series/${o.serie.id}`}>{o.numeroSerie}</Link> : o.numeroSerie}</dd></div>}
            <div>
              <dt>Garantía</dt>
              <dd>
                {o.enGarantia ? 'Sí' : 'No'}
                {o.serie?.garantiaHasta && <div className="tenue chico">{o.serie.vigenteAlRecibir ? 'Estaba vigente al recibirlo' : 'Ya había vencido al recibirlo'}: hasta el {fechaDia(o.serie.garantiaHasta)}</div>}
              </dd>
            </div>
            <div><dt>Contacto</dt><dd>{o.contacto}{o.telefono && <div><a href={`tel:${o.telefono.replace(/[^\d+]/g, '')}`}>{o.telefono}</a></div>}</dd></div>
            <div><dt>Comprometida para</dt><dd>{o.comprometidaPara ? fechaDia(o.comprometidaPara) : 'Sin fecha'}{o.atrasada && <div className="chico texto-peligro">Atrasada</div>}</dd></div>
            <div><dt>Responsable</dt><dd>{o.tecnico?.nombre ?? 'Sin asignar'}</dd></div>
            {o.resultado && <div><dt>Entrega</dt><dd>{RESULTADOS[o.resultado]}, a {o.entregadaA}<div className="tenue chico">{fechaHora(o.entregadaEn!)}</div></dd></div>}
          </dl>
        </section>
        {abierta ? <Avance key={o.eventos[0]?.id} orden={o} ocupado={ocupado} alGuardar={hacer} /> : null}
        <Diagnostico orden={o} editable={abierta} alGuardar={poner} />
        <Repuestos key={`${o.id} ${o.cobro}`} orden={o} editable={abierta && (o.cobro === 'sin_cobro' || o.cobro === 'por_enviar')} alGuardar={poner} alEditar={setSinGuardar} />
        <section className="tarjeta">
          <h2>Historia</h2>
          <ul className="historia-orden">
            {o.eventos.map((e) => (
              <li key={e.id}><strong>{ESTADOS_SERVICIO[e.estado].texto}</strong><span className="tenue chico"> {fechaHora(e.fecha)}{e.usuario && ` · ${e.usuario}`}</span>{e.nota && <div className="con-saltos">{e.nota}</div>}</li>
            ))}
          </ul>
        </section>
        <Relacionados tipo="orden_servicio" documento={o} />
        <Adjuntos entidad="orden_servicio" id={o.id} />
      </div>
      <HojaOrden orden={o} />

      {dialogo === 'editar' && <Modal titulo="Editar los datos" alCerrar={() => setDialogo(null)} ancho><FormOrden orden={o} alCancelar={() => setDialogo(null)} alGuardar={(n) => { poner(n); setDialogo(null); }} /></Modal>}
      {dialogo === 'cobrar' && (
        <Modal titulo="Enviar a la caja" alCerrar={() => setDialogo(null)}>
          <form className="formulario" onSubmit={(e) => { e.preventDefault(); void hacer('cobro', { tipoDocumento: new FormData(e.currentTarget).get('documento') }); }}>
            <div className="cobro-total"><span>Total</span><strong>{formatearPesos(o.total)}</strong></div>
            <div className="campo">
              <label htmlFor="os-documento">Documento</label>
              <select id="os-documento" name="documento">
                <option value="boleta">Boleta</option>
                <option value="factura" disabled={!o.cliente}>Factura{!o.cliente && ' (elige primero un cliente registrado)'}</option>
              </select>
            </div>
            <p className="tenue">Queda como una cotización. La caja la cobra con «Vender cotización», y ahí salen del stock los repuestos.</p>
            <div className="acciones"><button type="button" className="boton secundario" onClick={() => setDialogo(null)}>Cancelar</button><button className="boton primario" disabled={ocupado}>Enviar</button></div>
          </form>
        </Modal>
      )}
      {dialogo === 'entregar' && <Entregar orden={o} ocupado={ocupado} alEntregar={(c) => hacer('entregar', c)} alCerrar={() => setDialogo(null)} />}
    </div>
  );
}

function Avance({ orden, ocupado, alGuardar }: { orden: OrdenDetalle; ocupado: boolean; alGuardar(ruta: string, cuerpo: object): Promise<void> }) {
  const [estado, setEstado] = useState(orden.estado);
  const [nota, setNota] = useState('');
  const enviar = (e: FormEvent) => {
    e.preventDefault();
    void alGuardar('estado', { estado, nota: nota.trim() || undefined });
  };
  return (
    <section className="tarjeta">
      <h2>Avance</h2>
      <form className="formulario" onSubmit={enviar}>
        <div className="rejilla-2">
          <div className="campo">
            <label htmlFor="os-estado">Estado</label>
            <select id="os-estado" value={estado} onChange={(e) => setEstado(e.target.value as typeof estado)}>{ABIERTOS.map((x) => <option key={x} value={x}>{ESTADOS_SERVICIO[x].texto}</option>)}</select>
          </div>
          <Campo etiqueta="Nota" maxLength={500} valor={nota} alCambiar={setNota} placeholder="Se llamó al cliente, llega el jueves" ayuda="Opcional. Queda en la historia, no en la hoja impresa." />
        </div>
        <div className="acciones"><button className="boton secundario" disabled={ocupado || (estado === orden.estado && !nota.trim())}>Guardar avance</button></div>
      </form>
    </section>
  );
}

function Diagnostico({ orden, editable, alGuardar }: { orden: OrdenDetalle; editable: boolean; alGuardar(o: OrdenDetalle): void }) {
  const [texto, setTexto] = useState(orden.diagnostico ?? '');
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  if (!editable && !orden.diagnostico) return null;
  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setOcupado(true);
    try {
      alGuardar((await api.patch<OrdenDetalle>(`/servicio/ordenes/${orden.id}`, { diagnostico: texto.trim() || null })).data);
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setOcupado(false);
    }
  };
  return (
    <section className="tarjeta">
      <h2>Diagnóstico y trabajo hecho</h2>
      {editable ? (
        <form className="formulario" onSubmit={guardar}>
          <div className="campo">
            <textarea aria-label="Diagnóstico y trabajo hecho" rows={3} maxLength={2000} value={texto} onChange={(e) => setTexto(e.target.value)} />
            <small className="campo-ayuda">Va en la hoja que recibe el cliente.</small>
          </div>
          {error && <Aviso tipo="error">{error}</Aviso>}
          <div className="acciones"><button className="boton secundario" disabled={ocupado || texto.trim() === (orden.diagnostico ?? '')}>Guardar diagnóstico</button></div>
        </form>
      ) : <p className="con-saltos">{orden.diagnostico}</p>}
    </section>
  );
}

function Entregar({ orden, ocupado, alEntregar, alCerrar }: { orden: OrdenDetalle; ocupado: boolean; alEntregar(c: object): void; alCerrar(): void }) {
  const [resultado, setResultado] = useState('reparado');
  const [entregadaA, setEntregadaA] = useState(orden.contacto);
  const salen = orden.lineas.filter((l) => l.cubre === 'garantia' && l.tipo !== 'servicio');
  return (
    <Modal titulo="Entregar el equipo" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={(e) => { e.preventDefault(); alEntregar({ resultado, entregadaA: entregadaA.trim() || undefined }); }}>
        <div className="campo">
          <label htmlFor="os-resultado">Resultado</label>
          <select id="os-resultado" value={resultado} onChange={(e) => setResultado(e.target.value)}>{Object.entries(RESULTADOS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </div>
        <Campo etiqueta="Quién lo retira" maxLength={120} valor={entregadaA} alCambiar={setEntregadaA} />
        {salen.length > 0 && <Aviso tipo="info">Salen del stock por garantía: {salen.map((l) => `${l.cantidad.toLocaleString('es-CL')} × ${l.descripcion}`).join(', ')}.</Aviso>}
        <p className="tenue">Una orden entregada ya no se puede cambiar.</p>
        <div className="acciones"><button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button><button className="boton primario" disabled={ocupado}>Entregar</button></div>
      </form>
    </Modal>
  );
}
