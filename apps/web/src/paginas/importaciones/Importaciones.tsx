import { FormEvent, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { fechaDia, MONEDAS_RESPALDO, siglaMoneda, type CodigoMoneda } from '../../formato';
import type { Sucursal } from '../../tipos';
import { SelectorProveedor } from '../compras/SelectorProveedor';
import type { Proveedor } from '../compras/tipos';
import Modal from '../../componentes/Modal';
import { CRITERIOS_PRORRATEO, ESTADOS_IMPORTACION, type CriterioProrrateo, type ImportacionResumen } from './tipos';

/** Importaciones: cada una junta las facturas extranjeras de la mercadería, los gastos de internación y la DIN, y se costea al final. */
export default function Importaciones() {
  const { puede } = useAuth();
  const navegar = useNavigate();
  const [estado, setEstado] = useState('');
  const [creando, setCreando] = useState(false);
  const lista = useQuery({
    queryKey: ['importaciones', estado],
    queryFn: async () => (await api.get<{ datos: ImportacionResumen[] }>('/importaciones', { params: { estado: estado || undefined } })).data.datos,
    placeholderData: keepPreviousData,
  });
  const datos = lista.data;

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Importaciones</h1>
          <p className="tenue">
            Junta la factura del proveedor extranjero, los gastos de internación y la DIN. Al costearla, la mercadería entra al stock con su costo final.
          </p>
        </div>
        {puede('compras.editar') && <button className="boton primario" onClick={() => setCreando(true)}><IconoMas tam={16} /> Nueva importación</button>}
      </header>

      <section className="tarjeta filtros">
        <select aria-label="Estado" value={estado} onChange={(e) => setEstado(e.target.value)}>
          <option value="">Todos los estados</option>
          {Object.entries(ESTADOS_IMPORTACION).map(([k, v]) => <option key={k} value={k}>{v.texto}</option>)}
        </select>
      </section>

      {lista.error && <Aviso tipo="error">{mensajeError(lista.error)}</Aviso>}
      <section className="tarjeta sin-relleno">
        {lista.isLoading ? (
          <p className="cargando tenue">Cargando importaciones…</p>
        ) : datos && datos.length === 0 ? (
          <p className="vacio tenue">{estado ? 'No hay importaciones con ese estado.' : 'Todavía no hay importaciones.'}</p>
        ) : (
          <table className="tabla">
            <thead>
              <tr><th scope="col">Importación</th><th scope="col">Proveedor</th><th scope="col" className="solo-escritorio">DIN</th><th scope="col" className="numero solo-escritorio">Documentos</th><th scope="col" className="numero">Costo total</th><th scope="col">Estado</th></tr>
            </thead>
            <tbody>
              {datos?.map((i) => {
                const e = ESTADOS_IMPORTACION[i.estado] ?? { texto: i.estado, tono: 'neutra' as const };
                return (
                  <tr key={i.id} className="fila-enlace" onClick={() => navegar(`/importaciones/${i.id}`)}>
                    <td>
                      <Link to={`/importaciones/${i.id}`} onClick={(ev) => ev.stopPropagation()}><strong>N° {i.numero}</strong></Link>
                      <div className="tenue chico">{i.referencia}</div>
                    </td>
                    <td>{i.proveedor.razonSocial}<div className="tenue chico">{siglaMoneda(i.moneda)} · {i.sucursal.nombre}</div></td>
                    <td className="solo-escritorio">
                      {i.dinNumero ? `N° ${i.dinNumero}` : <span className="tenue">Sin DIN</span>}
                      {i.dinNumero && <div className="tenue chico">{i.dinPagada ? 'Pagada' : 'Por pagar'}</div>}
                    </td>
                    <td className="numero solo-escritorio">{i.documentos || <span className="tenue">—</span>}</td>
                    <td className="numero">
                      {i.costoTotal ? formatearPesos(i.costoTotal) : <span className="tenue">—</span>}
                      <div className="tenue chico">{i.fechaCosteo ? `Costeada el ${fechaDia(i.fechaCosteo)}` : i.estado === 'abierta' ? 'Estimado' : ''}</div>
                    </td>
                    <td><span className={`insignia ${e.tono}`}>{e.texto}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      {creando && <DialogoNueva alCerrar={() => setCreando(false)} alCrear={(id) => navegar(`/importaciones/${id}`)} />}
    </div>
  );
}

function DialogoNueva({ alCerrar, alCrear }: { alCerrar(): void; alCrear(id: string): void }) {
  const qc = useQueryClient();
  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data });
  const [proveedor, setProveedor] = useState<Proveedor | null>(null);
  const [referencia, setReferencia] = useState('');
  const [moneda, setMoneda] = useState<CodigoMoneda>('USD');
  const [sucursalId, setSucursalId] = useState('');
  const [criterio, setCriterio] = useState<CriterioProrrateo>('valor');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const sucursal = sucursalId || sucursales.data?.[0]?.id || '';

  const elegir = (p: Proveedor | null) => {
    setProveedor(p);
    if (p?.moneda && p.moneda !== 'CLP') setMoneda(p.moneda);
  };

  const crear = async (e: FormEvent) => {
    e.preventDefault();
    if (!proveedor) return setError('Elige el proveedor extranjero');
    if (!proveedor.extranjero) return setError('Una importación es de un proveedor extranjero: elige uno marcado como extranjero');
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<{ id: string }>('/importaciones', { proveedorId: proveedor.id, referencia: referencia.trim(), moneda, sucursalId: sucursal, criterio });
      await qc.invalidateQueries({ queryKey: ['importaciones'] });
      alCrear(data.id);
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo="Nueva importación" alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={crear}>
        <div className="rejilla-2">
          <SelectorProveedor valor={proveedor} alCambiar={elegir} />
          <Campo etiqueta="Referencia" valor={referencia} alCambiar={setReferencia} required minLength={3} maxLength={120} placeholder="Ej.: Contenedor herramientas marzo" />
          <label className="campo">
            <span className="etiqueta">Moneda de la operación</span>
            <select value={moneda} onChange={(e) => setMoneda(e.target.value as CodigoMoneda)}>
              {MONEDAS_RESPALDO.filter((m) => m.codigo === 'USD' || m.codigo === 'EUR').map((m) => <option key={m.codigo} value={m.codigo}>{m.nombre}</option>)}
            </select>
            <small className="campo-ayuda">Las facturas de la mercadería deben venir en esta moneda.</small>
          </label>
          <label className="campo">
            <span className="etiqueta">Sucursal de destino</span>
            <select value={sucursal} onChange={(e) => setSucursalId(e.target.value)} required>
              {sucursales.data?.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
            </select>
            <small className="campo-ayuda">Donde entra la mercadería al costearla.</small>
          </label>
          <label className="campo">
            <span className="etiqueta">Criterio de prorrateo</span>
            <select value={criterio} onChange={(e) => setCriterio(e.target.value as CriterioProrrateo)}>
              {CRITERIOS_PRORRATEO.map((c) => <option key={c.valor} value={c.valor}>{c.texto}</option>)}
            </select>
            <small className="campo-ayuda">{CRITERIOS_PRORRATEO.find((c) => c.valor === criterio)?.ayuda} Se puede cambiar mientras esté abierta.</small>
          </label>
        </div>
        {proveedor && !proveedor.extranjero && <Aviso tipo="practica">{proveedor.razonSocial} no es un proveedor extranjero.</Aviso>}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Creando…' : 'Crear importación'}</button>
        </div>
      </form>
    </Modal>
  );
}
