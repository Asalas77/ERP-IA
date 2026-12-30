import { type FormEvent, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { EstadoConsulta } from '../../componentes/Cargando';
import { useConfirmar } from '../../componentes/Confirmar';
import { cantidad, fechaDia, plural } from '../../formato';
import { AvisoPorAprobar } from '../aprobaciones/piezas';
import { porAprobarDe, type Aprobacion } from '../aprobaciones/tipos';
import FormTransporte, { aTransporte, transporteVacio } from './FormTransporte';
import LineaPreparar from './LineaPreparar';
import { ESTADOS_PREPARACION, type Preparacion as TPreparacion } from './preparacion-tipos';

export default function Preparacion() {
  const { id } = useParams();
  return <Detalle key={id} id={id!} />;
}

function Detalle({ id }: { id: string }) {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const { preguntar } = useConfirmar();
  const consulta = useQuery({ queryKey: ['preparacion', id], queryFn: async () => (await api.get<TPreparacion>(`/preparaciones/${id}`)).data });
  const [error, setError] = useState('');
  const [porAprobar, setPorAprobar] = useState<Aprobacion | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [actual, setActual] = useState<number | null>(null);
  const p = consulta.data;
  if (!p) return <div className="pagina"><p className="miga"><Link to="/pedidos/preparacion">Preparación</Link></p><EstadoConsulta consulta={consulta} /></div>;

  const mostrar = async (nueva: TPreparacion) => {
    qc.setQueryData(['preparacion', id], nueva);
    await qc.invalidateQueries({ queryKey: ['preparaciones'] });
  };
  const accion = async (ruta: string, cuerpo: object = {}) => {
    setError('');
    setPorAprobar(null);
    setOcupado(true);
    try {
      const { data } = await api.post<TPreparacion>(`/preparaciones/${id}/${ruta}`, cuerpo);
      const solicitud = porAprobarDe(data);
      if (solicitud) setPorAprobar(solicitud);
      if (data.lineas) await mostrar(data);
      else await qc.invalidateQueries({ queryKey: ['preparacion', id] });
    } catch (e) {
      setError(mensajeError(e));
      await qc.invalidateQueries({ queryKey: ['preparacion', id] });
    } finally {
      setOcupado(false);
    }
  };
  // Los pesos se guardan uno a uno (cada uno cambia la versión) y después se marca lista.
  const terminar = async (bultos: { numero: number; peso: number | null }[]) => {
    setError('');
    setOcupado(true);
    try {
      let vigente = p;
      for (const b of bultos) {
        if ((vigente.bultos.find((x) => x.numero === b.numero)?.peso ?? null) === b.peso) continue;
        vigente = (await api.put<TPreparacion>(`/preparaciones/${id}/bultos/${b.numero}`, { peso: b.peso, version: vigente.version })).data;
      }
      await accion('lista');
    } catch (e) {
      setError(mensajeError(e));
      await qc.invalidateQueries({ queryKey: ['preparacion', id] });
      setOcupado(false);
    }
  };
  const anular = async () => {
    const motivo = await preguntar({ titulo: `¿Anular la preparación N° ${p.numero}?`, detalle: 'Los pedidos quedan libres para prepararlos de nuevo.', etiqueta: 'Motivo', accion: 'Anular preparación', peligro: true });
    if (motivo) await accion('anular', { motivo });
  };

  const porHacer = p.lineas.filter((l) => l.pedido > 0);
  const pendiente = porHacer.findIndex((l) => l.preparado === null);
  const indice = Math.min(actual ?? (pendiente < 0 ? 0 : pendiente), porHacer.length - 1);
  const linea = porHacer[indice];
  const abierta = p.estado === 'por_preparar' || p.estado === 'en_curso' || p.estado === 'lista';
  const anotadas = porHacer.filter((l) => l.preparado !== null).length;
  const estado = ESTADOS_PREPARACION[p.estado];

  return (
    <div className="pagina preparar">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/pedidos/preparacion?vista=lista">Preparación</Link></p>
          <h1>Preparación N° {p.numero} <span className={`insignia ${estado.tono}`}>{estado.texto}</span></h1>
          <p className="tenue">{p.sucursal.nombre} · {p.responsable?.nombre ?? 'Sin responsable'}</p>
        </div>
        <div className="acciones-linea">
          <button type="button" className="boton secundario" onClick={() => window.print()}>Imprimir hoja</button>
          {abierta && <button type="button" className="boton fantasma" disabled={ocupado} onClick={anular}>Anular</button>}
        </div>
      </header>
      {p.aviso && <Aviso tipo="practica">{p.aviso}</Aviso>}
      {error && <Aviso tipo="error">{error}</Aviso>}
      {porAprobar && <AvisoPorAprobar aprobacion={porAprobar} />}
      <label className="chico">
        {anotadas} de {plural(porHacer.length, 'línea')} · {p.avance} %
        <progress value={p.avance} max={100} />
      </label>

      {p.estado === 'por_preparar' && <button type="button" className="boton primario" disabled={ocupado} onClick={() => accion('tomar')}>Empezar a preparar</button>}

      {(p.estado === 'en_curso' || p.estado === 'lista') && linea && (
        <>
          <LineaPreparar key={linea.linea} preparacion={p} linea={linea} alFallar={() => void qc.invalidateQueries({ queryKey: ['preparacion', id] })} alGuardar={async (nueva) => {
            await mostrar(nueva);
            const sigue = nueva.lineas.filter((l) => l.pedido > 0).findIndex((l, i) => i > indice && l.preparado === null);
            setActual(sigue >= 0 ? sigue : null);
          }} />
          <div className="acciones">
            <button type="button" className="boton secundario" disabled={indice === 0} onClick={() => setActual(indice - 1)}>Anterior</button>
            <span className="tenue">Línea {indice + 1} de {porHacer.length}</span>
            <button type="button" className="boton secundario" disabled={indice >= porHacer.length - 1} onClick={() => setActual(indice + 1)}>Siguiente</button>
          </div>
        </>
      )}

      {p.estado === 'en_curso' && <Cerrar preparacion={p} ocupado={ocupado} completa={pendiente < 0} alMarcar={terminar} />}
      {p.estado === 'lista' && puede('despachos.emitir') && <Despachar preparacion={p} ocupado={ocupado} alDespachar={(c) => accion('despachar', c)} />}

      <section className="tarjeta">
        <h2>Pedidos</h2>
        <ul className="lista-simple">
          {p.pedidos.map((x) => (
            <li key={x.id}>
              <span><Link to={`/pedidos/${x.id}`}>N° {x.numero}</Link> · {x.cliente}{x.entrega && <span className="tenue chico"> · entrega {fechaDia(x.entrega)}</span>}
                {x.error && <span className="linea-dialogo texto-peligro chico">No se despachó: {x.error}</span>}
              </span>
              {x.despachoId && <Link to={`/despachos/${x.despachoId}`}>Ver guía</Link>}
            </li>
          ))}
        </ul>
      </section>
      <section className="tarjeta">
        <h2>Líneas</h2>
        <ul className="lista-simple">
          {porHacer.map((l, i) => (
            <li key={l.linea}>
              <button type="button" className="enlace-boton" onClick={() => setActual(i)}>{l.producto.nombre} · pedido {l.pedidoNumero}</button>
              <span>
                {l.preparado === null ? <span className="tenue">Pendiente</span> : `${cantidad(l.preparado, l.producto.unidad)} de ${l.pedido.toLocaleString('es-CL')}`}
                {l.bulto !== null && <span className="tenue chico"> · bulto {l.bulto}</span>}
                {l.faltante && <span className="linea-dialogo texto-peligro chico">{l.faltante}</span>}
              </span>
            </li>
          ))}
        </ul>
      </section>
      <Hoja preparacion={p} />
    </div>
  );
}

function Cerrar({ preparacion: p, ocupado, completa, alMarcar }: { preparacion: TPreparacion; ocupado: boolean; completa: boolean; alMarcar(b: { numero: number; peso: number | null }[]): void }) {
  const numeros = [...new Set([...p.lineas.flatMap((l) => (l.bulto === null ? [] : [l.bulto])), ...p.bultos.map((b) => b.numero)])].sort((a, b) => a - b);
  const [pesos, setPesos] = useState<Record<number, string>>(() => Object.fromEntries(p.bultos.map((b) => [b.numero, b.peso === null ? '' : String(b.peso)])));
  const peso = (n: number) => {
    const x = Number((pesos[n] ?? '').replace(',', '.'));
    return x > 0 ? x : null;
  };
  return (
    <section className="tarjeta">
      <h2>Bultos</h2>
      {numeros.length === 0 && <p className="tenue">Anota en cada línea en qué bulto va.</p>}
      {numeros.map((n) => (
        <div key={n} className="campo">
          <span className="chico">Bulto {n}: {p.lineas.filter((l) => l.bulto === n).map((l) => `${cantidad(l.preparado ?? 0, l.producto.unidad)} ${l.producto.nombre}`).join(', ') || 'vacío'}</span>
          <input inputMode="decimal" aria-label={`Peso del bulto ${n} en kilos (opcional)`} placeholder="Peso en kg (opcional)" value={pesos[n] ?? ''} onChange={(e) => setPesos({ ...pesos, [n]: e.target.value })} />
        </div>
      ))}
      <button type="button" className="boton primario" disabled={ocupado || !completa} onClick={() => alMarcar(numeros.map((n) => ({ numero: n, peso: peso(n) })))}>Terminar preparación</button>
      {!completa && <p className="tenue chico">Faltan líneas por anotar.</p>}
    </section>
  );
}

function Despachar({ preparacion: p, ocupado, alDespachar }: { preparacion: TPreparacion; ocupado: boolean; alDespachar(c: object): void }) {
  const { yo } = useAuth();
  const electronica = !!yo?.empresa.facturacionActiva;
  const [transporte, setTransporte] = useState(transporteVacio);
  const faltan = p.pedidos.filter((x) => !x.despachoId).length;
  const enviar = (e: FormEvent) => {
    e.preventDefault();
    alDespachar(electronica ? { transporte: aTransporte(transporte, yo!.empresa.rut) } : {});
  };
  return (
    <form className="tarjeta formulario" onSubmit={enviar}>
      <h2>Despachar</h2>
      <p className="tenue chico">Se crea una guía por pedido con lo preparado, a la dirección del pedido. El número de bultos va en la nota.</p>
      {electronica && <FormTransporte valor={transporte} alCambiar={setTransporte} errores={{}} />}
      <button className="boton primario" disabled={ocupado || !faltan}>{ocupado ? 'Despachando…' : `Despachar ${plural(faltan, 'pedido')}`}</button>
    </form>
  );
}

/** La lista para imprimir, en el orden del recorrido. */
function Hoja({ preparacion: p }: { preparacion: TPreparacion }) {
  return createPortal(
    <div className="hoja-preparacion imprimible" aria-hidden="true">
      <h1>Preparación N° {p.numero}</h1>
      <p>{p.sucursal.nombre} · {p.responsable?.nombre ?? ''}</p>
      <table className="tabla">
        <thead><tr><th scope="col">Tomar de</th><th scope="col">Producto</th><th scope="col">Pedido</th><th scope="col" className="numero">Cantidad</th><th scope="col" className="numero">Preparado</th><th scope="col">Bulto</th></tr></thead>
        <tbody>
          {p.lineas.map((l) => (
            <tr key={l.linea}>
              <td>{l.tomar.map((t, i) => <div key={i}>{t.ubicacion ?? 'Sin ubicar'}{t.lote ? ` · lote ${t.lote}` : ''}: {t.cantidad.toLocaleString('es-CL')}</div>)}</td>
              <td>{l.producto.nombre}<div className="chico">{l.producto.sku}</div></td>
              <td>{l.pedidoNumero}</td>
              <td className="numero">{cantidad(l.pedido, l.producto.unidad)}</td>
              <td className="numero">{l.preparado?.toLocaleString('es-CL') ?? ''}</td>
              <td>{l.bulto ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>,
    document.body,
  );
}
