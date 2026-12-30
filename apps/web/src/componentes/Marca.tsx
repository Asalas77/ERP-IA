import { useQuery } from '@tanstack/react-query';
import { api } from '../api';

export interface Marca {
  /** Ruta de la API para pedir el logo; cambia con cada logo nuevo. */
  logo: string | null;
  pie: string | null;
  correoRespuesta: string | null;
  telefono: string | null;
  sitio: string | null;
}

export const CLAVE_MARCA = ['empresa', 'marca'];

/** El logo se pide con la sesión, así que no puede ir directo en un <img>: se lee y se pone dentro de la página. */
async function leerLogo(ruta: string): Promise<string> {
  const { data } = await api.get<Blob>(ruta.replace(/^\/api(?=\/)/, ''), { responseType: 'blob' });
  return new Promise((ok, mal) => {
    const lector = new FileReader();
    lector.onload = () => ok(String(lector.result));
    lector.onerror = () => mal(lector.error);
    lector.readAsDataURL(data);
  });
}

/** Logo, pie y contacto que llevan los documentos de la empresa. `lista` avisa cuándo ya se puede imprimir con ellos. */
export function useMarca() {
  const marca = useQuery({ queryKey: CLAVE_MARCA, queryFn: async () => (await api.get<Marca>('/empresa/marca')).data, staleTime: 5 * 60_000 });
  const ruta = marca.data?.logo ?? null;
  const logo = useQuery({ queryKey: ['empresa', 'logo', ruta], queryFn: () => leerLogo(ruta!), enabled: !!ruta, staleTime: Infinity });
  return {
    marca: marca.data, logo: ruta ? logo.data : undefined, error: marca.error, reintentar: marca.refetch,
    lista: !marca.isPending && (!ruta || !logo.isPending),
  };
}

/** Logo en el encabezado de una hoja para imprimir. Sin logo, no ocupa lugar. El nombre va escrito al lado. */
export function LogoHoja() {
  const { logo } = useMarca();
  return logo ? <img className="hoja-logo" src={logo} alt="" /> : null;
}

/** Teléfono, correo y sitio de la empresa, en una línea. */
export function ContactoHoja() {
  const { marca } = useMarca();
  const contacto = [marca?.telefono, marca?.correoRespuesta, marca?.sitio].filter(Boolean).join(' · ');
  return contacto ? <div>{contacto}</div> : null;
}

/** El pie que la empresa escribió para sus documentos: datos para transferir, horario, condiciones. */
export function PieHoja() {
  const { marca } = useMarca();
  return marca?.pie ? <p className="hoja-pie con-saltos">{marca.pie}</p> : null;
}
