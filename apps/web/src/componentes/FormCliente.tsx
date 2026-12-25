import { FormEvent, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, erroresDeCampos, mensajeError } from '../api';
import { useAuth } from '../auth';
import CamposCredito, { cuerpoCredito, datosCreditoIniciales } from '../paginas/cobranza/CamposCredito';
import { useTablasAduana } from '../paginas/exportaciones/tipos';
import { SelectorLista } from '../paginas/precios/SelectorLista';
import type { Cliente } from '../tipos';
import { Aviso, Campo, CampoRut } from './Campos';

/** Crear o completar un cliente. Para facturarle se necesitan giro, dirección y comuna. */
export default function FormCliente({
  cliente,
  rutInicial = '',
  paraFacturar,
  extranjeroInicial = false,
  soloExtranjero,
  alGuardar,
  alCancelar,
}: {
  cliente?: Cliente;
  rutInicial?: string;
  paraFacturar?: boolean;
  /** Para crear un cliente extranjero (sin RUT), como en la alta rápida de una exportación. */
  extranjeroInicial?: boolean;
  /** No deja desmarcar «Cliente extranjero». */
  soloExtranjero?: boolean;
  alGuardar(c: Cliente): void;
  alCancelar(): void;
}) {
  const [f, setF] = useState({
    rut: cliente?.rut ?? rutInicial,
    extranjero: cliente?.extranjero ?? extranjeroInicial,
    pais: cliente?.pais ? String(cliente.pais) : '',
    identificadorFiscal: cliente?.identificadorFiscal ?? '',
    razonSocial: cliente?.razonSocial ?? '',
    giro: cliente?.giro ?? '',
    direccion: cliente?.direccion ?? '',
    comuna: cliente?.comuna ?? '',
    ciudad: cliente?.ciudad ?? '',
    email: cliente?.email ?? '',
    telefono: cliente?.telefono ?? '',
    revende: cliente?.revende ?? false,
  });
  const qc = useQueryClient();
  const { puede } = useAuth();
  // Las condiciones de crédito solo las ve y cambia quien puede autorizar crédito; se guardan aparte.
  const conCredito = puede('credito.autorizar');
  const soloCredito = !!cliente && conCredito && !puede('clientes.editar');
  const [credito, setCredito] = useState(datosCreditoIniciales(cliente));
  const [listaPrecioId, setListaPrecioId] = useState(cliente?.listaPrecioId ?? null);
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const cambiar = (p: Partial<typeof f>) => setF({ ...f, ...p });
  // Los países de Aduana (Anexo 51-9) se piden solo para los clientes extranjeros.
  const tablas = useTablasAduana(f.extranjero);
  const exigeDatos = paraFacturar && !f.extranjero;

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setErrores({});
    setError('');
    const { rut: _rut, extranjero, pais, identificadorFiscal, ...resto } = f;
    // Los campos de cliente extranjero solo se envían para los extranjeros: un cliente chileno se guarda igual que antes.
    const datosExtranjero = extranjero ? { pais: Number(pais), identificadorFiscal: identificadorFiscal.trim() || null } : {};
    const datos = { ...resto, email: resto.email.trim() || null, ...datosExtranjero, ...(listaPrecioId !== (cliente?.listaPrecioId ?? null) ? { listaPrecioId } : {}) };
    try {
      let data: Cliente;
      if (soloCredito) data = cliente;
      else if (cliente) data = (await api.patch<Cliente>(`/clientes/${cliente.id}`, datos)).data;
      else data = (await api.post<Cliente>('/clientes', extranjero ? { ...datos, extranjero: true } : { ...datos, rut: f.rut })).data;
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
      // Su lista de precios o si revende cambian lo que se le cobra.
      if (cliente) void qc.invalidateQueries({ queryKey: ['precios'] });
      alGuardar(data);
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err));
    }
  };

  return (
    <form className="formulario" onSubmit={guardar}>
      <fieldset className="sin-borde" disabled={soloCredito}>
      {!cliente && !soloExtranjero && (
        <label className="casilla">
          <input type="checkbox" checked={f.extranjero} onChange={(e) => cambiar({ extranjero: e.target.checked })} />
          <span>Cliente extranjero<small className="tenue"> (sin RUT: se le emiten facturas de exportación)</small></span>
        </label>
      )}
      <div className="rejilla-2">
        {f.extranjero ? (
          <>
            <label className="campo">
              <span className="etiqueta">País</span>
              <select value={f.pais} onChange={(e) => cambiar({ pais: e.target.value })} required aria-invalid={errores.pais ? true : undefined}>
                <option value="" disabled>{tablas.isLoading ? 'Cargando países…' : 'Elige el país…'}</option>
                {tablas.data?.paises.map((p) => <option key={p.codigo} value={p.codigo}>{p.nombre}</option>)}
                {f.pais && !tablas.data && <option value={f.pais}>{cliente?.paisNombre ?? f.pais}</option>}
              </select>
              {errores.pais ? <small className="campo-error">{errores.pais}</small> : tablas.error ? <small className="campo-error">{mensajeError(tablas.error)}</small> : null}
            </label>
            <Campo
              etiqueta="Identificador fiscal"
              maxLength={20}
              valor={f.identificadorFiscal}
              alCambiar={(identificadorFiscal) => cambiar({ identificadorFiscal })}
              error={errores.identificadorFiscal}
              ayuda="El número tributario del cliente en su país (EIN, VAT, CUIT…). Va en la factura de exportación."
            />
          </>
        ) : cliente ? (
          <div className="campo"><span className="etiqueta">RUT</span><strong className="valor-fijo">{f.rut}</strong></div>
        ) : (
          <CampoRut valor={f.rut ?? ''} alCambiar={(rut) => cambiar({ rut })} error={errores.rut} required />
        )}
        <Campo etiqueta="Razón social o nombre" required minLength={2} maxLength={100} valor={f.razonSocial} alCambiar={(razonSocial) => cambiar({ razonSocial })} error={errores.razonSocial} />
        <Campo etiqueta="Giro" required={exigeDatos} maxLength={40} valor={f.giro} alCambiar={(giro) => cambiar({ giro })} error={errores.giro} />
        <Campo etiqueta="Dirección" required={exigeDatos} maxLength={70} valor={f.direccion} alCambiar={(direccion) => cambiar({ direccion })} error={errores.direccion} />
        <Campo etiqueta={f.extranjero ? 'Comuna o estado' : 'Comuna'} required={exigeDatos} maxLength={20} valor={f.comuna} alCambiar={(comuna) => cambiar({ comuna })} error={errores.comuna} />
        <Campo etiqueta="Ciudad" maxLength={20} valor={f.ciudad} alCambiar={(ciudad) => cambiar({ ciudad })} />
        <Campo etiqueta="Correo" type="email" maxLength={80} valor={f.email} alCambiar={(email) => cambiar({ email })} error={errores.email} />
        <Campo etiqueta="Teléfono" maxLength={20} valor={f.telefono} alCambiar={(telefono) => cambiar({ telefono })} />
        <SelectorLista valor={listaPrecioId} alCambiar={setListaPrecioId} sinLista="La de la sucursal" ayuda="Los precios que se le cobran al elegirlo en la caja." error={errores.listaPrecioId} />
      </div>
      {!f.extranjero && (
        <label className="casilla">
          <input type="checkbox" checked={f.revende} onChange={(e) => cambiar({ revende: e.target.checked })} />
          <span>Compra para revender<small className="tenue"> (su factura de bebidas lleva el impuesto adicional, ILA)</small></span>
        </label>
      )}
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
