import { useId, useState } from 'react';
import { BarrasHorizontales, diaCorto, pesosCortos } from '../reportes/Graficos';
import { darFormato, type Definicion, type Resultado, type TipoDato } from './tipos';

const DE_TIEMPO = ['dia', 'semana', 'mes', 'trimestre', 'anio'];
const MAX_BARRAS = 20;

/** Sin elegir: una línea si se agrupa por tiempo, barras si es por otra cosa, nada si hay varias agrupaciones. */
const formaDe = (d: Definicion) => d.grafico ?? (d.dimensiones.length !== 1 ? 'ninguno' : DE_TIEMPO.includes(d.dimensiones[0]) ? 'lineas' : 'barras');

/** Gráfico de la primera medida del reporte. La tabla del reporte es su alternativa en texto. */
export default function GraficoReporte({ definicion: d, resultado: r }: { definicion: Definicion; resultado: Resultado }) {
  const forma = formaDe(d);
  const medida = r.columnas.find((c) => c.esMedida);
  if (forma === 'ninguno' || !medida || !d.dimensiones.length || !r.filas.length) return null;
  const titulo = `${medida.nombre} por ${r.columnas.filter((c) => !c.esMedida).map((c) => c.nombre.toLowerCase()).join(' y ')}`;
  const valor = (x: Record<string, unknown> | undefined, clave: string) => (x?.[clave] ?? null) as number | null;

  if (d.dimensiones.length === 1 && DE_TIEMPO.includes(d.dimensiones[0])) {
    const [dimension] = d.dimensiones;
    const filas = new Map(r.filas.map((x) => [String(x[dimension]), x]));
    // Un día sin ventas vale cero y debe verse; un promedio o un porcentaje sin datos no existe.
    const vacio = medida.tipo === 'porcentaje' || medida.clave === 'ticket' ? null : 0;
    const claves = r.truncado ? [...filas.keys()].sort() : clavesDeTiempo(dimension, r.periodo);
    const puntos = claves.map((clave) => {
      const x = filas.get(clave);
      return { clave, valor: valor(x, medida.clave) ?? vacio, antes: r.anterior ? (valor(x, `${medida.clave}_anterior`) ?? vacio) : null };
    });
    return <GraficoTiempo titulo={titulo} puntos={puntos} tipo={medida.tipo} forma={puntos.length > 1 ? forma : 'barras'} comparado={!!r.anterior} />;
  }
  const filas = r.filas.slice(0, MAX_BARRAS).map((x, i) => {
    const v = valor(x, medida.clave);
    return { clave: String(i), nombre: d.dimensiones.map((k) => darFormato(x[k], 'texto')).join(' · '), valor: v ?? 0, rotulo: darFormato(v, medida.tipo) };
  });
  return (
    <div className="medida-grafico">
      <h2>{titulo}</h2>
      <BarrasHorizontales titulo={titulo} filas={filas} columnaValor={medida.nombre} />
      {r.filas.length > MAX_BARRAS && <p className="tenue chico">El gráfico muestra las primeras {MAX_BARRAS} filas.</p>}
    </div>
  );
}

