import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';

interface MiPin {
  tiene: boolean;
  puedeAutorizar: boolean;
}
const CLAVE = ['autorizaciones', 'mi-pin'];

/** PIN con que un encargado autoriza en la caja de otra persona. Solo aparece a quien puede autorizar algo. */
export default function PinEncargado() {
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const estado = useQuery({ queryKey: CLAVE, queryFn: async () => (await api.get<MiPin>('/autorizaciones/pin')).data });
  const vacio = { clave: '', pin: '', repetir: '' };
  const [f, setF] = useState(vacio);
  const [repetido, setRepetido] = useState('');
  const [listo, setListo] = useState('');
  const guardar = useMutation({
    mutationFn: async () => (await api.put<MiPin>('/autorizaciones/pin', { clave: f.clave, pin: f.pin })).data,
    onSuccess: (r) => {
      qc.setQueryData(CLAVE, r);
      setF(vacio);
      setListo('Listo: tu PIN quedó guardado.');
    },
  });
  const quitar = useMutation({
    mutationFn: async () => (await api.delete<MiPin>('/autorizaciones/pin')).data,
    onSuccess: (r) => {
      qc.setQueryData(CLAVE, r);
      setListo('Quitaste tu PIN.');
    },
  });
  if (!estado.data || (!estado.data.puedeAutorizar && !estado.data.tiene)) return null;

  const numeros = (v: string) => v.replace(/\D/g, '').slice(0, 8);
  const enviar = (e: FormEvent) => {
    e.preventDefault();
    setListo('');
    const falla = f.pin !== f.repetir ? 'No coincide con el PIN' : '';
    setRepetido(falla);
    if (!falla) guardar.mutate();
  };
  const alQuitar = async () => {
    setListo('');
    if (await confirmar({ titulo: '¿Quitar tu PIN?', detalle: 'Ya no podrás autorizar en la caja de otra persona. Seguirás pudiendo aprobar desde tu sesión.', accion: 'Quitar PIN', peligro: true })) quitar.mutate();
  };
  const errores = erroresDeCampos(guardar.error);
  const fallo = guardar.error ?? quitar.error;

  return (
    <section className="tarjeta">
      <h2>PIN de encargado</h2>
      <p className="tenue">
        Con él autorizas en la caja de un vendedor un descuento sobre el tope, una devolución, un retiro o un crédito, sin cerrar su sesión. Es solo para esta empresa. {estado.data.tiene ? 'Ya tienes uno: puedes cambiarlo aquí.' : 'Todavía no tienes uno.'}
      </p>
      {listo && <Aviso tipo="exito">{listo}</Aviso>}
      {estado.data.puedeAutorizar && (
        <form className="formulario" onSubmit={enviar}>
          <Campo etiqueta="Tu contraseña" type="password" autoComplete="current-password" required valor={f.clave} alCambiar={(clave) => setF({ ...f, clave })} />
          <Campo etiqueta="PIN nuevo" type="password" inputMode="numeric" autoComplete="off" required minLength={4} valor={f.pin} alCambiar={(v) => setF({ ...f, pin: numeros(v) })} error={errores.pin} ayuda="De 4 a 8 números. No lo compartas: lo que autorices queda a tu nombre." />
          <Campo etiqueta="Repite el PIN" type="password" inputMode="numeric" autoComplete="off" required minLength={4} valor={f.repetir} alCambiar={(v) => setF({ ...f, repetir: numeros(v) })} error={repetido} />
          {fallo && <Aviso tipo="error">{mensajeError(fallo)}</Aviso>}
          <div className="acciones">
            {estado.data.tiene && <button type="button" className="boton secundario" disabled={quitar.isPending} onClick={alQuitar}>Quitar PIN</button>}
            <button className="boton primario" disabled={guardar.isPending}>{guardar.isPending ? 'Guardando…' : estado.data.tiene ? 'Cambiar PIN' : 'Crear PIN'}</button>
          </div>
        </form>
      )}
    </section>
  );
}
