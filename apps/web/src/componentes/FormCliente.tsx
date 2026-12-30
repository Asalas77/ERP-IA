import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatearPesos } from '@erpia/dominio';
import { api, erroresDeCampos, mensajeError } from '../api';
import { useAuth } from '../auth';
import CamposCredito, { cuerpoCredito, datosCreditoIniciales } from '../paginas/cobranza/CamposCredito';
import { useTablasAduana } from '../paginas/exportaciones/tipos';
import { SelectorLista, useListasPrecios } from '../paginas/precios/SelectorLista';
import type { Cliente } from '../tipos';
import { Aviso, Campo, CampoRut } from './Campos';
import { type AvisoFicha, FichaRecargada, JUNTADA, useGuardarFicha, useRehacer } from './EdicionSimultanea';

interface Props {
  cliente?: Cliente;
  rutInicial?: string;
  paraFacturar?: boolean;
  /** Para crear un cliente extranjero (sin RUT), como en la alta rápida de una exportación. */
  extranjeroInicial?: boolean;
  /** No deja desmarcar «Cliente extranjero». */
  soloExtranjero?: boolean;
  alGuardar(c: Cliente): void;
  alCancelar(): void;
}

/** Crear o completar un cliente. Para facturarle se necesitan giro, dirección y comuna. */
export default function FormCliente(props: Props) {
  // Si otra persona lo cambió, el formulario se vuelve a armar con la ficha vigente.
  const [vigente, setVigente] = useState<Cliente | null>(null);
  const { vuelta, aviso, rehacer } = useRehacer();
  const alRehacer = (cliente: Cliente, por: AvisoFicha) => {
    setVigente(cliente);
    rehacer(por);
  };
  return <Formulario key={vuelta} {...props} cliente={vigente ?? props.cliente} aviso={aviso} alRehacer={alRehacer} />;
}

