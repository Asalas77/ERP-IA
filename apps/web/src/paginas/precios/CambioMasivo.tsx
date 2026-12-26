import { FormEvent, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { plural } from '../../formato';
import Modal from '../../componentes/Modal';
import { porcentaje } from '../produccion/tipos';
import { ElegirAlcance, type ProductoElegido, type TipoAlcance } from './Alcance';
import { type CambioMasivo as Previa, leerPorcentaje, REDONDEOS, textoRedondeo } from './tipos';

/** Sube o baja muchos precios de góndola de una vez. Siempre se ve antes cómo quedan. */
export default function CambioMasivo({ alCerrar, alAplicar }: { alCerrar(): void; alAplicar(total: number): void }) {
  const qc = useQueryClient();
  const [alcance, setAlcance] = useState<TipoAlcance>('todo');
  const [categorias, setCategorias] = useState<string[]>([]);
  const [productos, setProductos] = useState<ProductoElegido[]>([]);
  const [pct, setPct] = useState('');
  const [redondeo, setRedondeo] = useState(10);
  const [previa, setPrevia] = useState<Previa | null>(null);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);

  // Aplicar repite exactamente lo que se previsualizó: cualquier cambio obliga a verlo de nuevo.
  const cambiar = (hacer: () => void) => {
    hacer();
    setPrevia(null);
    setError('');
  };
  const ids = alcance === 'categorias' ? categorias : alcance === 'productos' ? productos.map((p) => p.id) : [];
  const valor = leerPorcentaje(pct);

  const enviar = async (aplicar: boolean) => {
    setOcupado(true);
    setError('');
    try {
      const { data } = await api.post<Previa | { aplicado: true; total: number }>('/precios/cambio-masivo', { alcance, ids, porcentaje: valor, redondeo, aplicar });
      if (!data.aplicado) return setPrevia(data);
      for (const clave of [['precios'], ['productos'], ['producto'], ['pos-catalogo']]) qc.invalidateQueries({ queryKey: clave });
      alAplicar(data.total);
    } catch (err) {
      // Si se cortó la conexión, el cambio pudo quedar hecho: verlo de nuevo evita aplicar el alza dos veces.
      setPrevia(null);
      setError(`${mensajeError(err)}${aplicar ? ' Mira de nuevo cómo quedan los precios antes de cambiarlos.' : ''}`);
    } finally {
      setOcupado(false);
    }
  };
  const ver = (e: FormEvent) => {
    e.preventDefault();
    if (!valor) return setError('Indica un porcentaje distinto de cero: 5 para subir, -5 para bajar');
    if (alcance !== 'todo' && !ids.length) return setError(alcance === 'categorias' ? 'Elige al menos una categoría' : 'Elige al menos un producto');
    enviar(false);
  };

  return (
    <Modal titulo="Cambiar precios de góndola" alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={ver}>
        <p className="tenue">
          Cambia el precio normal de los productos. Los precios propios de cada lista, los precios por cantidad y las promociones a precio fijo no se mueven.
        </p>
        <ElegirAlcance
          alcance={alcance}
          categorias={categorias}
          productos={productos}
          alCambiar={(c) => cambiar(() => {
            if (c.alcance) setAlcance(c.alcance);
            if (c.categorias) setCategorias(c.categorias);
            if (c.productos) setProductos(c.productos);
          })}
        />
        <div className="rejilla-2">
          <Campo etiqueta="Cambio (%)" inputMode="text" required valor={pct} alCambiar={(v) => cambiar(() => setPct(v))} placeholder="5" ayuda="5 sube un 5 %; -5 lo baja." />
          <div className="campo">
            <label htmlFor="redondeo-masivo">Redondeo</label>
            <select id="redondeo-masivo" value={redondeo} onChange={(e) => cambiar(() => setRedondeo(Number(e.target.value)))}>
              {REDONDEOS.map((r) => <option key={r} value={r}>{textoRedondeo(r)}</option>)}
            </select>
          </div>
        </div>
        {error && <Aviso tipo="error">{error}</Aviso>}
        {previa && <VistaPrevia previa={previa} />}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className={`boton ${previa?.total ? 'secundario' : 'primario'}`} disabled={ocupado}>{ocupado && !previa ? 'Calculando…' : 'Ver cómo quedan'}</button>
          {!!previa?.total && (
            <button type="button" className="boton primario" disabled={ocupado} onClick={() => enviar(true)}>
              {ocupado ? 'Cambiando…' : `Cambiar ${plural(previa.total, 'precio')}`}
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}

function VistaPrevia({ previa }: { previa: Previa }) {
  if (!previa.total) return <Aviso>Ningún precio cambia con ese porcentaje y redondeo.</Aviso>;
  const conMargen = previa.datos.some((p) => p.margenPct !== undefined);
  return (
    <>
      {!!previa.bajoCosto && <Aviso tipo="error">{plural(previa.bajoCosto, 'producto quedaría', 'productos quedarían')} bajo el costo. Van primero en la lista.</Aviso>}
      <p className="tenue chico">
        Todavía no se cambia nada. {plural(previa.total, 'precio cambia', 'precios cambian')}{previa.sinCambio ? ` y ${previa.sinCambio} ${previa.sinCambio === 1 ? 'queda' : 'quedan'} igual` : ''}.
        {previa.datos.length < previa.total ? ` Se muestran ${previa.datos.length}.` : ''}
      </p>
      <div className="tabla-desplazable precios-previa">
        <table className="tabla compacta">
          <caption className="visualmente-oculto">Precio de hoy y precio nuevo de cada producto</caption>
          <thead><tr><th scope="col">Producto</th><th scope="col" className="numero">Hoy</th><th scope="col" className="numero">Nuevo</th>{conMargen && <th scope="col" className="numero">Margen</th>}</tr></thead>
          <tbody>
            {previa.datos.map((p) => (
              <tr key={p.id}>
                <td>{p.nombre}<div className="tenue chico">{p.sku}</div></td>
                <td className="numero">{formatearPesos(p.precio)}</td>
                <td className="numero"><strong>{formatearPesos(p.precioNuevo)}</strong></td>
                {conMargen && <td className={`numero${(p.margenPct ?? 0) < 0 ? ' texto-peligro' : ''}`}>{porcentaje(p.margenPct)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
