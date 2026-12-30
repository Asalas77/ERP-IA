import { type FormEvent, useState } from 'react';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import Modal from '../../componentes/Modal';
import SelectorDireccion from '../../componentes/SelectorDireccion';
import CantidadesPedido, { leerCantidades, todoLoPendiente } from './CantidadesPedido';
import SeriesPedido, { agregarSeries, SIN_SERIES } from './SeriesPedido';
import FormTransporte, { aTransporte, transporteVacio } from './FormTransporte';
import type { DespachoDetalle, PedidoDetalle } from './tipos';

/** Entrega todo o parte de un pedido con una guía de despacho. */
export default function Despachar({ pedido: p, alGuardar, alCerrar }: { pedido: PedidoDetalle; alGuardar(d: DespachoDetalle): void; alCerrar(): void }) {
  const { yo } = useAuth();
  // El mismo id en cada intento: repetir una petición que no respondió no emite otra guía.
  const [id] = useState(() => crypto.randomUUID());
  const [cantidades, setCantidades] = useState(() => todoLoPendiente(p.lineas));
  const [series, setSeries] = useState(SIN_SERIES);
  const otra = Boolean(p.entrega.direccion);
  const [destino, setDestino] = useState({
    direccion: (p.entrega.direccion ?? p.cliente.direccion ?? '').slice(0, 70), comuna: (p.entrega.comuna ?? (otra ? '' : p.cliente.comuna) ?? '').slice(0, 20),
    ciudad: (p.entrega.ciudad ?? (otra ? '' : p.cliente.ciudad) ?? '').slice(0, 20),
  });
  const [transporte, setTransporte] = useState(transporteVacio);
  const [nota, setNota] = useState('');
  const [error, setError] = useState('');
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [ocupado, setOcupado] = useState(false);

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const elegidas = leerCantidades(p.lineas, cantidades);
    if (typeof elegidas === 'string') return setError(elegidas);
    const lineas = agregarSeries(p.lineas, cantidades, elegidas, series);
    if (typeof lineas === 'string') return setError(lineas);
    setError('');
    setErrores({});
    setOcupado(true);
    try {
      alGuardar((await api.post<DespachoDetalle>(`/pedidos/${p.id}/despachar`, { id, lineas, seriesDespues: series.despues, destino, nota, transporte: p.electronica ? aTransporte(transporte, yo!.empresa.rut) : undefined })).data);
    } catch (err) {
      setError(mensajeError(err));
      setErrores(erroresDeCampos(err));
      setOcupado(false);
    }
  };

  return (
    <Modal titulo={`Despachar el pedido N° ${p.numero}`} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={enviar}>
        <CantidadesPedido lineas={p.lineas} valor={cantidades} alCambiar={setCantidades} />
        <SeriesPedido lineas={p.lineas} cantidades={cantidades} valor={series} alCambiar={setSeries} documento="la guía" />
        <SelectorDireccion clienteId={p.cliente.id} direccion={destino.direccion} alElegir={setDestino} />
        <div className="rejilla-3">
          <Campo etiqueta="Se entrega en" required maxLength={70} valor={destino.direccion} alCambiar={(v) => setDestino({ ...destino, direccion: v })} error={errores['destino.direccion']} />
          <Campo etiqueta="Comuna" required maxLength={20} valor={destino.comuna} alCambiar={(v) => setDestino({ ...destino, comuna: v })} error={errores['destino.comuna']} />
          <Campo etiqueta="Ciudad (opcional)" maxLength={20} valor={destino.ciudad} alCambiar={(v) => setDestino({ ...destino, ciudad: v })} />
        </div>
        {p.electronica ? (
          <FormTransporte valor={transporte} alCambiar={setTransporte} errores={errores} />
        ) : (
          <Aviso>La facturación electrónica no está conectada: quedará como nota de entrega interna, sin valor ante el SII.</Aviso>
        )}
        <Campo etiqueta="Nota (opcional)" maxLength={300} valor={nota} alCambiar={setNota} />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={ocupado}>{ocupado ? 'Emitiendo…' : p.electronica ? 'Emitir guía de despacho' : 'Registrar entrega'}</button>
        </div>
      </form>
    </Modal>
  );
}
