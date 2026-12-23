import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { Campo, CampoRut } from '../../componentes/Campos';
import { rutVisible } from '../../formato';
import { hoy } from '../compras/tipos';
import type { DatoTransporte, Transporte } from './tipos';

export interface DatosTransporte {
  propio: boolean;
  transportista: string;
  choferRut: string;
  choferNombre: string;
  patente: string;
  patenteCarro: string;
  fechaSalida: string;
  horaSalida: string;
  /** Lo que no se sabe de un transportista externo: se declara así en la guía. */
  sinDato: DatoTransporte[];
}

export const transporteVacio = (): DatosTransporte => ({
  propio: true, transportista: '', choferRut: '', choferNombre: '', patente: '', patenteCarro: '', fechaSalida: hoy(), horaSalida: '', sinDato: [],
});

export function aTransporte(d: DatosTransporte, rutEmpresa: string): Transporte {
  const sinDato = d.propio ? [] : d.sinDato;
  const valor = (campo: DatoTransporte, v: string) => (sinDato.includes(campo) ? undefined : v.trim() || undefined);
  const transportista = d.propio ? rutEmpresa : valor('transportista', d.transportista);
  const [rut, nombre] = [valor('choferRut', d.choferRut), valor('choferNombre', d.choferNombre)];
  const fechaSalida = valor('fechaSalida', d.fechaSalida);
  return {
    categoria: d.propio ? 'autogestionado' : 'tercerizado',
    transportista: transportista ? { rut: transportista } : undefined,
    chofer: rut || nombre ? { rut, nombre } : undefined,
    patente: valor('patente', d.patente),
    patenteCarro: d.patenteCarro.trim() || undefined,
    fechaSalida,
    horaSalida: fechaSalida ? d.horaSalida || undefined : undefined,
    sinDato,
  };
}

interface Usados {
  choferes: { rut: string; nombre: string }[];
  patentes: string[];
  transportistas: string[];
}

