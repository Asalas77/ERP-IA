import { FormEvent, useState } from 'react';
import { AxiosError } from 'axios';
import { esRutValido } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { CampoRut } from '../../componentes/Campos';
import FormCliente from '../../componentes/FormCliente';
import { rutVisible } from '../../formato';
import type { Cliente } from '../../tipos';
import Modal from '../../componentes/Modal';

/**
 * Busca un cliente por RUT y, si no existe o le faltan datos, deja crearlo o completarlo ahí mismo.
 * Para facturar exige giro, dirección y comuna; para una nota de crédito basta con RUT y nombre.
 */
export default function SelectorCliente({ titulo, paraFacturar, alElegir, alCerrar }: { titulo: string; paraFacturar: boolean; alElegir(c: Cliente): void; alCerrar(): void }) {
  const { puede } = useAuth();
  const [rut, setRut] = useState('');
  const [encontrado, setEncontrado] = useState<Cliente | null>(null);
  const [creando, setCreando] = useState(false);
  const [error, setError] = useState('');

  const buscar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEncontrado(null);
    setCreando(false);
    if (!esRutValido(rut)) return setError('Revisa el RUT: el dígito verificador no corresponde');
    try {
      const { data } = await api.get<Cliente>(`/clientes/rut/${encodeURIComponent(rut)}`);
      if (!paraFacturar || data.facturable) return alElegir(data);
      setEncontrado(data);
    } catch (err) {
      if ((err as AxiosError).response?.status === 404) setCreando(true);
      else setError(mensajeError(err));
    }
  };

  const formulario = (creando || encontrado) && (
    puede('clientes.editar') ? (
      <>
        <p className="tenue">{encontrado ? `A ${encontrado.razonSocial} le faltan datos para facturar.` : `No hay un cliente con el RUT ${rutVisible(rut)}: créalo.`}</p>
        <FormCliente cliente={encontrado ?? undefined} rutInicial={rut} paraFacturar={paraFacturar} alGuardar={alElegir} alCancelar={alCerrar} />
      </>
    ) : (
      <div className="aviso aviso-error">Ese cliente no existe o le faltan datos, y no tienes permiso para crear clientes. Pídeselo a un encargado.</div>
    )
  );

  return (
    <Modal titulo={titulo} alCerrar={alCerrar} ancho>
      {!formulario && (
        <form className="formulario" onSubmit={buscar}>
          <CampoRut etiqueta="RUT del cliente" valor={rut} alCambiar={setRut} autoFocus />
          {error && <div className="aviso aviso-error">{error}</div>}
          <div className="acciones">
            <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
            <button className="boton primario">Buscar</button>
          </div>
        </form>
      )}
      {formulario}
    </Modal>
  );
}
