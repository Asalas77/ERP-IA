import { useEffect, useId, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { fechaDia, rutVisible } from '../../formato';
import type { Cliente } from '../../tipos';
import type { Proveedor } from '../compras/tipos';
import type { CentroCosto, Cuenta, CuentaCorta } from './tipos';

/** El plan de cuentas (activas, o todas con `todas`), compartido por los selectores. */
export function useCuentas(todas = false) {
  return useQuery({
    queryKey: ['contabilidad', 'cuentas', todas],
    queryFn: async () => (await api.get<Cuenta[]>('/contabilidad/cuentas', { params: { todas: todas ? '1' : undefined } })).data,
    staleTime: 60_000,
  });
}

export function useCentrosCosto() {
  return useQuery({
    queryKey: ['contabilidad', 'centros-costo'],
    queryFn: async () => (await api.get<CentroCosto[]>('/contabilidad/centros-costo')).data,
    staleTime: 60_000,
  });
}

/** Minúsculas y sin tildes, para buscar "credito" y encontrar "crédito". */
export const normalizar = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export const textoCuenta = (c: CuentaCorta) => `${c.codigo} ${c.nombre}`;

/**
 * Busca y elige una cuenta por código o nombre. Por defecto ofrece solo las imputables y activas, que son las que
 * reciben líneas; se maneja con el teclado (flechas, Enter y Escape).
 */
export function SelectorCuenta({
  etiqueta = 'Cuenta',
  valor,
  alCambiar,
  ocultarEtiqueta,
  incluirInactivas,
  deshabilitado,
  requerido,
  admite,
}: {
  etiqueta?: string;
  valor: CuentaCorta | null;
  alCambiar(c: Cuenta | null): void;
  /** La etiqueta queda solo para lectores de pantalla (en tablas). */
  ocultarEtiqueta?: boolean;
  /** Para consultar: también ofrece cuentas desactivadas. */
  incluirInactivas?: boolean;
  deshabilitado?: boolean;
  requerido?: boolean;
  /** Filtro adicional sobre las imputables (por ejemplo, solo cuentas de resultados o de activo). */
  admite?(c: Cuenta): boolean;
}) {
  const id = useId();
  const cuentas = useCuentas(incluirInactivas);
  const [texto, setTexto] = useState('');
  const [abierto, setAbierto] = useState(false);
  const [activo, setActivo] = useState(0);

  const opciones = useMemo(() => {
    const q = normalizar(texto.trim());
    if (!q) return [];
    const imputables = (cuentas.data ?? []).filter((c) => c.imputable && (incluirInactivas || c.activa) && (!admite || admite(c)));
    const porCodigo = imputables.filter((c) => c.codigo.startsWith(q));
    const porNombre = imputables.filter((c) => !c.codigo.startsWith(q) && (normalizar(c.nombre).includes(q) || c.codigo.replace(/\./g, '').startsWith(q.replace(/\./g, ''))));
    return [...porCodigo, ...porNombre].slice(0, 12);
  }, [texto, cuentas.data, incluirInactivas, admite]);

  const elegir = (c: Cuenta) => {
    alCambiar(c);
    setTexto('');
    setAbierto(false);
  };
  const tecla = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && opciones.length) {
      e.preventDefault();
      setAbierto(true);
      setActivo((activo + 1) % opciones.length);
    } else if (e.key === 'ArrowUp' && opciones.length) {
      e.preventDefault();
      setActivo((activo - 1 + opciones.length) % opciones.length);
    } else if (e.key === 'Enter' && abierto && opciones[activo]) {
      e.preventDefault();
      elegir(opciones[activo]);
    } else if (e.key === 'Escape' && abierto) {
      e.stopPropagation();
      setAbierto(false);
    }
  };

  if (valor) {
    return (
      <div className="campo selector-cuenta">
        {ocultarEtiqueta ? null : <span className="etiqueta">{etiqueta}</span>}
        <div className="elegido-linea">
          <span className="cuenta-elegida" title={textoCuenta(valor)}><span className="codigo-cuenta">{valor.codigo}</span> {valor.nombre}</span>
          {!deshabilitado && (
            <button type="button" className="boton fantasma chico" onClick={() => alCambiar(null)} aria-label={`Cambiar ${etiqueta.toLowerCase()}: ${textoCuenta(valor)}`}>
              Cambiar
            </button>
          )}
        </div>
      </div>
    );
  }
  const lista = `${id}-lista`;
  const mostrar = abierto && texto.trim().length > 0;
  return (
    <div className="campo selector-producto selector-cuenta">
      <label htmlFor={id} className={ocultarEtiqueta ? 'visualmente-oculto' : undefined}>{etiqueta}</label>
      <input
        id={id}
        type="search"
        role="combobox"
        aria-expanded={mostrar}
        aria-controls={lista}
        aria-autocomplete="list"
        aria-activedescendant={mostrar && opciones[activo] ? `${id}-op-${activo}` : undefined}
        placeholder="Código o nombre…"
        value={texto}
        onChange={(e) => { setTexto(e.target.value); setActivo(0); setAbierto(true); }}
        onKeyDown={tecla}
        onFocus={() => setAbierto(true)}
        onBlur={() => setAbierto(false)}
        disabled={deshabilitado}
        required={requerido}
        autoComplete="off"
      />
      {mostrar && (
        <ul className="resultados" role="listbox" id={lista} aria-label="Cuentas" onMouseDown={(e) => e.preventDefault()}>
          {opciones.length ? (
            opciones.map((c, i) => (
              <li key={c.id} id={`${id}-op-${i}`} role="option" aria-selected={i === activo} className={i === activo ? 'activa' : undefined} onClick={() => elegir(c)} onMouseEnter={() => setActivo(i)}>
                <span className="codigo-cuenta">{c.codigo}</span> {c.nombre}
                {!c.activa && <span className="tenue chico"> · inactiva</span>}
              </li>
            ))
          ) : (
            <li className="tenue chico">{cuentas.isLoading ? 'Cargando el plan de cuentas…' : 'Ninguna cuenta imputable coincide'}</li>
          )}
        </ul>
      )}
    </div>
  );
}

