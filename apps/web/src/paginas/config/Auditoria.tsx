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
  cancelar_invitacion: 'Canceló una invitación a',
  reutilizacion_token_refresco: 'Se cerró su sesión por seguridad: un acceso se usó dos veces',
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
  activar_segundo_factor: 'Activó su segundo factor',
  desactivar_segundo_factor: 'Desactivó su segundo factor',
  regenerar_respaldos: 'Generó códigos de respaldo nuevos',
  usar_respaldo: 'Entró con un código de respaldo',
  confiar_equipo: 'Marcó un equipo como de confianza',
  olvidar_equipos: 'Olvidó sus equipos de confianza',
  quitar_segundo_factor: 'Quitó el segundo factor de',
  solicitar: 'Pidió',
  aprobar: 'Aprobó',
  rechazar: 'Rechazó',
  cancelar: 'Canceló',
  completar: 'Completó',
  crear_rango: 'Creó por rango',
  crear_desde_textos: 'Creó desde las fichas',
  mover: 'Movió',
  contar: 'Contó',
  ubicacion_habitual: 'Cambió la ubicación habitual de',
  cambiar_reposicion: 'Cambió la reposición de',
  cambiar_alternativos: 'Cambió los alternativos de',
  borrar: 'Eliminó',
  tomar: 'Empezó',
  preparar: 'Anotó en',
  lista: 'Terminó',
  bulto: 'Pesó un bulto de',
  anular: 'Anuló',
  despachar: 'Despachó',
  abrir: 'Abrió', abrir_mesa: 'Abrió la mesa de', aceptar: 'Aceptó', acreditar: 'Acreditó', actualizar: 'Actualizó',
  actualizar_indicadores: 'Actualizó los indicadores de', acuse_recibo: 'Acusó recibo de', adjudicar: 'Adjudicó', agregar_ajuste: 'Agregó un ajuste a',
  anotar_respuesta: 'Anotó una respuesta en', anotar_series: 'Anotó números de serie en', anticipo_manual: 'Cambió a mano el anticipo de',
  anulada: 'Anuló', anular_pedido_mesa: 'Anuló un pedido de mesa de', apertura: 'Registró la apertura de', aplicar: 'Aplicó', asignar: 'Asignó',
  atender: 'Atendió', autorizar_credito: 'Autorizó el crédito de', baja: 'Dio de baja', bloquear_pin: 'Se bloqueó el PIN de', calcular: 'Calculó',
  cambiar_estado: 'Cambió el estado de', cambiar_precios: 'Cambió los precios de', cambio_masivo_precios: 'Cambió precios en bloque en',
  castigar: 'Castigó', ceder: 'Cedió', cerrar: 'Cerró', cobrar_mesa_sin: 'Cerró una mesa sin cobrar en', conciliar_manual: 'Concilió a mano',
  conectar_facturacion: 'Conectó la facturación de', configurar_indicadores: 'Configuró los indicadores de',
  configurar_mesas: 'Configuró las mesas de', confirmar: 'Confirmó', conflicto_integracion: 'Otro sistema chocó con', consultar: 'Consultó',
  contabilizar: 'Contabilizó', conteo: 'Contó', ajuste: 'Ajustó', ingreso: 'Ingresó mercadería en', merma: 'Anotó una merma en', costear: 'Costeó', crear_mesas: 'Creó mesas en', credito: 'Cambió el crédito de',
  depositar: 'Depositó', desactivar: 'Desactivó', activar: 'Activó', deshacer: 'Deshizo', desvincular: 'Desvinculó', devolver: 'Devolvió',
  editar_configuracion_tributaria: 'Cambió la configuración tributaria de', editar_datos_tributarios: 'Cambió los datos tributarios de',
  editar_lineas: 'Editó las líneas de', editar_miembros: 'Cambió los miembros de', emitir: 'Emitió', entregada: 'Entregó', entregar: 'Entregó',
  enviar_a_caja: 'Envió a la caja', exportacion: 'Exportó', facturar: 'Facturó', fijar_pin: 'Creó o cambió el PIN de', generar: 'Generó',
  guardar: 'Guardó', ignorar: 'Ignoró', ila_manual: 'Cambió a mano el impuesto adicional de', importar: 'Importó',
  importar_cartola: 'Importó una cartola en', ingresar_series: 'Ingresó números de serie de', iniciar: 'Inició', insumos: 'Cambió los insumos de',
  intereses_mora: 'Cobró intereses por mora en', liberar_mesa: 'Liberó la mesa de', mover_mesa: 'Cambió de mesa',
  pagada_por_deudor: 'Anotó que el deudor pagó', pagar: 'Pagó', anular_pago: 'Anuló un pago de', pagar_cuota: 'Pagó una cuota de', pago_din: 'Pagó los derechos de',
  planificar: 'Planificó', presentar: 'Presentó', proporcion_manual: 'Cambió a mano la proporción de IVA de', protestar: 'Protestó', quitar: 'Quitó',
  quitar_ajuste: 'Quitó un ajuste de', quitar_pin: 'Quitó el PIN de', reabrir: 'Reabrió', recalcular: 'Recalculó', recibida: 'Recibió',
  recibir: 'Recibió', reclamar: 'Reclamó', recontabilizar: 'Recontabilizó', rectificar: 'Rectificó', registrar: 'Registró',
  remanente_manual: 'Cambió a mano el remanente de', rendir: 'Rindió', rescatar: 'Rescató', retirar_de_caja: 'Retiró de la caja', reversar: 'Reversó',
  revisar_sin_conexion: 'Revisó sin conexión', saldos_registros: 'Cambió los saldos de los registros de', subir_caf: 'Subió folios de',
  subir_certificado: 'Subió el certificado de', subir_sin_conexion: 'Subió sin conexión', terminar: 'Terminó', tomar_mesa: 'Tomó la mesa de',
  uso_iva: 'Cambió el uso del IVA de', ver: 'Vio', vincular: 'Vinculó', pedir: 'Pidió', ejecutar: 'Se completó', fallar: 'No se pudo completar',
};
const ENTIDADES: Record<string, string> = {
  empresa: 'la empresa', usuario: 'un usuario', rol: 'un rol', sucursal: 'una sucursal', caja: 'una caja',
  uso_anticipo_cliente: 'un uso de saldo a favor', uso_anticipo_proveedor: 'un uso de anticipo a proveedor', devolucion_proveedor: 'una devolución a proveedor',
  compra: 'una compra', orden_compra: 'una orden de compra', proveedor: 'un proveedor', cliente: 'un cliente', pedido: 'un pedido', asiento: 'un asiento', activo: 'un activo fijo', campo_propio: 'un campo propio', impuesto: 'un impuesto', flujo_aprobacion: 'una regla de aprobación', contrato: 'un contrato', recurrente: 'una recurrencia', solicitud_compra: 'una solicitud de compra', cotizacion_compra: 'una cotización a proveedores', contacto: 'un contacto', cliente_direccion: 'una dirección de cliente', aprobacion: 'una solicitud de aprobación', parametros: 'los parámetros',
  correo: 'un correo', correos: 'los correos', avisos_cobranza: 'avisos de cobranza',
  ubicacion: 'una ubicación', pronostico: 'un pronóstico', preparacion: 'una preparación', producto: 'un producto',
  conexion_integracion: 'una conexión con otro sistema', llave_integracion: 'una llave de integración', suscripcion_webhook: 'un webhook',
  activo_revision: 'una revisión de activo fijo', ajustes_ifrs: 'los ajustes IFRS', ajustes_parametros: 'los parámetros de ajustes IFRS',
  alerta_propia: 'una alerta', arrendamiento: 'un arrendamiento', asiento_recurrente: 'un asiento recurrente', asistente: 'el asistente',
  autorizacion: 'una autorización', categoria: 'una categoría', centro_costo: 'un centro de costo', cesion: 'una cesión de factura',
  cheque: 'un cheque', clase_activo: 'una clase de activo fijo', cobro: 'un cobro', conciliacion: 'una conciliación', contabilidad: 'la contabilidad',
  cotizacion: 'una cotización', credito_bancario: 'un crédito bancario', cuenta_tesoreria: 'una cuenta de tesorería', declaracion: 'una declaración',
  depreciacion: 'la depreciación', despacho: 'una guía de despacho', determinacion_cuentas: 'la determinación de cuentas',
  determinacion_renta: 'la determinación de renta', diferencias_cambio: 'las diferencias de cambio', dimension: 'una dimensión',
  dimension_valor: 'un valor de dimensión', ejercicio: 'un ejercicio', eliminacion_manual: 'una eliminación manual',
  garantia_envase: 'una garantía de envase', grupo_consolidacion: 'un grupo de empresas', grupo_modificadores: 'un grupo de modificadores',
  hecho_posterior: 'un hecho posterior', hechos_posteriores_revision: 'la revisión de hechos posteriores', honorarios: 'los honorarios',
  importacion: 'una importación', indemnizacion_supuestos: 'los supuestos de indemnización',
  indemnizacion_trabajador: 'la indemnización de un trabajador', ingreso_diferido: 'un ingreso diferido', inversion: 'una inversión',
  inversion_valorizacion: 'la valorización de una inversión', ipc: 'el IPC', libro_electronico: 'un libro electrónico',
  lista_precios: 'una lista de precios', lote: 'un lote', mapeo_eeff: 'el mapeo de los estados financieros',
  matriz_deterioro: 'la matriz de deterioro', mesa: 'una mesa', modificador: 'un modificador', movimiento_banco: 'un movimiento de banco',
  nomina_pago: 'una nómina de pago', nota_eeff: 'una nota de los estados financieros', notas_eeff: 'las notas de los estados financieros',
  orden_produccion: 'una orden de producción', orden_servicio: 'una orden de servicio', pago_proveedor: 'un pago a proveedor',
  periodo: 'un mes contable', politica_contable: 'una política contable', presupuesto: 'un presupuesto', promocion: 'una promoción',
  propina: 'una propina', rcv: 'el registro de compras y ventas', receta: 'una receta', reembolso_anticipo: 'un reembolso de anticipo',
  rendicion: 'una rendición', reporte_medida: 'un reporte a medida', serie: 'un número de serie', socios: 'los socios', stock: 'el stock', sueldos: 'los sueldos',
  tipos_cambio: 'los tipos de cambio', transicion_ifrs: 'la transición a IFRS', traslado: 'un traslado', traspaso_tesoreria: 'un traspaso',
  tratamiento_tributario: 'un tratamiento tributario', turno: 'un turno de caja', utm: 'la UTM', vacaciones_base: 'la base de vacaciones',
  venta: 'una venta', vnr_manual: 'un valor neto realizable',
};

