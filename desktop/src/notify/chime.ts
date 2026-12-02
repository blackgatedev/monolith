// Soft two-note chime, synthesized (no asset). Quiet by design: peak gain ~0.045.
let ctx: AudioContext | null = null;

export function chime() {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    const c = ctx;
    const t = c.currentTime + 0.01;
    const out = c.createBiquadFilter();
    out.type = 'lowpass';
    out.frequency.value = 5200;
    out.connect(c.destination);
    const notes: [freq: number, at: number, peak: number][] = [
      [987.77, 0, 0.045], // B5
      [1318.51, 0.12, 0.035], // E6
    ];
    for (const [freq, at, peak] of notes) {
      for (const [mult, gainMul] of [[1, 1], [2, 0.18]] as const) {
        const o = c.createOscillator();
        const g = c.createGain();
        o.type = 'sine';
        o.frequency.value = freq * mult;
        g.gain.setValueAtTime(0, t + at);
        g.gain.linearRampToValueAtTime(peak * gainMul, t + at + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.9);
        o.connect(g).connect(out);
        o.start(t + at);
        o.stop(t + at + 0.95);
      }
    }
  } catch {
    /* audio unavailable: stay silent */
  }
}