export interface Auxiliar {
  id: string;
  nombre: string;
  rut: string | null;
}

/** Busca un cliente o proveedor por nombre o RUT, para las cuentas que exigen auxiliar. */
export function SelectorAuxiliar({ tipo, valor, alCambiar, ocultarEtiqueta }: { tipo: 'cliente' | 'proveedor'; valor: Auxiliar | null; alCambiar(a: Auxiliar | null): void; ocultarEtiqueta?: boolean }) {
  const id = useId();
  const etiqueta = tipo === 'cliente' ? 'Cliente' : 'Proveedor';
  const [texto, setTexto] = useState('');
  const [buscar, setBuscar] = useState('');
  useEffect(() => {
    const espera = setTimeout(() => setBuscar(texto.trim()), 250);
    return () => clearTimeout(espera);
  }, [texto]);
  const resultados = useQuery({
    queryKey: [tipo === 'cliente' ? 'clientes' : 'proveedores', 'selector', buscar],
    queryFn: async () => {
      const ruta = tipo === 'cliente' ? '/clientes' : '/proveedores';
      const { data } = await api.get<(Cliente | Proveedor)[]>(ruta, { params: { buscar } });
      return data.slice(0, 8).map((x) => ({ id: x.id, nombre: x.razonSocial, rut: x.rut }));
    },
    enabled: buscar.length >= 2,
  });

  if (valor) {
    return (
      <div className="campo">
        {ocultarEtiqueta ? null : <span className="etiqueta">{etiqueta}</span>}
        <div className="elegido-linea">
          <span>{valor.nombre} {valor.rut && <span className="tenue chico">{rutVisible(valor.rut)}</span>}</span>
          <button type="button" className="boton fantasma chico" onClick={() => alCambiar(null)} aria-label={`Cambiar ${etiqueta.toLowerCase()}`}>Cambiar</button>
        </div>
      </div>
    );
  }
  return (
    <div className="campo selector-producto">
      <label htmlFor={id} className={ocultarEtiqueta ? 'visualmente-oculto' : undefined}>{etiqueta}</label>
      <input id={id} type="search" placeholder={`${etiqueta}: nombre o RUT…`} value={texto} onChange={(e) => setTexto(e.target.value)} autoComplete="off" />
      {buscar.length >= 2 && (
        <ul className="resultados" role="listbox">
          {resultados.data?.length ? (
            resultados.data.map((a) => (
              <li key={a.id}>
                <button type="button" onClick={() => { alCambiar(a); setTexto(''); }}>
                  {a.nombre} <span className="tenue chico">{rutVisible(a.rut)}</span>
                </button>
              </li>
            ))
          ) : (
            <li className="tenue chico">{resultados.isFetching ? 'Buscando…' : 'Sin resultados'}</li>
          )}
        </ul>
      )}
    </div>
  );
}

export interface FiltrosLibro {
  desde: string;
  hasta: string;
  libro: 'ifrs' | 'tributario';
  centroCostoId: string;
}

/**
 * Filtros de los informes guardados en la dirección (?desde=&hasta=&libro=&centroCostoId=), para que al ir del
 * balance al mayor y volver atrás se conserven.
 */
