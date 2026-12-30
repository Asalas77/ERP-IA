import { useId } from 'react';
import { formatearPesos } from '@erpia/dominio';
import { fechaDia } from '../../formato';

/**
 * Gráficos propios en SVG, sin librerías: barras por día, línea de saldo y barras horizontales. Una sola serie por
 * gráfico, en el color de acento; el rojo queda reservado para lo negativo. Cada gráfico lleva título accesible y,
 * debajo, sus datos en una tabla desplegable (la alternativa en texto).
 */

/** "2026-12-09" -> "9 dic". */
export const diaCorto = (aaaammdd: string) => {
  const [a, m, d] = aaaammdd.split('-').map(Number);
  return new Date(a, m - 1, d).toLocaleDateString('es-CL', { day: 'numeric', month: 'short' }).replace('.', '');
};

/** Pesos abreviados para ejes y rótulos: $1,2 M, $350 mil. */
export function pesosCortos(n: number): string {
  const abs = Math.abs(n);
  const signo = n < 0 ? '−' : '';
  if (abs >= 1_000_000) return `${signo}$${(abs / 1_000_000).toLocaleString('es-CL', { maximumFractionDigits: 1 })} M`;
  if (abs >= 1_000) return `${signo}$${Math.round(abs / 1_000).toLocaleString('es-CL')} mil`;
  return `${signo}$${Math.round(abs).toLocaleString('es-CL')}`;
}

