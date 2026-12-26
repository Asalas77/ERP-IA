import { FormEvent, useState } from 'react';
import { esRutValido } from '@erpia/dominio';
import { api, erroresDeCampos, esRutRepetido, mensajeError, type Tokens } from '../api';
import { type AccesoSinEmpresa, useAuth } from '../auth';
import { Aviso } from '../componentes/Campos';
import { aDatosEmpresa, BorradorEmpresa, CamposEmpresa, EMPRESA_VACIA, RutRepetido } from '../componentes/FormEmpresa';

/** Quien se identificó y no tiene ninguna empresa activa: acepta una invitación o crea la suya, y entra. */
export default function SinEmpresa({ acceso, alSalir }: { acceso: AccesoSinEmpresa; alSalir(): void }) {
  const { entrarCon } = useAuth();
  const [invitaciones, setInvitaciones] = useState(acceso.invitaciones);
  const [creando, setCreando] = useState(false);
  const [empresa, setEmpresa] = useState<BorradorEmpresa>(EMPRESA_VACIA);
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [repetido, setRepetido] = useState(false);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const { pase } = acceso;

  const responder = async (id: string, aceptar: boolean) => {
    setError('');
    setOcupado(true);
    try {
      const ruta = `/auth/sin-empresa/invitaciones/${id}`;
      if (aceptar) await entrarCon((await api.post<Tokens>(`${ruta}/aceptar`, { pase })).data);
      else setInvitaciones((await api.post<Pick<AccesoSinEmpresa, 'invitaciones'>>(`${ruta}/rechazar`, { pase })).data.invitaciones);
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setOcupado(false);
    }
  };

  const crear = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setRepetido(false);
    if (!esRutValido(empresa.rut)) return setErrores({ 'empresa.rut': 'Revisa el RUT: el dígito verificador no corresponde' });
    setErrores({});
    setOcupado(true);
    try {
      await entrarCon((await api.post<Tokens>('/auth/sin-empresa/empresa', { pase, empresa: aDatosEmpresa(empresa) })).data);
    } catch (err) {
      if (esRutRepetido(err)) return setRepetido(true);
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err, 'No pudimos crear la empresa'));
    } finally {
      setOcupado(false);
    }
  };

  if (creando) {
    return (
      <form className="tarjeta acceso-tarjeta ancha" onSubmit={crear}>
        <h1>Crea tu empresa</h1>
        <CamposEmpresa datos={empresa} alCambiar={(p) => setEmpresa({ ...empresa, ...p })} errores={errores} prefijo="empresa." />
        {repetido && <RutRepetido datos={empresa} alCambiar={(p) => setEmpresa({ ...empresa, ...p })} />}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={() => { setCreando(false); setError(''); }}>Volver</button>
          <button className="boton primario" disabled={ocupado}>{ocupado ? 'Creando…' : 'Crear empresa'}</button>
        </div>
      </form>
    );
  }

  return (
    <div className="tarjeta acceso-tarjeta">
      <h1>{invitaciones.length ? 'Tienes invitaciones' : 'No tienes empresas activas'}</h1>
      <p className="tenue">
        {invitaciones.length
          ? 'Acepta la de la empresa donde trabajas para entrar. Si no reconoces una, recházala.'
          : 'Si trabajas en una empresa que usa ERP-IA, pide a su administrador que te invite o que active tu acceso.'}
      </p>
      {invitaciones.length > 0 && (
        <ul className="lista-simple">
          {invitaciones.map((i) => (
            <li key={i.id}>
              <span>
                <strong>{i.empresa}</strong>
                <span className="tenue"> · {i.rol}{i.invitadoPor && ` · te invitó ${i.invitadoPor}`}</span>
              </span>
              <span className="acciones">
                <button type="button" className="boton primario chico" disabled={ocupado} aria-label={`Aceptar la invitación de ${i.empresa}`} onClick={() => responder(i.id, true)}>Aceptar</button>
                <button type="button" className="boton fantasma chico" disabled={ocupado} aria-label={`Rechazar la invitación de ${i.empresa}`} onClick={() => responder(i.id, false)}>Rechazar</button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {error && <Aviso tipo="error">{error}</Aviso>}
      <button type="button" className="boton secundario ancho" onClick={() => { setCreando(true); setError(''); }}>Crear mi propia empresa</button>
      <p className="tenue centrado"><button type="button" className="enlace-boton" onClick={alSalir}>Salir</button></p>
    </div>
  );
}
