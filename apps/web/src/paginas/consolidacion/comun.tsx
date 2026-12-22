import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatearPesos } from '@erpia/dominio';
import { api } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { leerDecimalMoneda } from '../../formato';
import { nombreSeccion, type LineaEeff, type RespuestaMapeo } from '../contabilidad/tipos';
import type { EmpresaDisponible, Grupo, GrupoResumen, MonedaGrupo } from './tipos';

/* ------------------------------------------------------------------ montos */

/** CLP sin decimales ($1.234); USD y EUR con 2 decimales y el código (USD 1.234,56). */
export function formatoGrupo(n: number, moneda: MonedaGrupo): string {
  if (moneda === 'CLP') return formatearPesos(Math.round(n));
  return `${moneda} ${n.toLocaleString('es-CL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Monto de un estado: los negativos entre paréntesis, como en los estados publicados. */
export function montoGrupo(n: number | null | undefined, moneda: MonedaGrupo): string {
  if (n === null || n === undefined) return '';
  return n < 0 ? `(${formatoGrupo(-n, moneda)})` : formatoGrupo(n, moneda);
}

/** Monto escrito por la persona en la moneda del grupo: entero en CLP, hasta 2 decimales en USD/EUR. NaN si no es válido. */
export function leerMontoGrupo(texto: string, moneda: MonedaGrupo): number {
  if (!texto.trim()) return 0;
  const n = leerDecimalMoneda(texto);
  if (!Number.isFinite(n) || n < 0) return NaN;
  return moneda === 'CLP' ? (Number.isInteger(n) ? n : NaN) : Math.round(n * 100) / 100;
}

/** Porcentaje legible: 60 -> "60 %"; 33.3333 -> "33,3333 %". */
export const porcentaje = (p: number) => `${p.toLocaleString('es-CL', { maximumFractionDigits: 4 })} %`;

/* ------------------------------------------------------------------ consultas */

export const claveGrupos = ['consolidacion', 'grupos'] as const;

export function useGrupos() {
  return useQuery({
    queryKey: claveGrupos,
    queryFn: async () => (await api.get<GrupoResumen[]>('/consolidacion/grupos')).data,
  });
}

export function useGrupo(id: string) {
  return useQuery({
    queryKey: ['consolidacion', 'grupo', id],
    queryFn: async () => (await api.get<Grupo>(`/consolidacion/grupos/${id}`)).data,
  });
}

export function useEmpresasDisponibles(habilitado = true) {
  return useQuery({
    queryKey: ['consolidacion', 'empresas-disponibles'],
    queryFn: async () => (await api.get<EmpresaDisponible[]>('/consolidacion/empresas-disponibles')).data,
    enabled: habilitado,
    staleTime: 60_000,
  });
}

/**
 * Líneas de los estados que reciben eliminaciones manuales: situación financiera (sf_*) y resultados por función (rf_*),
 * sin las calculadas. Salen del catálogo del mapeo a estados de la empresa activa.
 */
export function useLineasEeff() {
  const consulta = useQuery({
    queryKey: ['contabilidad', 'mapeo-eeff'],
    queryFn: async () => (await api.get<RespuestaMapeo>('/contabilidad/mapeo-eeff')).data,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const grupos = useMemo(() => {
    const lineas = (consulta.data?.lineas ?? [])
      .filter((l) => (l.estado === 'situacion' && l.codigo.startsWith('sf_')) || (l.estado === 'funcion' && l.codigo.startsWith('rf_')))
      .filter((l) => !l.calculada)
      .sort((a, b) => (a.estado === b.estado ? a.orden - b.orden : a.estado === 'situacion' ? -1 : 1));
    const r: { titulo: string; lineas: LineaEeff[] }[] = [];
    for (const l of lineas) {
      const titulo = l.estado === 'situacion' ? `Situación · ${nombreSeccion(l.seccion)}` : 'Resultados por función';
      const ultimo = r[r.length - 1];
      if (ultimo && ultimo.titulo === titulo) ultimo.lineas.push(l);
      else r.push({ titulo, lineas: [l] });
    }
    return r;
  }, [consulta.data]);
  const nombres = useMemo(() => new Map(grupos.flatMap((g) => g.lineas.map((l) => [l.codigo, l.nombre] as const))), [grupos]);
  return { consulta, grupos, nombres };
}

/* ------------------------------------------------------------------ avisos */

/** El aviso fijo de que las reglas están por validar, y las advertencias del cálculo, destacadas. */
export function AdvertenciasConsolidacion({ advertencias: todas, titulo }: { advertencias: string[]; titulo?: string }) {
  // El aviso fijo ya dice que todo está por validar: no se repite la advertencia general que dice eso.
  const advertencias = todas.filter((a) => !/^todas las reglas.*por validar con el contador/i.test(a));
  return (
    <>
      <Aviso tipo="practica">
        <strong>Por validar con el contador.</strong> La consolidación es un cálculo de presentación sobre los libros IFRS de cada empresa: no
        contabiliza nada. Sus reglas (eliminaciones, participaciones no controladoras, asociadas y conversión) son una propuesta que debe revisar tu contador.
      </Aviso>
      {advertencias.length > 0 && (
        <Aviso tipo="practica">
          <strong>{titulo ?? (advertencias.length === 1 ? 'Advertencia' : `${advertencias.length} advertencias`)}</strong>
          <ul className="lista-advertencias">
            {advertencias.map((a, i) => <li key={i}>{a}</li>)}
          </ul>
        </Aviso>
      )}
    </>
  );
}