/** Quién lleva la mercadería y cuándo sale. Ofrece los choferes, patentes y transportistas que la empresa ya usó. */
export default function FormTransporte({ valor: d, alCambiar, errores }: { valor: DatosTransporte; alCambiar(d: DatosTransporte): void; errores: Record<string, string> }) {
  const { yo } = useAuth();
  const usados = useQuery({ queryKey: ['despachos', 'transportes'], queryFn: async () => (await api.get<Usados>('/despachos/transportes')).data });
  const cambiar = (cambios: Partial<DatosTransporte>) => alCambiar({ ...d, ...cambios });
  const desconocido = (campo: DatoTransporte) => !d.propio && d.sinDato.includes(campo);
  const error = (ruta: string) => errores[`transporte.${ruta}`];
  /** «No lo sé» de un dato que solo conoce el transportista externo. */
  const noSe = (campo: DatoTransporte, nombre: string) =>
    !d.propio && (
      <label className="casilla chico">
        <input type="checkbox" checked={desconocido(campo)} onChange={(e) => cambiar({ sinDato: e.target.checked ? [...d.sinDato, campo] : d.sinDato.filter((x) => x !== campo) })} aria-label={`No sé ${nombre}`} />
        No lo sé
      </label>
    );

  return (
    <fieldset className="transporte">
      <legend>Transporte</legend>
      <div className="opciones-transporte">
        <label className="casilla"><input type="radio" name="transporte" checked={d.propio} onChange={() => cambiar({ propio: true })} /> Con vehículo propio</label>
        <label className="casilla"><input type="radio" name="transporte" checked={!d.propio} onChange={() => cambiar({ propio: false })} /> Con un transportista externo</label>
      </div>
      {d.propio && <p className="tenue chico">Transporta {yo?.empresa.razonSocial}, {rutVisible(yo?.empresa.rut)}.</p>}
      <div className="rejilla-2">
        {!d.propio && (
          <div>
            <CampoRut
              etiqueta="RUT del transportista" valor={d.transportista} alCambiar={(v) => cambiar({ transportista: v })} list="transportistas-usados" disabled={desconocido('transportista')} error={error('transportista.rut')}
            />
            {noSe('transportista', 'el RUT del transportista')}
          </div>
        )}
        <div>
          <Campo
            etiqueta="Nombre del chofer" maxLength={30} valor={d.choferNombre} list="choferes-usados" autoComplete="off" disabled={desconocido('choferNombre')} error={error('chofer.nombre')}
            alCambiar={(v) => {
              const conocido = usados.data?.choferes.find((c) => c.nombre === v);
              cambiar({ choferNombre: v, ...(conocido ? { choferRut: rutVisible(conocido.rut) } : {}) });
            }}
          />
          {noSe('choferNombre', 'el nombre del chofer')}
        </div>
        <div>
          <CampoRut etiqueta="RUT del chofer" valor={d.choferRut} alCambiar={(v) => cambiar({ choferRut: v })} disabled={desconocido('choferRut')} error={error('chofer.rut')} />
          {noSe('choferRut', 'el RUT del chofer')}
        </div>
        <div>
          <Campo
            etiqueta="Patente" maxLength={10} placeholder="BCDF12" valor={d.patente} alCambiar={(v) => cambiar({ patente: v.toUpperCase() })} list="patentes-usadas" autoComplete="off" disabled={desconocido('patente')} error={error('patente')}
          />
          {noSe('patente', 'la patente')}
        </div>
        <Campo etiqueta="Patente del carro (opcional)" maxLength={10} valor={d.patenteCarro} alCambiar={(v) => cambiar({ patenteCarro: v.toUpperCase() })} error={error('patenteCarro')} />
        <div>
          <Campo etiqueta="Fecha de salida" type="date" min={hoy()} valor={d.fechaSalida} alCambiar={(v) => cambiar({ fechaSalida: v })} disabled={desconocido('fechaSalida')} error={error('fechaSalida')} />
          {noSe('fechaSalida', 'la fecha de salida')}
        </div>
        <Campo etiqueta="Hora de salida (opcional)" type="time" valor={d.horaSalida} alCambiar={(v) => cambiar({ horaSalida: v })} disabled={desconocido('fechaSalida')} error={error('horaSalida')} />
      </div>
      <datalist id="choferes-usados">{usados.data?.choferes.map((c) => <option key={c.rut} value={c.nombre}>{rutVisible(c.rut)}</option>)}</datalist>
      <datalist id="patentes-usadas">{usados.data?.patentes.map((p) => <option key={p} value={p} />)}</datalist>
      <datalist id="transportistas-usados">{usados.data?.transportistas.map((r) => <option key={r} value={rutVisible(r)} />)}</datalist>
    </fieldset>
  );
}

/** El transporte de una guía ya emitida, en una lista de datos. */
export function TransporteUsado({ transporte: t }: { transporte: Partial<Transporte> }) {
  if (!t.categoria) return <p className="tenue">No se indicó el transporte.</p>;
  const no = 'No se sabe';
  const filas: [string, string | undefined][] = [
    ['Lo lleva', `${t.categoria === 'autogestionado' ? 'Vehículo propio' : 'Transportista externo'}${t.transportista ? `, ${rutVisible(t.transportista.rut)}` : ''}`],
    ['Chofer', [t.chofer?.nombre, rutVisible(t.chofer?.rut)].filter(Boolean).join(', ') || no],
    ['Patente', [t.patente, t.patenteCarro && `carro ${t.patenteCarro}`].filter(Boolean).join(', ') || no],
    ['Salida', t.fechaSalida ? `${t.fechaSalida.split('-').reverse().join('-')}${t.horaSalida ? ` a las ${t.horaSalida}` : ''}` : no],
  ];
  return <dl className="datos-guia">{filas.map(([nombre, valor]) => <div key={nombre}><dt>{nombre}</dt><dd>{valor}</dd></div>)}</dl>;
}
