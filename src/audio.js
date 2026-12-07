// Procedural Web Audio API hardwood synthesizer (zero external assets required)
export class WoodAudio {
  constructor() {
    this.ctx = null;
    this.noiseBuffer = null;
    this.scrapeGain = null;
    this.scrapeFilter = null;
    this.lastImpactTime = 0;
    this.activeVoices = 0;
    this.maxVoices = 12;
  }

  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    this._createNoiseBuffer();
    this._setupScrapeLoop();
  }

  _createNoiseBuffer() {
    const sampleRate = this.ctx.sampleRate;
    const length = sampleRate * 2;
    const buffer = this.ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    // Warm pink-tinted noise for authentic wooden friction
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.950 * b2 + white * 0.048;
      data[i] = (b0 + b1 + b2 + white * 0.14) * 1.4;
    }
    this.noiseBuffer = buffer;
  }

  _setupScrapeLoop() {
    if (!this.ctx || !this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 680;
    filter.Q.value = 2.4;

    const gain = this.ctx.createGain();
    gain.gain.value = 0.0001;

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    src.start();

    this.scrapeFilter = filter;
    this.scrapeGain = gain;
  }

  // Modulate subtle wood-on-wood friction scrape sound while sliding a block
  setScrape(speed, loadFactor = 0.5) {
    if (!this.ctx || !this.scrapeGain || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const clampedSpeed = Math.min(1, Math.max(0, (speed - 0.03) / 1.4));
    const targetGain = clampedSpeed * (0.045 + loadFactor * 0.055);
    const targetFreq = 460 + clampedSpeed * 520 + loadFactor * 260;

    this.scrapeGain.gain.setTargetAtTime(Math.max(0.0001, targetGain), now, 0.04);
    this.scrapeFilter.frequency.setTargetAtTime(targetFreq, now, 0.05);
  }

  stopScrape() {
    if (!this.ctx || !this.scrapeGain) return;
    this.scrapeGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.04);
  }

  // Crisp resonant hardwood clack or deeper walnut table thud
  playWoodImpact(intensity = 0.5, isTable = false) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    // Rate-limit dense collapse cascades cleanly
    if (now - this.lastImpactTime < 0.022 && this.activeVoices > 6) return;
    if (this.activeVoices >= this.maxVoices) return;

    this.lastImpactTime = now;
    this.activeVoices++;

    const vol = Math.min(0.45, Math.max(0.02, intensity * (isTable ? 0.42 : 0.34)));

    // 1. Short crisp transient click (noise burst through wood bandpass)
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const offset = Math.random() * 1.2;

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = isTable
      ? 240 + Math.random() * 180
      : 680 + Math.random() * 540;
    bp.Q.value = isTable ? 1.8 : 3.2;

    const noiseGain = this.ctx.createGain();
    noiseGain.gain.setValueAtTime(vol, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.0008, now + (isTable ? 0.085 : 0.055));

    src.connect(bp);
    bp.connect(noiseGain);
    noiseGain.connect(this.ctx.destination);
    src.start(now, offset, 0.1);

    // 2. Hardwood tonal body knock (two fast decaying woody sine/triangle partials)
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    const baseFreq = isTable
      ? 125 + Math.random() * 45
      : 390 + Math.random() * 240;
    osc.frequency.setValueAtTime(baseFreq * 1.15, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.88, now + 0.045);

    const oscGain = this.ctx.createGain();
    oscGain.gain.setValueAtTime(vol * 0.65, now);
    oscGain.gain.exponentialRampToValueAtTime(0.0008, now + (isTable ? 0.095 : 0.06));

    osc.connect(oscGain);
    oscGain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.11);

    osc.onended = () => {
      this.activeVoices = Math.max(0, this.activeVoices - 1);
    };
  }

  // Subtle tactile pop when a block slides completely free
  playExtractPop() {
    this.playWoodImpact(0.28, false);
  }
}
