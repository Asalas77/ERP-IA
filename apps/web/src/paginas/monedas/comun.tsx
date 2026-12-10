import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { esPesos, fechaDia, leerDecimalMoneda, MONEDAS_RESPALDO, textoTipoCambio } from '../../formato';
import { FUENTES_TIPO_CAMBIO, type RespuestaMonedas, type TipoCambioVigente } from './tipos';

/** Catálogo de monedas de la API (con el de respaldo mientras carga). */
export function useMonedas() {
  const consulta = useQuery({ queryKey: ['monedas'], queryFn: async () => (await api.get<RespuestaMonedas>('/monedas')).data, staleTime: 5 * 60_000 });
  return { ...consulta, monedas: consulta.data?.monedas ?? MONEDAS_RESPALDO };
}

/** Tipo de cambio vigente de una moneda a una fecha (el de esa fecha o el último anterior). No consulta en pesos. */
export function useTipoCambioVigente(moneda: string | null | undefined, fecha: string) {
  return useQuery({
    queryKey: ['tipos-cambio', 'vigente', moneda, fecha],
    queryFn: async () => (await api.get<TipoCambioVigente>('/tipos-cambio/vigente', { params: { moneda, fecha } })).data,
    enabled: !esPesos(moneda) && /^\d{4}-\d{2}-\d{2}$/.test(fecha),
    retry: false,
    staleTime: 60_000,
  });
}

/**
 * Campo del tipo de cambio: se propone el vigente a la fecha (con su fecha y fuente) y la persona puede cambiarlo.
 * Devuelve el valor elegido por `alCambiar` (NaN si no hay uno válido).
 */
export function CampoTipoCambio({ moneda, fecha, etiqueta = 'Tipo de cambio', alCambiar }: { moneda: string; fecha: string; etiqueta?: string; alCambiar(valor: number): void }) {
  const vigente = useTipoCambioVigente(moneda, fecha);
  const [texto, setTexto] = useState('');
  const [manual, setManual] = useState(false);
  const sugerido = vigente.data?.valor;

  // Al cambiar la moneda o la fecha se vuelve a proponer el vigente, salvo que la persona lo haya escrito a mano.
  useEffect(() => {
    if (!manual) setTexto(sugerido ? String(sugerido).replace('.', ',') : '');
  }, [sugerido, manual]);
  // Se avisa solo cuando cambia el texto: alCambiar suele ser un setState y no hace falta como dependencia.
  useEffect(() => {
    alCambiar(leerDecimalMoneda(texto));
  }, [texto]);

  const fuente = vigente.data?.fuente ? FUENTES_TIPO_CAMBIO[vigente.data.fuente]?.texto : null;
  const ayuda = vigente.isLoading
    ? 'Buscando el tipo de cambio vigente…'
    : vigente.data
      ? `${manual && leerDecimalMoneda(texto) !== sugerido ? `Cambiado a mano; el vigente es ${textoTipoCambio(vigente.data.valor)}` : 'Vigente'} del ${fechaDia(vigente.data.fecha.slice(0, 10))}${fuente ? ` (${fuente})` : ''}.`
      : undefined;

  return (
    <div>
      <Campo
        etiqueta={`${etiqueta} (pesos por ${moneda === 'CLF' ? 'UF' : moneda})`}
        inputMode="decimal"
        valor={texto}
        alCambiar={(v) => { setTexto(v); setManual(true); }}
        required
        ayuda={ayuda}
        error={texto && !(leerDecimalMoneda(texto) > 0) ? 'Indica un número mayor que cero' : undefined}
      />
      {manual && sugerido !== undefined && leerDecimalMoneda(texto) !== sugerido && (
        <button type="button" className="boton fantasma chico" onClick={() => setManual(false)}>Usar el vigente</button>
      )}
      {vigente.data?.advertencia && <Aviso tipo="practica">{vigente.data.advertencia}</Aviso>}
      {vigente.error && (
        <Aviso tipo="practica">{mensajeError(vigente.error)} <Link to={`/configuracion/monedas?moneda=${moneda}`}>Ir a Monedas</Link></Aviso>
      )}
    </div>
  );
}
