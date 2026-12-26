import { FormEvent, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { fechaDia } from '../../formato';
import type { Cotizacion, CotizacionResumen } from '../../tipos';
import Modal from '../../componentes/Modal';
import { useParametros } from '../../parametros';

/** Abre la cotización lista para imprimir o guardar como PDF, en otra pestaña. */
export const abrirCotizacion = (id: string) => window.open(`/cotizaciones/${id}?imprimir=1`, '_blank', 'noopener');

/** Guarda el carrito del mesón como cotización, con su vigencia y una nota para el cliente. */
export function GuardarCotizacion({
  cuerpo,
  total,
  totalVenta,
  alCerrar,
  alGuardar,
}: {
  cuerpo: Record<string, unknown>;
  total: number;
  /** El total del carrito: difiere si hay una promoción «lleva 3, paga 2», que no se cotiza. */
  totalVenta: number;
  alCerrar(): void;
  alGuardar(c: Cotizacion): void;
}) {
  const { cotizacionDias } = useParametros();
  const [dias, setDias] = useState(String(cotizacionDias));
  const [nota, setNota] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setEnviando(true);
    setError('');
    try {
      const { data } = await api.post<Cotizacion>('/cotizaciones', { ...cuerpo, validaDias: Number(dias), ...(nota.trim() ? { nota: nota.trim() } : {}) });
      alGuardar(data);
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setEnviando(false);
    }
  };

  return (
    <Modal titulo="Guardar como cotización" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={guardar}>
        <p className="tenue">Los precios de hoy se respetan al venderla mientras esté vigente.</p>
        <div className="cobro-total"><span>Total de la cotización</span><strong>{formatearPesos(total)}</strong></div>
        {total !== totalVenta && (
          <p className="chico">El carrito suma {formatearPesos(totalVenta)}. Las promociones de llevar más y pagar menos («3x2») solo valen al vender: no se cotizan.</p>
        )}
        <div className="campo">
          <label htmlFor="vigencia">Vigencia</label>
          <select id="vigencia" value={dias} onChange={(e) => setDias(e.target.value)}>
            {[...new Set([5, 10, 15, 30, cotizacionDias])].sort((a, b) => a - b).map((d) => <option key={d} value={d}>{d === 1 ? '1 día' : `${d} días`}</option>)}
          </select>
        </div>
        <div className="campo">
          <label htmlFor="nota-cotizacion">Nota para el cliente (opcional)</label>
          <textarea id="nota-cotizacion" rows={2} maxLength={500} value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Por ejemplo: despacho a obra el jueves" />
        </div>
        {error && <div className="aviso aviso-error" role="alert">{error}</div>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar cotización'}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Busca una cotización vigente para venderla desde el mesón. */
export function BuscarCotizacion({ alElegir, alCerrar }: { alElegir(c: Cotizacion): void; alCerrar(): void }) {
  const [numero, setNumero] = useState('');
  const [error, setError] = useState('');
  const vigentes = useQuery({
    queryKey: ['cotizaciones', 'vigentes'],
    queryFn: async () => (await api.get<CotizacionResumen[]>('/cotizaciones', { params: { estado: 'vigente', limite: 20 } })).data,
  });

  const elegir = async (id: string) => {
    setError('');
    try {
      const { data } = await api.get<Cotizacion>(`/cotizaciones/${id}`);
      if (data.vencida) return setError(`La cotización N° ${data.numero} venció el ${fechaDia(data.validaHasta)}: hazla de nuevo con los precios de hoy.`);
      alElegir(data);
    } catch (err) {
      setError(mensajeError(err));
    }
  };
  const buscar = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(numero.replace(/\D/g, ''));
    if (!n) return;
    try {
      const { data } = await api.get<CotizacionResumen[]>('/cotizaciones', { params: { numero: n } });
      if (!data.length) return setError(`No hay una cotización N° ${n}`);
      if (data[0].estado !== 'vigente') return setError(`La cotización N° ${n} ya está ${data[0].estado}`);
      await elegir(data[0].id);
    } catch (err) {
      setError(mensajeError(err));
    }
  };

  return (
    <Modal titulo="Vender una cotización" alCerrar={alCerrar} ancho>
      <form className="fila-entrada" onSubmit={buscar}>
        <div className="campo">
          <label htmlFor="numero-cotizacion">N° de cotización</label>
          <input id="numero-cotizacion" inputMode="numeric" value={numero} onChange={(e) => setNumero(e.target.value)} autoFocus />
        </div>
        <button className="boton primario">Buscar</button>
      </form>
      {error && <div className="aviso aviso-error" role="alert">{error}</div>}
      {vigentes.data && vigentes.data.length > 0 && (
        <ul className="lista-simple">
          {vigentes.data.map((c) => (
            <li key={c.id}>
              <span>
                <strong>N° {c.numero}</strong> · {c.cliente ?? 'Sin cliente'} · {formatearPesos(c.total)}
                <span className={`chico ${c.vencida ? 'texto-peligro' : 'tenue'}`}> · {c.vencida ? 'vencida' : `vence el ${fechaDia(c.validaHasta)}`}</span>
              </span>
              <button className="boton secundario chico" disabled={c.vencida} onClick={() => elegir(c.id)}>Cargar</button>
            </li>
          ))}
        </ul>
      )}
      {vigentes.data?.length === 0 && <p className="tenue">No hay cotizaciones vigentes.</p>}
    </Modal>
  );
}
