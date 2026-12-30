const LADO = 800;

/**
 * Achica una imagen y la vuelve a guardar en este equipo: pesa poco y pierde los datos ocultos del teléfono, como el lugar
 * donde se tomó. En JPG para las fotos; en PNG para los logos, que con letras se ven borrosos en JPG.
 */
export async function achicarImagen(archivo: File, tipo: 'image/jpeg' | 'image/png' = 'image/jpeg'): Promise<File> {
  const imagen = await createImageBitmap(archivo);
  const escala = Math.min(1, LADO / Math.max(imagen.width, imagen.height));
  const lienzo = document.createElement('canvas');
  lienzo.width = Math.max(1, Math.round(imagen.width * escala));
  lienzo.height = Math.max(1, Math.round(imagen.height * escala));
  const ctx = lienzo.getContext('2d')!;
  // Un PNG transparente quedaría con fondo negro.
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, lienzo.width, lienzo.height);
  ctx.drawImage(imagen, 0, 0, lienzo.width, lienzo.height);
  const blob = await new Promise<Blob | null>((ok) => lienzo.toBlob(ok, tipo, 0.82));
  if (!blob) throw new Error('sin imagen');
  return new File([blob], tipo === 'image/png' ? 'imagen.png' : 'imagen.jpg', { type: tipo });
}
