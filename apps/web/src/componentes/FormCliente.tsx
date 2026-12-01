import { FormEvent, useState } from 'react';
import { api, erroresDeCampos, mensajeError } from '../api';
import type { Cliente } from '../tipos';
import { Aviso, Campo, CampoRut } from './Campos';

/** Crear o completar un cliente. Para facturarle se necesitan giro, dirección y comuna. */
export default function FormCliente({
  cliente,
  rutInicial = '',
  paraFacturar,
  alGuardar,
  alCancelar,
}: {
  cliente?: Cliente;
  rutInicial?: string;
  paraFacturar?: boolean;
  alGuardar(c: Cliente): void;
  alCancelar(): void;
}) {
  const [f, setF] = useState({
    rut: cliente?.rut ?? rutInicial,
    razonSocial: cliente?.razonSocial ?? '',
    giro: cliente?.giro ?? '',
    direccion: cliente?.direccion ?? '',
    comuna: cliente?.comuna ?? '',
    ciudad: cliente?.ciudad ?? '',
    email: cliente?.email ?? '',
    telefono: cliente?.telefono ?? '',
  });
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const cambiar = (p: Partial<typeof f>) => setF({ ...f, ...p });

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setErrores({});
    setError('');
    const { rut: _rut, ...resto } = f;
    const datos = { ...resto, email: resto.email.trim() || null };
    try {
      const { data } = cliente ? await api.patch<Cliente>(`/clientes/${cliente.id}`, datos) : await api.post<Cliente>('/clientes', { ...datos, rut: f.rut });
      alGuardar(data);
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err));
    }
  };

  return (
    <form className="formulario" onSubmit={guardar}>
      <div className="rejilla-2">
        {cliente ? (
          <div className="campo"><span className="etiqueta">RUT</span><strong className="valor-fijo">{f.rut}</strong></div>
        ) : (
          <CampoRut valor={f.rut} alCambiar={(rut) => cambiar({ rut })} error={errores.rut} required />
        )}
        <Campo etiqueta="Razón social o nombre" required minLength={2} maxLength={100} valor={f.razonSocial} alCambiar={(razonSocial) => cambiar({ razonSocial })} error={errores.razonSocial} />
        <Campo etiqueta="Giro" required={paraFacturar} maxLength={40} valor={f.giro} alCambiar={(giro) => cambiar({ giro })} error={errores.giro} />
        <Campo etiqueta="Dirección" required={paraFacturar} maxLength={70} valor={f.direccion} alCambiar={(direccion) => cambiar({ direccion })} error={errores.direccion} />
        <Campo etiqueta="Comuna" required={paraFacturar} maxLength={20} valor={f.comuna} alCambiar={(comuna) => cambiar({ comuna })} error={errores.comuna} />
        <Campo etiqueta="Ciudad" maxLength={20} valor={f.ciudad} alCambiar={(ciudad) => cambiar({ ciudad })} />
        <Campo etiqueta="Correo" type="email" maxLength={80} valor={f.email} alCambiar={(email) => cambiar({ email })} error={errores.email} />
        <Campo etiqueta="Teléfono" maxLength={20} valor={f.telefono} alCambiar={(telefono) => cambiar({ telefono })} />
      </div>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alCancelar}>Cancelar</button>
        <button className="boton primario">{cliente ? 'Guardar cliente' : 'Crear cliente'}</button>
      </div>
    </form>
  );
}
