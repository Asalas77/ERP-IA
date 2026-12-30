import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { plural } from '../../formato';
import Conexiones from '../integraciones/Conexiones';
import Llaves from '../integraciones/Llaves';
import type { Resumen } from '../integraciones/tipos';
import Webhooks, { consultaSuscripciones } from '../integraciones/Webhooks';

const PESTANAS = [['', 'Conexiones'], ['webhooks', 'Webhooks'], ['llaves', 'Llaves']] as const;

/** /configuracion/integraciones: conexiones con otros sistemas, webhooks a cualquier dirección y llaves de la API. */
export default function ConfigIntegraciones() {
  const [parametros, setParametros] = useSearchParams();
  const ver = PESTANAS.find(([v]) => v === parametros.get('ver'))?.[0] ?? '';
  const irA = (v: string) => setParametros(v ? { ver: v } : {}, { replace: true });
  const resumen = useQuery({ queryKey: ['integraciones'], queryFn: async () => (await api.get<Resumen>('/integraciones')).data });
  const r = resumen.data;
  // El aviso de que un webhook se pausó llega a esta página: que se vea aunque se abra en otra pestaña.
  const enWebhooks = useQuery(consultaSuscripciones).data?.filter((s) => s.fallidos > 0).length ?? 0;

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>Integraciones</h1>
        <p className="tenue">Conecta ERP-IA con otros sistemas: tu tienda en línea, tu CRM o un programa propio.</p>
      </header>
      <div className="segmentos pestanas" role="tablist" aria-label="Integraciones">
        {PESTANAS.map(([v, texto]) => (
          <button key={v} type="button" role="tab" id={`pestana-${v || 'conexiones'}`} aria-controls="panel-integraciones" aria-selected={ver === v} className={ver === v ? 'activo' : ''} onClick={() => irA(v)}>{texto}</button>
        ))}
      </div>
      <div id="panel-integraciones" role="tabpanel" aria-labelledby={`pestana-${ver || 'conexiones'}`} className="panel-integraciones">
        {ver !== 'webhooks' && enWebhooks > 0 && (
          <Aviso tipo="error">{plural(enWebhooks, 'webhook tiene', 'webhooks tienen')} avisos sin entregar. <button type="button" className="enlace-boton" onClick={() => irA('webhooks')}>Revisar webhooks</button></Aviso>
        )}
        {ver === 'webhooks' ? <Webhooks /> : resumen.error ? (
          <Aviso tipo="error">{mensajeError(resumen.error)} <button type="button" className="enlace-boton" onClick={() => void resumen.refetch()}>Reintentar</button></Aviso>
        ) : !r ? (
          <p className="tenue" role="status">Cargando…</p>
        ) : ver === 'llaves' ? <Llaves llaves={r.llaves} /> : <Conexiones conexiones={r.conexiones} />}
      </div>
    </div>
  );
}
