import { useId, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { esRutValido, formatearRutParcial } from '@erpia/dominio';
import { RUBROS } from '../formato';
import type { Rubro } from '../tipos';
import { IconoBotella, IconoCarro, IconoPlato, IconoTuerca } from './Iconos';

interface PropsCampo extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange'> {
  etiqueta: string;
  valor: string;
  alCambiar(valor: string): void;
  error?: string;
  ayuda?: ReactNode;
}

/** Campo de texto con etiqueta, ayuda y error accesibles. */
export function Campo({ etiqueta, valor, alCambiar, error, ayuda, id, ...resto }: PropsCampo) {
  const generado = useId();
  const idCampo = id ?? generado;
  const idAyuda = `${idCampo}-ayuda`;
  return (
    <div className="campo">
      <label htmlFor={idCampo}>{etiqueta}</label>
      <input
        id={idCampo}
        value={valor}
        onChange={(e) => alCambiar(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error || ayuda ? idAyuda : undefined}
        {...resto}
      />
      {error ? (
        <small id={idAyuda} className="campo-error">{error}</small>
      ) : ayuda ? (
        <small id={idAyuda} className="campo-ayuda">{ayuda}</small>
      ) : null}
    </div>
  );
}

/** RUT con puntos y guion mientras se escribe, y aviso si el dígito verificador no corresponde. */
export function CampoRut({ etiqueta = 'RUT', valor, alCambiar, error, ...resto }: Omit<PropsCampo, 'etiqueta'> & { etiqueta?: string }) {
  const [tocado, setTocado] = useState(false);
  const invalido = tocado && valor.length > 2 && !esRutValido(valor);
  return (
    <Campo
      etiqueta={etiqueta}
      valor={valor}
      alCambiar={(v) => alCambiar(formatearRutParcial(v))}
      onBlur={() => setTocado(true)}
      error={error ?? (invalido ? 'Revisa el RUT: el dígito verificador no corresponde' : undefined)}
      placeholder="12.345.678-5"
      autoComplete="off"
      maxLength={12}
      {...resto}
    />
  );
}

const ICONOS_RUBRO: Record<Rubro, ReactNode> = {
  minimarket: <IconoCarro tam={22} />,
  botilleria: <IconoBotella tam={22} />,
  ferreteria: <IconoTuerca tam={22} />,
  restaurante: <IconoPlato tam={22} />,
};

/** Elección del rubro como tarjetas: define los valores iniciales del POS. */
export function SelectorRubro({ valor, alCambiar, deshabilitado }: { valor: Rubro | ''; alCambiar(r: Rubro): void; deshabilitado?: boolean }) {
  return (
    <fieldset className="rubros" disabled={deshabilitado}>
      <legend>Rubro</legend>
      {RUBROS.map((r) => (
        <label key={r.valor} className={`rubro${valor === r.valor ? ' elegido' : ''}`}>
          <input type="radio" name="rubro" value={r.valor} checked={valor === r.valor} onChange={() => alCambiar(r.valor)} required />
          <span className="rubro-icono">{ICONOS_RUBRO[r.valor]}</span>
          <span className="rubro-texto">
            <strong>{r.nombre}</strong>
            <small>{r.descripcion}</small>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

export function Aviso({ tipo = 'info', children }: { tipo?: 'info' | 'error' | 'exito' | 'practica'; children: ReactNode }) {
  return (
    <div className={`aviso aviso-${tipo}`} role={tipo === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}
