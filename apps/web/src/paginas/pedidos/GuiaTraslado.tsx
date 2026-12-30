import { type FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import Modal from '../../componentes/Modal';
import { preguntaAnular } from './anularGuia';
import { DocumentoTributario, refrescarVenta } from './comun';
import FormTransporte, { aTransporte, transporteVacio } from './FormTransporte';
import type { DespachoResumen } from './tipos';

/** Guía de despacho de un traslado entre sucursales: la muestra o permite emitirla (dentro de la página del traslado). */
export default function GuiaTraslado({ trasladoId, estado, envia }: {
  trasladoId: string;
  estado: string;
  /** Tiene a cargo la sucursal de origen: la guía la emite quien envía. */
  envia: boolean;
}) {
  const qc = useQueryClient();
  const { yo, puede } = useAuth();
  const { preguntar } = useConfirmar();
  const [emitiendo, setEmitiendo] = useState(false);
  const [error, setError] = useState('');
  const ver = puede('pedidos.ver') && estado !== 'borrador';
  const consulta = useQuery({
    queryKey: ['despachos', 'traslado', trasladoId],
    queryFn: async () => (await api.get<{ datos: DespachoResumen[] }>('/despachos', { params: { trasladoId } })).data.datos,
    enabled: ver,
  });
  if (!ver) return null;
  const vigente = consulta.data?.find((d) => d.estado !== 'anulado');
  const emitir = estado === 'en_transito' && envia && puede('despachos.emitir');
  if (consulta.data && !vigente && !emitir) return null;

  const anular = async (d: DespachoResumen) => {
    const motivo = await preguntar(preguntaAnular(d));
    if (!motivo) return;
    setError('');
    try {
      await api.post(`/despachos/${d.id}/anular`, { motivo });
      await refrescarVenta(qc);
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  return (
    <section className="tarjeta no-imprimir">
      <h2>Guía de despacho</h2>
      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {error && <Aviso tipo="error">{error}</Aviso>}
      {vigente ? (
        <div className="guia-traslado">
          <Link to={`/despachos/${vigente.id}`}>Guía N° {vigente.numero}</Link>
          <DocumentoTributario documento={vigente.documento} interno="Nota de entrega interna" />
          {emitir && <button type="button" className="boton secundario chico" onClick={() => anular(vigente)}>Anular guía</button>}
        </div>
      ) : (
        consulta.data && (
          <div className="guia-traslado">
            <p className="tenue">{yo?.empresa.facturacionActiva ? 'La mercadería debe viajar con su guía de despacho.' : 'Sin facturación electrónica conectada queda como nota de entrega interna.'}</p>
            <button type="button" className="boton primario" onClick={() => setEmitiendo(true)}>{yo?.empresa.facturacionActiva ? 'Emitir guía de despacho' : 'Hacer nota de entrega'}</button>
          </div>
        )
      )}
      {emitiendo && (
        <EmitirGuia
          trasladoId={trasladoId}
          alCerrar={() => setEmitiendo(false)}
          alGuardar={async () => {
            setEmitiendo(false);
            await refrescarVenta(qc);
          }}
        />
      )}
    </section>
  );
}

function EmitirGuia({ trasladoId, alGuardar, alCerrar }: { trasladoId: string; alGuardar(): void; alCerrar(): void }) {
  const { yo } = useAuth();
  const electronica = Boolean(yo?.empresa.facturacionActiva);
  const [id] = useState(() => crypto.randomUUID());
  const [transporte, setTransporte] = useState(transporteVacio);
  const [nota, setNota] = useState('');
  const [error, setError] = useState('');
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [ocupado, setOcupado] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setErrores({});
    setOcupado(true);
    try {
      await api.post('/despachos/traslado', { id, trasladoId, nota, transporte: electronica ? aTransporte(transporte, yo!.empresa.rut) : undefined });
      alGuardar();
    } catch (err) {
      setError(mensajeError(err));
      setErrores(erroresDeCampos(err));
      setOcupado(false);
    }
  };
  return (
    <Modal titulo={electronica ? 'Guía de despacho del traslado' : 'Nota de entrega del traslado'} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">Va a la dirección de la sucursal que recibe, con todos los productos del traslado.</p>
        {electronica && <FormTransporte valor={transporte} alCambiar={setTransporte} errores={errores} />}
        <Campo etiqueta="Nota (opcional)" maxLength={300} valor={nota} alCambiar={setNota} />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={ocupado}>{ocupado ? 'Emitiendo…' : electronica ? 'Emitir guía de despacho' : 'Guardar nota de entrega'}</button>
        </div>
      </form>
    </Modal>
  );
}
