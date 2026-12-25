import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { formatearPesos } from '@erpia/dominio';
import { useAuth } from '../auth';
import { fechaHora, plural, textoPedido } from '../formato';
import Modal from '../paginas/pos/Modal';
import { equipoPreparado } from './almacen';
import { comandasImpresas, faltaComanda, referencia, reintentar, subir, useVentasPorSubir, vigilarCola } from './cola';
import { useCorte } from './red';
import ImpresionComandas from '../paginas/pos/ImpresionComandas';
import type { VentaPorSubir } from './cola';

const UN_DIA = 24 * 3_600_000;
/** Lo que el equipo muestra desde una copia durante el corte: al volver se pide de nuevo. */
const COPIADAS = ['yo', 'sucursales', 'pos-caja', 'pos-catalogo', 'precios', 'categorias', 'modificadores'];

/** Sube las ventas pendientes mientras haya una sesión, esté abierto el punto de venta o cualquier otra página. */
export function SubirVentas() {
  const { yo } = useAuth();
  const qc = useQueryClient();
  const corte = useCorte();
  const empresaId = yo?.empresa.id;
  useEffect(() => (empresaId ? vigilarCola(empresaId, () => qc.invalidateQueries({ queryKey: ['pos-caja'] })) : undefined), [empresaId, qc]);
  const [hubo, setHubo] = useState(false);
  useEffect(() => {
    if (corte) return setHubo(true);
    if (!hubo) return;
    setHubo(false);
    COPIADAS.forEach((clave) => qc.invalidateQueries({ queryKey: [clave] }));
  }, [corte, hubo, qc]);
  return null;
}

/** «Sin conexión · 12 ventas por subir». No se ve si hay conexión y no queda nada por subir. */
export default function Franja() {
  const { yo } = useAuth();
  const corte = useCorte();
  const { ventas, detenida } = useVentasPorSubir(yo?.empresa.id);
  const [abierta, setAbierta] = useState(false);
  const [subiendo, setSubiendo] = useState(false);
  const [imprimiendo, setImprimiendo] = useState<VentaPorSubir | null>(null);
  const sinComanda = ventas.filter(faltaComanda).length;
  const conError = ventas.filter((v) => v.error).length;
  if (!yo || (!ventas.length && !(corte && equipoPreparado()))) return null;

  const antigua = ventas.length > 0 && Date.now() - Date.parse(ventas[0].cuerpo.ocurridaEn) > UN_DIA;
  const intentar = async () => {
    setSubiendo(true);
    await subir(yo.empresa.id).catch(() => 0);
    setSubiendo(false);
  };

  const imprimir = (v: VentaPorSubir) => {
    setImprimiendo(v);
    setTimeout(() => {
      window.print();
      setImprimiendo(null);
      void comandasImpresas(v.id);
    }, 50);
  };

  return (
    <>
      {imprimiendo && <ImpresionComandas comandas={imprimiendo.comandas!} />}
      <div className={`franja-conexion${conError || sinComanda || antigua || detenida ? ' alerta' : ''}`} role="status">
        <span>
          <strong>{corte ? 'Sin conexión' : 'Con conexión'}</strong>
          {ventas.length > 0 ? ` · ${plural(ventas.length, 'venta')} por subir` : ' · puedes seguir vendiendo'}
          {sinComanda > 0 && ` · ${plural(sinComanda, 'pedido')} sin imprimir su comanda`}
          {conError > 0 && ` · ${conError} con problemas`}
          {antigua && ' · la más antigua lleva más de un día: conecta este equipo cuanto antes'}
          {detenida && ` · ${detenida}`}
        </span>
        {ventas.length > 0 && <button type="button" className="boton secundario chico" onClick={() => setAbierta(true)}>Ver</button>}
      </div>
      {abierta && (
        <Modal titulo="Ventas por subir" alCerrar={() => setAbierta(false)} ancho>
          <div className="formulario">
            <p className="tenue">
              {ventas.length
                ? 'Están guardadas solo en este equipo. Suben solas al volver la conexión: hasta entonces no borres los datos del navegador.'
                : 'Ya subieron todas.'}
            </p>
            <ul className="lista-simple franja-ventas">
              {ventas.map((v) => (
                <li key={v.id}>
                  <span>
                    <strong>{v.cuerpo.pedido ? `Pedido ${textoPedido(v.cuerpo.pedido.numero, v.cuerpo.pedido.serie)}` : referencia(v.id)}</strong> · {fechaHora(v.cuerpo.ocurridaEn)} · {v.caja} · {formatearPesos(v.cuerpo.total)}
                    {faltaComanda(v) && <span className="campo-error"> La cocina todavía no lo tiene.</span>}
                    {v.error && <span className="campo-error"> {v.error}</span>}
                  </span>
                  {!!v.comandas?.length && <button type="button" className={`boton ${faltaComanda(v) ? 'primario' : 'secundario'} chico`} onClick={() => imprimir(v)}>{faltaComanda(v) ? 'Imprimir comandas' : 'Reimprimir comandas'}</button>}
                  {v.error && <button type="button" className="boton secundario chico" disabled={corte} onClick={() => void reintentar(v.id)}>Reintentar</button>}
                </li>
              ))}
            </ul>
            <div className="acciones">
              {ventas.length > conError && !corte && <button type="button" className="boton secundario" disabled={subiendo} onClick={intentar}>{subiendo ? 'Subiendo…' : 'Subir ahora'}</button>}
              <button type="button" className="boton primario" onClick={() => setAbierta(false)}>Cerrar</button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
