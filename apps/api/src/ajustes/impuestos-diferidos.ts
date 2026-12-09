/**
 * Impuestos diferidos (NIIF para las pymes, sección 29): las diferencias temporarias entre el libro IFRS y el
 * tributario de cada cuenta de balance, por la tasa del impuesto a la renta. Es puro.
 *
 * Con saldos deudores (debe − haber) de cada libro, la diferencia ifrs − tributario dice qué genera, sea la cuenta de
 * activo o de pasivo:
 * - negativa: el activo vale menos en IFRS que en lo tributario (una estimación) o el pasivo vale más (una provisión):
 *   se deducirá en el futuro → activo por impuesto diferido;
 * - positiva: el activo vale más en IFRS (la depreciación instantánea o acelerada tributaria) o el pasivo vale menos:
 *   tributará en el futuro → pasivo por impuesto diferido.
 * Los saldos de activo y de pasivo por impuesto diferido se presentan sin compensar.
 */

export interface SaldoBalance {
  cuentaId: string;
  codigo: string;
  nombre: string;
  tipo: 'activo' | 'pasivo';
  /** Saldos deudores (debe − haber) en cada libro. */
  ifrs: number;
  tributario: number;
}

export interface Diferencia {
  cuentaId: string;
  codigo: string;
  nombre: string;
  tipo: 'activo' | 'pasivo';
  /** Importes en libros (activo: saldo deudor; pasivo: saldo acreedor). */
  baseIfrs: number;
  baseTributaria: number;
  diferencia: number;
  tasa: number;
  activoPasivo: 'activo' | 'pasivo';
  monto: number;
}

export function calcularImpuestosDiferidos(saldos: SaldoBalance[], tasa: number): { diferencias: Diferencia[]; objetivoActivo: number; objetivoPasivo: number } {
  const diferencias = saldos
    .filter((s) => s.ifrs !== s.tributario)
    .map((s): Diferencia => {
      const signo = s.tipo === 'activo' ? 1 : -1;
      // `|| 0`: sin −0 en las bases de un pasivo con saldo 0.
      const baseIfrs = signo * s.ifrs || 0, baseTributaria = signo * s.tributario || 0;
      return {
        cuentaId: s.cuentaId, codigo: s.codigo, nombre: s.nombre, tipo: s.tipo, baseIfrs, baseTributaria, diferencia: baseIfrs - baseTributaria, tasa,
        activoPasivo: s.ifrs - s.tributario < 0 ? 'activo' : 'pasivo', monto: Math.round((Math.abs(s.ifrs - s.tributario) * tasa) / 100),
      };
    });
  const suma = (lado: 'activo' | 'pasivo') => diferencias.filter((d) => d.activoPasivo === lado).reduce((t, d) => t + d.monto, 0);
  return { diferencias, objetivoActivo: suma('activo'), objetivoPasivo: suma('pasivo') };
}

export const AVISO_TRANSPARENTE = 'Régimen transparente: no hay impuesto diferido';
