import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router';
import { enlaceWhatsapp, formatearPesos } from '@erpia/dominio';
import { abrirPdfDe, api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { BotonCorreo, NotaCorreo } from '../../componentes/Correos';
import { ContactoHoja, LogoHoja, PieHoja } from '../../componentes/Marca';
import { fechaDia, rutVisible } from '../../formato';
import { nombreVenta, textoAtraso, TIPOS_MOVIMIENTO, type EstadoCuenta as TEstado } from './tipos';

/** Facturas que se nombran en el mensaje de WhatsApp: con más, nadie lo lee. */
const EN_MENSAJE = 8;

/** El mensaje que se abre en WhatsApp para revisarlo y enviarlo. */
function mensajeWhatsapp(e: TEstado, empresa: string): string {
  const saludo = `Hola, ${e.cliente.razonSocial}. Te escribimos de ${empresa}.`;
  if (e.saldoFinal <= 0) return `${saludo} Al ${fechaDia(e.hasta)} tu cuenta está al día. ¡Gracias!`;
  const facturas = e.pendientes.slice(0, EN_MENSAJE).map((p) => `• ${nombreVenta(p)}: ${formatearPesos(p.saldo)}, ${p.diasAtraso > 0 ? 'venció' : 'vence'} el ${fechaDia(p.vence)}`);
  const resto = e.pendientes.length - facturas.length;
  return [
    `${saludo} Al ${fechaDia(e.hasta)} tienes un saldo por pagar de ${formatearPesos(e.saldoFinal)}${e.vencido > 0 ? `, con ${formatearPesos(e.vencido)} ya vencidos` : ''}.`,
    ...facturas,
    ...(resto > 0 ? [`Y ${resto} más.`] : []),
    'Si ya pagaste, avísanos y lo revisamos. ¡Gracias!',
  ].join('\n');
}

/** /cobranza/clientes/:id/estado-cuenta: lo que se le cobró y lo que pagó en un período, en una hoja para enviarle. */
export default function EstadoCuenta() {
  const { id } = useParams();
  const { yo } = useAuth();
  const [parametros, setParametros] = useSearchParams();
  const [error, setError] = useState('');
  // Sin fechas en la dirección, la API usa los últimos 90 días.
  const [desde, hasta] = [parametros.get('desde') ?? '', parametros.get('hasta') ?? ''];
  const alReves = !!desde && !!hasta && desde > hasta;
  const rango = { ...(desde ? { desde } : {}), ...(hasta ? { hasta } : {}) };
  const consulta = useQuery({
    queryKey: ['cobranza', 'estado-cuenta', id, desde, hasta],
    queryFn: async () => (await api.get<TEstado>(`/cobranza/clientes/${id}/estado-cuenta`, { params: rango })).data,
    enabled: !alReves,
    placeholderData: keepPreviousData,
  });
  const e = consulta.data;
  const miga = <p className="miga"><Link to="/cobranza">Cuentas por cobrar</Link>{' '}<Link to={`/cobranza/clientes/${id}`}>{e?.cliente.razonSocial ?? 'Cliente'}</Link></p>;

  if (!e || !yo) {
    return (
      <div className="pagina">
        <header className="pagina-encabezado">{miga}<h1>Estado de cuenta</h1></header>
        {consulta.error || alReves ? (
          <Aviso tipo="error">
            {alReves ? 'La fecha «desde» va antes que la fecha «hasta».' : mensajeError(consulta.error)}{' '}
            {!alReves && <button type="button" className="enlace-boton" onClick={() => void consulta.refetch()}>Reintentar</button>}{' '}
            {(desde || hasta) && <button type="button" className="enlace-boton" onClick={() => setParametros({}, { replace: true })}>Ver los últimos 90 días</button>}
          </Aviso>
        ) : <p className="tenue" role="status">Cargando…</p>}
      </div>
    );
  }
  const { empresa } = yo;
  const c = e.cliente;
  const cambiar = (cambio: { desde?: string; hasta?: string }) => setParametros({ desde: e.desde, hasta: e.hasta, ...rango, ...cambio }, { replace: true });
  const abrirPdf = async () => {
    setError('');
    try {
      await abrirPdfDe(`/cobranza/clientes/${c.id}/estado-cuenta.pdf`, { desde: e.desde, hasta: e.hasta });
    } catch (err) {
      setError(mensajeError(err, 'No pudimos abrir el PDF'));
    }
  };
  const whatsapp = enlaceWhatsapp(c.telefono, mensajeWhatsapp(e, empresa.nombreFantasia || empresa.razonSocial));

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion no-imprimir">
        <div>
          {miga}
          <h1>Estado de cuenta</h1>
          <p className="tenue">Lo que se le cobró a {c.razonSocial} y lo que pagó, para enviárselo.</p>
          <NotaCorreo que="los estados de cuenta" />
        </div>
        <div className="acciones-linea">
          <button type="button" className="boton secundario" disabled={alReves} onClick={() => void abrirPdf()}>PDF</button>
          {whatsapp && <a className="boton secundario" href={whatsapp} target="_blank" rel="noreferrer" title="Abre WhatsApp con el mensaje escrito, para que lo revises y lo envíes">WhatsApp</a>}
          <BotonCorreo tipo="estado_cuenta" id={c.id} nombre={`Estado de cuenta de ${c.razonSocial}`} rango={{ desde: e.desde, hasta: e.hasta }} />
          <button type="button" className="boton primario" onClick={() => window.print()}>Imprimir</button>
        </div>
      </header>
      {(error || consulta.error) && <Aviso tipo="error">{error || mensajeError(consulta.error)}</Aviso>}
      <section className="tarjeta filtros no-imprimir">
        <label className="filtro-fecha"><span>Desde</span><input type="date" value={desde || e.desde} onChange={(ev) => ev.target.value && cambiar({ desde: ev.target.value })} /></label>
        <label className="filtro-fecha"><span>Hasta</span><input type="date" value={hasta || e.hasta} onChange={(ev) => ev.target.value && cambiar({ hasta: ev.target.value })} /></label>
        {(desde || hasta) && <button type="button" className="boton fantasma chico" onClick={() => setParametros({}, { replace: true })}>Últimos 90 días</button>}
        {consulta.isFetching && <span className="tenue chico" role="status">Actualizando…</span>}
        {alReves && <span className="texto-peligro chico" role="alert">La fecha «desde» va antes que la fecha «hasta».</span>}
      </section>

      <article className="hoja-carta tarjeta">
        <div className="hoja-encabezado">
          <div>
            <LogoHoja />
            <strong className="hoja-empresa">{empresa.razonSocial}</strong>
            <div>RUT {rutVisible(empresa.rut)}</div>
            {empresa.giro && <div>{empresa.giro}</div>}
            <ContactoHoja />
          </div>
          <div className="hoja-recuadro"><strong>ESTADO DE CUENTA</strong><div>al {fechaDia(e.hasta)}</div></div>
        </div>
        <div className="hoja-datos">
          <div>
            <span className="tenue">Cliente</span>
            <strong>{c.razonSocial}</strong>
            {c.rut && <div>RUT {rutVisible(c.rut)}</div>}
            {c.direccion && <div>{c.direccion}{c.comuna && `, ${c.comuna}`}</div>}
          </div>
          <div>
            <span className="tenue">Período</span>
            <div>{fechaDia(e.desde)} al {fechaDia(e.hasta)}</div>
          </div>
        </div>
        <dl className="resumen-cuenta">
          <div><dt>Saldo por pagar</dt><dd>{formatearPesos(e.saldoFinal)}</dd></div>
          <div><dt>Vencido</dt><dd className={e.vencido > 0 ? 'texto-peligro' : undefined}>{formatearPesos(e.vencido)}</dd></div>
          <div><dt>Por vencer</dt><dd>{formatearPesos(e.porVencer)}</dd></div>
          {e.saldoAFavor > 0 && <div><dt>Saldo a favor</dt><dd>{formatearPesos(e.saldoAFavor)}</dd></div>}
        </dl>
        {e.saldoAFavor > 0 && <p className="tenue chico hoja-aclaracion">El saldo a favor es dinero que ya recibimos y todavía no se usa en una factura. No está descontado del saldo por pagar.</p>}

        <h2>Facturas por pagar</h2>
        {e.pendientes.length === 0 ? <p className="tenue hoja-aclaracion">No hay facturas pendientes.</p> : (
          <div className="tabla-ancha">
            <table className="tabla compacta hoja-tabla">
              <thead><tr><th scope="col">Documento</th><th scope="col">Emitida</th><th scope="col">Vence</th><th scope="col" className="numero">Total</th><th scope="col" className="numero">Saldo</th></tr></thead>
              <tbody>
                {e.pendientes.map((p) => (
                  <tr key={p.ventaId}>
                    <td>{nombreVenta(p)}</td>
                    <td className="sin-salto">{fechaDia(p.fecha)}</td>
                    <td className="sin-salto">{fechaDia(p.vence)}<div className={`chico ${p.diasAtraso > 0 ? 'texto-peligro' : 'tenue'}`}>{textoAtraso(p.diasAtraso)}</div></td>
                    <td className="numero">{formatearPesos(p.total)}</td>
                    <td className="numero"><strong>{formatearPesos(p.saldo)}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <h2>Movimientos del período</h2>
        <div className="tabla-ancha">
          <table className="tabla compacta hoja-tabla">
            <thead><tr><th scope="col">Fecha</th><th scope="col">Movimiento</th><th scope="col" className="numero">Cargo</th><th scope="col" className="numero">Abono</th><th scope="col" className="numero">Saldo</th></tr></thead>
            <tbody>
              <tr><td className="sin-salto">{fechaDia(e.desde)}</td><td>Saldo anterior</td><td /><td /><td className="numero">{formatearPesos(e.saldoInicial)}</td></tr>
              {/* Un cobro que paga dos facturas puede traer dos movimientos con el mismo número: la clave es su lugar. */}
              {e.movimientos.map((m, i) => (
                <tr key={i}>
                  <td className="sin-salto">{fechaDia(m.fecha)}</td>
                  <td>
                    {TIPOS_MOVIMIENTO[m.tipo] ?? m.tipo}{(m.folio ?? m.numero) !== null && ` N° ${m.folio ?? m.numero}`}
                    {(m.detalle || m.vence) && <div className="tenue chico">{[m.detalle, m.vence && `vence el ${fechaDia(m.vence)}`].filter(Boolean).join(' · ')}</div>}
                  </td>
                  <td className="numero">{m.cargo ? formatearPesos(m.cargo) : ''}</td>
                  <td className="numero">{m.abono ? formatearPesos(m.abono) : ''}</td>
                  <td className="numero">{formatearPesos(m.saldo)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><th scope="row" colSpan={4}>Saldo al {fechaDia(e.hasta)}</th><th role="cell" className="numero">{formatearPesos(e.saldoFinal)}</th></tr></tfoot>
          </table>
        </div>
        {e.movimientos.length === 0 && <p className="tenue hoja-aclaracion">No hubo movimientos en estas fechas.</p>}
        <p className="tenue chico hoja-aclaracion">Documento informativo, sin validez tributaria. Si ya pagaste algo que aparece pendiente, avísanos.</p>
        <PieHoja />
      </article>
    </div>
  );
}