/** Todos los días, semanas, meses… del período, con la misma forma en que los entrega la API. */
function clavesDeTiempo(dimension: string, { desde, hasta }: { desde: string; hasta: string }): string[] {
  const claves = new Set<string>();
  for (const f = new Date(`${desde}T00:00:00Z`); f.toISOString().slice(0, 10) <= hasta; f.setUTCDate(f.getUTCDate() + 1)) {
    const dia = f.toISOString().slice(0, 10);
    if (dimension === 'semana') claves.add(new Date(f.getTime() - ((f.getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10));
    else claves.add(dimension === 'dia' ? dia : dimension === 'mes' ? dia.slice(0, 7) : dimension === 'anio' ? dia.slice(0, 4) : `${dia.slice(0, 4)}-T${Math.ceil(Number(dia.slice(5, 7)) / 3)}`);
  }
  return [...claves];
}

interface Punto {
  clave: string;
  valor: number | null;
  antes: number | null;
}

/** Una medida en el tiempo, como línea o como barras. El período anterior va en gris y con trazo cortado. */
function GraficoTiempo({ titulo, puntos, tipo, forma, comparado }: { titulo: string; puntos: Punto[]; tipo: TipoDato; forma: 'lineas' | 'barras'; comparado: boolean }) {
  const id = useId();
  const [sobre, setSobre] = useState<number | null>(null);
  const valores = puntos.flatMap((p) => [p.valor, p.antes]).filter((v): v is number => v !== null);
  const max = Math.max(0, ...valores);
  const min = Math.min(0, ...valores);
  const rango = max - min || 1;
  const paso = 100 / puntos.length;
  const x = (i: number) => (i + 0.5) * paso;
  const y = (v: number) => ((max - v) / rango) * 100;
  /** Un punto sin dato corta la línea. */
  const trazo = (serie: 'valor' | 'antes') =>
    puntos.map((p, i) => (p[serie] === null ? '' : `${i && puntos[i - 1][serie] !== null ? 'L' : 'M'}${x(i).toFixed(2)},${y(p[serie]).toFixed(2)}`)).join(' ');
  const corto = (v: number) => (tipo === 'pesos' ? pesosCortos(v) : darFormato(v, tipo));
  const rotulo = (clave: string) => (clave.length === 10 ? diaCorto(clave) : darFormato(clave, 'texto'));
  const visto = sobre === null ? null : puntos[sobre];
  const mayor = puntos.reduce<Punto | null>((m, p) => (p.valor !== null && (m?.valor == null || p.valor > m.valor) ? p : m), null);

  return (
    <figure className="grafico medida-grafico">
      <h2>{titulo}</h2>
      <p className="medida-lectura chico" aria-hidden="true">
        {visto ? (
          <><strong>{darFormato(visto.clave, 'fecha')}: {darFormato(visto.valor, tipo)}</strong>{comparado && ` · antes ${darFormato(visto.antes, tipo)}`}</>
        ) : comparado ? (
          <><span className="medida-serie" /> Ahora <span className="medida-serie antes" /> Período anterior</>
        ) : (
          <span className="tenue">{mayor ? `Más alto: ${corto(mayor.valor!)}` : 'Sin datos'}</span>
        )}
      </p>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-labelledby={`${id}-t ${id}-d`} className="grafico-svg medida-lienzo" onPointerLeave={() => setSobre(null)}>
        <title id={`${id}-t`}>{titulo}</title>
        <desc id={`${id}-d`}>{mayor ? `El valor más alto es ${darFormato(mayor.valor, tipo)}, en ${darFormato(mayor.clave, 'fecha')}.` : 'Sin datos.'}</desc>
        <line x1={0} x2={100} y1={y(0)} y2={y(0)} className="grafico-eje" vectorEffect="non-scaling-stroke" />
        {sobre !== null && forma === 'lineas' && <line x1={x(sobre)} x2={x(sobre)} y1={0} y2={100} className="grafico-eje" vectorEffect="non-scaling-stroke" />}
        {forma === 'barras' &&
          puntos.map((p, i) => p.valor !== null && <rect key={p.clave} x={i * paso + paso * 0.15} width={paso * 0.7} y={Math.min(y(p.valor), y(0))} height={Math.abs(y(p.valor) - y(0))} className={sobre === i ? 'grafico-barra medida-sobre' : 'grafico-barra'} />)}
        {comparado && <path d={trazo('antes')} className="medida-trazo-antes" vectorEffect="non-scaling-stroke" />}
        {forma === 'lineas' && <path d={trazo('valor')} className="grafico-trazo" vectorEffect="non-scaling-stroke" />}
        {puntos.map((p, i) => <rect key={p.clave} x={i * paso} y={0} width={paso} height={100} className="grafico-contacto" onPointerEnter={() => setSobre(i)} onPointerDown={() => setSobre(i)} />)}
      </svg>
      <figcaption className="grafico-rotulos" aria-hidden="true">
        <span>{rotulo(puntos[0].clave)}</span>
        {puntos.length > 1 && <span>{rotulo(puntos[puntos.length - 1].clave)}</span>}
      </figcaption>
    </figure>
  );
}
