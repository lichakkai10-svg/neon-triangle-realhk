import { RADIO_STATIONS } from '../core/GameConfig';

/**
 * Pure Web Audio API mixer for engine pitch, rain/typhoon ambience, weapons,
 * police sirens, UI chimes, and 7-channel parody radio with live breaking news.
 */
export class AudioSystem {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineOsc: OscillatorNode | null = null;
  private engineGain: GainNode | null = null;
  private rainGain: GainNode | null = null;
  private cityAmbGain: GainNode | null = null;
  private tireHissGain: GainNode | null = null;
  private sirenOsc: OscillatorNode | null = null;
  private sirenGain: GainNode | null = null;
  private radioTimer = 0;
  private radioBeat = 0;
  private sirenPhase = 0;

  private muted = false;
  private stationIdx = 0;
  private breakingNews = '';
  private newsExpiry = 0;

  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.34;
      this.masterGain.connect(this.ctx.destination);

      // Continuous engine tone
      this.engineOsc = this.ctx.createOscillator();
      this.engineOsc.type = 'sawtooth';
      this.engineOsc.frequency.value = 52;
      const engineFilter = this.ctx.createBiquadFilter();
      engineFilter.type = 'lowpass';
      engineFilter.frequency.value = 280;
      this.engineGain = this.ctx.createGain();
      this.engineGain.gain.value = 0;
      this.engineOsc.connect(engineFilter);
      engineFilter.connect(this.engineGain);
      this.engineGain.connect(this.masterGain);
      this.engineOsc.start();

      // Shared white-noise buffer for rain patter, city ambient air & wet tire hiss
      const bufSize = this.ctx.sampleRate * 2;
      const noiseBuf = this.ctx.createBuffer(1, bufSize, this.ctx.sampleRate);
      const data = noiseBuf.getChannelData(0);
      for (let i = 0; i < bufSize; i++) {
        data[i] = (Math.random() * 2 - 1) * 0.5;
      }

      // Rain patter loop
      const rainSrc = this.ctx.createBufferSource();
      rainSrc.buffer = noiseBuf;
      rainSrc.loop = true;
      const rainFilter = this.ctx.createBiquadFilter();
      rainFilter.type = 'bandpass';
      rainFilter.frequency.value = 1250;
      rainFilter.Q.value = 0.8;
      this.rainGain = this.ctx.createGain();
      this.rainGain.gain.value = 0;
      rainSrc.connect(rainFilter);
      rainFilter.connect(this.rainGain);
      this.rainGain.connect(this.masterGain);
      rainSrc.start();

      // Distant Victoria Harbour & Hong Kong street night ambience (warm low-pass urban hum)
      const citySrc = this.ctx.createBufferSource();
      citySrc.buffer = noiseBuf;
      citySrc.loop = true;
      const cityFilter = this.ctx.createBiquadFilter();
      cityFilter.type = 'lowpass';
      cityFilter.frequency.value = 210;
      this.cityAmbGain = this.ctx.createGain();
      this.cityAmbGain.gain.value = 0.045;
      citySrc.connect(cityFilter);
      cityFilter.connect(this.cityAmbGain);
      this.cityAmbGain.connect(this.masterGain);
      citySrc.start();

      // Wet-road tire spray hiss when driving fast in rain
      const tireSrc = this.ctx.createBufferSource();
      tireSrc.buffer = noiseBuf;
      tireSrc.loop = true;
      const tireFilter = this.ctx.createBiquadFilter();
      tireFilter.type = 'highpass';
      tireFilter.frequency.value = 1800;
      this.tireHissGain = this.ctx.createGain();
      this.tireHissGain.gain.value = 0;
      tireSrc.connect(tireFilter);
      tireFilter.connect(this.tireHissGain);
      this.tireHissGain.connect(this.masterGain);
      tireSrc.start();

