import { FormEvent, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import Adjuntos from '../../componentes/Adjuntos';
import { Aviso, Campo, CampoRut } from '../../componentes/Campos';
import CamposPropios, { useCierreConCampos } from '../../componentes/CamposPropios';
import { IconoMas } from '../../componentes/Iconos';
import { MONEDAS_RESPALDO, rutVisible } from '../../formato';
import { identificacionProveedor, PAISES, type CategoriaGasto, type Proveedor } from './tipos';

export default function Proveedores() {
  const { puede } = useAuth();
  const editable = puede('compras.editar');
  const qc = useQueryClient();
  const [parametros, setParametros] = useSearchParams();
  const [texto, setTexto] = useState('');
  const [buscar, setBuscar] = useState('');
  const [todos, setTodos] = useState(false);
  const [editando, setEditando] = useState<Proveedor | 'nuevo' | null>(null);
  useEffect(() => {
    const espera = setTimeout(() => setBuscar(texto.trim()), 250);
    return () => clearTimeout(espera);
  }, [texto]);
  const { data } = useQuery({
    queryKey: ['proveedores', buscar, todos],
    queryFn: async () => (await api.get<Proveedor[]>('/proveedores', { params: { buscar, todos: todos ? '1' : undefined } })).data,
  });
  const categorias = useQuery({ queryKey: ['categorias-gasto'], queryFn: async () => (await api.get<CategoriaGasto[]>('/categorias-gasto')).data });

  // Desde un documento se llega con ?ver=<id> para revisar los datos del proveedor.
  const ver = parametros.get('ver');
  useEffect(() => {
    if (!ver) return;
    void api.get<Proveedor>(`/proveedores/${ver}`).then((r) => setEditando(r.data)).catch(() => undefined);
    setParametros({}, { replace: true });
  }, [ver, setParametros]);

  const { campos, alGuardarFicha } = useCierreConCampos(() => setEditando(null));
  const listo = async () => {
    alGuardarFicha();
    await qc.invalidateQueries({ queryKey: ['proveedores'] });
  };
  const nombreCategoria = (id: string | null) => categorias.data?.find((c) => c.id === id)?.nombre;

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Proveedores</h1>
          <p className="tenue">Los que envían facturas electrónicas se crean solos al llegar su primer documento.</p>
        </div>
        {editable && !editando && <button className="boton primario" onClick={() => setEditando('nuevo')}><IconoMas tam={16} /> Nuevo proveedor</button>}
      </header>
      {editando && (
        <section className="tarjeta">
          <h2>{editando === 'nuevo' ? 'Nuevo proveedor' : editando.razonSocial}</h2>
          <FormProveedor proveedor={editando === 'nuevo' ? undefined : editando} categorias={categorias.data ?? []} soloLectura={!editable} alGuardar={listo} alCancelar={() => setEditando(null)} />
        </section>
      )}
      {editando && editando !== 'nuevo' && <CamposPropios key={editando.id} entidad="proveedor" id={editando.id} {...campos} />}
      {editando && editando !== 'nuevo' && <Adjuntos entidad="proveedor" id={editando.id} />}
      <section className="tarjeta filtros">
        <input type="search" placeholder="Buscar por nombre o RUT…" aria-label="Buscar proveedores" value={texto} onChange={(e) => setTexto(e.target.value)} />
        <label className="casilla"><input type="checkbox" checked={todos} onChange={(e) => setTodos(e.target.checked)} /> <span>Incluir inactivos</span></label>
      </section>
      <section className="tarjeta sin-relleno">
        {data && data.length === 0 ? (
          <p className="vacio tenue">{buscar ? 'No hay proveedores que coincidan' : 'Todavía no hay proveedores'}</p>
        ) : (
          <table className="tabla">
            <thead><tr><th scope="col">Proveedor</th><th scope="col" className="solo-escritorio">Gasto habitual</th><th scope="col" className="numero">Crédito</th><th /></tr></thead>
            <tbody>
              {data?.map((p) => (
                <tr key={p.id} className={p.activo ? undefined : 'inactiva'}>
                  <td>
                    <strong>{p.razonSocial}</strong> {!p.activo && <span className="insignia neutra">Inactivo</span>}
                    {p.extranjero && <span className="insignia neutra">Extranjero{p.moneda && p.moneda !== 'CLP' ? ` · ${p.moneda === 'CLF' ? 'UF' : p.moneda}` : ''}</span>}
                    <div className="tenue chico">{identificacionProveedor(p)}{p.contacto ? ` · ${p.contacto}` : ''}</div>
                  </td>
                  <td className="solo-escritorio tenue">{nombreCategoria(p.categoriaGastoId) ?? '—'}</td>
                  <td className="numero">{p.diasCredito ? `${p.diasCredito} días` : 'Contado'}</td>
                  <td className="numero"><button className="boton fantasma chico" onClick={() => setEditando(p)}>{editable ? 'Editar' : 'Ver'}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

function FormProveedor({
  proveedor,
  categorias,
  soloLectura,
  alGuardar,
  alCancelar,
}: {
  proveedor?: Proveedor;
  categorias: CategoriaGasto[];
  soloLectura: boolean;
  alGuardar(): void;
  alCancelar(): void;
}) {
  const [f, setF] = useState({
    rut: proveedor ? rutVisible(proveedor.rut) : '',
    extranjero: proveedor?.extranjero ?? false,
    pais: proveedor?.pais ?? '',
    identificadorFiscal: proveedor?.identificadorFiscal ?? '',
    moneda: proveedor?.moneda ?? 'CLP',
    razonSocial: proveedor?.razonSocial ?? '',
    giro: proveedor?.giro ?? '',
    direccion: proveedor?.direccion ?? '',
    comuna: proveedor?.comuna ?? '',
    email: proveedor?.email ?? '',
    telefono: proveedor?.telefono ?? '',
    contacto: proveedor?.contacto ?? '',
    diasCredito: String(proveedor?.diasCredito ?? 30),
    banco: proveedor?.banco ?? '',
    tipoCuenta: proveedor?.tipoCuenta ?? '',
    numeroCuenta: proveedor?.numeroCuenta ?? '',
    categoriaGastoId: proveedor?.categoriaGastoId ?? '',
    activo: proveedor?.activo ?? true,
  });
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const cambiar = (p: Partial<typeof f>) => setF({ ...f, ...p });

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setErrores({});
    setError('');
    const { rut, activo, extranjero, pais, identificadorFiscal, moneda, ...resto } = f;
    const datos = {
      ...Object.fromEntries(Object.entries(resto).map(([k, v]) => [k, typeof v === 'string' ? v.trim() || null : v])),
      razonSocial: f.razonSocial.trim(),
      diasCredito: Number(f.diasCredito) || 0,
    };
    // Los campos de moneda extranjera solo se envían para los extranjeros: un proveedor chileno se guarda igual que antes.
    const datosExtranjero = extranjero ? { pais, identificadorFiscal: identificadorFiscal.trim(), moneda } : {};
    try {
      // El RUT y la condición de extranjero no cambian después de crearlo.
      if (proveedor) await api.patch(`/proveedores/${proveedor.id}`, { ...datos, ...datosExtranjero, activo });
      else await api.post('/proveedores', { ...datos, ...(extranjero ? { extranjero: true, ...datosExtranjero } : { rut }) });
      alGuardar();
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err));
    }
  };

  return (
    <form className="formulario" onSubmit={guardar}>
      <fieldset className="sin-borde" disabled={soloLectura}>
        {!proveedor && (
          <label className="casilla">
            <input type="checkbox" checked={f.extranjero} onChange={(e) => cambiar({ extranjero: e.target.checked })} />
            <span>Proveedor extranjero<small className="tenue"> (sin RUT: no entra al RCV, al libro de compras ni al F29)</small></span>
          </label>
        )}
        <div className="rejilla-2">
          {f.extranjero ? (
            <>
              <label className="campo">
                <span className="etiqueta">País</span>
                <select value={f.pais} onChange={(e) => cambiar({ pais: e.target.value })} required aria-invalid={errores.pais ? true : undefined}>
                  <option value="" disabled>Elige el país…</option>
                  {Object.entries(PAISES).sort((a, b) => a[1].localeCompare(b[1], 'es')).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  {f.pais && !PAISES[f.pais] && <option value={f.pais}>{f.pais}</option>}
                </select>
                {errores.pais && <small className="campo-error">{errores.pais}</small>}
              </label>
              <Campo
                etiqueta="Identificador fiscal"
                required
                maxLength={40}
                valor={f.identificadorFiscal}
                alCambiar={(identificadorFiscal) => cambiar({ identificadorFiscal })}
                error={errores.identificadorFiscal}
                ayuda="El número tributario del proveedor en su país (EIN, VAT, CUIT…)."
              />
              <label className="campo">
                <span className="etiqueta">Moneda</span>
                <select value={f.moneda} onChange={(e) => cambiar({ moneda: e.target.value as typeof f.moneda })}>
                  {MONEDAS_RESPALDO.map((m) => <option key={m.codigo} value={m.codigo}>{m.nombre} ({m.codigo === 'CLF' ? 'UF' : m.codigo})</option>)}
                </select>
                <small className="campo-ayuda">La que se propone al registrar sus facturas y pagos.</small>
              </label>
            </>
          ) : proveedor ? (
            <div className="campo"><span className="etiqueta">RUT</span><strong className="valor-fijo">{f.rut}</strong></div>
          ) : (
            <CampoRut valor={f.rut} alCambiar={(rut) => cambiar({ rut })} error={errores.rut} required />
          )}
          <Campo etiqueta="Razón social" required minLength={2} maxLength={100} valor={f.razonSocial} alCambiar={(razonSocial) => cambiar({ razonSocial })} error={errores.razonSocial} />
          <Campo etiqueta="Giro" maxLength={80} valor={f.giro} alCambiar={(giro) => cambiar({ giro })} />
          <Campo etiqueta="Contacto" maxLength={80} valor={f.contacto} alCambiar={(contacto) => cambiar({ contacto })} />
          <Campo etiqueta="Correo" type="email" maxLength={80} valor={f.email} alCambiar={(email) => cambiar({ email })} error={errores.email} />
          <Campo etiqueta="Teléfono" maxLength={20} valor={f.telefono} alCambiar={(telefono) => cambiar({ telefono })} />
          <Campo etiqueta="Dirección" maxLength={70} valor={f.direccion} alCambiar={(direccion) => cambiar({ direccion })} />
          <Campo etiqueta="Comuna" maxLength={40} valor={f.comuna} alCambiar={(comuna) => cambiar({ comuna })} />
          <Campo etiqueta="Días de crédito" type="number" min={0} max={365} valor={f.diasCredito} alCambiar={(diasCredito) => cambiar({ diasCredito })} ayuda="0 si paga al contado. Define el vencimiento de sus documentos." />
          <label className="campo">
            <span className="etiqueta">Gasto habitual</span>
            <select value={f.categoriaGastoId} onChange={(e) => cambiar({ categoriaGastoId: e.target.value })}>
              <option value="">Ninguno (vende mercadería)</option>
              {categorias.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
            </select>
            <small className="campo-ayuda">Se propone al clasificar sus documentos.</small>
          </label>
          <Campo etiqueta="Banco" maxLength={40} valor={f.banco} alCambiar={(banco) => cambiar({ banco })} />
          <label className="campo">
            <span className="etiqueta">Tipo de cuenta</span>
            <select value={f.tipoCuenta} onChange={(e) => cambiar({ tipoCuenta: e.target.value })}>
              <option value="">—</option>
              <option value="corriente">Corriente</option>
              <option value="vista">Vista o RUT</option>
              <option value="ahorro">Ahorro</option>
            </select>
          </label>
          <Campo etiqueta="Número de cuenta" maxLength={30} valor={f.numeroCuenta} alCambiar={(numeroCuenta) => cambiar({ numeroCuenta })} />
          {proveedor && (
            <label className="casilla"><input type="checkbox" checked={f.activo} onChange={(e) => cambiar({ activo: e.target.checked })} /> <span>Activo</span></label>
          )}
        </div>
      </fieldset>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alCancelar}>{soloLectura ? 'Cerrar' : 'Cancelar'}</button>
        {!soloLectura && <button className="boton primario">{proveedor ? 'Guardar' : 'Crear proveedor'}</button>}
      </div>
    </form>
  );
}
