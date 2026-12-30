import { FormEvent, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { type AvisoFicha, FichaRecargada, useGuardarFicha, useRehacer } from '../../componentes/EdicionSimultanea';
import { IconoMas } from '../../componentes/Iconos';
import { MODOS_POS, plural } from '../../formato';
import { useSucursales } from '../../sucursales';
import type { Caja, ModoPos, Sucursal } from '../../tipos';
import { SelectorLista, useListasPrecios } from '../precios/SelectorLista';
import UbicacionesSucursal from './UbicacionesSucursal';

export default function ConfigSucursales() {
  const { puede } = useAuth();
  const editable = puede('configuracion.editar');
  const { data, isLoading, error } = useSucursales();
  const [creando, setCreando] = useState(false);

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Sucursales y cajas</h1>
          <p className="tenue">Cada caja tiene su modo de venta: rápido para lector de códigos, mesón para ferretería y restaurante para comandas.</p>
        </div>
        {editable && !creando && (
          <button className="boton primario" onClick={() => setCreando(true)}>
            <IconoMas tam={16} /> Agregar sucursal
          </button>
        )}
      </header>

      {creando && <FormSucursal alTerminar={() => setCreando(false)} />}
      {isLoading && <p className="tenue">Cargando…</p>}
      {error && <Aviso tipo="error">{mensajeError(error)}</Aviso>}
      {data?.map((s) => <TarjetaSucursal key={s.id} sucursal={s} editable={editable} />)}
    </div>
  );
}

function FormSucursal({ sucursal, aviso, alDescartar, alTerminar }: { sucursal?: Sucursal; aviso?: AvisoFicha | null; alDescartar?(por: AvisoFicha): Promise<void>; alTerminar(): void }) {
  const qc = useQueryClient();
  const guardarFicha = useGuardarFicha();
  // La sucursal con que se llenó el formulario; la lista puede actualizarse mientras tanto.
  const [abierta] = useState(sucursal);
  const listas = useListasPrecios().data;
  const [ocupado, setOcupado] = useState(false);
  const [f, setF] = useState({
    nombre: sucursal?.nombre ?? '',
    direccion: sucursal?.direccion ?? '',
    comuna: sucursal?.comuna ?? '',
    codigoSii: sucursal?.codigoSii ? String(sucursal.codigoSii) : '',
  });
  const [listaPrecioId, setListaPrecioId] = useState(sucursal?.listaPrecioId ?? null);
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    const cambioLista = listaPrecioId !== (abierta?.listaPrecioId ?? null);
    const cuerpo = { nombre: f.nombre, direccion: f.direccion, comuna: f.comuna, codigoSii: f.codigoSii ? Number(f.codigoSii) : null, ...(cambioLista ? { listaPrecioId } : {}) };
    const lista = (id: string | null | undefined) => (id ? { id, nombre: listas?.find((l) => l.id === id)?.nombre ?? 'Otra lista' } : null);
    setErrores({});
    setError('');
    setOcupado(true);
    try {
      if (sucursal) {
        const r = await guardarFicha<Sucursal>({
          que: 'esta sucursal', metodo: 'patch', ruta: `/sucursales/${sucursal.id}`, cuerpo, abierta: abierta!,
          campos: [
            { dato: 'Nombre', en: (s) => s.nombre, mio: f.nombre, claves: ['nombre'] },
            { dato: 'Dirección', en: (s) => s.direccion, mio: f.direccion, claves: ['direccion'] },
            { dato: 'Comuna', en: (s) => s.comuna, mio: f.comuna, claves: ['comuna'] },
            { dato: 'Código en el SII', en: (s) => s.codigoSii && String(s.codigoSii), mio: cuerpo.codigoSii && String(cuerpo.codigoSii), claves: ['codigoSii'] },
            { dato: 'Lista de precios', en: (s) => lista(s.listaPrecioId), mio: lista(listaPrecioId), claves: ['listaPrecioId'] },
          ],
        });
        if (r.fin === 'pendiente') return;
        if (r.fin === 'descartada') return await alDescartar?.(r.aviso);
      } else await api.post('/sucursales', cuerpo);
      await qc.invalidateQueries({ queryKey: ['sucursales'] });
      qc.invalidateQueries({ queryKey: ['precios'] });
      alTerminar();
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <form className="tarjeta" onSubmit={guardar}>
      <h2>{sucursal ? 'Editar sucursal' : 'Nueva sucursal'}</h2>
      {aviso && <FichaRecargada aviso={aviso} />}
      <div className="rejilla-2">
        <Campo etiqueta="Nombre" required minLength={2} maxLength={60} valor={f.nombre} alCambiar={(nombre) => setF({ ...f, nombre })} error={errores.nombre} placeholder="Local centro" />
        <Campo etiqueta="Dirección" maxLength={70} valor={f.direccion} alCambiar={(direccion) => setF({ ...f, direccion })} error={errores.direccion} />
        <Campo etiqueta="Comuna" maxLength={20} valor={f.comuna} alCambiar={(comuna) => setF({ ...f, comuna })} error={errores.comuna} />
        <Campo
          etiqueta="Código de sucursal en el SII"
          inputMode="numeric"
          valor={f.codigoSii}
          alCambiar={(v) => setF({ ...f, codigoSii: v.replace(/\D/g, '') })}
          error={errores.codigoSii}
          ayuda="Opcional: el que asigna el SII a cada local"
        />
        <SelectorLista valor={listaPrecioId} alCambiar={setListaPrecioId} sinLista="Precio de góndola" ayuda="Vale para todo lo que se vende aquí, salvo que el cliente tenga la suya." error={errores.listaPrecioId} />
      </div>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alTerminar}>Cancelar</button>
        <button className="boton primario" disabled={ocupado}>{ocupado ? 'Guardando…' : 'Guardar'}</button>
      </div>
    </form>
  );
}