      // Police siren tone
      this.sirenOsc = this.ctx.createOscillator();
      this.sirenOsc.type = 'triangle';
      this.sirenOsc.frequency.value = 660;
      this.sirenGain = this.ctx.createGain();
      this.sirenGain.gain.value = 0;
      this.sirenOsc.connect(this.sirenGain);
      this.sirenGain.connect(this.masterGain);
      this.sirenOsc.start();
    } catch {
      this.ctx = null;
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.34, this.ctx.currentTime, 0.05);
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  cycleRadio(): string {
    this.stationIdx = (this.stationIdx + 1) % (RADIO_STATIONS.length + 1);
    this.radioBeat = 0;
    return this.getRadioLabel();
  }

  getRadioLabel(): string {
    if (this.stationIdx >= RADIO_STATIONS.length) {
      return '電台：已關閉';
    }
    const st = RADIO_STATIONS[this.stationIdx];
    if (this.breakingNews && Date.now() < this.newsExpiry) {
      return `【${st.name} 突發】${this.breakingNews}`;
    }
    return `FM・${st.name}（${st.lang}）`;
  }

  broadcastBreakingNews(headline: string, durationMs = 14000): void {
    this.breakingNews = headline;
    this.newsExpiry = Date.now() + durationMs;
    this.playChime(880, 0.08);
  }

  update(
    dt: number,
    inVehicle: boolean,
    speedKmh: number,
    isBoat: boolean,
    rainIntensity: number,
    sirenActive: boolean,
    timeScale: number
  ): void {
    if (!this.ctx || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    if (this.engineOsc && this.engineGain) {
      const baseHz = isBoat ? 68 : 48;
      const targetFreq = (baseHz + Math.min(speedKmh, 220) * (isBoat ? 0.9 : 1.15)) * Math.max(0.55, timeScale);
      this.engineOsc.frequency.setTargetAtTime(targetFreq, now, 0.06);
      this.engineGain.gain.setTargetAtTime(inVehicle ? 0.14 : 0, now, 0.08);
    }

    if (this.rainGain) {
      this.rainGain.gain.setTargetAtTime(rainIntensity * 0.13, now, 0.2);
    }

    if (this.cityAmbGain) {
      this.cityAmbGain.gain.setTargetAtTime(inVehicle ? 0.032 : 0.052, now, 0.25);
    }

    if (this.tireHissGain) {
      const spray = inVehicle && !isBoat && rainIntensity > 0 ? Math.min(1, speedKmh / 110) * rainIntensity * 0.075 : 0;
      this.tireHissGain.gain.setTargetAtTime(spray, now, 0.1);
    }

    if (this.sirenOsc && this.sirenGain) {
      if (sirenActive) {
        this.sirenPhase += dt * 3.4;
        const hi = Math.sin(this.sirenPhase) > 0;
        this.sirenOsc.frequency.setTargetAtTime(hi ? 780 : 590, now, 0.03);
        this.sirenGain.gain.setTargetAtTime(0.065, now, 0.08);
      } else {
        this.sirenGain.gain.setTargetAtTime(0, now, 0.1);
      }
    }

    // Richer station-specific multi-voice synthwave / jazz / cantopop radio groove while driving
    if (inVehicle && this.stationIdx < RADIO_STATIONS.length) {
      const st = RADIO_STATIONS[this.stationIdx];
      const beatSec = 60 / st.bpm / 2; // 8th-note grid for lively grooves
      this.radioTimer += dt;
      if (this.radioTimer >= beatSec) {
        this.radioTimer -= beatSec;
        this.radioBeat = (this.radioBeat + 1) % 16;
        const scaleMults =
          st.id === 'macau_fm'
            ? [1, 1.189, 1.335, 1.498, 1.782, 1.498, 1.335, 1.189] // Smooth jazz minor-7th
            : st.id === 'mongkok_synth'
              ? [1, 1, 1.189, 1.498, 1.335, 1.189, 0.891, 1.0] // Dark neon synthwave arpeggio
              : st.id === 'taipei_rock'
                ? [1, 1.335, 1.498, 1.498, 1.335, 1.189, 1.0, 1.498] // Driving rock fifths
                : [1, 1.122, 1.26, 1.498, 1.682, 1.498, 1.26, 1.122]; // Classic HK pentatonic vibe
        const step = scaleMults[this.radioBeat % scaleMults.length];
        const ts = Math.max(0.6, timeScale);
        if (this.radioBeat % 2 === 0) {
          this.playRadioVoice(st.rootHz * step * ts, beatSec * 1.45, st.id === 'mongkok_synth' ? 'triangle' : 'sine', 0.032);
        }
        // Deep bass pulse on quarter beats
        if (this.radioBeat % 4 === 0) {
          const bassRoot = this.radioBeat === 8 || this.radioBeat === 12 ? st.rootHz * 0.445 : st.rootHz * 0.5;
          this.playRadioVoice(bassRoot * ts, beatSec * 2.2, 'triangle', 0.042);
        }
      }
    }
  }

  private playRadioVoice(freq: number, dur: number, wave: OscillatorType, vol: number): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = wave;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + dur);
  }

  playShutter(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(1450, now);
    osc.frequency.exponentialRampToValueAtTime(280, now + 0.045);
    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.06);
  }

  playShot(kind: 'silenced' | 'shotgun' | 'rifle' | 'stool'): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    if (kind === 'silenced') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(110, now + 0.07);
      gain.gain.setValueAtTime(0.18, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
    } else if (kind === 'shotgun') {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(155, now);
      osc.frequency.exponentialRampToValueAtTime(34, now + 0.24);
      gain.gain.setValueAtTime(0.45, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    } else if (kind === 'stool') {
      osc.type = 'square';
      osc.frequency.setValueAtTime(310, now);
      osc.frequency.exponentialRampToValueAtTime(95, now + 0.11);
      gain.gain.setValueAtTime(0.26, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    } else {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(240, now);
      osc.frequency.exponentialRampToValueAtTime(62, now + 0.12);
      gain.gain.setValueAtTime(0.28, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    }

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.28);
  }

  playThunder(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(75, now);
    osc.frequency.exponentialRampToValueAtTime(26, now + 0.9);
    gain.gain.setValueAtTime(0.26, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.95);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 1.0);
  }

  playChime(freq = 660, duration = 0.12): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.setValueAtTime(freq * 1.25, now + duration * 0.5);
    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }
}
