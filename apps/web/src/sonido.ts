let contexto: AudioContext | null = null;

/** Dos notas cortas para avisar que llegó algo. El navegador solo deja sonar después de un toque en la página: si no, no hace nada. */
export function sonarAviso() {
  try {
    contexto ??= new AudioContext();
    const ctx = contexto;
    if (ctx.state === 'suspended') ctx.resume().catch(() => undefined);
    [660, 880].forEach((frecuencia, i) => {
      const oscilador = ctx.createOscillator();
      const volumen = ctx.createGain();
      oscilador.frequency.value = frecuencia;
      volumen.gain.value = 0.2;
      oscilador.connect(volumen).connect(ctx.destination);
      oscilador.start(ctx.currentTime + i * 0.18);
      oscilador.stop(ctx.currentTime + i * 0.18 + 0.15);
    });
  } catch {
    // Sin audio disponible: el color en pantalla basta.
  }
}