export function useFiltrosLibro(porDefecto: { desde: string; hasta: string }) {
  const [parametros, setParametros] = useSearchParams();
  const filtros: FiltrosLibro = {
    desde: parametros.get('desde') || porDefecto.desde,
    hasta: parametros.get('hasta') || porDefecto.hasta,
    libro: parametros.get('libro') === 'tributario' ? 'tributario' : 'ifrs',
    centroCostoId: parametros.get('centroCostoId') ?? '',
  };
  const cambiar = (p: Record<string, string>) => {
    const siguiente = new URLSearchParams(parametros);
    for (const [k, v] of Object.entries(p)) {
      if (v) siguiente.set(k, v);
      else siguiente.delete(k);
    }
    setParametros(siguiente, { replace: true });
  };
  return { filtros, parametros, cambiar };
}

/** Parámetros de consulta para la API a partir de los filtros (sin los vacíos). */
export const consultaLibro = (f: FiltrosLibro) => ({ desde: f.desde, hasta: f.hasta, libro: f.libro, centroCostoId: f.centroCostoId || undefined });

/** Lleva los filtros de un informe a otro: '/contabilidad/mayor?cuentaId=…&desde=…'. */
export function rutaCon(ruta: string, f: FiltrosLibro, extra: Record<string, string> = {}) {
  const p = new URLSearchParams(extra);
  p.set('desde', f.desde);
  p.set('hasta', f.hasta);
  if (f.libro !== 'ifrs') p.set('libro', f.libro);
  if (f.centroCostoId) p.set('centroCostoId', f.centroCostoId);
  return `${ruta}?${p.toString()}`;
}

/** Fechas, libro y centro de costo de los informes contables. */
export function BarraFiltros({ filtros, cambiar, children, sinCentro, sinDesde }: { filtros: FiltrosLibro; cambiar(p: Record<string, string>): void; children?: ReactNode; sinCentro?: boolean; sinDesde?: boolean }) {
  const centros = useCentrosCosto();
  return (
    <section className="tarjeta filtros filtros-libro no-imprimir">
      {children}
      {!sinDesde && (
        <label className="filtro-fecha">
          <span>Desde</span>
          <input type="date" value={filtros.desde} max={filtros.hasta} onChange={(e) => e.target.value && cambiar({ desde: e.target.value })} required />
        </label>
      )}
      <label className="filtro-fecha">
        <span>{sinDesde ? 'Al' : 'Hasta'}</span>
        <input type="date" value={filtros.hasta} min={sinDesde ? undefined : filtros.desde} onChange={(e) => e.target.value && cambiar({ hasta: e.target.value })} required />
      </label>
      <select aria-label="Libro" value={filtros.libro} onChange={(e) => cambiar({ libro: e.target.value === 'tributario' ? 'tributario' : '' })}>
        <option value="ifrs">Libro IFRS</option>
        <option value="tributario">Libro tributario</option>
      </select>
      {!sinCentro && (centros.data?.length ?? 0) > 0 && (
        <select aria-label="Centro de costo" value={filtros.centroCostoId} onChange={(e) => cambiar({ centroCostoId: e.target.value })}>
          <option value="">Todos los centros de costo</option>
          {centros.data?.map((c) => <option key={c.id} value={c.id}>{c.codigo} · {c.nombre}{c.activo ? '' : ' (inactivo)'}</option>)}
        </select>
      )}
    </section>
  );
}

/** Imprimir y exportar a CSV, en el encabezado de los informes. */
export function BotonesInforme({ alExportar, deshabilitado }: { alExportar(): void; deshabilitado?: boolean }) {
  return (
    <div className="acciones-linea no-imprimir">
      <button className="boton secundario" onClick={() => window.print()} disabled={deshabilitado}>Imprimir</button>
      <button className="boton secundario" onClick={alExportar} disabled={deshabilitado}>Exportar CSV</button>
    </div>
  );
}

/** Empresa, informe y rango: solo aparece en el papel. */
export function EncabezadoImpresion({ titulo, filtros, detalle }: { titulo: string; filtros: FiltrosLibro; detalle?: string }) {
  const { yo } = useAuth();
  if (!yo) return null;
  return (
    <div className="solo-impresion encabezado-impresion">
      <strong>{yo.empresa.razonSocial}</strong> · RUT {rutVisible(yo.empresa.rut)}
      <div>
        {titulo}{detalle ? ` · ${detalle}` : ''} · del {fechaDia(filtros.desde)} al {fechaDia(filtros.hasta)} · libro {filtros.libro === 'ifrs' ? 'IFRS' : 'tributario'}
      </div>
    </div>
  );
}
