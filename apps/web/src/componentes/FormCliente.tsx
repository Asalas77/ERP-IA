import { FormEvent, useState } from 'react';
import { api, erroresDeCampos, mensajeError } from '../api';
import { useAuth } from '../auth';
import CamposCredito, { cuerpoCredito, datosCreditoIniciales } from '../paginas/cobranza/CamposCredito';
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
  const { puede } = useAuth();
  // Las condiciones de crédito solo las ve y cambia quien puede autorizar crédito; se guardan aparte.
  const conCredito = puede('credito.autorizar');
  const soloCredito = !!cliente && conCredito && !puede('clientes.editar');
  const [credito, setCredito] = useState(datosCreditoIniciales(cliente));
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
      let data: Cliente;
      if (soloCredito) data = cliente;
      else data = (cliente ? await api.patch<Cliente>(`/clientes/${cliente.id}`, datos) : await api.post<Cliente>('/clientes', { ...datos, rut: f.rut })).data;
      if (conCredito) {
        const cuerpo = cuerpoCredito(credito);
        const cambio =
          cuerpo.limiteCredito !== (cliente?.limiteCredito ?? 0) || cuerpo.diasCredito !== (cliente?.diasCredito ?? 30) ||
          cuerpo.bloqueado !== (cliente?.bloqueado ?? false) || (cuerpo.motivoBloqueo ?? null) !== (cliente?.motivoBloqueo ?? null);
        if (cambio) {
          await api.put(`/cobranza/clientes/${data.id}/credito`, cuerpo);
          data = { ...data, ...cuerpo, motivoBloqueo: cuerpo.motivoBloqueo ?? null };
        }
      }
      alGuardar(data);
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err));
    }
  };

  return (
    <form className="formulario" onSubmit={guardar}>
      <fieldset className="sin-borde" disabled={soloCredito}>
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
      </fieldset>
      {conCredito && <CamposCredito valor={credito} alCambiar={setCredito} />}
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alCancelar}>Cancelar</button>
        <button className="boton primario">{cliente ? 'Guardar cliente' : 'Crear cliente'}</button>
      </div>
    </form>
  );
}
