import { useInfiniteQuery } from '@tanstack/react-query';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { fechaHora } from '../../formato';
import type { EntradaAuditoria } from '../../tipos';

const ACCIONES: Record<string, string> = {
  crear: 'Creó',
  editar: 'Editó',
  eliminar: 'Eliminó',
  invitar: 'Sumó a',
  editar_acceso: 'Cambió el acceso de',
  iniciar_sesion: 'Inició sesión',
  adjuntar: 'Adjuntó un archivo a',
  quitar_adjunto: 'Eliminó un archivo de',
  cerrar_sesiones: 'Cerró todas sus sesiones',
  cambiar_clave: 'Cambió su contraseña',
  recuperar_clave: 'Recuperó su contraseña por correo',
  restablecer_clave: 'Restableció la contraseña de',
  aceptar_invitacion: 'Aceptó la invitación',
  rechazar_invitacion: 'Rechazó la invitación',
  tasa_guardada: 'Guardó una tasa de',
  tasa_quitada: 'Quitó una tasa de',
  enviar: 'Envió',
  reintentar: 'Volvió a enviar',
  configurar: 'Configuró',
  editar_avisos: 'Cambió los avisos de cobranza de',
  editar_marca: 'Cambió los datos de los documentos de',
  cambiar_logo: 'Cambió el logo de',
  quitar_logo: 'Quitó el logo de',
  rotar_secreto: 'Cambió el secreto de',
  revocar: 'Revocó',
  pausar: 'Pausó',
  reanudar: 'Reanudó',
  reenviar: 'Reenvió los avisos de',
};
const ENTIDADES: Record<string, string> = {
  empresa: 'la empresa', usuario: 'un usuario', rol: 'un rol', sucursal: 'una sucursal', caja: 'una caja',
  uso_anticipo_cliente: 'un uso de saldo a favor', uso_anticipo_proveedor: 'un uso de anticipo a proveedor', devolucion_proveedor: 'una devolución a proveedor',
  compra: 'una compra', orden_compra: 'una orden de compra', proveedor: 'un proveedor', cliente: 'un cliente', pedido: 'un pedido', asiento: 'un asiento', activo: 'un activo fijo', campo_propio: 'un campo propio', impuesto: 'un impuesto', parametros: 'los parámetros',
  correo: 'un correo', correos: 'los correos', avisos_cobranza: 'avisos de cobranza',
  conexion_integracion: 'una conexión con otro sistema', llave_integracion: 'una llave de integración', suscripcion_webhook: 'un webhook',
};

/** Lo que la persona hace con su propia cuenta: la frase ya está completa. */
const SOBRE_SI = new Set(['iniciar_sesion', 'cerrar_sesiones', 'cambiar_clave', 'recuperar_clave', 'aceptar_invitacion', 'rechazar_invitacion']);

function descripcion(e: EntradaAuditoria): string {
  if (SOBRE_SI.has(e.accion)) return ACCIONES[e.accion];
  return `${ACCIONES[e.accion] ?? e.accion} ${ENTIDADES[e.entidad] ?? e.entidad}`;
}

const valor = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : Array.isArray(v) ? v.join(', ') : String(v));

/** Resumen legible de los cambios: "giro: — → Comercio" o "rubro: minimarket". */
function detalle(cambios: Record<string, unknown>): string {
  return Object.entries(cambios)
    .map(([campo, v]) => {
      if (v && typeof v === 'object' && 'antes' in v && 'despues' in v) {
        const d = v as { antes: unknown; despues: unknown };
        return `${campo}: ${valor(d.antes)} → ${valor(d.despues)}`;
      }
      return `${campo}: ${valor(v)}`;
    })
    .join(' · ');
}

interface Pagina {
  datos: EntradaAuditoria[];
  siguiente: string | null;
}

export default function ConfigAuditoria() {
  const consulta = useInfiniteQuery({
    queryKey: ['auditoria'],
    queryFn: async ({ pageParam }) =>
      (await api.get<Pagina>('/auditoria', { params: { limite: 50, ...(pageParam ? { antesDe: pageParam } : {}) } })).data,
    initialPageParam: null as string | null,
    getNextPageParam: (ultima) => ultima.siguiente,
  });
  const entradas = consulta.data?.pages.flatMap((p) => p.datos) ?? [];

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>Auditoría</h1>
        <p className="tenue">Quién hizo qué, cuándo y desde dónde. Estos registros no se pueden editar ni borrar.</p>
      </header>
      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      <section className="tarjeta sin-relleno">
        <table className="tabla">
          <thead>
            <tr>
              <th scope="col">Cuándo</th>
              <th scope="col">Quién</th>
              <th scope="col">Qué pasó</th>
              <th scope="col" className="solo-escritorio">Detalle</th>
            </tr>
          </thead>
          <tbody>
            {entradas.map((e) => (
              <tr key={e.id}>
                <td className="tenue sin-salto">{fechaHora(e.creadoEn)}</td>
                <td>{e.actor?.nombre ?? 'Sistema'}</td>
                <td>{descripcion(e)}</td>
                <td className="solo-escritorio tenue chico" title={e.ip ? `Desde ${e.ip}` : undefined}>{detalle(e.cambios)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {consulta.hasNextPage && (
        <div className="acciones">
          <button className="boton secundario" disabled={consulta.isFetchingNextPage} onClick={() => consulta.fetchNextPage()}>
            {consulta.isFetchingNextPage ? 'Cargando…' : 'Ver más'}
          </button>
        </div>
      )}
    </div>
  );
}
