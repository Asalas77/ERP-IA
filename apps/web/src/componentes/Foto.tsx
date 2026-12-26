import { useState } from 'react';

/** Foto de un producto. Si no tiene, o no se pudo cargar (sin conexión), no ocupa lugar. */
export default function Foto({ id, clase }: { id: string | null | undefined; clase?: string }) {
  const [fallo, setFallo] = useState<string | null>(null);
  if (!id || fallo === id) return null;
  // Sin texto alternativo: el nombre del producto siempre está escrito al lado.
  return <img src={`/api/fotos/${id}`} alt="" loading="lazy" className={clase} onError={() => setFallo(id)} />;
}
