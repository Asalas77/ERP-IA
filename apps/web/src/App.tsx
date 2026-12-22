import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth';
import Layout from './componentes/Layout';
import Inicio from './paginas/Inicio';
import Login from './paginas/Login';
import NuevaEmpresa from './paginas/NuevaEmpresa';
import Registro from './paginas/Registro';
import Cocina from './paginas/pos/Cocina';
import Pos from './paginas/pos/Pos';
import Categorias from './paginas/productos/Categorias';
import Importar from './paginas/productos/Importar';
import Modificadores from './paginas/productos/Modificadores';
import Producto from './paginas/productos/Producto';
import Productos from './paginas/productos/Productos';
import ConfigAuditoria from './paginas/config/Auditoria';
import ConfigEmpresa from './paginas/config/Empresa';
import ConfigFacturacion from './paginas/config/Facturacion';
import ConfigIntegraciones from './paginas/config/Integraciones';
import ConfigMonedas from './paginas/config/Monedas';
import Clientes from './paginas/ventas/Clientes';
import Cotizacion from './paginas/ventas/Cotizacion';
import Cotizaciones from './paginas/ventas/Cotizaciones';
import Documentos from './paginas/ventas/Documentos';
import Compra from './paginas/compras/Compra';
import Compras from './paginas/compras/Compras';
import CuentasPorPagar from './paginas/compras/CuentasPorPagar';
import NuevaCompra from './paginas/compras/NuevaCompra';
import Orden from './paginas/compras/Orden';
import Ordenes from './paginas/compras/Ordenes';
import Proveedores from './paginas/compras/Proveedores';
import ComprasSugeridas from './paginas/produccion/ComprasSugeridas';
import OrdenProduccion from './paginas/produccion/OrdenProduccion';
import OrdenesProduccion from './paginas/produccion/OrdenesProduccion';
import Receta from './paginas/produccion/Receta';
import Recetas from './paginas/produccion/Recetas';
import Variaciones from './paginas/produccion/Variaciones';
import Importacion from './paginas/importaciones/Importacion';
import Importaciones from './paginas/importaciones/Importaciones';
import Exportacion from './paginas/exportaciones/Exportacion';
import Exportaciones from './paginas/exportaciones/Exportaciones';
import NuevaExportacion from './paginas/exportaciones/NuevaExportacion';
import Apertura from './paginas/contabilidad/Apertura';
import Asiento from './paginas/contabilidad/Asiento';
import Asientos from './paginas/contabilidad/Asientos';
import Balance from './paginas/contabilidad/Balance';
import CentrosCosto from './paginas/contabilidad/CentrosCosto';
import Cuentas from './paginas/contabilidad/Cuentas';
import Determinacion from './paginas/contabilidad/Determinacion';
import Diario from './paginas/contabilidad/Diario';
import Mayor from './paginas/contabilidad/Mayor';
import NuevoAsiento from './paginas/contabilidad/NuevoAsiento';
import Cierre from './paginas/contabilidad/Cierre';
import Estados from './paginas/contabilidad/Estados';
import Mapeo from './paginas/contabilidad/Mapeo';
import Politicas from './paginas/contabilidad/Politicas';
import Ajustes from './paginas/contabilidad/Ajustes';
import DiferenciasCambio from './paginas/contabilidad/DiferenciasCambio';
import IngresosDiferidos from './paginas/contabilidad/IngresosDiferidos';
import Notas from './paginas/contabilidad/Notas';
import Transicion from './paginas/contabilidad/Transicion';
import Arrendamiento from './paginas/ifrs/Arrendamiento';
import Arrendamientos from './paginas/ifrs/Arrendamientos';
import HechosPosteriores from './paginas/ifrs/HechosPosteriores';
import Indemnizaciones from './paginas/ifrs/Indemnizaciones';
import Inversion from './paginas/ifrs/Inversion';
import Inversiones from './paginas/ifrs/Inversiones';
import GrupoConsolidacion from './paginas/consolidacion/Grupo';
import GruposConsolidacion from './paginas/consolidacion/Grupos';
import Activo from './paginas/activos/Activo';
import Activos from './paginas/activos/Activos';
import ClasesActivo from './paginas/activos/Clases';
import Depreciacion from './paginas/activos/Depreciacion';
import Presupuesto from './paginas/presupuestos/Presupuesto';
import Presupuestos from './paginas/presupuestos/Presupuestos';
import RealContraPresupuesto from './paginas/presupuestos/Control';
import ResumenContable from './paginas/contabilidad/Resumen';
import Banco from './paginas/tesoreria/Banco';
import Cheques from './paginas/tesoreria/Cheques';
import Conciliacion from './paginas/tesoreria/Conciliacion';
import Financiamiento from './paginas/tesoreria/Financiamiento';
import Flujo from './paginas/tesoreria/Flujo';
import Nomina from './paginas/tesoreria/Nomina';
import Nominas from './paginas/tesoreria/Nominas';
import Rendicion from './paginas/tesoreria/Rendicion';
import Rendiciones from './paginas/tesoreria/Rendiciones';
import Tesoreria from './paginas/tesoreria/Tesoreria';
import Cobros from './paginas/cobranza/Cobros';
import CuentasPorCobrar from './paginas/cobranza/CuentasPorCobrar';
import FichaCliente from './paginas/cobranza/FichaCliente';
import ConfigTributaria from './paginas/impuestos/Configuracion';
import Dj1879 from './paginas/impuestos/Dj1879';
import F22 from './paginas/impuestos/F22';
import F29 from './paginas/impuestos/F29';
import F29Lista from './paginas/impuestos/F29Lista';
import Honorarios from './paginas/impuestos/Honorarios';
import LibrosImpuestos from './paginas/impuestos/Libros';
import Rcv from './paginas/impuestos/Rcv';
import Renta from './paginas/impuestos/Renta';
import Bandeja from './paginas/reportes/Bandeja';
import Indicadores from './paginas/reportes/Indicadores';
import Margen from './paginas/reportes/Margen';
import ConfigRoles from './paginas/config/Roles';
import ConfigSucursales from './paginas/config/Sucursales';
import ConfigUsuarios from './paginas/config/Usuarios';
import CambioObligatorio from './paginas/cuenta/CambioObligatorio';
import Invitaciones from './paginas/cuenta/Invitaciones';
import MiCuenta from './paginas/cuenta/MiCuenta';

