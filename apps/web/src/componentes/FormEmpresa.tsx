import type { DatosEmpresa } from '../auth';
import type { Rubro } from '../tipos';
import { Aviso, Campo, CampoRut, SelectorRubro } from './Campos';

export type BorradorEmpresa = Omit<DatosEmpresa, 'rubro'> & { rubro: Rubro | '' };

export const EMPRESA_VACIA: BorradorEmpresa = { rut: '', razonSocial: '', nombreFantasia: '', giro: '', rubro: '' };

/** Campos de una empresa nueva, compartidos por el registro y por "Nueva empresa". */
export function CamposEmpresa({
  datos,
  alCambiar,
  errores,
  prefijo = '',
}: {
  datos: BorradorEmpresa;
  alCambiar(parcial: Partial<BorradorEmpresa>): void;
  errores: Record<string, string>;
  /** Prefijo de los errores de la API ("empresa." en el registro). */
  prefijo?: string;
}) {
  const error = (campo: string) => errores[`${prefijo}${campo}`];
  return (
    <>
      <div className="rejilla-2">
        <CampoRut etiqueta="RUT de la empresa" valor={datos.rut} alCambiar={(rut) => alCambiar({ rut, confirmaRutRepetido: undefined })} error={error('rut')} required />
        <Campo etiqueta="Razón social" valor={datos.razonSocial} alCambiar={(razonSocial) => alCambiar({ razonSocial })} error={error('razonSocial')} required minLength={2} maxLength={100} placeholder="Comercial Ejemplo SpA" />
        <Campo etiqueta="Nombre de fantasía" valor={datos.nombreFantasia ?? ''} alCambiar={(nombreFantasia) => alCambiar({ nombreFantasia })} error={error('nombreFantasia')} maxLength={100} placeholder="Opcional: el nombre que ven tus clientes" />
        <Campo etiqueta="Giro" valor={datos.giro ?? ''} alCambiar={(giro) => alCambiar({ giro })} error={error('giro')} maxLength={80} placeholder="Opcional: como aparece en el SII" />
      </div>
      <SelectorRubro valor={datos.rubro} alCambiar={(rubro) => alCambiar({ rubro })} />
      {error('rubro') && <small className="campo-error">{error('rubro')}</small>}
    </>
  );
}

/** Aviso de RUT ya registrado por otra empresa sin verificar, con la confirmación para crearla igual. */
export function RutRepetido({ datos, alCambiar }: { datos: BorradorEmpresa; alCambiar(parcial: Partial<BorradorEmpresa>): void }) {
  return (
    <Aviso tipo="practica">
      <strong>Ya hay una empresa registrada con ese RUT.</strong> Nadie ha verificado aún que sea suyo. Si la creó alguien de tu equipo, pídele que te invite en vez de crear otra.
      <label className="casilla">
        <input type="checkbox" checked={datos.confirmaRutRepetido ?? false} onChange={(e) => alCambiar({ confirmaRutRepetido: e.target.checked })} />
        El RUT es de mi empresa: crearla igual
      </label>
    </Aviso>
  );
}

/** Quita los campos opcionales vacíos antes de enviar. */
export function aDatosEmpresa(b: BorradorEmpresa): DatosEmpresa {
  return {
    rut: b.rut,
    razonSocial: b.razonSocial,
    rubro: b.rubro as Rubro,
    ...(b.confirmaRutRepetido ? { confirmaRutRepetido: true } : {}),
    ...(b.nombreFantasia?.trim() ? { nombreFantasia: b.nombreFantasia } : {}),
    ...(b.giro?.trim() ? { giro: b.giro } : {}),
  };
}
