import { type FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { ESTADOS_DOCUMENTO, fechaDia, plural, rutVisible } from '../../formato';
import { hoy } from '../compras/tipos';
import Modal from '../../componentes/Modal';
import { CasillaSaldoAFavor, useSaldoAFavor } from './AnticiposPedido';
import { DocumentoTributario, refrescarVenta } from './comun';
import type { FacturaEmpresa, GrupoPorFacturar } from './tipos';

const nombreMes = (mes: string) => new Date(`${mes}-15T12:00:00`).toLocaleDateString('es-CL', { month: 'long' });
const diaMes = (fecha: string) => new Date(`${fecha}T12:00:00`).toLocaleDateString('es-CL', { day: 'numeric', month: 'long' });
const clave = (g: GrupoPorFacturar) => `${g.mes}|${g.cliente.id}|${g.sucursal.id}`;
/** Sin folio todavía: la factura no la puede nombrar. */
const sinFolio = (g: GrupoPorFacturar['guias'][number]) => g.documento !== null && g.documento.folio === null;

/** Guías entregadas que falta facturar, por cliente y mes, primero lo que vence antes. */
export default function PorFacturar() {
  const qc = useQueryClient();
  const [parametros, setParametros] = useSearchParams();
  const clienteId = parametros.get('cliente');
  const consulta = useQuery({ queryKey: ['por-facturar'], queryFn: async () => (await api.get<{ hoy: string; grupos: GrupoPorFacturar[] }>('/despachos/por-facturar')).data });
  const [emitida, setEmitida] = useState<FacturaEmpresa | null>(null);
  const todos = consulta.data?.grupos ?? [];
  const grupos = clienteId ? todos.filter((g) => g.cliente.id === clienteId) : todos;
  const meses = [...new Set(todos.map((g) => g.mes))].map((mes) => {
    const delMes = todos.filter((g) => g.mes === mes);
    return { mes, plazo: delMes[0].plazo, guias: delMes.reduce((n, g) => n + g.guias.length, 0) };
  });

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/despachos">Guías de despacho</Link></p>
        <h1>Guías por facturar</h1>
        <p className="tenue">Una factura puede cobrar varias guías del mismo cliente, sucursal y mes. Lo entregado en un mes se factura hasta el día 10 del siguiente.</p>
      </header>
      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {meses.filter((m) => m.plazo.estado !== 'este_mes').map((m) => (
        <Aviso key={m.mes} tipo={m.plazo.estado === 'vencido' ? 'error' : 'practica'}>
          {m.plazo.estado === 'vencido'
            ? `El plazo para facturar ${plural(m.guias, 'guía')} de ${nombreMes(m.mes)} venció el ${diaMes(m.plazo.limite)}.`
            : `Tienes hasta el ${diaMes(m.plazo.limite)} para facturar ${plural(m.guias, 'guía')} de ${nombreMes(m.mes)}.`}
        </Aviso>
      ))}
      {emitida && (
        <Aviso tipo={emitida.documento && !emitida.documento.folio ? 'practica' : 'exito'}>
          {emitida.documento && !emitida.documento.folio ? 'La factura quedó por emitir y se reintenta sola.' : 'Factura lista.'} Total {formatearPesos(emitida.totales.total)}.
          <DocumentoTributario documento={emitida.documento} interno={`Venta N° ${emitida.numero}`} />
        </Aviso>
      )}
      {clienteId && todos.length > 0 && (
        <p className="tenue">{grupos.length ? `Solo ${grupos[0].cliente.razonSocial}.` : 'Este cliente no tiene guías por facturar.'} <button type="button" className="boton fantasma chico" onClick={() => setParametros({}, { replace: true })}>Ver todos los clientes</button></p>
      )}
      {!consulta.data && !consulta.error && <p className="tenue">Cargando…</p>}
      {consulta.data && todos.length === 0 && <section className="tarjeta"><p className="vacio tenue">No hay guías por facturar.</p></section>}
      {grupos.map((g) => (
        <Grupo
          key={clave(g)}
          grupo={g}
          alFacturar={async (v) => {
            setEmitida(v);
            await refrescarVenta(qc);
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
        />
      ))}
    </div>
  );
}

function Grupo({ grupo: g, alFacturar }: { grupo: GrupoPorFacturar; alFacturar(v: FacturaEmpresa): void }) {
  const [quitadas, setQuitadas] = useState<string[]>([]);
  const [facturando, setFacturando] = useState(false);
  const elegidas = g.guias.filter((x) => !sinFolio(x) && !quitadas.includes(x.id));
  return (
    <section className="tarjeta sin-relleno">
      <div className="encabezado-tabla grupo-facturar">
        <div>
          <h2>{g.cliente.razonSocial}</h2>
          <p className="tenue chico">{rutVisible(g.cliente.rut)} · Entregado en {nombreMes(g.mes)} desde {g.sucursal.nombre}</p>
        </div>
        <button type="button" className="boton primario" disabled={!elegidas.length} onClick={() => setFacturando(true)}>
          Facturar {plural(elegidas.length, 'guía')} · {formatearPesos(elegidas.reduce((t, x) => t + x.total, 0))}
        </button>
      </div>
      <div className="tabla-ancha">
        <table className="tabla compacta">
          <thead><tr><th scope="col">Guía</th><th scope="col">Fecha</th><th scope="col">Pedido</th><th scope="col" className="numero">Total</th></tr></thead>
          <tbody>
            {g.guias.map((x) => (
              <tr key={x.id}>
                <td>
                  <span className="casilla">
                    <input
                      type="checkbox" aria-label={`Facturar la guía N° ${x.numero}`} disabled={sinFolio(x)} checked={elegidas.includes(x)}
                      onChange={(e) => setQuitadas((q) => (e.target.checked ? q.filter((id) => id !== x.id) : [...q, x.id]))}
                    />
                    <span>
                      <Link to={`/despachos/${x.id}`}>N° {x.numero}</Link>{x.documento?.folio ? <span className="tenue chico"> folio {x.documento.folio}</span> : null}
                      {sinFolio(x) && <span className="chico texto-peligro"> {ESTADOS_DOCUMENTO[x.documento!.estado]?.texto}: espera su folio</span>}
                    </span>
                  </span>
                </td>
                <td className="sin-salto">{fechaDia(x.fecha)}</td>
                <td><Link to={`/pedidos/${x.pedido.id}`}>N° {x.pedido.numero}</Link>{x.ordenCliente && <div className="tenue chico">Orden de compra {x.ordenCliente}</div>}</td>
                <td className="numero">{formatearPesos(x.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {facturando && (
        <Facturar
          grupo={g}
          guias={elegidas}
          alCerrar={() => setFacturando(false)}
          alGuardar={(v) => {
            setFacturando(false);
            alFacturar(v);
          }}
        />
      )}
    </section>
  );
}

function Facturar({ grupo: g, guias, alGuardar, alCerrar }: { grupo: GrupoPorFacturar; guias: GrupoPorFacturar['guias']; alGuardar(v: FacturaEmpresa): void; alCerrar(): void }) {
  const { yo } = useAuth();
  const { plazo } = g;
  const deMes = plazo.estado === 'mes_anterior' && !plazo.impedimento;
  const vencido = plazo.estado === 'vencido';
  const credito = guias.every((x) => x.condicion === 'credito');
  const [id] = useState(() => crypto.randomUUID());
  const [fecha, setFecha] = useState<'hoy' | 'mes_entrega'>(deMes ? 'mes_entrega' : 'hoy');
  const [vencimiento, setVencimiento] = useState('');
  const favor = useSaldoAFavor(g.cliente.id);
  // Si el anticipo se recibió por uno de estos pedidos, se propone usarlo; si no, lo decide quien factura.
  const [elegido, setElegido] = useState<boolean | null>(null);
  const usarSaldo = elegido ?? !!favor?.cobros.some((c) => guias.some((x) => x.pedido.id === c.pedido?.id));
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setOcupado(true);
    try {
      alGuardar((await api.post<FacturaEmpresa>('/despachos/facturar', { id, despachoIds: guias.map((x) => x.id), fecha, vencimiento: vencimiento || undefined, fueraDePlazo: vencido, aplicarSaldoAFavor: (!!favor && usarSaldo) || undefined })).data);
    } catch (err) {
      setError(mensajeError(err));
      setOcupado(false);
    }
  };
  return (
    <Modal titulo={`Facturar ${plural(guias.length, 'guía')} a ${g.cliente.razonSocial}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        {vencido && <Aviso tipo="practica">El plazo venció el {diaMes(plazo.limite)}. La factura saldrá con fecha de hoy, fuera de plazo.</Aviso>}
        {plazo.estado === 'mes_anterior' && plazo.impedimento && <Aviso tipo="practica">{plazo.impedimento}</Aviso>}
        {deMes ? (
          <fieldset className="transporte">
            <legend>Fecha de la factura</legend>
            <label className="casilla"><input type="radio" name="fecha" checked={fecha === 'mes_entrega'} onChange={() => setFecha('mes_entrega')} /> {diaMes(plazo.finDeMes)}, el mes en que se entregó</label>
            <label className="casilla"><input type="radio" name="fecha" checked={fecha === 'hoy'} onChange={() => setFecha('hoy')} /> Hoy</label>
          </fieldset>
        ) : (
          <p>Con fecha de hoy.</p>
        )}
        {credito ? (
          <Campo
            etiqueta="Vencimiento (opcional)" type="date" min={hoy()} valor={vencimiento} alCambiar={setVencimiento} ayuda={`En blanco, a ${plural(g.cliente.diasCredito, 'día')} de la fecha de la factura.`}
          />
        ) : (
          <p className="tenue">Al contado: queda por cobrar en Cobranza con vencimiento hoy.</p>
        )}
        <p>Total de las guías: <strong>{formatearPesos(guias.reduce((t, x) => t + x.total, 0))}</strong>{guias.length > 1 && <span className="tenue chico"> El de la factura puede variar unos pesos por el redondeo del IVA.</span>}</p>
        {favor && <CasillaSaldoAFavor disponible={favor.disponible} alContado={!credito} valor={usarSaldo} alCambiar={setElegido} />}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={ocupado}>{ocupado ? 'Facturando…' : yo?.empresa.facturacionActiva ? 'Emitir factura' : 'Registrar factura'}</button>
        </div>
      </form>
    </Modal>
  );
}
