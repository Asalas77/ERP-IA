import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../api';
import { useAuth } from '../auth';
import { Aviso } from '../componentes/Campos';
import { IconoCheck } from '../componentes/Iconos';
import { cantidad, nombreRubro, plural, primerNombre, rutVisible } from '../formato';
import { useSucursales } from '../sucursales';
import type { AlertaStock, Miembro } from '../tipos';
import { usePorDecidir } from './aprobaciones/consultas';
import PanelDueno from './reportes/PanelDueno';

interface Paso {
  titulo: string;
  detalle: string;
  hecho: boolean;
  enlace?: string;
  proximamente?: boolean;
}

export default function Inicio() {
  const { yo, puede } = useAuth();
  // Con reportes.ver, el panel del negocio ocupa la parte de arriba: ya trae las alertas de documentos y de stock.
  const conPanel = puede('reportes.ver');
  const sucursales = useSucursales();
  const porDecidir = usePorDecidir();
  const puedeEquipo = puede('usuarios.gestionar');
  const miembros = useQuery({
    queryKey: ['usuarios'],
    queryFn: async () => (await api.get<Miembro[]>('/usuarios')).data,
    enabled: puedeEquipo,
  });
  const productos = useQuery({
    queryKey: ['productos', 'conteo'],
    queryFn: async () => (await api.get<{ total: number }>('/productos', { params: { limite: 1 } })).data.total,
  });
  const alertas = useQuery({
    queryKey: ['alertas-stock'],
    queryFn: async () => (await api.get<AlertaStock[]>('/stock/alertas')).data,
    enabled: puede('stock.ajustar') && !conPanel,
  });
  const alertasDocumentos = useQuery({
    queryKey: ['documentos', 'alertas'],
    queryFn: async () => (await api.get<{ porEmitir: number; rechazados: number }>('/documentos/alertas')).data,
    enabled: puede('documentos.leer') && !conPanel,
  });
  const alertasIntegraciones = useQuery({
    queryKey: ['integraciones', 'alertas'],
    queryFn: async () => (await api.get<{ fallidos: number; pendientes: number }>('/integraciones/alertas')).data,
    enabled: puede('integraciones.gestionar'),
  });
  if (!yo) return null;
  const { empresa } = yo;
  const problemas = alertasDocumentos.data ? alertasDocumentos.data.porEmitir + alertasDocumentos.data.rechazados : 0;
  const nProductos = productos.data ?? 0;

  const nSucursales = sucursales.data?.filter((s) => s.activa).length ?? 0;
  const nCajas = sucursales.data?.flatMap((s) => s.cajas).filter((c) => c.activa).length ?? 0;
  const nPersonas = miembros.data?.filter((m) => m.activa).length ?? 0;

  const pasos: Paso[] = [
    { titulo: 'Crear la empresa', detalle: `${rutVisible(empresa.rut)} · ${nombreRubro(empresa.rubro)}`, hecho: true },
    {
      titulo: 'Revisar sucursales y cajas',
      detalle: sucursales.data ? `${plural(nSucursales, 'sucursal', 'sucursales')} y ${plural(nCajas, 'caja')}` : 'Cargando…',
      hecho: nCajas > 0,
      enlace: '/configuracion/sucursales',
    },
    ...(puedeEquipo
      ? [{
          titulo: 'Sumar a tu equipo',
          detalle: nPersonas > 1 ? `${plural(nPersonas, 'persona')} con acceso` : 'Invita a tus cajeros y encargados',
          hecho: nPersonas > 1,
          enlace: '/configuracion/usuarios',
        }]
      : []),
    {
      titulo: 'Conectar la facturación electrónica',
      detalle: empresa.facturacionActiva ? 'Conectada con API_SII: revisa el certificado y los folios' : 'Datos del emisor, certificado digital y folios del SII',
      hecho: empresa.facturacionActiva,
      enlace: puede('configuracion.editar') ? '/configuracion/facturacion' : undefined,
    },
    {
      titulo: 'Cargar tus productos',
      detalle: nProductos ? `${plural(nProductos, 'producto')} en el catálogo` : 'Uno a uno o desde una planilla de Excel',
      hecho: nProductos > 0,
      enlace: puede('productos.editar') && !nProductos ? '/productos/importar' : '/productos',
    },
  ];
  const hechos = pasos.filter((p) => p.hecho).length;
  const completa = hechos === pasos.length;

  const puestaEnMarcha = (
    <>
      <div className="progreso" role="progressbar" aria-label="Avance de la puesta en marcha" aria-valuemin={0} aria-valuemax={pasos.length} aria-valuenow={hechos}>
        <span style={{ width: `${(hechos / pasos.length) * 100}%` }} />
      </div>
      <ol className="pasos">
        {pasos.map((p) => (
          <li key={p.titulo} className={p.hecho ? 'hecho' : p.proximamente ? 'pronto' : ''}>
            <span className="paso-marca" aria-hidden="true">{p.hecho ? <IconoCheck tam={16} /> : null}</span>
            <div className="paso-texto">
              <strong>{p.titulo}</strong>
              <small>{p.detalle}</small>
            </div>
            {p.proximamente ? (
              <span className="insignia neutra">Próximamente</span>
            ) : p.enlace ? (
              <Link to={p.enlace} className="boton secundario chico">{p.hecho ? 'Revisar' : 'Empezar'}</Link>
            ) : null}
          </li>
        ))}
      </ol>
    </>
  );

  return (
    <div className={`pagina${conPanel ? ' pagina-ancha' : ''}`}>
      <header className={`portada portada-${empresa.rubro}`}>
        <h1>Hola, {primerNombre(yo.usuario.nombre)}</h1>
        <p>
          {empresa.nombreFantasia || empresa.razonSocial} · {nombreRubro(empresa.rubro)} · tu rol: {yo.rol.nombre}
        </p>
      </header>

      {empresa.ambienteSii === 'certificacion' && (
        <Aviso tipo="practica">
          <strong>Modo práctica.</strong> Tu empresa está en puesta en marcha: puedes configurar y practicar, pero los documentos todavía no tienen validez tributaria.
        </Aviso>
      )}

      {porDecidir > 0 && (
        <Aviso tipo="practica">
          {porDecidir === 1 ? 'Una solicitud espera' : `${porDecidir} solicitudes esperan`} tu aprobación. <Link to="/aprobaciones">Revisar</Link>
        </Aviso>
      )}

      {!conPanel && problemas > 0 && (
        <Aviso tipo="error">
          {alertasDocumentos.data!.porEmitir > 0 && `${plural(alertasDocumentos.data!.porEmitir, 'documento')} sin folio hace más de 10 minutos. `}
          {alertasDocumentos.data!.rechazados > 0 && `${plural(alertasDocumentos.data!.rechazados, 'documento rechazado', 'documentos rechazados')} por el SII. `}
          <Link to="/documentos">Revisar documentos</Link>
        </Aviso>
      )}

      {(alertasIntegraciones.data?.fallidos ?? 0) > 0 && (
        <Aviso tipo="error">
          {plural(alertasIntegraciones.data!.fallidos, 'aviso', 'avisos')} a otros sistemas sin entregar hace más de 24 horas.{' '}
          <Link to="/configuracion/integraciones">Revisar integraciones</Link>
        </Aviso>
      )}

      {conPanel ? (
        <>
          <PanelDueno />
          {/* La puesta en marcha queda plegada abajo mientras no esté completa. */}
          {!completa && (
            <details className="tarjeta puesta-plegada">
              <summary>
                Puesta en marcha <span className="tenue chico">· {hechos} de {pasos.length} listos</span>
              </summary>
              {puestaEnMarcha}
            </details>
          )}
        </>
      ) : (
        <section className="tarjeta">
          <div className="tarjeta-encabezado">
            <h2>Puesta en marcha</h2>
            <span className="tenue">{hechos} de {pasos.length} listos</span>
          </div>
          {puestaEnMarcha}
        </section>
      )}

      {!conPanel && alertas.data && alertas.data.length > 0 && (
        <section className="tarjeta">
          <div className="tarjeta-encabezado">
            <h2>Stock bajo el mínimo</h2>
            <span className="tenue">{plural(alertas.data.length, 'producto')}</span>
          </div>
          <ul className="lista-simple">
            {alertas.data.slice(0, 8).map((a) => (
              <li key={a.id}>
                <Link to={`/productos/${a.id}`}>{a.nombre}</Link>
                <span>
                  <strong className="texto-peligro">{cantidad(a.stock, a.unidad)}</strong>
                  <span className="tenue"> de {a.stockMinimo.toLocaleString('es-CL')} mínimo</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
