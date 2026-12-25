import { FormEvent, useState } from 'react';
import { useNavigate } from 'react-router';
import { esRutValido } from '@erpia/dominio';
import { erroresDeCampos, esRutRepetido, mensajeError } from '../api';
import { useAuth } from '../auth';
import { Aviso } from '../componentes/Campos';
import { aDatosEmpresa, BorradorEmpresa, CamposEmpresa, EMPRESA_VACIA, RutRepetido } from '../componentes/FormEmpresa';

/** Otra empresa (otro RUT) para el mismo usuario, que queda como su dueño. */
export default function NuevaEmpresa() {
  const { crearEmpresa } = useAuth();
  const navegar = useNavigate();
  const [empresa, setEmpresa] = useState<BorradorEmpresa>(EMPRESA_VACIA);
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [repetido, setRepetido] = useState(false);
  const [ocupado, setOcupado] = useState(false);

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!esRutValido(empresa.rut)) {
      setErrores({ rut: 'Revisa el RUT: el dígito verificador no corresponde' });
      return;
    }
    setOcupado(true);
    setErrores({});
    setRepetido(false);
    try {
      await crearEmpresa(aDatosEmpresa(empresa));
      navegar('/');
    } catch (err) {
      if (esRutRepetido(err)) return setRepetido(true);
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err, 'No pudimos crear la empresa'));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <div className="pagina angosta">
      <header className="pagina-encabezado">
        <h1>Nueva empresa</h1>
        <p className="tenue">Útil si tienes otro RUT, por ejemplo una botillería separada de tu minimarket. Quedarás como su dueño y podrás cambiar de empresa desde la barra superior.</p>
      </header>
      <form className="tarjeta" onSubmit={enviar}>
        <CamposEmpresa datos={empresa} alCambiar={(p) => setEmpresa({ ...empresa, ...p })} errores={errores} />
        {repetido && <RutRepetido datos={empresa} alCambiar={(p) => setEmpresa({ ...empresa, ...p })} />}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={() => navegar(-1)}>Cancelar</button>
          <button className="boton primario" disabled={ocupado}>{ocupado ? 'Creando…' : 'Crear empresa'}</button>
        </div>
      </form>
    </div>
  );
}
