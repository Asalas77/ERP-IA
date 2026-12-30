import { type FormEvent, useState } from 'react';
import { parsearCantidad } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { cantidad } from '../../formato';
import EntradaSeries from '../inventario/EntradaSeries';
import type { LineaPreparacion, Preparacion } from './preparacion-tipos';

const aTexto = (n: number) => String(n).replace('.', ',');

/** Una línea a la vez, para el celular. Lo anotado se queda en pantalla hasta que el servidor lo recibe. */
export default function LineaPreparar({ preparacion: p, linea: l, alGuardar, alFallar }: { preparacion: Preparacion; linea: LineaPreparacion; alGuardar(n: Preparacion): Promise<void>; alFallar(): void }) {
  const ultimoBulto = Math.max(1, ...p.lineas.map((x) => x.bulto ?? 0));
  const [preparado, setPreparado] = useState(aTexto(l.preparado ?? l.pedido));
  const [motivo, setMotivo] = useState(l.faltante ?? '');
  const [bulto, setBulto] = useState(String(l.bulto ?? ultimoBulto));
  const [lotes, setLotes] = useState(() => (l.lotes.length ? l.lotes : l.tomar.filter((t) => t.lote).map((t) => ({ numero: t.lote!, cantidad: t.cantidad }))).map((x) => ({ numero: x.numero, cantidad: aTexto(x.cantidad) })));
  const [series, setSeries] = useState(l.series);
  const [codigo, setCodigo] = useState('');
  const [leido, setLeido] = useState<{ ok: boolean; texto: string } | null>(null);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const n = parsearCantidad(preparado);
  const falta = n !== null && n < l.pedido;

  const escanear = () => {
    const c = codigo.trim().toLowerCase();
    if (!c) return;
    const ok = l.producto.sku.toLowerCase() === c || l.producto.codigos.some((x) => x.toLowerCase() === c);
    setLeido({ ok, texto: ok ? 'Es el producto correcto' : `Ese código no es de ${l.producto.nombre}` });
    setCodigo('');
  };

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (n === null || n < 0 || n > l.pedido) return setError(`Anota entre 0 y ${aTexto(l.pedido)}`);
    if (l.producto.unidad === 'UN' && !Number.isInteger(n)) return setError('Debe ser un número entero');
    if (falta && !motivo.trim()) return setError('Di por qué falta');
    setError('');
    setOcupado(true);
    try {
      const { data } = await api.put<Preparacion>(`/preparaciones/${p.id}/lineas/${l.linea}`, {
        preparado: n,
        version: p.version,
        ...(falta ? { faltante: { motivo: motivo.trim() } } : {}),
        ...(n > 0 && Number(bulto) ? { bulto: Number(bulto) } : {}),
        ...(l.producto.controlLotes && n > 0 ? { lotes: lotes.filter((x) => x.numero && parsearCantidad(x.cantidad)).map((x) => ({ numero: x.numero, cantidad: parsearCantidad(x.cantidad) })) } : {}),
        ...(l.producto.controlSeries && n > 0 ? { series } : {}),
      });
      await alGuardar(data);
    } catch (err) {
      setError(mensajeError(err));
      // Otra persona pudo cambiarla, o la respuesta se perdió: se vuelve a leer sin tocar lo anotado.
      alFallar();
    } finally {
      setOcupado(false);
    }
  };

  return (
    <form className="tarjeta formulario" onSubmit={enviar}>
      {l.producto.foto && <img src={`/api/fotos/${l.producto.foto}`} alt="" className="foto-preparar" onError={(e) => { e.currentTarget.hidden = true; }} />}
      <h2>{l.producto.nombre}</h2>
      <p className="tenue chico">{l.producto.sku} · pedido N° {l.pedidoNumero}</p>
      <div>
        {l.tomar.length === 0 ? <p className="donde-preparar">Sin ubicación indicada</p> : l.tomar.map((t, i) => (
          <p key={i} className="donde-preparar">{t.ubicacion ?? 'Sin ubicar'} <span>{cantidad(t.cantidad, l.producto.unidad)}{t.lote ? ` · lote ${t.lote}` : ''}</span></p>
        ))}
        <p className="cuanto-preparar">{cantidad(l.pedido, l.producto.unidad)}</p>
      </div>
      <div className="campo">
        <label htmlFor="escaneo">Escanea para comprobar</label>
        <input id="escaneo" autoComplete="off" value={codigo} onChange={(e) => setCodigo(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); escanear(); } }} />
        <small role="status" className={leido && !leido.ok ? 'campo-error' : 'campo-ayuda'}>{leido?.texto}</small>
      </div>
      <div className="rejilla-2">
        <label className="campo"><span>Preparado</span><input inputMode="decimal" value={preparado} onChange={(e) => setPreparado(e.target.value)} /></label>
        <label className="campo"><span>Bulto</span><input inputMode="numeric" value={bulto} onChange={(e) => setBulto(e.target.value.replace(/\D/g, ''))} /></label>
      </div>
      {falta && (
        <label className="campo">
          <span>Por qué falta</span>
          <input maxLength={200} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="No hay, está roto…" />
        </label>
      )}
      {l.producto.controlLotes && lotes.map((x, i) => (
        <label key={i} className="campo">
          <span>Lote {x.numero}</span>
          <input inputMode="decimal" value={x.cantidad} onChange={(e) => setLotes(lotes.map((y, j) => (j === i ? { ...y, cantidad: e.target.value } : y)))} />
        </label>
      ))}
      {l.producto.controlSeries && <EntradaSeries id="series-preparar" etiqueta="Números de serie" valor={series} alCambiar={setSeries} maximo={n ?? undefined} />}
      {error && <Aviso tipo="error">{error}</Aviso>}
      <button className="boton primario" disabled={ocupado}>{ocupado ? 'Guardando…' : error ? 'Reintentar' : 'Anotar y seguir'}</button>
    </form>
  );
}
