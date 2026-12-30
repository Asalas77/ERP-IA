import { type FormEvent, useState } from 'react';
import { api, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { hoy } from '../compras/tipos';
import Modal from '../../componentes/Modal';
import { CasillaSaldoAFavor } from './AnticiposPedido';
import CantidadesPedido, { leerCantidades, todoLoPendiente } from './CantidadesPedido';
import SeriesPedido, { agregarSeries, SIN_SERIES } from './SeriesPedido';
import type { FacturaEmpresa, PedidoDetalle } from './tipos';

/** Factura directamente lo que falta entregar, sin guía: la mercadería sale con la factura. */
export default function FacturarPedido({ pedido: p, alGuardar, alCerrar }: { pedido: PedidoDetalle; alGuardar(v: FacturaEmpresa): void; alCerrar(): void }) {
  const [id] = useState(() => crypto.randomUUID());
  const [cantidades, setCantidades] = useState(() => todoLoPendiente(p.lineas));
  const [series, setSeries] = useState(SIN_SERIES);
  const [vencimiento, setVencimiento] = useState('');
  const favor = p.saldoAFavor ?? 0;
  // Si el anticipo se recibió por este pedido, lo natural es usarlo aquí.
  const [usarSaldo, setUsarSaldo] = useState(() => (p.anticipos ?? []).some((a) => a.disponible > 0));
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const elegidas = leerCantidades(p.lineas, cantidades);
    if (typeof elegidas === 'string') return setError(elegidas);
    const lineas = agregarSeries(p.lineas, cantidades, elegidas, series);
    if (typeof lineas === 'string') return setError(lineas);
    setError('');
    setOcupado(true);
    try {
      alGuardar((await api.post<FacturaEmpresa>(`/pedidos/${p.id}/facturar`, { id, lineas, seriesDespues: series.despues, vencimiento: vencimiento || undefined, aplicarSaldoAFavor: (favor > 0 && usarSaldo) || undefined })).data);
    } catch (err) {
      setError(mensajeError(err));
      setOcupado(false);
    }
  };

  return (
    <Modal titulo={`Facturar sin guía el pedido N° ${p.numero}`} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">La mercadería sale del stock con la factura, con fecha de hoy. Si va a viajar antes de facturarse, usa Despachar.</p>
        <CantidadesPedido lineas={p.lineas} valor={cantidades} alCambiar={setCantidades} />
        <SeriesPedido lineas={p.lineas} cantidades={cantidades} valor={series} alCambiar={setSeries} documento="la factura" />
        {p.condicion === 'credito' ? (
          <Campo etiqueta="Vencimiento (opcional)" type="date" min={hoy()} valor={vencimiento} alCambiar={setVencimiento} ayuda="En blanco, según los días de crédito del cliente." />
        ) : (
          <p className="tenue">Al contado: queda por cobrar en Cobranza con vencimiento hoy.</p>
        )}
        {favor > 0 && <CasillaSaldoAFavor disponible={favor} alContado={p.condicion === 'contado'} valor={usarSaldo} alCambiar={setUsarSaldo} />}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={ocupado}>{ocupado ? 'Facturando…' : 'Emitir factura'}</button>
        </div>
      </form>
    </Modal>
  );
}