/** Lo que la persona hace con su propia cuenta: la frase ya está completa. */
const SOBRE_SI = new Set(['iniciar_sesion', 'cerrar_sesiones', 'cambiar_clave', 'recuperar_clave', 'aceptar_invitacion', 'rechazar_invitacion', 'activar_segundo_factor', 'desactivar_segundo_factor', 'regenerar_respaldos', 'usar_respaldo', 'reutilizacion_token_refresco', 'confiar_equipo', 'olvidar_equipos']);

function descripcion(e: EntradaAuditoria): string {
  if (SOBRE_SI.has(e.accion)) return ACCIONES[e.accion];
  // «Volvió a enviar» es de los correos: una aprobación que falló se vuelve a intentar.
  if (e.accion === 'reintentar' && e.entidad === 'aprobacion') return 'Volvió a intentar una solicitud de aprobación';
  return `${ACCIONES[e.accion] ?? e.accion} ${ENTIDADES[e.entidad] ?? e.entidad}`;
}

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const esId = (v: unknown) => typeof v === 'string' && ID.test(v);

/** Los códigos internos no le dicen nada a la persona, y una lista de fichas se resume en cuántas son. */
function valor(v: unknown): string {
  if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) return '—';
  if (typeof v === 'boolean') return v ? 'sí' : 'no';
  if (Array.isArray(v)) return v.some((x) => esId(x) || (x && typeof x === 'object')) ? `${v.length} en la lista` : v.join(', ');
  if (typeof v === 'object') return Object.entries(v).filter(([, x]) => !esId(x)).map(([k, x]) => `${k} ${valor(x)}`).join(', ') || '—';
  return String(v);
}

/** Resumen legible de los cambios: "giro: — → Comercio" o "rubro: minimarket". */
function detalle(cambios: Record<string, unknown>): string {
  return Object.entries(cambios)
    .filter(([, v]) => !esId(v))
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
