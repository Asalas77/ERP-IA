import { type FormEvent, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { fechaDia } from '../../formato';
import type { Sucursal } from '../../tipos';
import type { Serie } from '../inventario/tipos';
import { BuscadorCliente } from '../pedidos/comun';
import type { OrdenDetalle } from './tipos';

/** Los datos de un equipo recibido: para crear la orden y para corregirla. */
export default function FormOrden({ orden, alGuardar, alCancelar }: { orden?: OrdenDetalle; alGuardar(o: OrdenDetalle): void; alCancelar(): void }) {
  const { yo } = useAuth();
  const [f, setF] = useState({
    sucursalId: orden?.sucursal.id ?? '',
    numeroSerie: orden?.numeroSerie ?? '',
    equipo: orden?.equipo ?? '',
    contacto: orden?.contacto ?? '',
    telefono: orden?.telefono ?? '',
    problema: orden?.problema ?? '',
    accesorios: orden?.accesorios ?? '',
    comprometidaPara: orden?.comprometidaPara ?? '',
    tecnicoId: orden?.tecnico?.id ?? '',
    enGarantia: orden?.enGarantia ?? false,
  });
  const cambiar = (c: Partial<typeof f>) => setF((x) => ({ ...x, ...c }));
  const [cliente, setCliente] = useState(orden?.cliente ?? null);
  const [serieId, setSerieId] = useState(orden?.serie?.id ?? null);
  const [halladas, setHalladas] = useState<Serie[] | null>(null);
  const [error, setError] = useState('');
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [ocupado, setOcupado] = useState(false);
  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data });
  const tecnicos = useQuery({ queryKey: ['servicio', 'tecnicos'], queryFn: async () => (await api.get<{ id: string; nombre: string }[]>('/servicio/tecnicos')).data });
  const activas = sucursales.data?.filter((s) => s.activa) ?? [];
  const sucursalId = f.sucursalId || activas[0]?.id || '';
  const elegida = halladas?.find((x) => x.id === serieId);

  const elegirSerie = (x: Serie) => {
    setSerieId(x.id);
    const duena = x.venta?.cliente ?? null;
    if (duena && !cliente) setCliente(duena);
    cambiar({
      numeroSerie: x.numero, equipo: x.producto.nombre, enGarantia: !!x.garantia?.vigente,
      ...(duena && !f.contacto ? { contacto: duena.razonSocial } : {}),
    });
  };
  const buscarSerie = async () => {
    const buscar = f.numeroSerie.trim();
    if (!buscar) return;
    setError('');
    try {
      const { data } = await api.get<{ datos: Serie[] }>('/inventario/series', { params: { buscar, limite: 20 } });
      const iguales = data.datos.filter((x) => x.numero === buscar);
      setHalladas(iguales);
      if (iguales.length === 1) elegirSerie(iguales[0]);
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setErrores({});
    setOcupado(true);
    const cuerpo = {
      clienteId: cliente?.id ?? null, contacto: f.contacto, telefono: f.telefono || null, equipo: f.equipo, numeroSerie: f.numeroSerie || null, serieId, accesorios: f.accesorios || null,
      problema: f.problema, enGarantia: f.enGarantia, tecnicoId: f.tecnicoId || null, comprometidaPara: f.comprometidaPara || null,
    };
    try {
      alGuardar((orden ? await api.patch<OrdenDetalle>(`/servicio/ordenes/${orden.id}`, cuerpo) : await api.post<OrdenDetalle>('/servicio/ordenes', { ...cuerpo, sucursalId })).data);
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err));
      setOcupado(false);
    }
  };

  return (
    <form className="formulario" onSubmit={guardar}>
      {!orden && activas.length > 1 && (
        <div className="campo">
          <label htmlFor="os-sucursal">Sucursal</label>
          <select id="os-sucursal" value={sucursalId} onChange={(e) => cambiar({ sucursalId: e.target.value })}>{activas.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}</select>
        </div>
      )}
      <div className="campo">
        <label htmlFor="os-serie">Número de serie</label>
        <div className="fila-entrada">
          <input
            id="os-serie"
            autoComplete="off"
            maxLength={60}
            value={f.numeroSerie}
            onChange={(e) => { cambiar({ numeroSerie: e.target.value.toUpperCase() }); setSerieId(null); setHalladas(null); }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void buscarSerie(); } }}
          />
          <button type="button" className="boton secundario" disabled={!f.numeroSerie.trim()} onClick={buscarSerie}>Buscar</button>
        </div>
        <small className="campo-ayuda" role="status">
          {!halladas ? 'Opcional. Si lo vendió la empresa, trae el producto, el cliente y la garantía.'
            : halladas.length === 0 ? `${yo?.empresa.razonSocial ?? 'La empresa'} no tiene registrada esa serie. Puedes recibir el equipo igual.`
              : elegida ? textoGarantia(elegida) : 'Hay varios productos con ese número: elige cuál es.'}
        </small>
        {halladas && halladas.length > 1 && (
          <div className="acciones-linea">{halladas.map((x) => <button key={x.id} type="button" className={`boton chico ${x.id === serieId ? 'primario' : 'secundario'}`} onClick={() => elegirSerie(x)}>{x.producto.nombre}</button>)}</div>
        )}
      </div>
      <Campo etiqueta="Equipo" required maxLength={200} valor={f.equipo} alCambiar={(equipo) => cambiar({ equipo })} error={errores.equipo} placeholder="Taladro percutor Bosch, azul" />
      <label className="casilla"><input type="checkbox" checked={f.enGarantia} onChange={(e) => cambiar({ enGarantia: e.target.checked })} /> En garantía</label>
      {cliente ? (
        <div className="campo">
          <span className="campo-titulo">Cliente</span>
          <div className="fila-entrada"><strong>{cliente.razonSocial}</strong><button type="button" className="boton fantasma chico" onClick={() => setCliente(null)}>Quitar</button></div>
        </div>
      ) : (
        <BuscadorCliente alElegir={(c) => {
          setCliente({ id: c.id, razonSocial: c.razonSocial });
          cambiar({ contacto: f.contacto || c.razonSocial, telefono: f.telefono || (c.telefono ?? '') });
        }} />
      )}
      <div className="rejilla-2">
        <Campo etiqueta="Quién lo deja" required maxLength={120} valor={f.contacto} alCambiar={(contacto) => cambiar({ contacto })} error={errores.contacto} />
        <Campo etiqueta="Teléfono" type="tel" maxLength={30} valor={f.telefono} alCambiar={(telefono) => cambiar({ telefono })} error={errores.telefono} ayuda="Para avisarle cuando esté listo" />
      </div>
      <div className="campo">
        <label htmlFor="os-problema">Problema que cuenta el cliente</label>
        <textarea id="os-problema" required rows={3} minLength={3} maxLength={1000} value={f.problema} onChange={(e) => cambiar({ problema: e.target.value })} />
        {errores.problema && <small className="campo-error">{errores.problema}</small>}
      </div>
      <Campo etiqueta="Accesorios que deja" maxLength={300} valor={f.accesorios} alCambiar={(accesorios) => cambiar({ accesorios })} error={errores.accesorios} placeholder="Maletín, cargador, 2 baterías" />
      <div className="rejilla-2">
        <Campo etiqueta="Comprometida para" type="date" valor={f.comprometidaPara} alCambiar={(comprometidaPara) => cambiar({ comprometidaPara })} error={errores.comprometidaPara} />
        <div className="campo">
          <label htmlFor="os-tecnico">Responsable</label>
          <select id="os-tecnico" value={f.tecnicoId} onChange={(e) => cambiar({ tecnicoId: e.target.value })}>
            <option value="">Sin asignar</option>
            {/* Quien ya no trabaja aquí sigue a la vista en las órdenes que tenía. */}
            {orden?.tecnico && tecnicos.data && !tecnicos.data.some((x) => x.id === orden.tecnico!.id) && <option value={orden.tecnico.id}>{orden.tecnico.nombre}</option>}
            {tecnicos.data?.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
          </select>
        </div>
      </div>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alCancelar}>Cancelar</button>
        <button className="boton primario" disabled={ocupado || !sucursalId}>{ocupado ? 'Guardando…' : orden ? 'Guardar cambios' : 'Recibir equipo'}</button>
      </div>
    </form>
  );
}

function textoGarantia(x: Serie): string {
  if (!x.venta) return `${x.producto.nombre}: figura en stock, sin venta. No tiene garantía corriendo.`;
  const venta = `${x.producto.nombre}, venta N° ${x.venta.numero} del ${fechaDia(x.venta.fecha)}`;
  return x.garantia ? `${venta}. Garantía ${x.garantia.vigente ? 'vigente hasta el' : 'vencida el'} ${fechaDia(x.garantia.hasta)}.` : `${venta}. Sin garantía indicada.`;
}