function TarjetaSucursal({ sucursal, editable }: { sucursal: Sucursal; editable: boolean }) {
  const qc = useQueryClient();
  const [editando, setEditando] = useState(false);
  const { vuelta, aviso, rehacer } = useRehacer();
  const descartar = async (por: AvisoFicha) => {
    await qc.invalidateQueries({ queryKey: ['sucursales'] });
    rehacer(por);
  };
  const [agregandoCaja, setAgregandoCaja] = useState(false);
  const listas = useListasPrecios();
  const [error, setError] = useState('');

  const cambiarEstado = async () => {
    try {
      await api.patch(`/sucursales/${sucursal.id}`, { activa: !sucursal.activa });
      await qc.invalidateQueries({ queryKey: ['sucursales'] });
    } catch (err) {
      setError(mensajeError(err));
    }
  };

  if (editando) return <FormSucursal key={vuelta} sucursal={sucursal} aviso={aviso} alDescartar={descartar} alTerminar={() => { setEditando(false); rehacer(null); }} />;
  const lista = listas.data?.find((l) => l.id === sucursal.listaPrecioId);
  const ubicacion = [sucursal.direccion, sucursal.comuna].filter(Boolean).join(', ');

  return (
    <section className={`tarjeta${sucursal.activa ? '' : ' inactiva'}`}>
      <div className="tarjeta-encabezado">
        <div>
          <h2>
            {sucursal.nombre} {!sucursal.activa && <span className="insignia neutra">Inactiva</span>}
          </h2>
          <p className="tenue chico">
            {ubicacion || 'Sin dirección'}
            {sucursal.codigoSii ? ` · Código SII ${sucursal.codigoSii}` : ''} · {plural(sucursal.cajas.length, 'caja')}{lista ? ` · Precios: ${lista.nombre}` : ''}
          </p>
        </div>
        {editable && (
          <div className="acciones-linea">
            <button className="boton fantasma chico" onClick={() => setEditando(true)}>Editar</button>
            <button className="boton fantasma chico" onClick={cambiarEstado}>{sucursal.activa ? 'Desactivar' : 'Activar'}</button>
          </div>
        )}
      </div>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {editable && <UbicacionesSucursal sucursal={sucursal} />}
      <ul className="lista-cajas">
        {sucursal.cajas.map((c) => <FilaCaja key={c.id} caja={c} editable={editable} />)}
      </ul>
      {editable &&
        (agregandoCaja ? (
          <FormCaja sucursalId={sucursal.id} alTerminar={() => setAgregandoCaja(false)} />
        ) : (
          <button className="boton secundario chico" onClick={() => setAgregandoCaja(true)}>
            <IconoMas tam={14} /> Agregar caja
          </button>
        ))}
    </section>
  );
}