function Formulario({
  cliente,
  rutInicial = '',
  paraFacturar,
  extranjeroInicial = false,
  soloExtranjero,
  aviso,
  alGuardar,
  alRehacer,
  alCancelar,
}: Props & { aviso: AvisoFicha | null; alRehacer(c: Cliente, por: AvisoFicha): void }) {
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
  const guardarFicha = useGuardarFicha();
  // La ficha con que se llenó el formulario, o la que dejó el último guardado.
  const [abierta, setAbierta] = useState(cliente);
  const listas = useListasPrecios().data;
  // Las condiciones de crédito solo las ve y cambia quien puede autorizar crédito; se guardan aparte.
  const conCredito = puede('credito.autorizar');
  const soloCredito = !!cliente && conCredito && !puede('clientes.editar');
  const [credito, setCredito] = useState(datosCreditoIniciales(cliente));
  const [listaPrecioId, setListaPrecioId] = useState(cliente?.listaPrecioId ?? null);
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const cambiar = (p: Partial<typeof f>) => setF({ ...f, ...p });
  // Los países de Aduana (Anexo 51-9) se piden solo para los clientes extranjeros.
  const tablas = useTablasAduana(f.extranjero);
  const exigeDatos = paraFacturar && !f.extranjero;
  const nombreLista = (id: string | null | undefined) => (id ? { id, nombre: listas?.find((l) => l.id === id)?.nombre ?? 'Otra lista' } : null);

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (ocupado) return;
    setErrores({});
    setError('');
    setOcupado(true);
    const cambioLista = listaPrecioId !== (abierta?.listaPrecioId ?? null);
    const { rut: _rut, extranjero, pais, identificadorFiscal, ...resto } = f;
    // Los campos de cliente extranjero solo se envían para los extranjeros: un cliente chileno se guarda igual que antes.
    const datosExtranjero = extranjero ? { pais: Number(pais), identificadorFiscal: identificadorFiscal.trim() || null } : {};
    const datos = { ...resto, email: resto.email.trim() || null, ...datosExtranjero, ...(cambioLista ? { listaPrecioId } : {}) };
    const creditoDe = (c: Cliente | undefined) => cuerpoCredito(datosCreditoIniciales(c));
    const [suCredito, miCredito] = [creditoDe(abierta), conCredito ? cuerpoCredito(credito) : creditoDe(abierta)];
    const cambio = {
      limite: miCredito.limiteCredito !== suCredito.limiteCredito, dias: miCredito.diasCredito !== suCredito.diasCredito,
      bloqueo: miCredito.bloqueado !== suCredito.bloqueado || miCredito.motivoBloqueo !== suCredito.motivoBloqueo,
    };
    try {
      let data: Cliente;
      let encima = false;
      if (soloCredito) data = (await api.get<Cliente>(`/clientes/${cliente.id}`)).data;
      else if (cliente) {
        const nombrePais = (codigo: number | null | undefined) => codigo && (tablas.data?.paises.find((p) => p.codigo === codigo)?.nombre ?? codigo);
        // El crédito se guarda aparte: sus claves no van en este cuerpo, pero también se compara.
        const BLOQUEO = ['bloqueado', 'motivoBloqueo'];
        const r = await guardarFicha<Cliente>({
          que: 'este cliente', metodo: 'patch', ruta: `/clientes/${cliente.id}`, cuerpo: datos, abierta: abierta!,
          campos: [
            { dato: 'Razón social o nombre', en: (c) => c.razonSocial, mio: f.razonSocial, claves: ['razonSocial'] },
            { dato: 'Giro', en: (c) => c.giro, mio: f.giro, claves: ['giro'] },
            { dato: 'Dirección', en: (c) => c.direccion, mio: f.direccion, claves: ['direccion'] },
            { dato: 'Comuna', en: (c) => c.comuna, mio: f.comuna, claves: ['comuna'] },
            { dato: 'Ciudad', en: (c) => c.ciudad, mio: f.ciudad, claves: ['ciudad'] },
            { dato: 'Correo', en: (c) => c.email, mio: f.email, claves: ['email'] },
            { dato: 'Teléfono', en: (c) => c.telefono, mio: f.telefono, claves: ['telefono'] },
            { dato: 'País', en: (c) => nombrePais(c.pais), mio: nombrePais(extranjero ? Number(pais) : abierta!.pais), claves: ['pais'] },
            { dato: 'Identificador fiscal', en: (c) => c.identificadorFiscal, mio: extranjero ? identificadorFiscal : abierta!.identificadorFiscal, claves: ['identificadorFiscal'] },
            { dato: 'Lista de precios', en: (c) => nombreLista(c.listaPrecioId), mio: nombreLista(listaPrecioId), claves: ['listaPrecioId'] },
            { dato: 'Compra para revender', en: (c) => !!c.revende, mio: f.revende, claves: ['revende'] },
            { dato: 'Límite de crédito', en: (c) => formatearPesos(creditoDe(c).limiteCredito), mio: formatearPesos(miCredito.limiteCredito), claves: ['limiteCredito'] },
            { dato: 'Días para pagar', en: (c) => creditoDe(c).diasCredito, mio: miCredito.diasCredito, claves: ['diasCredito'] },
            { dato: 'Crédito bloqueado', en: (c) => creditoDe(c).bloqueado, mio: miCredito.bloqueado, claves: BLOQUEO },
            { dato: 'Motivo del bloqueo', en: (c) => creditoDe(c).motivoBloqueo, mio: miCredito.motivoBloqueo, claves: BLOQUEO },
          ],
        });
        if (r.fin === 'pendiente') return;
        if (r.fin === 'descartada') return alRehacer((await api.get<Cliente>(`/clientes/${cliente.id}`)).data, r.aviso);
        data = r.datos;
        encima = r.encima;
        // Desde ya: si falla el crédito, que va aparte, lo recién guardado no debe parecer un cambio de otra persona. Si se juntó con
        // lo de otra, este formulario no muestra todo lo guardado: sigue con la versión vieja, para que se vuelva a comparar.
        if (!encima) setAbierta(data);
      } else data = (await api.post<Cliente>('/clientes', extranjero ? { ...datos, extranjero: true } : { ...datos, rut: f.rut })).data;
      if (cambio.limite || cambio.dias || cambio.bloqueo) {
        // La ruta pide las cuatro condiciones: las que no se tocaron van como están guardadas ahora.
        const vigente = creditoDe(data);
        const { bloqueado, motivoBloqueo } = cambio.bloqueo ? miCredito : vigente;
        const cuerpo = { limiteCredito: (cambio.limite ? miCredito : vigente).limiteCredito, diasCredito: (cambio.dias ? miCredito : vigente).diasCredito, bloqueado, motivoBloqueo };
        await api.put(`/cobranza/clientes/${data.id}/credito`, cuerpo);
        // El crédito también cambia la versión de la ficha.
        if (cliente) {
          data = (await api.get<Cliente>(`/clientes/${data.id}`)).data;
          setAbierta(data);
        } else data = { ...data, ...cuerpo, motivoBloqueo: cuerpo.motivoBloqueo ?? null };
      }
      // Por si la ficha sigue abierta: ya no muestra lo que quedó guardado.
      if (encima) alRehacer(data, JUNTADA);
      // Su lista de precios o si revende cambian lo que se le cobra.
      if (cliente) void qc.invalidateQueries({ queryKey: ['precios'] });
      alGuardar(data);
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <form className="formulario" onSubmit={guardar}>
      {aviso && <FichaRecargada aviso={aviso} />}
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
        <button className="boton primario" disabled={ocupado}>{ocupado ? 'Guardando…' : cliente ? 'Guardar cliente' : 'Crear cliente'}</button>
      </div>
    </form>
  );
}

/** La ficha se pide al abrirla: la de la lista puede llevar horas en pantalla. */
export function EditarCliente({ id, paraFacturar, alGuardar, alCancelar }: { id: string; paraFacturar?: boolean; alGuardar(c: Cliente): void; alCancelar(): void }) {
  const ficha = useQuery({ queryKey: ['clientes', 'uno', id], queryFn: async () => (await api.get<Cliente>(`/clientes/${id}`)).data, gcTime: 0 });
  if (ficha.data) return <FormCliente cliente={ficha.data} paraFacturar={paraFacturar} alGuardar={alGuardar} alCancelar={alCancelar} />;
  if (ficha.error) return <Aviso tipo="error">{mensajeError(ficha.error)} <button type="button" className="enlace-boton" onClick={() => void ficha.refetch()}>Reintentar</button></Aviso>;
  return <p className="tenue" role="status">Cargando…</p>;
}
