import { useEffect, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../auth';
import { nombreRubro } from '../formato';
import { consultaBandeja } from '../paginas/reportes/Bandeja';
import {
  IconoBalanza,
  IconoCaja,
  IconoCalendario,
  IconoLibro,
  IconoTuerca,
  IconoCarro,
  IconoEmpresa,
  IconoEtiqueta,
  IconoEscudo,
  IconoHistorial,
  IconoInicio,
  IconoMas,
  IconoMenu,
  IconoPlato,
  IconoSubir,
  IconoSucursal,
  IconoUsuarios,
} from './Iconos';

interface ItemMenu {
  a: string;
  texto: string;
  icono: ReactNode;
  /** Si se indica, el ítem solo aparece para quien tiene ese permiso. */
  permiso?: string;
  /** false: también queda marcado en las subpáginas (por ejemplo, el detalle de un producto). */
  exacto?: boolean;
  /** Si se indica, el ítem solo aparece en empresas de esos rubros. */
  rubros?: string[];
  /** La bandeja del contador no depende del rol en la empresa activa, sino de las demás empresas del usuario. */
  bandeja?: boolean;
}

const MENU: { grupo?: string; items: ItemMenu[] }[] = [
  { items: [{ a: '/', texto: 'Inicio', icono: <IconoInicio /> }] },
  {
    grupo: 'Reportes',
    items: [
      { a: '/reportes/indicadores', texto: 'Indicadores', icono: <IconoBalanza />, permiso: 'reportes.ver' },
      { a: '/reportes/margen', texto: 'Margen por producto', icono: <IconoEtiqueta />, permiso: 'reportes.ver' },
      { a: '/reportes/bandeja', texto: 'Bandeja del contador', icono: <IconoHistorial />, bandeja: true },
    ],
  },
  {
    grupo: 'Ventas',
    items: [
      { a: '/pos', texto: 'Punto de venta', icono: <IconoCarro />, permiso: 'ventas.crear' },
      { a: '/cocina', texto: 'Pantalla de cocina', icono: <IconoPlato />, permiso: 'ventas.crear', rubros: ['restaurante'] },
      { a: '/cotizaciones', texto: 'Cotizaciones', icono: <IconoEtiqueta />, permiso: 'ventas.crear', exacto: false, rubros: ['ferreteria'] },
      { a: '/documentos', texto: 'Documentos', icono: <IconoHistorial />, permiso: 'documentos.leer' },
      { a: '/exportaciones', texto: 'Exportaciones', icono: <IconoSubir />, permiso: 'documentos.leer', exacto: false },
      { a: '/clientes', texto: 'Clientes', icono: <IconoUsuarios /> },
    ],
  },
  {
    grupo: 'Compras',
    items: [
      { a: '/compras', texto: 'Documentos de proveedores', icono: <IconoHistorial />, permiso: 'compras.ver', exacto: false },
      { a: '/ordenes-compra', texto: 'Órdenes de compra', icono: <IconoCarro />, permiso: 'compras.ver', exacto: false },
      { a: '/importaciones', texto: 'Importaciones', icono: <IconoCaja />, permiso: 'compras.ver', exacto: false },
      { a: '/cuentas-por-pagar', texto: 'Cuentas por pagar', icono: <IconoCaja />, permiso: 'compras.ver' },
      { a: '/proveedores', texto: 'Proveedores', icono: <IconoEmpresa />, permiso: 'compras.ver' },
    ],
  },
  {
    grupo: 'Producción',
    items: [
      { a: '/recetas', texto: 'Recetas', icono: <IconoPlato />, permiso: 'recetas.ver', exacto: false },
      { a: '/produccion', texto: 'Órdenes de producción', icono: <IconoCaja />, permiso: 'produccion.ver', exacto: false },
      { a: '/produccion/variaciones', texto: 'Estándar contra real', icono: <IconoBalanza />, permiso: 'produccion.ver' },
      { a: '/compras/sugeridas', texto: 'Compras sugeridas', icono: <IconoCarro />, permiso: 'compras.ver' },
    ],
  },
  {
    grupo: 'Tesorería',
    items: [
      { a: '/tesoreria', texto: 'Bancos y cuentas', icono: <IconoCaja />, permiso: 'tesoreria.ver', exacto: false },
      { a: '/tesoreria/flujo', texto: 'Flujo de caja', icono: <IconoCalendario />, permiso: 'tesoreria.ver' },
      { a: '/tesoreria/cheques', texto: 'Cheques', icono: <IconoEtiqueta />, permiso: 'tesoreria.ver' },
      { a: '/tesoreria/rendiciones', texto: 'Caja chica y rendiciones', icono: <IconoHistorial />, permiso: 'tesoreria.ver', exacto: false },
      { a: '/tesoreria/financiamiento', texto: 'Créditos e inversiones', icono: <IconoBalanza />, permiso: 'tesoreria.ver' },
      { a: '/tesoreria/nominas', texto: 'Nóminas de pago', icono: <IconoLibro />, permiso: 'pagos.crear', exacto: false },
    ],
  },
  {
    grupo: 'Cobranza',
    items: [
      { a: '/cobranza', texto: 'Cuentas por cobrar', icono: <IconoCaja />, permiso: 'cobranza.ver', exacto: false },
      { a: '/cobranza/cobros', texto: 'Cobros', icono: <IconoHistorial />, permiso: 'cobranza.ver' },
    ],
  },
  {
    grupo: 'Impuestos',
    items: [
      { a: '/impuestos', texto: 'IVA y PPM (F29)', icono: <IconoCalendario />, permiso: 'impuestos.ver', exacto: false },
      { a: '/impuestos/libros', texto: 'Libros de compras y ventas', icono: <IconoLibro />, permiso: 'impuestos.ver' },
      { a: '/impuestos/rcv', texto: 'Cuadratura con el RCV', icono: <IconoBalanza />, permiso: 'impuestos.ver' },
      { a: '/impuestos/honorarios', texto: 'Boletas de honorarios', icono: <IconoUsuarios />, permiso: 'impuestos.ver' },
      { a: '/impuestos/renta', texto: 'Renta anual', icono: <IconoBalanza />, permiso: 'impuestos.ver' },
      { a: '/impuestos/f22', texto: 'Formulario 22', icono: <IconoCalendario />, permiso: 'impuestos.ver' },
      { a: '/impuestos/dj1879', texto: 'DJ 1879 (honorarios)', icono: <IconoLibro />, permiso: 'impuestos.ver' },
      { a: '/impuestos/configuracion', texto: 'Configuración tributaria', icono: <IconoTuerca />, permiso: 'impuestos.ver' },
    ],
  },
  {
    grupo: 'Contabilidad',
    items: [
      { a: '/contabilidad', texto: 'Resumen', icono: <IconoInicio />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/asientos', texto: 'Asientos', icono: <IconoHistorial />, permiso: 'contabilidad.ver', exacto: false },
      { a: '/contabilidad/diario', texto: 'Libro diario', icono: <IconoLibro />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/mayor', texto: 'Libro mayor', icono: <IconoLibro />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/balance', texto: 'Balance de 8 columnas', icono: <IconoBalanza />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/estados', texto: 'Estados financieros', icono: <IconoLibro />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/cuentas', texto: 'Plan de cuentas', icono: <IconoEtiqueta />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/determinacion', texto: 'Determinación de cuentas', icono: <IconoTuerca />, permiso: 'contabilidad.configurar' },
      { a: '/contabilidad/centros-costo', texto: 'Centros de costo', icono: <IconoSucursal />, permiso: 'contabilidad.configurar' },
      { a: '/contabilidad/cierre', texto: 'Cierre de mes', icono: <IconoCalendario />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/politicas', texto: 'Políticas contables', icono: <IconoEscudo />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/mapeo', texto: 'Mapeo a estados', icono: <IconoTuerca />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/ajustes', texto: 'Ajustes IFRS', icono: <IconoBalanza />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/diferencias-cambio', texto: 'Diferencias de cambio', icono: <IconoBalanza />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/ingresos-diferidos', texto: 'Ingresos diferidos', icono: <IconoCalendario />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/arrendamientos', texto: 'Arrendamientos', icono: <IconoEmpresa />, permiso: 'contabilidad.ver', exacto: false },
      { a: '/contabilidad/indemnizaciones', texto: 'Indemnizaciones', icono: <IconoUsuarios />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/inversiones', texto: 'Inversiones a valor razonable', icono: <IconoBalanza />, permiso: 'contabilidad.ver', exacto: false },
      { a: '/contabilidad/notas', texto: 'Notas a los estados', icono: <IconoLibro />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/hechos-posteriores', texto: 'Hechos posteriores', icono: <IconoCalendario />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/transicion', texto: 'Transición a IFRS', icono: <IconoEscudo />, permiso: 'contabilidad.ver' },
      { a: '/contabilidad/apertura', texto: 'Saldos de apertura', icono: <IconoSubir />, permiso: 'contabilidad.asientos' },
    ],
  },
  {
    grupo: 'Consolidación',
    items: [
      { a: '/consolidacion', texto: 'Grupos de empresas', icono: <IconoEmpresa />, permiso: 'consolidacion.ver', exacto: false },
    ],
  },
  {
    grupo: 'Presupuestos',
    items: [
      { a: '/presupuestos', texto: 'Presupuestos', icono: <IconoCalendario />, permiso: 'presupuestos.ver', exacto: false },
      { a: '/presupuestos/control', texto: 'Real contra presupuesto', icono: <IconoBalanza />, permiso: 'presupuestos.ver' },
    ],
  },
  {
    grupo: 'Activo fijo',
    items: [
      { a: '/activos', texto: 'Activos', icono: <IconoCaja />, permiso: 'contabilidad.ver', exacto: false },
      { a: '/activos/depreciacion', texto: 'Depreciación', icono: <IconoCalendario />, permiso: 'contabilidad.ver' },
      { a: '/activos/clases', texto: 'Clases de activo', icono: <IconoEtiqueta />, permiso: 'contabilidad.ver' },
    ],
  },
  {
    grupo: 'Inventario',
    items: [
      { a: '/productos', texto: 'Productos', icono: <IconoCaja />, exacto: false },
      { a: '/productos/categorias', texto: 'Categorías', icono: <IconoEtiqueta /> },
      { a: '/productos/modificadores', texto: 'Modificadores', icono: <IconoPlato />, rubros: ['restaurante'] },
      { a: '/productos/importar', texto: 'Importar productos', icono: <IconoSubir />, permiso: 'productos.editar' },
    ],
  },
  {
    grupo: 'Configuración',
    items: [
      { a: '/configuracion/empresa', texto: 'Empresa', icono: <IconoEmpresa /> },
      { a: '/configuracion/sucursales', texto: 'Sucursales y cajas', icono: <IconoSucursal /> },
      { a: '/configuracion/monedas', texto: 'Monedas y tipos de cambio', icono: <IconoEtiqueta /> },
      { a: '/configuracion/facturacion', texto: 'Facturación electrónica', icono: <IconoEscudo />, permiso: 'configuracion.editar' },
      { a: '/configuracion/usuarios', texto: 'Usuarios', icono: <IconoUsuarios />, permiso: 'usuarios.gestionar' },
      { a: '/configuracion/roles', texto: 'Roles y permisos', icono: <IconoEscudo />, permiso: 'usuarios.gestionar' },
      { a: '/configuracion/integraciones', texto: 'Integraciones', icono: <IconoTuerca />, permiso: 'integraciones.gestionar' },
      { a: '/configuracion/auditoria', texto: 'Auditoría', icono: <IconoHistorial />, permiso: 'auditoria.ver' },
    ],
  },
];

/**
 * Un ítem que también se marca en sus subpáginas ("Productos", "Bancos y cuentas") no se marca cuando la página tiene
 * su propio ítem más específico (Categorías, Flujo de caja, Cheques…).
 */
const esOtraSeccion = (item: string, ruta: string) =>
  MENU.some((g) => g.items.some((o) => o.a !== item && o.a.startsWith(`${item}/`) && (ruta === o.a || ruta.startsWith(`${o.a}/`))));

export default function Layout() {
  const { yo, puede, cambiarEmpresa, cerrarSesion, cerrarTodasLasSesiones } = useAuth();
  const [menuAbierto, setMenuAbierto] = useState(false);
  const ubicacion = useLocation();
  useEffect(() => setMenuAbierto(false), [ubicacion.pathname]);
  // Con contabilidad.ver en la empresa activa basta; si no, y hay otras empresas, se pregunta a la bandeja (una vez).
  const verContabilidad = puede('contabilidad.ver');
  const bandeja = useQuery({ ...consultaBandeja, enabled: !!yo && !verContabilidad && yo.empresas.length > 1, retry: false });
  const verBandeja = verContabilidad || (bandeja.data?.empresas.length ?? 0) > 0;
  if (!yo) return null;

  const empresa = yo.empresa;
  const enPractica = empresa.ambienteSii === 'certificacion';

  return (
    <div className={`marco${menuAbierto ? ' menu-abierto' : ''}`}>
      <aside className="lateral" aria-label="Menú principal">
        <Link to="/" className="marca">
          <span className="marca-logo" aria-hidden="true">E</span>
          <span>ERP-IA</span>
        </Link>
        <nav>
          {MENU.map((g, i) => {
            const visibles = g.items.filter((it) => (!it.permiso || puede(it.permiso)) && (!it.bandeja || verBandeja) && (!it.rubros || it.rubros.includes(empresa.rubro)));
            if (!visibles.length) return null;
            return (
              <div key={g.grupo ?? i} className="menu-grupo">
                {g.grupo && <div className="menu-titulo">{g.grupo}</div>}
                {visibles.map((it) => (
                  <NavLink key={it.a} to={it.a} end={it.exacto ?? true} className={({ isActive }) => `menu-item${isActive && !(it.exacto === false && esOtraSeccion(it.a, ubicacion.pathname)) ? ' active' : ''}`}>
                    {it.icono}
                    <span>{it.texto}</span>
                  </NavLink>
                ))}
              </div>
            );
          })}
        </nav>
        <div className="lateral-pie">
          <div className="lateral-empresa" title={empresa.razonSocial}>
            <strong>{empresa.nombreFantasia || empresa.razonSocial}</strong>
            <small>{nombreRubro(empresa.rubro)}</small>
          </div>
        </div>
      </aside>

      <div className="principal">
        <header className="barra">
          <button className="boton fantasma solo-movil" onClick={() => setMenuAbierto((v) => !v)} aria-label="Abrir el menú" aria-expanded={menuAbierto}>
            <IconoMenu />
          </button>
          {yo.empresas.length > 1 ? (
            <label className="selector-empresa">
              <span className="visualmente-oculto">Empresa</span>
              <select value={empresa.id} onChange={(e) => cambiarEmpresa(e.target.value)}>
                {yo.empresas.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.nombreFantasia || e.razonSocial}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span className="barra-empresa">{empresa.nombreFantasia || empresa.razonSocial}</span>
          )}
          <Link to="/nueva-empresa" className="boton fantasma chico" title="Crear otra empresa">
            <IconoMas tam={16} />
            <span className="solo-escritorio">Nueva empresa</span>
          </Link>
          {enPractica && (
            <span className="insignia practica" title="La empresa está en puesta en marcha: los documentos no tienen validez tributaria">
              Modo práctica
            </span>
          )}
          <div className="espaciador" />
          {yo.invitacionesPendientes > 0 && (
            <Link to="/invitaciones" className="insignia aviso-invitaciones" title="Otras empresas te invitaron a trabajar con ellas">
              {yo.invitacionesPendientes === 1 ? '1 invitación' : `${yo.invitacionesPendientes} invitaciones`}
            </Link>
          )}
          <details className="menu-usuario">
            <summary>
              <span className="avatar" aria-hidden="true">{yo.usuario.nombre.slice(0, 1).toUpperCase()}</span>
              <span className="solo-escritorio">
                {yo.usuario.nombre} <span className="tenue">· {yo.rol.nombre}</span>
              </span>
            </summary>
            {/* Al elegir un enlace se cierra el menú (un <details> no se cierra solo al navegar). */}
            <div className="menu-usuario-panel" onClick={(e) => (e.target as HTMLElement).closest('a') && e.currentTarget.closest('details')?.removeAttribute('open')}>
              <div className="tenue chico">{yo.usuario.email}</div>
              <Link to="/mi-cuenta" className="boton fantasma">Mi cuenta y contraseña</Link>
              {yo.invitacionesPendientes > 0 && <Link to="/invitaciones" className="boton fantasma">Invitaciones ({yo.invitacionesPendientes})</Link>}
              <button className="boton secundario" onClick={cerrarSesion}>Cerrar sesión</button>
              <button className="boton fantasma" onClick={() => cerrarTodasLasSesiones()}>Cerrar sesión en todos los dispositivos</button>
            </div>
          </details>
        </header>
        <main className="contenido">
          <Outlet />
        </main>
      </div>
      {menuAbierto && <button className="velo" aria-label="Cerrar el menú" onClick={() => setMenuAbierto(false)} />}
    </div>
  );
}
