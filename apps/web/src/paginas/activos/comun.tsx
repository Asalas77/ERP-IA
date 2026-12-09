import { useQuery } from '@tanstack/react-query';
import { formatearPesos } from '@erpia/dominio';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { Campo } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import type { Sucursal } from '../../tipos';
import { leerMonto } from '../contabilidad/tipos';
import type { ConfiguracionTributaria } from '../impuestos/tipos';
import type { ClaseActivo, Componente, FilaDepreciacion } from './tipos';

export function useClases() {
  return useQuery({
    queryKey: ['activos', 'clases'],
    queryFn: async () => (await api.get<ClaseActivo[]>('/activos/clases')).data,
    staleTime: 60_000,
  });
}

export function useSucursales() {
  return useQuery({ queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data });
}

/**
 * Si la empresa está en un régimen Pro Pyme (la depreciación instantánea solo se permite ahí). Devuelve null si no
 * se sabe (sin permiso para ver impuestos): en ese caso decide la API.
 */
export function useEsProPyme(): boolean | null {
  const { puede } = useAuth();
  const config = useQuery({
    queryKey: ['impuestos', 'configuracion'],
    queryFn: async () => (await api.get<ConfiguracionTributaria>('/impuestos/configuracion')).data,
    enabled: puede('impuestos.ver'),
    retry: false,
  });
  if (!config.data) return null;
  return config.data.regimenTributario.startsWith('pro_pyme');
}

/** Un componente mientras se edita: los números como texto, tal cual se escriben. */
export interface BorradorComponente {
  nombre: string;
  valor: string;
  vida: string;
  residual: string;
}

export const componenteVacio = (vida = ''): BorradorComponente => ({ nombre: '', valor: '', vida, residual: '0' });

export const aBorradorComponente = (c: Componente): BorradorComponente => ({
  nombre: c.nombre,
  valor: String(c.valor),
  vida: String(c.vidaUtilFinancieraMeses),
  residual: String(c.valorResidual),
});

export const leerComponentes = (lista: BorradorComponente[]) =>
  lista.map((c) => ({
    nombre: c.nombre.trim(),
    valor: leerMonto(c.valor),
    vidaUtilFinancieraMeses: Math.round(Number(c.vida)),
    valorResidual: leerMonto(c.residual),
  }));

/** Problemas de los componentes, o '' si están bien: la suma debe ser igual al valor del activo. */
export function validarComponentes(lista: BorradorComponente[], valorActivo: number): string {
  if (!lista.length) return '';
  const leidos = leerComponentes(lista);
  if (leidos.some((c) => !c.nombre)) return 'Cada componente necesita un nombre';
  if (leidos.some((c) => !Number.isFinite(c.valor) || c.valor <= 0)) return 'Cada componente necesita un valor mayor que cero';
  if (leidos.some((c) => !Number.isInteger(c.vidaUtilFinancieraMeses) || c.vidaUtilFinancieraMeses < 1)) return 'Indica la vida útil en meses de cada componente';
  if (leidos.some((c) => !Number.isFinite(c.valorResidual) || c.valorResidual < 0 || c.valorResidual >= c.valor)) return 'El valor residual debe ser menor que el valor del componente';
  const suma = leidos.reduce((t, c) => t + c.valor, 0);
  if (suma !== valorActivo) return `Los componentes suman ${formatearPesos(suma)} y el activo vale ${formatearPesos(valorActivo || 0)}`;
  return '';
}

/** Lista editable de componentes, con la suma en vivo contra el valor del activo. */
export function EditorComponentes({ lista, alCambiar, valorActivo, vidaPorDefecto }: { lista: BorradorComponente[]; alCambiar(l: BorradorComponente[]): void; valorActivo: number; vidaPorDefecto: string }) {
  const cambiar = (i: number, p: Partial<BorradorComponente>) => alCambiar(lista.map((c, j) => (j === i ? { ...c, ...p } : c)));
  const suma = leerComponentes(lista).reduce((t, c) => t + (Number.isFinite(c.valor) ? c.valor : 0), 0);
  const diferencia = (Number.isFinite(valorActivo) ? valorActivo : 0) - suma;
  return (
    <div className="componentes">
      {lista.map((c, i) => (
        <fieldset key={i} className="componente">
          <legend className="visualmente-oculto">Componente {i + 1}</legend>
          <Campo etiqueta="Componente" valor={c.nombre} alCambiar={(nombre) => cambiar(i, { nombre })} required maxLength={120} placeholder="Ej.: Motor" />
          <Campo etiqueta="Valor" inputMode="numeric" className="monto" valor={c.valor} alCambiar={(valor) => cambiar(i, { valor })} required />
          <Campo etiqueta="Vida útil (meses)" type="number" min={1} step={1} valor={c.vida} alCambiar={(vida) => cambiar(i, { vida })} required />
          <Campo etiqueta="Valor residual" inputMode="numeric" className="monto" valor={c.residual} alCambiar={(residual) => cambiar(i, { residual })} />
          <button type="button" className="boton fantasma chico" onClick={() => alCambiar(lista.filter((_, j) => j !== i))} aria-label={`Quitar el componente ${i + 1}`}>
            Quitar
          </button>
        </fieldset>
      ))}
      <div className="acciones-linea componentes-pie">
        <button type="button" className="boton secundario chico" onClick={() => alCambiar([...lista, componenteVacio(vidaPorDefecto)])}>
          <IconoMas tam={14} /> Agregar componente
        </button>
        {lista.length > 0 && (
          <span className={`chico ${diferencia === 0 ? 'texto-exito' : 'texto-peligro'}`} role="status">
            Suman {formatearPesos(suma)}
            {diferencia === 0 ? ' · cuadra con el valor' : diferencia > 0 ? ` · faltan ${formatearPesos(diferencia)}` : ` · sobran ${formatearPesos(-diferencia)}`}
          </span>
        )}
      </div>
    </div>
  );
}

export interface MesDepreciacion {
  periodo: string;
  ifrs: number;
  tributario: number;
  proyeccion: boolean;
  asientoIds: string[];
}

/** La tabla de depreciación por mes, con las dos columnas (IFRS y tributario) y lo proyectado marcado. */
export function porMes(filas: FilaDepreciacion[]): MesDepreciacion[] {
  const mapa = new Map<string, MesDepreciacion>();
  for (const f of filas) {
    const m = mapa.get(f.periodo) ?? { periodo: f.periodo, ifrs: 0, tributario: 0, proyeccion: true, asientoIds: [] };
    if (f.libro === 'tributario') m.tributario += f.monto;
    else m.ifrs += f.monto;
    // Un mes es real si alguna de sus filas no es proyección.
    if (!f.proyeccion) m.proyeccion = false;
    if (f.asientoId && !m.asientoIds.includes(f.asientoId)) m.asientoIds.push(f.asientoId);
    mapa.set(f.periodo, m);
  }
  return [...mapa.values()].sort((a, b) => a.periodo.localeCompare(b.periodo));
}
