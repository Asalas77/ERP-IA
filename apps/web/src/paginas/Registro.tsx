import { FormEvent, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { esRutValido, LARGO_MINIMO_CLAVE } from '@erpia/dominio';
import { erroresDeCampos, esRutRepetido, mensajeError } from '../api';
import { useAuth } from '../auth';
import { Aviso, Campo } from '../componentes/Campos';
import { aDatosEmpresa, BorradorEmpresa, CamposEmpresa, EMPRESA_VACIA, RutRepetido } from '../componentes/FormEmpresa';
import { RUBROS } from '../formato';
import { useRegistroAbierto } from '../opciones';
import PanelMarca from './PanelMarca';

export default function Registro() {
  const { registrar } = useAuth();
  const registroAbierto = useRegistroAbierto();
  const navegar = useNavigate();
  // Desde la presentación llega el rubro que la persona miraba.
  const elegido = useSearchParams()[0].get('rubro');
  const [empresa, setEmpresa] = useState<BorradorEmpresa>({ ...EMPRESA_VACIA, rubro: RUBROS.find((r) => r.valor === elegido)?.valor ?? '' });
  const [usuario, setUsuario] = useState({ nombre: '', email: '', password: '' });
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [repetido, setRepetido] = useState(false);
  const [ocupado, setOcupado] = useState(false);

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!esRutValido(empresa.rut)) {
      setErrores({ 'empresa.rut': 'Revisa el RUT: el dígito verificador no corresponde' });
      return;
    }
    setOcupado(true);
    setErrores({});
    setRepetido(false);
    try {
      await registrar({ empresa: aDatosEmpresa(empresa), usuario });
      navegar('/');
    } catch (err) {
      if (esRutRepetido(err)) return setRepetido(true);
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err, 'No pudimos crear tu cuenta'));
    } finally {
      setOcupado(false);
    }
  };

  if (registroAbierto === false) return <Navigate to="/login" replace />;

  return (
    <div className="pagina-acceso">
      <PanelMarca />
      <div className="acceso-formulario">
        <form className="tarjeta acceso-tarjeta ancha" onSubmit={enviar} noValidate={false}>
          <h1>Crea tu empresa</h1>
          <p className="tenue">Parte en modo práctica: puedes configurar todo antes de emitir documentos con validez tributaria.</p>

          <h2 className="subtitulo">Tu empresa</h2>
          <CamposEmpresa datos={empresa} alCambiar={(p) => setEmpresa({ ...empresa, ...p })} errores={errores} prefijo="empresa." />

          <h2 className="subtitulo">Tu cuenta</h2>
          <div className="rejilla-2">
            <Campo etiqueta="Tu nombre" autoComplete="name" required minLength={2} valor={usuario.nombre} alCambiar={(nombre) => setUsuario({ ...usuario, nombre })} error={errores['usuario.nombre']} />
            <Campo etiqueta="Correo" type="email" autoComplete="email" required valor={usuario.email} alCambiar={(email) => setUsuario({ ...usuario, email })} error={errores['usuario.email']} />
            <Campo
              etiqueta="Contraseña"
              type="password"
              autoComplete="new-password"
              required
              minLength={LARGO_MINIMO_CLAVE}
              valor={usuario.password}
              alCambiar={(password) => setUsuario({ ...usuario, password })}
              error={errores['usuario.password']}
              ayuda={`Al menos ${LARGO_MINIMO_CLAVE} caracteres. Que no sea tu correo.`}
            />
          </div>

          {repetido && <RutRepetido datos={empresa} alCambiar={(p) => setEmpresa({ ...empresa, ...p })} />}
          {error && <Aviso tipo="error">{error}</Aviso>}
          <button className="boton primario ancho" disabled={ocupado}>
            {ocupado ? 'Creando tu empresa…' : 'Crear empresa'}
          </button>
          <p className="tenue centrado">
            ¿Ya tienes cuenta? <Link to="/login">Inicia sesión</Link>
          </p>
        </form>
      </div>
    </div>
  );
}