function FilaCaja({ caja, editable }: { caja: Caja; editable: boolean }) {
  const qc = useQueryClient();
  const { yo } = useAuth();
  const { confirmar } = useConfirmar();
  const [error, setError] = useState('');
  // Emitiendo boletas, sin conexión no hay folio que entregar.
  const puedeSinConexion = !yo?.empresa.facturacionActiva;
  const cambiarSinConexion = async () => {
    if (caja.sinConexion) return actualizar({ sinConexion: false });
    const detalle = (
      <>
        Si se corta internet, esta caja sigue cobrando boletas con los precios que ya tiene y sube las ventas al volver. Mientras no suben, están solo en ese equipo: si se pierde o se
        borran los datos del navegador, se pierden. El turno se abre y se cierra con conexión. Cuando empieces a emitir boletas electrónicas, se desactiva solo.
        {caja.modoPos === 'restaurante' && ' La pantalla de cocina no recibe pedidos durante el corte: esta caja los numera con su propia letra e imprime las comandas, así que necesita una impresora.'}
      </>
    );
    if (await confirmar({ titulo: `¿Vender sin conexión en ${caja.nombre}?`, detalle, accion: 'Activar' })) await actualizar({ sinConexion: true });
  };
  const actualizar = async (cambios: Partial<Pick<Caja, 'modoPos' | 'activa' | 'sinConexion'>>) => {
    setError('');
    try {
      await api.patch(`/cajas/${caja.id}`, cambios);
      await qc.invalidateQueries({ queryKey: ['sucursales'] });
    } catch (err) {
      setError(mensajeError(err));
    }
  };
  return (
    <li className={caja.activa ? '' : 'inactiva'}>
      <strong>{caja.nombre}</strong>
      <label className="visualmente-oculto" htmlFor={`modo-${caja.id}`}>Modo de venta de {caja.nombre}</label>
      <select id={`modo-${caja.id}`} value={caja.modoPos} disabled={!editable} onChange={(e) => actualizar({ modoPos: e.target.value as ModoPos })}>
        {MODOS_POS.map((m) => (
          <option key={m.valor} value={m.valor}>
            {m.nombre}: {m.descripcion}
          </option>
        ))}
      </select>
      {caja.sinConexion && <span className="insignia exito">Vende sin conexión{caja.modoPos === 'restaurante' && caja.seriePedido ? ` · pedidos ${caja.seriePedido}1, ${caja.seriePedido}2…` : ''}</span>}
      {editable && (caja.sinConexion || puedeSinConexion) && (
        <button className="boton fantasma chico" onClick={cambiarSinConexion}>{caja.sinConexion ? 'Quitar venta sin conexión' : 'Permitir vender sin conexión'}</button>
      )}
      {editable ? (
        <button className="boton fantasma chico" onClick={() => actualizar({ activa: !caja.activa })}>
          {caja.activa ? 'Desactivar' : 'Activar'}
        </button>
      ) : (
        !caja.activa && <span className="insignia neutra">Inactiva</span>
      )}
      {error && <span className="campo-error">{error}</span>}
    </li>
  );
}

function FormCaja({ sucursalId, alTerminar }: { sucursalId: string; alTerminar(): void }) {
  const qc = useQueryClient();
  const [nombre, setNombre] = useState('');
  const [modoPos, setModoPos] = useState<ModoPos>('rapido');
  const [error, setError] = useState('');
  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api.post(`/sucursales/${sucursalId}/cajas`, { nombre, modoPos });
      await qc.invalidateQueries({ queryKey: ['sucursales'] });
      alTerminar();
    } catch (err) {
      setError(mensajeError(err));
    }
  };
  return (
    <form className="form-linea" onSubmit={guardar}>
      <Campo etiqueta="Nombre de la caja" required maxLength={40} valor={nombre} alCambiar={setNombre} placeholder="Caja 2" />
      <div className="campo">
        <label htmlFor={`nuevo-modo-${sucursalId}`}>Modo de venta</label>
        <select id={`nuevo-modo-${sucursalId}`} value={modoPos} onChange={(e) => setModoPos(e.target.value as ModoPos)}>
          {MODOS_POS.map((m) => <option key={m.valor} value={m.valor}>{m.nombre}</option>)}
        </select>
      </div>
      <div className="acciones-linea">
        <button type="button" className="boton secundario" onClick={alTerminar}>Cancelar</button>
        <button className="boton primario">Agregar</button>
      </div>
      {error && <Aviso tipo="error">{error}</Aviso>}
    </form>
  );
}
