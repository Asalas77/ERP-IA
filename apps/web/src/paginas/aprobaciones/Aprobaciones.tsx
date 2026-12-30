import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { Paginacion } from '../precios/Paginacion';
import { pedirAprobaciones, usePorDecidir } from './consultas';
import { ListaSolicitudes } from './piezas';
import { CLAVES_TIPO, ESTADOS_APROBACION, TIPOS_APROBACION } from './tipos';

const POR_PAGINA = 30;
const VACIAS: Record<string, string> = {
  por_aprobar: 'No tienes nada por aprobar. Cuando algo te espere, te avisaremos en la campana.',
  mias: 'No has pedido ninguna aprobación.',
  todas: 'Todavía no hay solicitudes.',
};

/** Lo que espera la decisión de esta persona, lo que ella pidió y, para quien configura la empresa, todo. */
export default function Aprobaciones() {
  const { puede } = useAuth();
  const configura = puede('configuracion.editar');
  const porDecidir = usePorDecidir();
  const [parametros, setParametros] = useSearchParams();
  const pestanas: [string, string][] = [['por_aprobar', porDecidir ? `Por aprobar (${porDecidir})` : 'Por aprobar'], ['mias', 'Mis solicitudes'], ...(configura ? [['todas', 'Todas'] as [string, string]] : [])];
  const vista = pestanas.find(([v]) => v === parametros.get('ver'))?.[0] ?? 'por_aprobar';
  const conFiltros = vista !== 'por_aprobar';
  const [estado, tipo] = conFiltros ? [parametros.get('estado') ?? '', parametros.get('tipo') ?? ''] : ['', ''];
  const desde = Number(parametros.get('desde')) || 0;
  const cambiar = (cambios: Record<string, string>) => {
    const p = new URLSearchParams(parametros);
    for (const [clave, valor] of Object.entries({ desde: '', ...cambios })) {
      if (valor) p.set(clave, valor);
      else p.delete(clave);
    }
    setParametros(p, { replace: true });
  };
  const lista = useQuery({
    queryKey: ['aprobaciones', 'lista', vista, estado, tipo, desde],
    queryFn: () => pedirAprobaciones({ vista, estado: estado || undefined, tipo: tipo || undefined, limite: POR_PAGINA, desde }),
    // Al cambiar de pestaña no se muestran las solicitudes de la otra.
    placeholderData: (antes, consulta) => (consulta?.queryKey[2] === vista ? antes : undefined),
    refetchInterval: conFiltros ? false : 60_000,
    staleTime: 0,
  });
  const d = lista.data;

  return (
    <div className="pagina angosta">
      <header className="pagina-encabezado">
        <h1>Aprobaciones</h1>
        <p className="tenue">
          Compras, pedidos, pagos y movimientos que necesitan el visto bueno de alguien más. Nada se hace hasta completar todas las etapas.
          {configura && <> Las reglas se definen en <Link to="/configuracion/aprobaciones">Configuración › Reglas de aprobación</Link>.</>}
        </p>
      </header>
      <div className="segmentos" role="group" aria-label="Qué ver">
        {pestanas.map(([v, texto]) => (
          <button key={v} type="button" aria-pressed={vista === v} className={vista === v ? 'activo' : ''} onClick={() => cambiar({ ver: v === 'por_aprobar' ? '' : v, estado: '', tipo: '' })}>{texto}</button>
        ))}
      </div>
      {conFiltros && (
        <section className="tarjeta filtros">
          <select aria-label="Estado" value={estado} onChange={(e) => cambiar({ estado: e.target.value })}>
            <option value="">Todos los estados</option>
            {Object.entries(ESTADOS_APROBACION).map(([k, v]) => <option key={k} value={k}>{v.texto}</option>)}
          </select>
          <select aria-label="Tipo" value={tipo} onChange={(e) => cambiar({ tipo: e.target.value })}>
            <option value="">Todos los tipos</option>
            {CLAVES_TIPO.map((k) => <option key={k} value={k}>{TIPOS_APROBACION[k].nombre}</option>)}
          </select>
        </section>
      )}
      {lista.error && <Aviso tipo="error">{mensajeError(lista.error)} <button type="button" className="enlace-boton" onClick={() => void lista.refetch()}>Reintentar</button></Aviso>}
      <section className="tarjeta sin-relleno" aria-label="Solicitudes">
        {!d ? (
          !lista.error && <p className="cargando tenue" role="status">Cargando…</p>
        ) : d.datos.length === 0 ? (
          <p className="vacio tenue">{estado || tipo ? 'No hay solicitudes con estos filtros.' : VACIAS[vista]}</p>
        ) : <ListaSolicitudes solicitudes={d.datos} conTipo />}
      </section>
      {d && <Paginacion desde={desde} porPagina={POR_PAGINA} total={d.total} alCambiar={(n) => cambiar({ desde: n ? String(n) : '' })} />}
    </div>
  );
}
