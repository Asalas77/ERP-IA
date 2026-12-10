import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import { nombreBanco, type CuentaTesoreria, type TipoCuentaTesoreria } from './tipos';

/** Cuentas de tesorería (bancos, cajas chicas, etc.), compartidas por los selectores. */
export function useCuentasTesoreria() {
  return useQuery({
    queryKey: ['tesoreria', 'cuentas'],
    queryFn: async () => (await api.get<{ datos: CuentaTesoreria[] }>('/tesoreria/cuentas')).data.datos,
    staleTime: 30_000,
  });
}

export const textoCuentaTesoreria = (c: CuentaTesoreria) =>
  `${c.nombre}${c.banco ? ` · ${nombreBanco(c.banco)}` : ''}${c.numero ? ` ${c.numero}` : ''}${c.moneda && c.moneda !== 'CLP' ? ` (${c.moneda})` : ''}`;

/** Lista desplegable de cuentas de tesorería activas, filtrada por tipo. */
export function SelectorCuentaTesoreria({
  etiqueta = 'Cuenta',
  valor,
  alCambiar,
  tipos = ['banco'],
  opcional,
  requerido = true,
}: {
  etiqueta?: string;
  valor: string;
  alCambiar(id: string): void;
  tipos?: TipoCuentaTesoreria[];
  /** Agrega una opción vacía con este texto. */
  opcional?: string;
  requerido?: boolean;
}) {
  const cuentas = useCuentasTesoreria();
  const lista = (cuentas.data ?? []).filter((c) => c.activa && tipos.includes(c.tipo));
  return (
    <label className="campo">
      <span className="etiqueta">{etiqueta}</span>
      <select value={valor} onChange={(e) => alCambiar(e.target.value)} required={requerido && !opcional}>
        {opcional !== undefined ? <option value="">{opcional}</option> : <option value="" disabled>Elige una cuenta…</option>}
        {lista.map((c) => <option key={c.id} value={c.id}>{textoCuentaTesoreria(c)}</option>)}
      </select>
    </label>
  );
}

/** Monto con signo: los abonos en verde y los cargos en rojo. */
export function MontoConSigno({ monto }: { monto: number }) {
  const texto = `${monto < 0 ? '−' : '+'}$${Math.abs(monto).toLocaleString('es-CL')}`;
  return <span className={monto < 0 ? 'texto-peligro' : 'texto-exito'}>{texto}</span>;
}

/** Número entero desde lo que escribe la persona ("1.234.567" o "$ 1.234"). */
export const aEntero = (t: string) => {
  const limpio = t.replace(/[$\s.]/g, '').replace(',', '.');
  const n = Math.round(Number(limpio));
  return Number.isFinite(n) ? n : 0;
};

export const porcentaje = (n: number) => `${Math.round(n * 100)} %`;