function TablaDatos({ titulo, columnas, filas }: { titulo: string; columnas: [string, string]; filas: [string, string][] }) {
  return (
    <details className="datos-grafico">
      <summary>Ver los datos</summary>
      <table className="tabla compacta">
        <caption className="visualmente-oculto">{titulo}</caption>
        <thead>
          <tr>
            <th scope="col">{columnas[0]}</th>
            <th scope="col" className="numero">{columnas[1]}</th>
          </tr>
        </thead>
        <tbody>
          {filas.map(([a, b], i) => (
            <tr key={i}>
              <td>{a}</td>
              <td className="numero">{b}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

/** Barras verticales por día (venta neta de los últimos 30 días). Coordenadas en % para que las barras no se deformen. */
export function BarrasDiarias({ titulo, datos }: { titulo: string; datos: { fecha: string; venta: number }[] }) {
  const id = useId();
  const alto = 140;
  const base = alto - 2;
  const maximo = Math.max(1, ...datos.map((d) => d.venta));
  const paso = 100 / Math.max(1, datos.length);
  const mayor = datos.reduce<{ fecha: string; venta: number } | null>((m, d) => (!m || d.venta > m.venta ? d : m), null);
  const resumen = mayor && mayor.venta > 0 ? `El día más alto fue el ${fechaDia(mayor.fecha)}, con ${formatearPesos(mayor.venta)}.` : 'Sin ventas en el período.';

  return (
    <figure className="grafico">
      <svg width="100%" height={alto} role="img" aria-labelledby={`${id}-t ${id}-d`} className="grafico-svg">
        <title id={`${id}-t`}>{titulo}</title>
        <desc id={`${id}-d`}>{resumen}</desc>
        <line x1="0" x2="100%" y1={base + 0.5} y2={base + 0.5} className="grafico-eje" />
        {datos.map((d, i) => {
          const h = d.venta > 0 ? Math.max(2, (d.venta / maximo) * (base - 6)) : 0;
          return (
            <g key={d.fecha} className="grafico-marca">
              {/* Zona de contacto más grande que la barra, para ver el detalle al pasar el mouse. */}
              <rect x={`${i * paso}%`} y={0} width={`${paso}%`} height={base} className="grafico-contacto">
                <title>{`${fechaDia(d.fecha)}: ${formatearPesos(d.venta)}`}</title>
              </rect>
              {h > 0 && <rect x={`${i * paso + paso * 0.15}%`} y={base - h} width={`${paso * 0.7}%`} height={h} rx={2} className="grafico-barra" />}
            </g>
          );
        })}
      </svg>
      {datos.length > 0 && (
        <figcaption className="grafico-rotulos" aria-hidden="true">
          <span>{diaCorto(datos[0].fecha)}</span>
          <span>{diaCorto(datos[datos.length - 1].fecha)}</span>
        </figcaption>
      )}
      <TablaDatos titulo={titulo} columnas={['Día', 'Venta neta']} filas={datos.map((d) => [fechaDia(d.fecha), formatearPesos(d.venta)])} />
    </figure>
  );
}

/** "2026-03" -> "mar". */
const mesCorto = (periodo: string) => new Date(Number(periodo.slice(0, 4)), Number(periodo.slice(5, 7)) - 1, 1).toLocaleDateString('es-CL', { month: 'short' }).replace('.', '');
const mesLargo = (periodo: string) => new Date(Number(periodo.slice(0, 4)), Number(periodo.slice(5, 7)) - 1, 1).toLocaleDateString('es-CL', { month: 'long', year: 'numeric' });

/** Barras por mes, con el monto sobre cada una. El último es el mes en curso, aún incompleto: va más claro. */
export function BarrasMensuales({ titulo, datos }: { titulo: string; datos: { periodo: string; venta: number }[] }) {
  const maximo = Math.max(1, ...datos.map((d) => d.venta));
  return (
    <figure className="grafico">
      <ol className="barras-mes" aria-label={titulo}>
        {datos.map((d, i) => (
          <li key={d.periodo} title={`${mesLargo(d.periodo)}: ${formatearPesos(d.venta)}`} className={i === datos.length - 1 ? 'en-curso' : undefined}>
            <span className="visualmente-oculto">{mesLargo(d.periodo)}{i === datos.length - 1 ? ', en curso' : ''}: {formatearPesos(d.venta)}</span>
            <span className="barras-mes-monto" aria-hidden="true">{d.venta ? pesosCortos(d.venta) : ''}</span>
            <span className="barras-mes-pista" aria-hidden="true"><span style={{ height: `${Math.max(0, (d.venta / maximo) * 100)}%` }} /></span>
            <span className="barras-mes-nombre" aria-hidden="true">{mesCorto(d.periodo)}</span>
          </li>
        ))}
      </ol>
      <TablaDatos titulo={titulo} columnas={['Mes', 'Venta neta']} filas={datos.map((d) => [mesLargo(d.periodo), formatearPesos(d.venta)])} />
    </figure>
  );
}

/** Línea del saldo proyectado, con la línea del cero si hay negativos y el saldo mínimo marcado. */
export function LineaSaldo({ titulo, puntos, minimo }: { titulo: string; puntos: { fecha: string; saldo: number }[]; minimo?: { fecha: string; saldo: number } | null }) {
  const id = useId();
  const ancho = 600;
  const alto = 120;
  const margen = 10;
  if (puntos.length < 2) return null;
  const valores = puntos.map((p) => p.saldo);
  const max = Math.max(0, ...valores);
  const min = Math.min(0, ...valores);
  const rango = max - min || 1;
  const x = (i: number) => (i / (puntos.length - 1)) * ancho;
  const y = (v: number) => margen + ((max - v) / rango) * (alto - 2 * margen);
  const trazo = puntos.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.saldo).toFixed(1)}`).join(' ');
  const area = `${trazo} L${ancho},${y(Math.max(min, 0)).toFixed(1)} L0,${y(Math.max(min, 0)).toFixed(1)} Z`;
  const iMin = minimo ? puntos.findIndex((p) => p.fecha === minimo.fecha) : valores.indexOf(Math.min(...valores));
  const puntoMin = iMin >= 0 ? puntos[iMin] : null;
  const resumen = puntoMin ? `Saldo mínimo de ${formatearPesos(puntoMin.saldo)} el ${fechaDia(puntoMin.fecha)}.` : '';

  return (
    <figure className="grafico">
      <div className="grafico-lienzo">
      <svg viewBox={`0 0 ${ancho} ${alto}`} role="img" aria-labelledby={`${id}-t ${id}-d`} preserveAspectRatio="none" className="grafico-svg grafico-linea">
        <title id={`${id}-t`}>{titulo}</title>
        <desc id={`${id}-d`}>{resumen}</desc>
        <path d={area} className="grafico-area" />
        {min < 0 && <line x1={0} x2={ancho} y1={y(0)} y2={y(0)} className="grafico-cero" />}
        <path d={trazo} className="grafico-trazo" vectorEffect="non-scaling-stroke" />
        {puntos.map((p, i) => (
          <rect key={p.fecha} x={x(i) - ancho / puntos.length / 2} y={0} width={ancho / puntos.length} height={alto} className="grafico-contacto">
            <title>{`${fechaDia(p.fecha)}: ${formatearPesos(p.saldo)}`}</title>
          </rect>
        ))}
      </svg>
      {/* El punto del mínimo va en HTML para que no se deforme con el ancho del SVG. */}
      {puntoMin && (
        <span
          className={`grafico-punto${puntoMin.saldo < 0 ? ' negativo' : ''}`}
          style={{ left: `${(x(iMin) / ancho) * 100}%`, top: `${(y(puntoMin.saldo) / alto) * 100}%` }}
          aria-hidden="true"
          title={`Mínimo: ${formatearPesos(puntoMin.saldo)} el ${fechaDia(puntoMin.fecha)}`}
        />
      )}
      </div>
      <figcaption className="grafico-rotulos" aria-hidden="true">
        <span>{diaCorto(puntos[0].fecha)}</span>
        <span>{diaCorto(puntos[puntos.length - 1].fecha)}</span>
      </figcaption>
      <TablaDatos titulo={titulo} columnas={['Fecha', 'Saldo proyectado']} filas={puntos.map((p) => [fechaDia(p.fecha), formatearPesos(p.saldo)])} />
    </figure>
  );
}

export interface FilaBarra {
  clave: string;
  nombre: string;
  valor: number;
  /** Texto a la derecha de la barra (por defecto, el valor en pesos). */
  rotulo?: string;
}

/** Barras horizontales para comparar categorías; los valores negativos van en rojo y hacia el mismo lado. */
export function BarrasHorizontales({ titulo, filas, columnaValor }: { titulo: string; filas: FilaBarra[]; columnaValor: string }) {
  const id = useId();
  const maximo = Math.max(1, ...filas.map((f) => Math.abs(f.valor)));
  return (
    <figure className="grafico">
      <p id={`${id}-t`} className="visualmente-oculto">{titulo}</p>
      <ul className="barras-h" aria-labelledby={`${id}-t`}>
        {filas.map((f) => (
          <li key={f.clave}>
            <span className="barras-h-nombre" title={f.nombre}>{f.nombre}</span>
            <svg width="100%" height={20} className="barras-h-svg" aria-hidden="true">
              <rect x={0} y={4} width="100%" height={12} rx={4} className="barras-h-pista" />
              {f.valor !== 0 && <rect x={0} y={4} width={`${Math.max(1, (Math.abs(f.valor) / maximo) * 100)}%`} height={12} rx={4} className={f.valor < 0 ? 'barras-h-valor negativa' : 'barras-h-valor'} />}
            </svg>
            <span className={`numero chico${f.valor < 0 ? ' texto-peligro' : ''}`}>{f.rotulo ?? formatearPesos(f.valor)}</span>
          </li>
        ))}
      </ul>
      <TablaDatos titulo={titulo} columnas={['Categoría', columnaValor]} filas={filas.map((f) => [f.nombre, f.rotulo ?? formatearPesos(f.valor)])} />
    </figure>
  );
}