export default function App() {
  const { yo, cargando, puede } = useAuth();
  if (cargando) return <div className="pantalla-carga" role="status">Cargando…</div>;

  if (!yo) {
    return (
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/registro" element={<Registro />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  // Con una contraseña temporal, la única pantalla es la de cambiarla (la API tampoco atiende nada más).
  if (yo.usuario.debeCambiarClave) return <CambioObligatorio />;

  return (
    <Routes>
      {/* El POS ocupa toda la pantalla, sin el menú lateral. */}
      {puede('ventas.crear') && <Route path="pos" element={<Pos />} />}
      {puede('ventas.crear') && <Route path="cocina" element={<Cocina />} />}
      <Route element={<Layout />}>
        <Route index element={<Inicio />} />
        <Route path="nueva-empresa" element={<NuevaEmpresa />} />
        <Route path="mi-cuenta" element={<MiCuenta />} />
        <Route path="invitaciones" element={<Invitaciones />} />
        {puede('reportes.ver') && <Route path="reportes/indicadores" element={<Indicadores />} />}
        {puede('reportes.ver') && <Route path="reportes/margen" element={<Margen />} />}
        {/* La bandeja solo exige sesión: la API filtra las empresas donde el rol tiene contabilidad.ver. */}
        <Route path="reportes/bandeja" element={<Bandeja />} />
        <Route path="productos" element={<Productos />} />
        <Route path="productos/categorias" element={<Categorias />} />
        <Route path="productos/modificadores" element={<Modificadores />} />
        {puede('productos.editar') && <Route path="productos/nuevo" element={<Producto />} />}
        {puede('productos.editar') && <Route path="productos/importar" element={<Importar />} />}
        <Route path="productos/:id" element={<Producto />} />
        <Route path="clientes" element={<Clientes />} />
        {puede('ventas.crear') && <Route path="cotizaciones" element={<Cotizaciones />} />}
        {puede('ventas.crear') && <Route path="cotizaciones/:id" element={<Cotizacion />} />}
        {puede('documentos.leer') && <Route path="documentos" element={<Documentos />} />}
        {puede('documentos.leer') && <Route path="exportaciones" element={<Exportaciones />} />}
        {puede('ventas.crear') && <Route path="exportaciones/nueva" element={<NuevaExportacion />} />}
        {puede('documentos.leer') && <Route path="exportaciones/:id" element={<Exportacion />} />}
        {puede('compras.ver') && <Route path="compras" element={<Compras />} />}
        {puede('compras.editar') && <Route path="compras/nueva" element={<NuevaCompra />} />}
        {/* «sugeridas» es una ruta fija: React Router la prefiere a «compras/:id». */}
        {puede('compras.ver') && <Route path="compras/sugeridas" element={<ComprasSugeridas />} />}
        {puede('compras.ver') && <Route path="compras/:id" element={<Compra />} />}
        {puede('compras.ver') && <Route path="proveedores" element={<Proveedores />} />}
        {puede('compras.ver') && <Route path="ordenes-compra" element={<Ordenes />} />}
        {puede('compras.ver') && <Route path="ordenes-compra/:id" element={<Orden />} />}
        {puede('compras.ver') && <Route path="cuentas-por-pagar" element={<CuentasPorPagar />} />}
        {puede('compras.ver') && <Route path="importaciones" element={<Importaciones />} />}
        {puede('compras.ver') && <Route path="importaciones/:id" element={<Importacion />} />}
        {puede('recetas.ver') && <Route path="recetas" element={<Recetas />} />}
        {puede('recetas.editar') && <Route path="recetas/nueva" element={<Receta />} />}
        {puede('recetas.ver') && <Route path="recetas/:productoId" element={<Receta />} />}
        {puede('produccion.ver') && <Route path="produccion" element={<OrdenesProduccion />} />}
        {puede('produccion.ver') && <Route path="produccion/variaciones" element={<Variaciones />} />}
        {puede('produccion.ver') && <Route path="produccion/:id" element={<OrdenProduccion />} />}
        {puede('contabilidad.ver') && <Route path="contabilidad" element={<ResumenContable />} />}
        {puede('contabilidad.ver') && <Route path="contabilidad/asientos" element={<Asientos />} />}
        {puede('contabilidad.asientos') && <Route path="contabilidad/asientos/nuevo" element={<NuevoAsiento />} />}
        {puede('contabilidad.ver') && <Route path="contabilidad/asientos/:id" element={<Asiento />} />}
        {puede('contabilidad.ver') && <Route path="contabilidad/diario" element={<Diario />} />}
        {puede('contabilidad.ver') && <Route path="contabilidad/mayor" element={<Mayor />} />}
        {puede('contabilidad.ver') && <Route path="contabilidad/balance" element={<Balance />} />}
        {puede('contabilidad.ver') && <Route path="contabilidad/cuentas" element={<Cuentas />} />}
        {puede('contabilidad.configurar') && <Route path="contabilidad/determinacion" element={<Determinacion />} />}
        {puede('contabilidad.configurar') && <Route path="contabilidad/centros-costo" element={<CentrosCosto />} />}
        {puede('contabilidad.ver') && <Route path="contabilidad/cierre" element={<Cierre />} />}
        {/* «Períodos» pasó a ser la página de cierre de mes. */}
        {puede('contabilidad.ver') && <Route path="contabilidad/periodos" element={<Navigate to="/contabilidad/cierre" replace />} />}
        {puede('contabilidad.ver') && <Route path="contabilidad/estados" element={<Estados />} />}
        {puede('contabilidad.ver') && <Route path="contabilidad/politicas" element={<Politicas />} />}
        {puede('contabilidad.ver') && <Route path="contabilidad/mapeo" element={<Mapeo />} />}
        {puede('contabilidad.ver') && <Route path="contabilidad/ajustes" element={<Ajustes />} />}
        {puede('contabilidad.ver') && <Route path="contabilidad/diferencias-cambio" element={<DiferenciasCambio />} />}
        {puede('contabilidad.ver') && <Route path="contabilidad/ingresos-diferidos" element={<IngresosDiferidos />} />}
        {puede('contabilidad.ver') && <Route path="contabilidad/notas" element={<Notas />} />}
        {puede('contabilidad.ver') && <Route path="contabilidad/transicion" element={<Transicion />} />}
        {puede('contabilidad.ver') && <Route path="contabilidad/arrendamientos" element={<Arrendamientos />} />}
        {puede('contabilidad.ver') && <Route path="contabilidad/arrendamientos/:id" element={<Arrendamiento />} />}
        {puede('contabilidad.ver') && <Route path="contabilidad/indemnizaciones" element={<Indemnizaciones />} />}
        {puede('contabilidad.ver') && <Route path="contabilidad/inversiones" element={<Inversiones />} />}
        {puede('contabilidad.ver') && <Route path="contabilidad/inversiones/:id" element={<Inversion />} />}
        {puede('contabilidad.ver') && <Route path="contabilidad/hechos-posteriores" element={<HechosPosteriores />} />}
        {puede('consolidacion.ver') && <Route path="consolidacion" element={<GruposConsolidacion />} />}
        {puede('consolidacion.ver') && <Route path="consolidacion/:id" element={<GrupoConsolidacion />} />}
        {puede('presupuestos.ver') && <Route path="presupuestos" element={<Presupuestos />} />}
        {/* «control» va antes que «:id» solo por claridad: React Router ya prefiere la ruta fija. */}
        {puede('presupuestos.ver') && <Route path="presupuestos/control" element={<RealContraPresupuesto />} />}
        {puede('presupuestos.ver') && <Route path="presupuestos/:id" element={<Presupuesto />} />}
        {puede('contabilidad.ver') && <Route path="activos" element={<Activos />} />}
        {puede('contabilidad.ver') && <Route path="activos/depreciacion" element={<Depreciacion />} />}
        {puede('contabilidad.ver') && <Route path="activos/clases" element={<ClasesActivo />} />}
        {puede('contabilidad.ver') && <Route path="activos/:id" element={<Activo />} />}
        {puede('contabilidad.asientos') && <Route path="contabilidad/apertura" element={<Apertura />} />}
        {puede('tesoreria.ver') && <Route path="tesoreria" element={<Tesoreria />} />}
        {puede('tesoreria.ver') && <Route path="tesoreria/cuentas/:id" element={<Banco />} />}
        {puede('tesoreria.ver') && <Route path="tesoreria/cuentas/:id/conciliacion" element={<Conciliacion />} />}
        {puede('tesoreria.ver') && <Route path="tesoreria/cheques" element={<Cheques />} />}
        {puede('tesoreria.ver') && <Route path="tesoreria/rendiciones" element={<Rendiciones />} />}
        {puede('tesoreria.ver') && <Route path="tesoreria/rendiciones/:id" element={<Rendicion />} />}
        {puede('tesoreria.ver') && <Route path="tesoreria/financiamiento" element={<Financiamiento />} />}
        {puede('tesoreria.ver') && <Route path="tesoreria/flujo" element={<Flujo />} />}
        {(puede('pagos.crear') || puede('nominas.aprobar')) && <Route path="tesoreria/nominas" element={<Nominas />} />}
        {(puede('pagos.crear') || puede('nominas.aprobar')) && <Route path="tesoreria/nominas/:id" element={<Nomina />} />}
        {puede('cobranza.ver') && <Route path="cobranza" element={<CuentasPorCobrar />} />}
        {puede('cobranza.ver') && <Route path="cobranza/clientes/:id" element={<FichaCliente />} />}
        {puede('cobranza.ver') && <Route path="cobranza/cobros" element={<Cobros />} />}
        {puede('impuestos.ver') && <Route path="impuestos" element={<F29Lista />} />}
        {puede('impuestos.ver') && <Route path="impuestos/f29/:periodo" element={<F29 />} />}
        {puede('impuestos.ver') && <Route path="impuestos/libros" element={<LibrosImpuestos />} />}
        {puede('impuestos.ver') && <Route path="impuestos/rcv" element={<Rcv />} />}
        {puede('impuestos.ver') && <Route path="impuestos/honorarios" element={<Honorarios />} />}
        {puede('impuestos.ver') && <Route path="impuestos/renta" element={<Renta />} />}
        {puede('impuestos.ver') && <Route path="impuestos/f22" element={<F22 />} />}
        {puede('impuestos.ver') && <Route path="impuestos/dj1879" element={<Dj1879 />} />}
        {puede('impuestos.ver') && <Route path="impuestos/configuracion" element={<ConfigTributaria />} />}
        {puede('configuracion.editar') && <Route path="configuracion/facturacion" element={<ConfigFacturacion />} />}
        <Route path="configuracion/empresa" element={<ConfigEmpresa />} />
        <Route path="configuracion/sucursales" element={<ConfigSucursales />} />
        {/* Los tipos de cambio se leen con sesión; editarlos exige configurar la contabilidad. */}
        <Route path="configuracion/monedas" element={<ConfigMonedas />} />
        <Route path="config/monedas" element={<Navigate to="/configuracion/monedas" replace />} />
        {puede('usuarios.gestionar') && <Route path="configuracion/usuarios" element={<ConfigUsuarios />} />}
        {puede('usuarios.gestionar') && <Route path="configuracion/roles" element={<ConfigRoles />} />}
        {puede('auditoria.ver') && <Route path="configuracion/auditoria" element={<ConfigAuditoria />} />}
        {puede('integraciones.gestionar') && <Route path="configuracion/integraciones" element={<ConfigIntegraciones />} />}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
