import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth';
import Layout from './componentes/Layout';
import Inicio from './paginas/Inicio';
import Login from './paginas/Login';
import NuevaEmpresa from './paginas/NuevaEmpresa';
import Registro from './paginas/Registro';
import ConfigAuditoria from './paginas/config/Auditoria';
import ConfigEmpresa from './paginas/config/Empresa';
import ConfigRoles from './paginas/config/Roles';
import ConfigSucursales from './paginas/config/Sucursales';
import ConfigUsuarios from './paginas/config/Usuarios';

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

  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Inicio />} />
        <Route path="nueva-empresa" element={<NuevaEmpresa />} />
        <Route path="configuracion/empresa" element={<ConfigEmpresa />} />
        <Route path="configuracion/sucursales" element={<ConfigSucursales />} />
        {puede('usuarios.gestionar') && <Route path="configuracion/usuarios" element={<ConfigUsuarios />} />}
        {puede('usuarios.gestionar') && <Route path="configuracion/roles" element={<ConfigRoles />} />}
        {puede('auditoria.ver') && <Route path="configuracion/auditoria" element={<ConfigAuditoria />} />}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
