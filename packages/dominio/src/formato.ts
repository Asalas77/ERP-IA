/** Separa miles con puntos, como se escribe en Chile: "1234567" -> "1.234.567". Recibe solo dígitos. */
export function agruparMiles(digitos: string): string {
  return digitos.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/** Enlace que abre WhatsApp con el mensaje escrito, o null si el teléfono no es un celular reconocible. Sin código de país, es chileno. */
export function enlaceWhatsapp(telefono: string | null | undefined, mensaje: string): string | null {
  const escrito = (telefono ?? '').trim();
  const digitos = escrito.replace(/\D/g, '').replace(/^00/, '');
  const conPais = /^9\d{8}$/.test(digitos) ? `56${digitos}` : /^569\d{8}$/.test(digitos) || (/^(\+|00)(?!\s*56)/.test(escrito) && /^\d{8,15}$/.test(digitos)) ? digitos : null;
  return conPais && `https://wa.me/${conPais}?text=${encodeURIComponent(mensaje)}`;
}
