import Phaser from 'phaser';
import {
    CAMERAS, EFFECTS, SHOW_SECONDS, HYPE_MAX,
    applyAnswer, buildSchedule, comboMilestone, comboMultiplier, drainHype, feedbackTier, finalCallMultiplier,
    insertLeaderboard, isFinalCall, mulberry32, newShowState, phaseAt, answerWindow, ratingFor, ratingLine,
    sameShowSeed,
    type CameraId, type EffectId, type LeaderboardEntry, type ScheduledIncident,
    type ShowState,
} from './engine';

const W = 1280;
const H = 720;
const RESULTS_IDLE_MS = 20_000;
const FONT = '"Trebuchet MS","Segoe UI",system-ui,sans-serif';

const C = {
    bg: 0x17102e, panel: 0x241845, card: 0x2c1e52, cream: 0xfff3e0,
    violet: 0x7c3aed, lavender: 0xa78bfa, rose: 0xf43f5e, amber: 0xf5b544,
    teal: 0x2dd4bf, green: 0x4ade80, ink: 0x1c1233, muted: 0xb9aede,
};
const css = (n: number) => `#${n.toString(16).padStart(6, '0')}`;

interface Settings {
    muted: boolean;
    reducedMotion: boolean
}

interface ActiveIncident {
    item: ScheduledIncident;
    startedAt: number;
    deadline: number;
    pickedCamera: CameraId | null;
    phase: 1 | 2 | 3;
}

interface PerformerSpec {
    skin: number;
    skinLight: number;
    skinShade: number;
    hair: number;
    hairLight: number;
    jacket: number;
    jacketDark: number;
    accent: number;
    top: number;
    pants: number;
    shoe: number;
    hairStyle: 'waves' | 'curls' | 'ponytail';
    dir: number;
    phase: number;
    seed: number;
}

interface PerformerRef {
    react: Phaser.GameObjects.Container;
    dir: number;
}

function load<T>(key: string, fallback: T): T {
    try {
        const raw = localStorage.getItem(key);
        return raw ? (JSON.parse(raw) as T) : fallback;
    } catch {
        return fallback;
    }
}

function save(key: string, value: unknown): void {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch { /* booth may block storage */
    }
}

class HypeBooth extends Phaser.Scene {
    private mode: 'attract' | 'playing' | 'results' = 'attract';
    private root!: Phaser.GameObjects.Container;
    private settings: Settings = load('hype-booth-settings', {muted: false, reducedMotion: false});
    private board: LeaderboardEntry[] = load('hype-booth-board', []);
    private audio: AudioContext | null = null;
    private master: GainNode | null = null;

    // show state
    private state: ShowState = newShowState();
    private schedule: ScheduledIncident[] = [];
    private nextIdx = 0;
    private active: ActiveIncident | null = null;
    private elapsed = 0;
    private seed = 0;
    private sameShow = false;
    private flatlined = false;
    private initials = 'ACE';
    private initialsEdited = false;
    private savedResult = false;
    private resultsIdleTimer: Phaser.Time.TimerEvent | null = null;

    // dynamic objects
    private hypeBar!: Phaser.GameObjects.Graphics;
    private hypeText!: Phaser.GameObjects.Text;
    private timerText!: Phaser.GameObjects.Text;
    private scoreText!: Phaser.GameObjects.Text;
    private comboText!: Phaser.GameObjects.Text;
    private comboHud!: Phaser.GameObjects.Container;
    private comboPill!: Phaser.GameObjects.Graphics;
    private finalCallHud!: Phaser.GameObjects.Container;
    private finalCallAnnounced = false;
    private promptText!: Phaser.GameObjects.Text;
    private instructText!: Phaser.GameObjects.Text;
    private shoutText!: Phaser.GameObjects.Text;
    private deadlineBar!: Phaser.GameObjects.Graphics;
    private rings: Phaser.GameObjects.Graphics[] = [];
    private cues: Phaser.GameObjects.Container[] = [];
    private cueTexts: Phaser.GameObjects.Text[] = [];
    private cueGraphics: Phaser.GameObjects.Graphics[] = [];
    private incidentFx: Phaser.GameObjects.Container | null = null;
    private lastDeadlineTick = -1;
    private effectButtons = new Map<EffectId, Phaser.GameObjects.Container>();
    private bobbers: Phaser.GameObjects.GameObject[] = [];
    private mascotRef: Phaser.GameObjects.Container | null = null;
    private mascotArm: Phaser.GameObjects.Container | null = null;
    private performerRefs: PerformerRef[] = [];
    private hudCache = '';

    constructor() {
        super('hype-booth');
    }

    create(): void {
        this.cameras.main.setBackgroundColor(css(C.bg));
        this.input.keyboard?.on('keydown', (e: KeyboardEvent) => this.onKey(e));
        this.input.on('pointerdown', () => {
            if (this.mode === 'results') this.resetResultsIdleTimer();
        });
        const params = new URLSearchParams(location.search);
        if (params.get('auto') === 'play') {
            this.startShow(Number(params.get('seed') ?? 20261216), false);
        } else {
            this.showAttract();
        }
        (window as unknown as { __hypeBooth: HypeBooth }).__hypeBooth = this;
    }

    /** Exposed for automated booth-flow tests and screenshots. */
    debugState() {
        return {
            mode: this.mode, elapsed: this.elapsed, score: this.state.score,
            hype: this.state.hype, combo: this.state.combo,
            hits: this.state.hits, misses: this.state.misses,
            bestCombo: this.state.bestCombo, perfects: this.state.perfects,
            reducedMotion: this.settings.reducedMotion, muted: this.settings.muted,
            active: this.active
                ? {
                    camera: this.active.item.def.camera,
                    effect: this.active.item.def.effect,
                    picked: this.active.pickedCamera,
                    phase: this.active.phase
                }
                : null,
        };
    }

    /** Test hook: jump to the results screen with the current show state. */
    debugFinish(): void {
        if (this.mode === 'playing') this.endShow();
    }

    // ---------- audio (original synth, no assets) ----------
    /**
     * Booth-level master bus: +11 dB (x3.55) so cues carry over a noisy
     * event floor, through a fast limiter that only catches the loudest
     * stacked peaks — the mix stays clear and can never clip.
     */
    private audioContext(): AudioContext | null {
        if (this.settings.muted) return null;
        try {
            if (!this.audio) {
                this.audio = new AudioContext();
                this.master = this.audio.createGain();
                this.master.gain.value = 3.55; // +11 dB master
                const limiter = this.audio.createDynamicsCompressor();
                limiter.threshold.value = -6;
                limiter.knee.value = 0;
                limiter.ratio.value = 20;
                limiter.attack.value = 0.002;
                limiter.release.value = 0.18;
                this.master.connect(limiter).connect(this.audio.destination);
            }
            if (this.audio.state === 'suspended') void this.audio.resume();
            return this.audio;
        } catch {
            return null; // audio is optional at a booth
        }
    }

    private beep(freq: number, dur = 0.09, type: OscillatorType = 'sine', gain = 0.05): void {
        this.tone(freq, dur, type, gain);
    }

    /** One original synthesized note, optionally delayed and pitch-sliding. */
    private tone(freq: number, dur = 0.09, type: OscillatorType = 'sine', gain = 0.05,
                 delay = 0, slideTo?: number): void {
        const ctx = this.audioContext();
        if (!ctx) return;
        try {
            const t = ctx.currentTime + delay;
            const osc = ctx.createOscillator();
            const g = ctx.createGain();
            osc.type = type;
            osc.frequency.setValueAtTime(freq, t);
            if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(30, slideTo), t + dur);
            g.gain.setValueAtTime(0.0001, t);
            g.gain.exponentialRampToValueAtTime(gain, t + Math.min(0.018, dur / 3));
            g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
            osc.connect(g).connect(this.master ?? ctx.destination);
            osc.start(t);
            osc.stop(t + dur + 0.02);
        } catch { /* audio is optional at a booth */
        }
    }

    /** Filtered noise swell — the queue cheering or the broadcast glitching. */
    private noiseSwell(dur: number, gain: number, delay = 0, cheer = true): void {
        const ctx = this.audioContext();
        if (!ctx) return;
        try {
            const t = ctx.currentTime + delay;
            const buffer = ctx.createBuffer(1, Math.max(1, Math.floor(ctx.sampleRate * dur)), ctx.sampleRate);
            const data = buffer.getChannelData(0);
            for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
            const src = ctx.createBufferSource();
            src.buffer = buffer;
            const filter = ctx.createBiquadFilter();
            filter.type = cheer ? 'bandpass' : 'lowpass';
            filter.Q.value = cheer ? 0.8 : 0.4;
            filter.frequency.setValueAtTime(cheer ? 750 : 520, t);
            filter.frequency.exponentialRampToValueAtTime(cheer ? 1450 : 150, t + dur);
            const g = ctx.createGain();
            g.gain.setValueAtTime(0.0001, t);
            g.gain.exponentialRampToValueAtTime(gain, t + dur * (cheer ? 0.32 : 0.12));
            g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
            src.connect(filter).connect(g).connect(this.master ?? ctx.destination);
            src.start(t);
            src.stop(t + dur + 0.02);
        } catch { /* audio is optional at a booth */
        }
    }

    private alertSound(phase: 1 | 2 | 3): void {
        const base = phase === 3 ? 988 : phase === 2 ? 880 : 784;
        this.tone(base, 0.075, 'square', 0.028);
        this.tone(base * 1.335, 0.1, 'square', 0.03, 0.075);
    }

    private lockSound(): void {
        this.tone(1047, 0.07, 'triangle', 0.05);
        this.tone(1568, 0.11, 'sine', 0.045, 0.055);
        this.noiseSwell(0.12, 0.012, 0, true);
    }

    private correctSound(combo: number, perfect: boolean, milestone: number | null): void {
        // The arpeggio climbs with the streak, so the queue can hear the combo grow.
        const root = 659 * Math.pow(2, Math.min(combo, 12) / 24);
        [1, 1.25, 1.5, 2].forEach((ratio, i) =>
            this.tone(root * ratio, 0.16, 'triangle', 0.055, i * 0.055));
        this.noiseSwell(perfect ? 0.62 : 0.42, perfect ? 0.052 : 0.036, 0.02, true);
        if (perfect) [2093, 2637, 3136].forEach((f, i) =>
            this.tone(f, 0.18, 'sine', 0.032, 0.16 + i * 0.06));
        if (milestone) [784, 988, 1175, 1568].forEach((f, i) =>
            this.tone(f, 0.24, 'triangle', 0.06, 0.22 + i * 0.085));
    }

    private wrongSound(timeout: boolean): void {
        // Glitch sits a touch hotter than the rest so a wrong call reads
        // clearly over booth noise, not just on screen.
        if (timeout) {
            this.tone(587, 0.16, 'triangle', 0.07, 0, 392);
            this.tone(392, 0.28, 'triangle', 0.07, 0.14, 262);
        } else {
            this.tone(233, 0.2, 'sawtooth', 0.06, 0, 155);
            this.tone(117, 0.24, 'square', 0.04, 0.03, 82);
        }
        this.noiseSwell(0.3, 0.048, 0, false);
    }

    private fanfare(): void {
        [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.22, 'triangle', 0.07, i * 0.11));
        this.noiseSwell(0.8, 0.04, 0.08, true);
    }

    // ---------- shared drawing helpers ----------
    private resetRoot(): Phaser.GameObjects.Container {
        this.cancelResultsIdleTimer();
        this.root?.destroy();
        this.tweens.killAll();
        this.rings = [];
        this.cues = [];
        this.cueTexts = [];
        this.cueGraphics = [];
        this.incidentFx = null;
        this.lastDeadlineTick = -1;
        this.bobbers = [];
        this.mascotRef = null;
        this.mascotArm = null;
        this.performerRefs = [];
        this.effectButtons.clear();
        this.root = this.add.container(0, 0);
        const backdrop = this.add.container(0, 0);
        this.drawBackdrop(backdrop);
        this.bake(backdrop, this.root);
        return this.root;
    }

    /** Bake static painterly art into one texture so the booth holds 60fps. */
    private bake(src: Phaser.GameObjects.Container, root: Phaser.GameObjects.Container): void {
        const rt = this.add.renderTexture(0, 0, W, H).setOrigin(0);
        rt.draw(src);
        src.destroy();
        root.add(rt);
    }

    private drawBackdrop(root: Phaser.GameObjects.Container): void {
        const g = this.add.graphics();
        g.fillGradientStyle(0x1d1240, 0x241845, 0x120b26, 0x1a0f38, 1);
        g.fillRect(0, 0, W, H);
        // soft painterly glows
        g.fillStyle(C.violet, 0.16);
        g.fillEllipse(180, 90, 560, 300);
        g.fillStyle(C.rose, 0.12);
        g.fillEllipse(1140, 640, 620, 340);
        g.fillStyle(C.teal, 0.08);
        g.fillEllipse(1120, 80, 480, 260);
        g.fillStyle(C.amber, 0.07);
        g.fillEllipse(640, 720, 900, 300);
        // brush-stroke arcs
        const rand = mulberry32(42);
        for (let i = 0; i < 46; i++) {
            g.lineStyle(2 + rand() * 5, [C.violet, C.rose, C.amber, C.teal][i % 4], 0.05 + rand() * 0.05);
            g.beginPath();
            g.arc(rand() * W, rand() * H, 30 + rand() * 130, rand() * 6.28, rand() * 6.28 + 1.2, false);
            g.strokePath();
        }
        // grain
        for (let i = 0; i < 700; i++) {
            g.fillStyle(0xffffff, 0.03 + rand() * 0.04);
            g.fillCircle(rand() * W, rand() * H, 1);
        }
        root.add(g);
    }

    private text(
        root: Phaser.GameObjects.Container, x: number, y: number, str: string,
        size: number, color: number = C.cream, bold = true, align: 'left' | 'center' | 'right' = 'left',
    ): Phaser.GameObjects.Text {
        const t = this.add.text(x, y, str, {
            fontFamily: FONT, fontSize: `${size}px`, color: css(color),
            fontStyle: bold ? '900' : '600', align,
            stroke: 'rgba(18,8,40,0.35)', strokeThickness: size > 30 ? 4 : 0,
        });
        t.setOrigin(align === 'center' ? 0.5 : align === 'right' ? 1 : 0, 0.5);
        root.add(t);
        return t;
    }

    private button(
        root: Phaser.GameObjects.Container, x: number, y: number, w: number, h: number,
        label: string, sub: string, fill: number, onClick: () => void, labelSize = 24,
    ): Phaser.GameObjects.Container {
        const c = this.add.container(x, y);
        const g = this.add.graphics();
        const draw = (hover: boolean, pressed = false) => {
            g.clear();
            g.fillStyle(0x000000, 0.35);
            g.fillRoundedRect(-w / 2, -h / 2 + 5, w, h, 16);
            g.fillStyle(fill, 1);
            g.fillRoundedRect(-w / 2, -h / 2 + (pressed ? 3 : 0), w, h, 16);
            g.fillStyle(0x000000, 0.18);
            g.fillRoundedRect(-w / 2, h / 2 - 16 + (pressed ? 3 : 0), w, 16, 8);
            g.lineStyle(hover ? 4 : 2, 0xffffff, hover ? 0.9 : 0.35);
            g.strokeRoundedRect(-w / 2, -h / 2 + (pressed ? 3 : 0), w, h, 16);
            g.fillStyle(0xffffff, 0.18);
            g.fillEllipse(0, -h / 2 + 12, w * 0.82, 20);
        };
        draw(false);
        const t = this.add.text(0, sub ? -13 : 0, label, {
            fontFamily: FONT, fontSize: `${labelSize}px`, color: '#ffffff', fontStyle: '900', align: 'center',
        }).setOrigin(0.5);
        c.add([g, t]);
        if (sub) {
            c.add(this.add.text(0, 17, sub, {
                fontFamily: FONT, fontSize: '14px', color: 'rgba(255,255,255,0.85)', fontStyle: '700', align: 'center',
            }).setOrigin(0.5));
        }
        const zone = this.add.zone(0, 0, w, h).setInteractive({useHandCursor: true});
        zone.on('pointerover', () => draw(true));
        zone.on('pointerout', () => draw(false));
        zone.on('pointerdown', () => draw(true, true));
        zone.on('pointerup', () => {
            draw(true);
            onClick();
        });
        c.add(zone);
        root.add(c);
        return c;
    }

    private card(root: Phaser.GameObjects.Container, x: number, y: number, w: number, h: number, fill = C.card): void {
        const g = this.add.graphics();
        g.fillStyle(0x000000, 0.35);
        g.fillRoundedRect(x + 4, y + 6, w, h, 20);
        g.fillStyle(fill, 1);
        g.fillRoundedRect(x, y, w, h, 20);
        g.fillStyle(0xffffff, 0.05);
        g.fillEllipse(x + w / 2, y + 26, w * 0.9, 60);
        g.lineStyle(2, C.lavender, 0.35);
        g.strokeRoundedRect(x, y, w, h, 20);
        root.add(g);
    }

    // ---------- painterly camera feeds ----------
    private panelRect(cam: CameraId): { x: number; y: number; w: number; h: number } {
        const col = cam % 2, row = Math.floor(cam / 2);
        return {x: 24 + col * 424, y: 92 + row * 266, w: 408, h: 254};
    }

    private grain(g: Phaser.GameObjects.Graphics, x: number, y: number, w: number, h: number, seed: number): void {
        const rand = mulberry32(seed);
        for (let i = 0; i < 260; i++) {
            g.fillStyle(rand() > 0.5 ? 0xffffff : 0x000000, 0.04 + rand() * 0.05);
            g.fillCircle(x + rand() * w, y + rand() * h, 1 + rand() * 1.6);
        }
        for (let i = 0; i < 12; i++) { // visible brush strokes
            g.lineStyle(3 + rand() * 6, 0xffffff, 0.045);
            g.beginPath();
            const sx = x + rand() * w, sy = y + rand() * h;
            g.arc(sx, sy, 24 + rand() * 70, rand() * 6.28, rand() * 6.28 + 1.4, false);
            g.strokePath();
        }
    }

    private drawStage(stat: Phaser.GameObjects.Container, dyn: Phaser.GameObjects.Container,
                      x: number, y: number, w: number, h: number): void {
        const g = this.add.graphics();
        // Layered painterly arena: LED wall, truss, side screens, speakers, haze, floor.
        g.fillGradientStyle(0x2a1458, 0x4c1d95, 0x831843, 0x312e81, 1);
        g.fillRoundedRect(x, y, w, h, 18);
        // giant LED screen with painted waves / equalizer bars
        g.fillStyle(0x12082a, 0.9);
        g.fillRoundedRect(x + 58, y + 34, w - 116, 132, 14);
        g.fillGradientStyle(0x0ea5e9, 0x7c3aed, 0xec4899, 0xf59e0b, 0.92);
        g.fillRoundedRect(x + 64, y + 40, w - 128, 120, 11);
        const rand = mulberry32(2026);
        for (let i = 0; i < 18; i++) {
            const bx = x + 76 + i * 15;
            const bh = 26 + Math.abs(Math.sin(i * 1.7)) * 62 + rand() * 18;
            g.fillStyle(i % 3 === 0 ? 0xffffff : i % 3 === 1 ? 0xfde68a : 0x67e8f9, 0.5);
            g.fillRoundedRect(bx, y + 154 - bh, 8, bh, 4);
        }
        g.lineStyle(7, 0xffffff, 0.28);
        g.beginPath();
        g.arc(x + w / 2, y + 112, 118, Math.PI * 1.08, Math.PI * 1.92, false);
        g.strokePath();
        g.lineStyle(4, 0xfde68a, 0.55);
        g.beginPath();
        g.arc(x + w / 2, y + 118, 92, Math.PI * 1.12, Math.PI * 1.88, false);
        g.strokePath();
        this.star(g, x + w / 2, y + 62, 5, 17, 7.5, 0xffffff, 0.92);
        // truss + lamp rigs
        g.lineStyle(5, 0x1e103f, 1);
        g.lineBetween(x + 34, y + 28, x + w - 34, y + 28);
        g.lineStyle(2, 0xa78bfa, 0.8);
        for (let i = 0; i < 12; i++) g.lineBetween(x + 40 + i * 30, y + 28, x + 55 + i * 30, y + 15);
        const lampCols = [0xfbbf24, 0xffffff, 0x22d3ee, 0xf472b6, 0xa78bfa];
        for (let i = 0; i < 5; i++) {
            const lx = x + 62 + i * 71;
            g.fillStyle(0x17102e, 1);
            g.fillRoundedRect(lx - 13, y + 20, 26, 18, 5);
            g.fillStyle(lampCols[i], 1);
            g.fillCircle(lx, y + 34, 7);
            g.fillStyle(lampCols[i], 0.13);
            g.fillTriangle(lx, y + 38, lx - 58, y + h - 28, lx + 58, y + h - 28);
            g.fillStyle(lampCols[i], 0.1);
            g.fillTriangle(lx, y + 38, lx - 30, y + h - 28, lx + 30, y + h - 28);
        }
        // side screens + speaker stacks
        for (const sx of [x + 14, x + w - 52]) {
            g.fillStyle(0x1e1b4b, 1);
            g.fillRoundedRect(sx, y + 52, 38, 74, 7);
            g.fillGradientStyle(0x06b6d4, 0x8b5cf6, 0xec4899, 0xf59e0b, 0.95);
            g.fillRoundedRect(sx + 4, y + 56, 30, 52, 5);
            g.fillStyle(0x111827, 1);
            g.fillRoundedRect(sx + 2, y + 132, 34, 72, 6);
            for (const cy of [y + 150, y + 178]) {
                g.fillStyle(0x374151, 1);
                g.fillCircle(sx + 19, cy, 12);
                g.fillStyle(0x111827, 1);
                g.fillCircle(sx + 19, cy, 6);
                g.fillStyle(0x9ca3af, 0.8);
                g.fillCircle(sx + 19, cy, 2.5);
            }
        }
        // haze + confetti
        for (let i = 0; i < 8; i++) {
            g.fillStyle(0xffffff, 0.045);
            g.fillEllipse(x + 60 + rand() * (w - 120), y + 70 + rand() * 110, 120 + rand() * 90, 28 + rand() * 22);
        }
        for (let i = 0; i < 38; i++) {
            g.fillStyle(lampCols[i % 5], 0.8);
            g.fillRect(x + 44 + rand() * (w - 88), y + 42 + rand() * 132, 6, 3);
        }
        // reflective stage floor
        g.fillStyle(0x1c0f38, 1);
        g.fillEllipse(x + w / 2, y + h - 20, w * 0.94, 72);
        g.fillStyle(0x7c3aed, 0.42);
        g.fillEllipse(x + w / 2, y + h - 34, 270, 42);
        g.fillStyle(0xfbbf24, 0.28);
        g.fillEllipse(x + w / 2, y + h - 38, 170, 28);
        g.lineStyle(2, 0xffffff, 0.18);
        for (let i = 0; i < 6; i++) g.lineBetween(x + 70 + i * 54, y + h - 18, x + 92 + i * 48, y + h - 48);
        stat.add(g);
        // Living performers: layered painterly figures with articulated dance motion.
        this.createPerformer(dyn, x + w / 2 - 104, y + h - 46, 0.9, {
            skin: 0x7c4a2d, skinLight: 0xa9714b, skinShade: 0x54301e,
            hair: 0x1f130c, hairLight: 0x6b4423,
            jacket: 0x0ea5b7, jacketDark: 0x155e75, accent: 0x67e8f9,
            top: 0xfff3e0, pants: 0x2563eb, shoe: 0xf43f5e,
            hairStyle: 'curls', dir: -1, phase: 0, seed: 311,
        });
        this.createPerformer(dyn, x + w / 2 + 104, y + h - 46, 0.9, {
            skin: 0xf1c27d, skinLight: 0xffdbac, skinShade: 0xc68642,
            hair: 0xd6336c, hairLight: 0xff8fab,
            jacket: 0xd6336c, jacketDark: 0x831843, accent: 0xfbbf24,
            top: 0x14b8a6, pants: 0x4f46e5, shoe: 0xfbbf24,
            hairStyle: 'ponytail', dir: 1, phase: 1, seed: 733,
        });
        this.createPerformer(dyn, x + w / 2, y + h - 40, 1.04, {
            skin: 0xc68642, skinLight: 0xe8b07d, skinShade: 0x8d5524,
            hair: 0x2b1608, hairLight: 0x9a5b2e,
            jacket: 0xf59e0b, jacketDark: 0xb45309, accent: 0xfff3e0,
            top: 0xbe185d, pants: 0x6d28d9, shoe: 0xf43f5e,
            hairStyle: 'waves', dir: 1, phase: 2, seed: 997,
        });
        // foreground audience silhouettes with raised hands / phone lights
        const fg = this.add.graphics();
        fg.fillStyle(0x12082a, 0.96);
        for (let i = 0; i < 11; i++) {
            const hx = x + 24 + i * 37, hy = y + h - 8 + (i % 2) * 5;
            fg.fillCircle(hx, hy - 12, 15);
            fg.fillEllipse(hx, hy + 10, 38, 28);
            if (i % 3 === 0) {
                fg.lineStyle(7, 0x12082a, 1);
                fg.lineBetween(hx + 12, hy, hx + 24, hy - 34);
                fg.fillCircle(hx + 25, hy - 37, 6);
            }
            if (i % 4 === 1) {
                fg.fillStyle(0xffffff, 0.95);
                fg.fillRoundedRect(hx - 28, hy - 42, 9, 14, 2);
                fg.fillStyle(0x12082a, 0.96);
            }
        }
        dyn.add(fg);
    }

    /** Bake one articulated performer part so dance motion stays at booth frame rate. */
    private bakePart(g: Phaser.GameObjects.Graphics, w: number, h: number,
                     ox: number, oy: number): Phaser.GameObjects.RenderTexture {
        const rt = this.add.renderTexture(0, 0, w, h);
        rt.setOrigin(ox / w, oy / h);
        rt.draw(g, ox, oy);
        g.destroy();
        return rt;
    }

    private createPerformer(dyn: Phaser.GameObjects.Container, cx: number, base: number,
                            scale: number, spec: PerformerSpec): void {
        const root = this.add.container(cx, base).setScale(scale);
        const glow = this.add.graphics();
        glow.fillStyle(spec.accent, 0.2);
        glow.fillEllipse(0, 1, 126, 34);
        glow.fillStyle(0xffffff, 0.14);
        glow.fillEllipse(0, -2, 88, 24);
        glow.fillStyle(0x000000, 0.42);
        glow.fillEllipse(0, 4, 86, 17);
        glow.fillStyle(spec.jacket, 0.28);
        glow.fillEllipse(0, 9, 66, 11);
        const react = this.add.container(0, 0);
        const dance = this.add.container(0, 0);
        react.add(dance);
        root.add([glow, react]);
        dyn.add(root);
        this.performerRefs.push({react, dir: spec.dir});

        // Long hair mass behind the body (waves / ponytail), painted in layers.
        if (spec.hairStyle !== 'curls') {
            const hg = this.add.graphics();
            if (spec.hairStyle === 'waves') {
                hg.fillStyle(spec.hair, 1);
                hg.fillEllipse(0, 22, 74, 96);
                hg.fillEllipse(-29, 28, 25, 84);
                hg.fillEllipse(29, 28, 25, 84);
                hg.fillStyle(spec.hairLight, 0.55);
                hg.fillEllipse(-16, -4, 34, 52);
                for (let i = 0; i < 7; i++) {
                    hg.fillStyle(i % 2 ? spec.hair : spec.hairLight, 0.92);
                    hg.fillCircle(-27 + i * 9, 60 + (i % 2) * 6, 9);
                }
                hg.lineStyle(3, spec.hairLight, 0.75);
                for (const sx of [-30, -18, 20, 31]) {
                    hg.beginPath();
                    hg.arc(sx, 26, 28, Math.PI * 0.55, Math.PI * 1.35, false);
                    hg.strokePath();
                }
            } else {
                for (let i = 0; i < 7; i++) {
                    const px = spec.dir * (27 + Math.sin(i * 1.25) * 7);
                    const py = -8 + i * 15;
                    hg.fillStyle(i % 2 ? spec.hairLight : spec.hair, 1);
                    hg.fillEllipse(px, py, 21 - i, 30);
                    hg.fillStyle(0xffffff, 0.16);
                    hg.fillEllipse(px - 5, py - 6, 10, 18);
                }
            }
            const backHair = this.add.container(0, -124);
            backHair.add(this.bakePart(hg, 108, 154, 54, 44));
            dance.add(backHair);
        }

        // Articulated legs: gradient trousers, side stripe, detailed sneakers.
        const legs: Phaser.GameObjects.Container[] = [];
        for (const side of [-1, 1]) {
            const lg = this.add.graphics();
            lg.fillStyle(spec.pants, 1);
            lg.fillPoints([
                {x: -13, y: -6}, {x: 14, y: -6},
                {x: side * 16 + 12, y: 49}, {x: side * 16 - 13, y: 49},
            ], true);
            lg.fillStyle(0xffffff, 0.13);
            lg.fillEllipse(side * 4 - 4, 20, 13, 46);
            lg.fillStyle(0x000000, 0.22);
            lg.fillEllipse(side * 10 + 5, 24, 13, 48);
            lg.lineStyle(4, spec.accent, 0.95);
            lg.lineBetween(side * 10, -2, side * 23, 47);
            lg.lineStyle(2, 0xffffff, 0.35);
            lg.lineBetween(side * 2, 8, side * 12, 42);
            // sneaker: sole, upper, toe cap, laces, shine
            const fx = side * 17;
            lg.fillStyle(0x12082a, 0.9);
            lg.fillEllipse(fx + side * 3, 60, 33, 10);
            lg.fillStyle(spec.shoe, 1);
            lg.fillEllipse(fx + side * 2, 54, 31, 15);
            lg.fillStyle(0xffffff, 0.96);
            lg.fillEllipse(fx + side * 11, 55, 16, 11);
            lg.fillStyle(spec.jacketDark, 1);
            lg.fillEllipse(fx - side * 8, 50, 17, 13);
            lg.lineStyle(2.4, 0xffffff, 0.95);
            for (let i = 0; i < 3; i++) {
                lg.lineBetween(fx - 5 + i * 5, 48 + i * 2, fx + 2 + i * 5, 53 + i * 2);
            }
            lg.fillStyle(0xffffff, 0.55);
            lg.fillEllipse(fx + side * 8, 49, 14, 5);
            const leg = this.add.container(side * 11, -60);
            leg.add(this.bakePart(lg, 72, 86, 36, 12));
            leg.setAngle(side * 2);
            legs.push(leg);
            dance.add(leg);
        }

        const torso = this.add.container(0, -60);
        dance.add(torso);

        // Articulated arms on shoulder pivots: layered sleeves, cuffs, hands, mic.
        const arms: { c: Phaser.GameObjects.Container; raised: boolean; side: number }[] = [];
        for (const side of [-1, 1]) {
            const raised = side === spec.dir;
            const elbow = raised ? {x: side * 29, y: -20} : {x: side * 31, y: 5};
            const hand = raised ? {x: side * 36, y: -46} : {x: side * 40, y: 27};
            const ag = this.add.graphics();
            ag.lineStyle(25, spec.jacketDark, 1);
            ag.lineBetween(0, 0, elbow.x, elbow.y);
            ag.lineBetween(elbow.x, elbow.y, hand.x, hand.y);
            ag.lineStyle(19, spec.jacket, 1);
            ag.lineBetween(0, -1, elbow.x, elbow.y - 1);
            ag.lineBetween(elbow.x, elbow.y - 1, hand.x, hand.y - 1);
            ag.lineStyle(5, 0xffffff, 0.34);
            ag.lineBetween(-2, -5, elbow.x - side * 3, elbow.y - 6);
            ag.lineBetween(elbow.x - side * 3, elbow.y - 6, hand.x - side * 3, hand.y - 5);
            ag.lineStyle(3, spec.accent, 0.8);
            ag.lineBetween(side * 5, 5, elbow.x + side * 4, elbow.y + 5);
            // sequins on the sleeve
            const randArm = mulberry32(spec.seed + side * 17);
            for (let i = 0; i < 12; i++) {
                const t = randArm();
                ag.fillStyle(i % 2 ? 0xffffff : spec.accent, 0.85);
                ag.fillCircle(elbow.x * t + (randArm() - 0.5) * 9,
                    elbow.y * t + (randArm() - 0.5) * 9, 1.7);
            }
            ag.fillStyle(spec.jacket, 1);
            ag.fillCircle(0, 0, 13);
            ag.fillCircle(elbow.x, elbow.y, 11);
            ag.fillStyle(0xffffff, 0.28);
            ag.fillCircle(-3, -5, 6);
            ag.fillCircle(elbow.x - 3, elbow.y - 5, 5);
            ag.fillStyle(spec.accent, 1);
            ag.fillCircle(hand.x - side * 4, hand.y + (raised ? 6 : -5), 8);
            ag.fillStyle(spec.skin, 1);
            ag.fillCircle(hand.x, hand.y, 8.5);
            ag.fillStyle(spec.skinLight, 0.8);
            ag.fillEllipse(hand.x - 3, hand.y - 3, 9, 8);
            ag.lineStyle(3.2, spec.skin, 1);
            for (let i = -1; i <= 1; i++) {
                ag.lineBetween(hand.x + i * 4, hand.y - 6,
                    hand.x + i * 6 + side * 2, hand.y - 14 - (i === 0 ? 3 : 0));
            }
            if (raised && spec.phase === 2) { // lead singer's handheld mic
                ag.lineStyle(6, 0x111827, 1);
                ag.lineBetween(hand.x, hand.y - 4, hand.x + side * 13, hand.y - 24);
                ag.fillStyle(0xf43f5e, 1);
                ag.fillCircle(hand.x + side * 16, hand.y - 29, 10);
                ag.lineStyle(1.6, 0xffffff, 0.75);
                ag.lineBetween(hand.x + side * 9, hand.y - 34, hand.x + side * 23, hand.y - 25);
                ag.lineBetween(hand.x + side * 9, hand.y - 27, hand.x + side * 23, hand.y - 33);
                ag.fillStyle(0xffffff, 0.9);
                ag.fillCircle(hand.x + side * 12, hand.y - 34, 2.6);
            }
            const arm = this.add.container(side * 27, -38);
            arm.add(this.bakePart(ag, 112, 124, 56, 62));
            arms.push({c: arm, raised, side});
            torso.add(arm);
        }

        // Torso: neck, necklace, gradient sequinned jacket, lapels, belt.
        const tg = this.add.graphics();
        tg.fillStyle(spec.skin, 1);
        tg.fillPoints([{x: -9, y: -62}, {x: 9, y: -62}, {x: 12, y: -38}, {x: -12, y: -38}], true);
        tg.fillStyle(spec.skinShade, 0.55);
        tg.fillEllipse(0, -48, 19, 12);
        tg.fillStyle(spec.jacket, 1);
        tg.fillPoints([
            {x: -33, y: -44}, {x: 33, y: -44}, {x: 26, y: 4},
            {x: 30, y: 13}, {x: -30, y: 13}, {x: -26, y: 4},
        ], true);
        tg.fillStyle(0xffffff, 0.2);
        tg.fillEllipse(-14, -24, 24, 48);
        tg.fillStyle(0x000000, 0.2);
        tg.fillEllipse(16, -18, 24, 54);
        // inner top + lapels
        tg.fillStyle(spec.top, 1);
        tg.fillTriangle(-13, -45, 13, -45, 0, 3);
        tg.fillStyle(spec.jacketDark, 1);
        tg.fillTriangle(-29, -45, -7, -45, -17, -6);
        tg.fillTriangle(29, -45, 7, -45, 17, -6);
        tg.lineStyle(3, spec.accent, 0.95);
        tg.lineBetween(-13, -45, 0, 3);
        tg.lineBetween(13, -45, 0, 3);
        this.star(tg, 0, -24, 5, 9, 4, 0xffffff, 0.96);
        // sequin texture + painterly brush arcs
        const rand = mulberry32(spec.seed);
        for (let i = 0; i < 38; i++) {
            const sx = -28 + rand() * 56;
            const sy = -42 + rand() * 50;
            if (Math.abs(sx) < 13 - (sy + 45) * 0.22) continue;
            tg.fillStyle(i % 3 === 0 ? 0xffffff : i % 3 === 1 ? spec.accent : spec.top, 0.62);
            tg.fillCircle(sx, sy, 1.5 + rand() * 1.6);
        }
        tg.lineStyle(3, 0xffffff, 0.16);
        for (let i = 0; i < 5; i++) {
            tg.beginPath();
            tg.arc(-12 + i * 6, -20 + i * 4, 24, Math.PI * 0.7, Math.PI * 1.25, false);
            tg.strokePath();
        }
        // necklace + belt + rim light
        tg.lineStyle(3, spec.accent, 1);
        tg.beginPath();
        tg.arc(0, -50, 14, Math.PI * 0.15, Math.PI * 0.85, false);
        tg.strokePath();
        this.star(tg, 0, -35, 5, 6, 2.6, spec.accent, 1);
        tg.fillStyle(0x1c1233, 1);
        tg.fillRoundedRect(-28, 5, 56, 10, 4);
        tg.fillStyle(spec.accent, 1);
        tg.fillRoundedRect(-8, 6.5, 16, 7, 3);
        tg.lineStyle(4, spec.accent, 0.85);
        tg.lineBetween(32, -42, 28, 8);
        tg.lineStyle(3, 0xffffff, 0.5);
        tg.lineBetween(-32, -42, -28, 6);
        const torsoPart = this.bakePart(tg, 88, 92, 44, 68);
        torso.add(torsoPart);

        // Head: expressive singing face with layered hair, baked on a neck pivot.
        const head = this.add.container(0, -64);
        const hg = this.add.graphics();
        hg.fillStyle(spec.skin, 1);
        hg.fillCircle(-21, 3, 7.5);
        hg.fillCircle(21, 3, 7.5);
        hg.fillStyle(spec.skinShade, 0.8);
        hg.fillCircle(-21, 3, 3.6);
        hg.fillCircle(21, 3, 3.6);
        hg.fillStyle(spec.skin, 1);
        hg.fillEllipse(0, 0, 48, 54);
        hg.fillStyle(0xffffff, 0.22);
        hg.fillEllipse(-9, -9, 24, 30);
        hg.fillStyle(spec.skinShade, 0.34);
        hg.fillEllipse(14, 7, 20, 36);
        hg.fillEllipse(0, 21, 26, 12);
        // blush, nose, brows
        hg.fillStyle(0xfb7185, 0.62);
        hg.fillEllipse(-14, 8, 13, 8);
        hg.fillEllipse(14, 8, 13, 8);
        hg.lineStyle(2.6, spec.skinShade, 0.9);
        hg.beginPath();
        hg.arc(2, 4, 6, Math.PI * 0.15, Math.PI * 0.75, false);
        hg.strokePath();
        hg.lineStyle(3.4, spec.hair, 0.92);
        hg.beginPath();
        hg.arc(-10, -11, 9, Math.PI * 1.12, Math.PI * 1.82, false);
        hg.strokePath();
        hg.beginPath();
        hg.arc(10, -11, 9, Math.PI * 1.18, Math.PI * 1.88, false);
        hg.strokePath();
        // eyes: whites, iris, pupil, highlights, lashes
        for (const ex of [-10, 10]) {
            hg.fillStyle(0xffffff, 1);
            hg.fillEllipse(ex, -3, 12, 14);
            hg.fillStyle(0x4a2c14, 1);
            hg.fillCircle(ex + spec.dir * 1.5, -3, 4.6);
            hg.fillStyle(0x120806, 1);
            hg.fillCircle(ex + spec.dir * 1.5, -3, 2.5);
            hg.fillStyle(0xffffff, 1);
            hg.fillCircle(ex + spec.dir * 1.5 - 1.6, -5.4, 1.5);
            hg.fillCircle(ex + spec.dir * 1.5 + 1.8, -1.2, 0.9);
            hg.lineStyle(3, 0x1c1233, 1);
            hg.beginPath();
            hg.arc(ex, -4, 7, Math.PI * 1.08, Math.PI * 1.92, false);
            hg.strokePath();
            hg.lineStyle(2.2, 0x1c1233, 1);
            hg.lineBetween(ex + (ex < 0 ? -6 : 6), -8, ex + (ex < 0 ? -10 : 10), -11);
        }
        // open singing mouth: lips, teeth, tongue
        hg.fillStyle(0x7f1d1d, 1);
        hg.fillEllipse(0, 15, 14, 13);
        hg.fillStyle(0xffffff, 1);
        hg.fillRoundedRect(-5.5, 9, 11, 4, 2);
        hg.fillStyle(0xfb7185, 1);
        hg.fillEllipse(0, 19.5, 9, 6);
        hg.lineStyle(3, 0xbe123c, 0.95);
        hg.beginPath();
        hg.arc(0, 13, 9.5, Math.PI * 0.08, Math.PI * 0.92, false);
        hg.strokePath();
        // earrings + headset mic
        hg.fillStyle(spec.accent, 1);
        hg.fillCircle(-22, 12, 3.4);
        hg.fillCircle(22, 12, 3.4);
        this.star(hg, -22, 19, 5, 4.6, 2, spec.accent, 1);
        this.star(hg, 22, 19, 5, 4.6, 2, spec.accent, 1);
        hg.lineStyle(2.6, 0x1c1233, 0.9);
        hg.beginPath();
        hg.arc(-8, 4, 17, Math.PI * 0.35, Math.PI * 0.78, false);
        hg.strokePath();
        hg.fillStyle(0x1c1233, 1);
        hg.fillCircle(-15, 13, 3);
        // layered hair front by style (kept clear of the eyes so faces read far away)
        if (spec.hairStyle === 'waves') {
            hg.fillStyle(spec.hair, 1);
            hg.fillEllipse(-4, -23, 52, 25);
            hg.fillEllipse(13, -20, 34, 21);
            hg.fillStyle(spec.hairLight, 0.65);
            hg.fillEllipse(-13, -27, 30, 13);
            for (const sx of [-26, 26]) {
                for (let i = 0; i < 3; i++) {
                    hg.fillStyle(i % 2 ? spec.hairLight : spec.hair, 1);
                    hg.fillEllipse(sx + Math.sin(i * 1.5) * 2, -4 + i * 12, 11, 17);
                }
            }
            hg.lineStyle(2.6, spec.hairLight, 0.9);
            for (const sx of [-16, -5, 7, 17]) {
                hg.lineBetween(sx, -31, sx + 7, -20);
            }
        } else if (spec.hairStyle === 'curls') {
            const curls: [number, number, number][] = [
                [-18, -19, 10], [-7, -26, 11], [6, -27, 11], [18, -20, 10],
                [-24, -9, 9], [24, -9, 9], [-13, -17, 9], [13, -17, 9],
                [0, -21, 10],
            ];
            curls.forEach(([px, py, r], i) => {
                hg.fillStyle(i % 2 ? spec.hairLight : spec.hair, 1);
                hg.fillCircle(px, py, r);
                hg.fillStyle(0xffffff, 0.16);
                hg.fillCircle(px - 3, py - 4, r * 0.38);
            });
        } else {
            hg.fillStyle(spec.hair, 1);
            hg.fillEllipse(-3, -23, 52, 25);
            hg.fillEllipse(-17, -13, 22, 26);
            hg.fillStyle(spec.hairLight, 0.65);
            hg.fillEllipse(-13, -27, 30, 13);
            hg.fillStyle(spec.accent, 1);
            hg.fillCircle(spec.dir * 22, -21, 6.5);
            this.star(hg, spec.dir * 22, -21, 5, 4.4, 1.9, 0xffffff, 1);
            hg.lineStyle(2.6, spec.hairLight, 0.95);
            for (const sx of [-15, -4, 7]) {
                hg.lineBetween(sx, -31, sx + 7, -20);
            }
            hg.fillStyle(spec.hair, 1);
            hg.fillEllipse(-22, 10, 12, 30);
            hg.fillStyle(spec.hairLight, 0.8);
            hg.fillEllipse(-24, 6, 6, 22);
        }
        // short stage rim-light kiss on one cheek / hair edge
        hg.lineStyle(3, spec.accent, 0.65);
        hg.beginPath();
        hg.arc(0, -2, 25, -Math.PI * 0.34, Math.PI * 0.08, false);
        hg.strokePath();
        head.add(this.bakePart(hg, 104, 116, 52, 46));
        torso.add(head);

        if (this.settings.reducedMotion) return;
        const beat = 360 + spec.phase * 55;
        const delay = spec.phase * 140;
        this.tweens.add({
            targets: dance, y: -6, angle: spec.dir * 2.4,
            duration: beat, yoyo: true, repeat: -1, ease: 'Sine.easeInOut', delay,
        });
        this.tweens.add({
            targets: torso, angle: -spec.dir * 2.2,
            duration: beat, yoyo: true, repeat: -1, ease: 'Sine.easeInOut', delay: delay + 60,
        });
        this.tweens.add({
            targets: head, angle: spec.dir * 5,
            duration: beat, yoyo: true, repeat: -1, ease: 'Sine.easeInOut', delay: delay + 110,
        });
        for (const arm of arms) {
            this.tweens.add({
                targets: arm.c, angle: arm.raised ? -arm.side * 14 : arm.side * 11,
                duration: beat, yoyo: true, repeat: -1, ease: 'Sine.easeInOut',
                delay: delay + (arm.raised ? 0 : 90),
            });
        }
        legs.forEach((leg, i) => {
            this.tweens.add({
                targets: leg, angle: (i === 0 ? 5 : -5),
                duration: beat, yoyo: true, repeat: -1, ease: 'Sine.easeInOut',
                delay: delay + i * beat / 2,
            });
        });
    }

    private crowdPerson(g: Phaser.GameObjects.Graphics, rand: () => number): void {
        const skins = [0xffdbac, 0xf1c27d, 0xe0ac69, 0xc68642, 0x8d5524, 0x6b4423];
        const shirts = [0xf43f5e, 0xf59e0b, 0x14b8a6, 0x8b5cf6, 0x3b82f6, 0x22c55e, 0xec4899, 0xfacc15];
        const hairs = [0x1f130c, 0x3b2314, 0x6b4423, 0xb7791f, 0xd6d3d1, 0x7c3aed, 0x0f766e];
        const skin = skins[Math.floor(rand() * skins.length)];
        const shirt = shirts[Math.floor(rand() * shirts.length)];
        const hair = hairs[Math.floor(rand() * hairs.length)];
        const style = Math.floor(rand() * 7);
        // raised arms first (behind body)
        const armSide = rand() > 0.35 ? (rand() > 0.5 ? 1 : -1) : 0;
        if (armSide !== 0) {
            g.lineStyle(9, shirt, 1);
            g.lineBetween(armSide * 17, 24, armSide * 31, -12 - rand() * 10);
            g.fillStyle(skin, 1);
            g.fillCircle(armSide * 32, -16 - rand() * 10, 6);
            if (rand() > 0.55) { // foam finger
                g.fillStyle(0xfbbf24, 1);
                g.fillRoundedRect(armSide * 32 - 6, -46, 13, 30, 6);
                g.fillStyle(0xffffff, 1);
                this.star(g, armSide * 32, -31, 5, 5, 2.2, 0xffffff, 1);
            } else if (rand() > 0.5) { // phone light
                g.fillStyle(0x111827, 1);
                g.fillRoundedRect(armSide * 32 - 6, -42, 12, 20, 3);
                g.fillStyle(0xffffff, 1);
                g.fillRoundedRect(armSide * 32 - 4, -40, 8, 15, 2);
            }
        }
        if (rand() > 0.72) {
            g.lineStyle(8, shirt, 1);
            g.lineBetween(-armSide * 17 || -17, 24, (-armSide || -1) * 29, -4);
            g.fillStyle(skin, 1);
            g.fillCircle((-armSide || -1) * 30, -7, 6);
        }
        // shoulders / torso with pattern + shading
        g.fillStyle(shirt, 1);
        g.fillRoundedRect(-23, 15, 46, 38, 15);
        g.fillStyle(0x000000, 0.15);
        g.fillEllipse(13, 34, 24, 36);
        g.fillStyle(0xffffff, 0.22);
        g.fillEllipse(-10, 25, 22, 24);
        const pat = Math.floor(rand() * 4);
        if (pat === 0) {
            g.fillStyle(0xffffff, 0.75);
            g.fillRect(-23, 29, 46, 6);
            g.fillRect(-23, 42, 46, 5);
        } else if (pat === 1) {
            this.star(g, 0, 35, 5, 9, 4, 0xffffff, 0.9);
        } else if (pat === 2) {
            g.fillStyle(0xffffff, 0.85);
            g.fillTriangle(-10, 16, 10, 16, 0, 34);
        } else {
            g.fillStyle(0x111827, 0.35);
            g.fillCircle(-11, 34, 4);
            g.fillCircle(11, 34, 4);
            g.fillCircle(0, 45, 4);
        }
        // neck + head
        g.fillStyle(skin, 1);
        g.fillRect(-6, 8, 12, 12);
        g.fillCircle(0, 0, 17);
        g.fillStyle(0xffffff, 0.18);
        g.fillEllipse(-6, -6, 18, 20);
        // hair / headwear styles: cap, bun, hijab, mohawk, ponytail, afro, fringe
        g.fillStyle(hair, 1);
        if (style === 0) {
            g.fillEllipse(0, -11, 36, 18);
            g.fillStyle(shirt, 1);
            g.fillEllipse(0, -15, 34, 16);
            g.fillEllipse(17, -11, 24, 8);
        } else if (style === 1) {
            g.fillEllipse(0, -10, 35, 19);
            g.fillCircle(0, -24, 9);
        } else if (style === 2) {
            g.fillStyle([0x38bdf8, 0xf9a8d4, 0xfde68a, 0xa7f3d0][Math.floor(rand() * 4)], 1);
            g.fillEllipse(0, -3, 42, 44);
            g.fillStyle(skin, 1);
            g.fillCircle(0, 0, 15);
        } else if (style === 3) {
            g.fillRoundedRect(-6, -34, 12, 26, 6);
            g.fillEllipse(0, -12, 30, 13);
        } else if (style === 4) {
            g.fillEllipse(0, -11, 36, 18);
            g.fillEllipse(19, 2, 14, 34);
        } else if (style === 5) {
            g.fillCircle(-11, -13, 12);
            g.fillCircle(11, -13, 12);
            g.fillCircle(0, -19, 14);
        } else {
            g.fillEllipse(-3, -12, 38, 17);
            g.fillEllipse(-16, -2, 13, 24);
        }
        // expressive face
        const expr = Math.floor(rand() * 4);
        g.fillStyle(0x241432, 1);
        if (expr === 2) { // happy closed eyes
            g.lineStyle(2.4, 0x241432, 1);
            g.beginPath();
            g.arc(-6, 0, 4, Math.PI * 1.08, Math.PI * 1.92, false);
            g.strokePath();
            g.beginPath();
            g.arc(6, 0, 4, Math.PI * 1.08, Math.PI * 1.92, false);
            g.strokePath();
        } else {
            g.fillCircle(-6, -1, 2.2);
            g.fillCircle(6, -1, 2.2);
            g.fillStyle(0xffffff, 1);
            g.fillCircle(-5.2, -1.8, 0.8);
            g.fillCircle(6.8, -1.8, 0.8);
        }
        g.lineStyle(2.2, 0x241432, 0.9);
        g.lineBetween(-10, -7, -3, -8);
        g.lineBetween(3, -8, 10, -7);
        if (expr === 0) {
            g.fillStyle(0x7f1d1d, 1);
            g.fillEllipse(0, 8, 13, 11);
            g.fillStyle(0xffffff, 1);
            g.fillRect(-6, 3.5, 12, 4);
            g.fillStyle(0xfda4af, 1);
            g.fillEllipse(0, 11, 8, 5);
        } else if (expr === 1) {
            g.lineStyle(2.6, 0x7f1d1d, 1);
            g.beginPath();
            g.arc(0, 4, 8, 0.25, Math.PI - 0.25, false);
            g.strokePath();
        } else if (expr === 2) {
            g.fillStyle(0xffffff, 1);
            g.fillEllipse(0, 8, 16, 9);
            g.lineStyle(2, 0x7f1d1d, 1);
            g.strokeEllipse(0, 8, 16, 9);
        } else {
            g.fillStyle(0x7f1d1d, 1);
            g.fillCircle(0, 8, 5);
        }
        g.fillStyle(0xfb7185, 0.55);
        g.fillEllipse(-12, 6, 9, 6);
        g.fillEllipse(12, 6, 9, 6);
        if (rand() > 0.78) { // glasses
            g.lineStyle(2.4, 0x111827, 1);
            g.strokeCircle(-7, -1, 7);
            g.strokeCircle(7, -1, 7);
            g.lineBetween(0, -2, 0, -2);
        }
        if (rand() > 0.84 && style !== 2) {
            g.fillStyle(hair, 0.92);
            g.fillEllipse(0, 13, 24, 13);
            g.fillStyle(skin, 1);
            g.fillEllipse(0, 8, 13, 8);
        }
    }

    private drawCrowd(stat: Phaser.GameObjects.Container, dyn: Phaser.GameObjects.Container, x: number, y: number, w: number, h: number): void {
        const g = this.add.graphics();
        g.fillGradientStyle(0x0f3b57, 0x155e63, 0x312e81, 0x1e1b4b, 1);
        g.fillRoundedRect(x, y, w, h, 18);
        // arena tiers, light strips, banners, confetti
        for (let i = 0; i < 5; i++) {
            g.fillStyle(i % 2 ? 0xffffff : 0x67e8f9, 0.1);
            g.fillRect(x + 10, y + 58 + i * 42, w - 20, 7);
        }
        g.fillStyle(0xf43f5e, 0.96);
        g.fillRoundedRect(x + 238, y + 12, 124, 32, 10);
        const randBg = mulberry32(77);
        for (let i = 0; i < 70; i++) {
            g.fillStyle([0xfbbf24, 0xf472b6, 0x67e8f9, 0xffffff][i % 4], 0.75);
            g.fillRect(x + 14 + randBg() * (w - 28), y + 48 + randBg() * (h - 62), 6, 3);
        }
        stat.add(g);
        this.text(stat, x + 300, y + 28, '★ GO GO ★', 17, 0xffffff, true, 'center');
        const rand = mulberry32(7);
        // 4 dense tiers, bigger toward the front, overlapping shoulders
        for (let row = 0; row < 4; row++) {
            const scale = 0.7 + row * 0.1;
            const count = 8;
            for (let i = 0; i < count; i++) {
                const hx = x + 46 + i * 43 + (row % 2) * 14;
                const hy = y + 82 + row * 40;
                const head = this.add.container(hx, hy).setScale(scale);
                const hg = this.add.graphics();
                this.crowdPerson(hg, rand);
                const rt = this.add.renderTexture(0, 0, 92, 104).setOrigin(0.5);
                rt.draw(hg, 46, 52);
                hg.destroy();
                head.add(rt);
                head.setData('baseScale', scale);
                dyn.add(head);
                this.bobbers.push(head);
                if (!this.settings.reducedMotion) {
                    this.tweens.add({
                        targets: head, y: hy - 6 - rand() * 7, angle: (rand() - 0.5) * 7,
                        duration: 380 + rand() * 420, yoyo: true, repeat: -1,
                        ease: 'Sine.easeInOut', delay: rand() * 500,
                    });
                }
            }
        }
        // front rail + signs (static, in front of lowest tier feet)
        const rail = this.add.graphics();
        rail.fillStyle(0x12082a, 0.88);
        rail.fillRoundedRect(x + 8, y + h - 24, w - 16, 18, 8);
        rail.fillStyle(0xfbbf24, 1);
        for (let i = 0; i < 10; i++) rail.fillCircle(x + 28 + i * 40, y + h - 15, 3.5);
        dyn.add(rail);
    }

    private drawMascot(stat: Phaser.GameObjects.Container, dyn: Phaser.GameObjects.Container, x: number, y: number, w: number, h: number): void {
        const g = this.add.graphics();
        g.fillGradientStyle(0x7c2d12, 0xb45309, 0x86198f, 0x312e81, 1);
        g.fillRoundedRect(x, y, w, h, 18);
        // spotlights, backdrop arch, bunting, confetti, floor
        for (const [lx, col] of [[x + 58, 0xfbbf24], [x + w / 2, 0xffffff], [x + w - 58, 0x22d3ee]] as const) {
            g.fillStyle(col, 0.16);
            g.fillTriangle(lx, y + 8, lx - 86, y + h - 24, lx + 86, y + h - 24);
            g.fillStyle(0x17102e, 1);
            g.fillRoundedRect(lx - 14, y + 4, 28, 18, 5);
            g.fillStyle(col, 1);
            g.fillCircle(lx, y + 20, 7);
        }
        g.lineStyle(12, 0xfbbf24, 0.55);
        g.beginPath();
        g.arc(x + w / 2, y + 168, 132, Math.PI, Math.PI * 2, false);
        g.strokePath();
        g.lineStyle(6, 0xf472b6, 0.6);
        g.beginPath();
        g.arc(x + w / 2, y + 168, 112, Math.PI, Math.PI * 2, false);
        g.strokePath();
        const cols = [0xf43f5e, 0xf59e0b, 0x14b8a6, 0x8b5cf6, 0x38bdf8];
        for (let i = 0; i < 11; i++) {
            g.fillStyle(cols[i % 5], 0.96);
            const bx = x + 16 + i * 37, by = y + 34 + Math.sin(i / 10 * Math.PI) * 18;
            g.fillTriangle(bx, by, bx + 30, by, bx + 15, by + 27);
        }
        const rand = mulberry32(55);
        for (let i = 0; i < 56; i++) {
            g.fillStyle(cols[i % 5], 0.85);
            g.fillRect(x + 18 + rand() * (w - 36), y + 48 + rand() * (h - 80), 7, 3);
        }
        g.fillStyle(0x2a1548, 1);
        g.fillEllipse(x + w / 2, y + h - 18, w * 0.92, 62);
        g.fillStyle(0xf59e0b, 0.3);
        g.fillEllipse(x + w / 2, y + h - 30, 230, 38);
        stat.add(g);

        // Big expressive mascot as a live container: bounce + waving arm + reactions.
        const cx = x + w / 2, cy = y + 150;
        const mascot = this.add.container(cx, cy);
        const body = this.add.graphics();
        body.fillStyle(0x000000, 0.32);
        body.fillEllipse(0, 88, 205, 30);
        // tail + feet / sneakers
        body.lineStyle(15, 0xf59e0b, 1);
        body.beginPath();
        body.arc(-92, 58, 34, 2.4, 4.4, false);
        body.strokePath();
        body.fillStyle(0xf43f5e, 1);
        body.fillEllipse(-56, 88, 62, 25);
        body.fillEllipse(58, 88, 62, 25);
        body.fillStyle(0xffffff, 1);
        body.fillEllipse(-56, 94, 62, 13);
        body.fillEllipse(58, 94, 62, 13);
        body.fillStyle(0x38bdf8, 1);
        body.fillRect(-80, 82, 48, 6);
        body.fillRect(34, 82, 48, 6);
        // ears with inner detail
        for (const ex of [-64, 64]) {
            body.fillStyle(0xfff7ed, 1);
            body.fillCircle(ex, -78, 29);
            body.fillStyle(0xfda4af, 1);
            body.fillCircle(ex, -78, 17);
            body.fillStyle(0xf43f5e, 1);
            body.fillCircle(ex, -78, 8);
        }
        // round body with painterly shading layers
        body.fillStyle(0xffedd5, 1);
        body.fillEllipse(0, 0, 196, 184);
        body.fillStyle(0xfed7aa, 0.75);
        body.fillEllipse(38, 34, 132, 126);
        body.fillStyle(0xffffff, 0.85);
        body.fillEllipse(-40, -44, 104, 82);
        body.fillStyle(0xfbbf24, 0.35);
        body.fillEllipse(-62, 48, 72, 86);
        // jersey belly + star + scarf
        body.fillStyle(0x0f766e, 1);
        body.fillEllipse(0, 54, 118, 82);
        body.fillStyle(0x14b8a6, 1);
        body.fillEllipse(-16, 44, 82, 58);
        this.star(body, 0, 52, 5, 24, 10, 0xfde68a, 1);
        body.fillStyle(0xf43f5e, 1);
        body.fillRoundedRect(-58, 18, 116, 20, 10);
        body.fillTriangle(38, 34, 66, 34, 52, 76);
        body.fillStyle(0xffffff, 0.9);
        body.fillRect(-58, 26, 116, 5);
        // headband + tuft
        body.fillStyle(0xf43f5e, 1);
        body.fillRoundedRect(-70, -72, 140, 25, 12);
        body.fillStyle(0xffffff, 1);
        body.fillCircle(0, -60, 10);
        this.star(body, 0, -60, 5, 7, 3, 0xf43f5e, 1);
        body.lineStyle(8, 0x92400e, 1);
        body.beginPath();
        body.arc(-8, -88, 18, Math.PI * 1.05, Math.PI * 1.75, false);
        body.strokePath();
        body.beginPath();
        body.arc(14, -90, 15, Math.PI * 1.15, Math.PI * 1.9, false);
        body.strokePath();
        // expressive face: brows, big eyes, open cheering mouth, tongue, cheeks
        body.lineStyle(6, 0x451a03, 1);
        body.lineBetween(-52, -42, -22, -48);
        body.lineBetween(22, -48, 52, -42);
        body.fillStyle(0xffffff, 1);
        body.fillEllipse(-36, -24, 34, 40);
        body.fillEllipse(36, -24, 34, 40);
        body.fillStyle(0x1c1233, 1);
        body.fillCircle(-33, -22, 10);
        body.fillCircle(39, -22, 10);
        body.fillStyle(0xffffff, 1);
        body.fillCircle(-29, -27, 3.6);
        body.fillCircle(43, -27, 3.6);
        body.fillStyle(0xfb7185, 0.8);
        body.fillEllipse(-66, 4, 36, 20);
        body.fillEllipse(66, 4, 36, 20);
        body.fillStyle(0x7f1d1d, 1);
        body.fillEllipse(0, 10, 58, 44);
        body.fillStyle(0xffffff, 1);
        body.fillRoundedRect(-24, -10, 48, 13, 5);
        body.fillStyle(0xfda4af, 1);
        body.fillEllipse(0, 24, 34, 17);
        body.lineStyle(4, 0x451a03, 0.65);
        body.beginPath();
        body.arc(0, 4, 32, 0.15, Math.PI - 0.15, false);
        body.strokePath();
        // left arm holding a foam finger
        body.lineStyle(23, 0xffe3c2, 1);
        body.lineBetween(-82, 18, -126, 52);
        body.fillStyle(0xfff7ed, 1);
        body.fillCircle(-130, 56, 19);
        body.fillStyle(0xfbbf24, 1);
        body.fillRoundedRect(-142, -2, 24, 52, 11);
        this.star(body, -130, 22, 5, 9, 4, 0xffffff, 1);
        mascot.add(body);
        // waving right arm on its own pivot
        const arm = this.add.container(82, 8);
        const ag = this.add.graphics();
        ag.lineStyle(24, 0xffe3c2, 1);
        ag.lineBetween(0, 0, 48, -58);
        ag.fillStyle(0xfff7ed, 1);
        ag.fillCircle(54, -66, 21);
        ag.lineStyle(7, 0xfff7ed, 1);
        ag.lineBetween(54, -78, 48, -98);
        ag.lineBetween(62, -76, 66, -97);
        ag.lineBetween(46, -72, 32, -88);
        arm.add(ag);
        mascot.add(arm);
        dyn.add(mascot);
        this.mascotRef = mascot;
        this.mascotArm = arm;
        if (!this.settings.reducedMotion) {
            this.tweens.add({
                targets: mascot,
                y: cy - 9,
                duration: 520,
                yoyo: true,
                repeat: -1,
                ease: 'Sine.easeInOut'
            });
            this.tweens.add({targets: arm, angle: -24, duration: 340, yoyo: true, repeat: -1, ease: 'Sine.easeInOut'});
        }
    }

    private drawTrophy(g: Phaser.GameObjects.Graphics, x: number, y: number, w: number, h: number): void {
        g.fillGradientStyle(0x1c2a6e, 0x2a3a8e, 0x3b1d6e, 0x241845, 1);
        g.fillRoundedRect(x, y, w, h, 18);
        g.fillStyle(0xffffff, 0.1);
        g.fillEllipse(x + w / 2, y + 104, 300, 210);
        const rand = mulberry32(99);
        for (let i = 0; i < 40; i++) {
            g.fillStyle([C.amber, C.rose, C.teal, 0xffffff][i % 4], 0.75);
            g.fillRect(x + 20 + rand() * (w - 40), y + 16 + rand() * (h - 60), 6, 3);
        }
        const cx = x + w / 2;
        // pedestal
        g.fillStyle(0x2c1e52, 1);
        g.fillRoundedRect(cx - 92, y + h - 52, 184, 40, 8);
        g.fillStyle(C.violet, 1);
        g.fillRoundedRect(cx - 92, y + h - 52, 184, 10, 5);
        // cup
        g.fillStyle(0xf5b544, 1);
        g.fillPoints([
            {x: cx - 62, y: y + 52}, {x: cx + 62, y: y + 52},
            {x: cx + 44, y: y + 132}, {x: cx - 44, y: y + 132},
        ], true);
        g.fillStyle(0xffe08a, 1);
        g.fillEllipse(cx, y + 52, 124, 26);
        g.fillStyle(0xd98a1f, 0.65);
        g.fillEllipse(cx + 26, y + 96, 52, 76);
        g.lineStyle(10, 0xf5b544, 1);
        g.beginPath();
        g.arc(cx - 72, y + 84, 30, Math.PI * 0.5, Math.PI * 1.55, false);
        g.strokePath();
        g.beginPath();
        g.arc(cx + 72, y + 84, 30, -Math.PI * 0.55, Math.PI * 0.5, false);
        g.strokePath();
        g.fillStyle(0xfff3e0, 0.55);
        g.fillEllipse(cx - 30, y + 92, 26, 62); // shine
        g.fillStyle(0xd98a1f, 1);
        g.fillRect(cx - 11, y + 132, 22, 30);
        g.fillRoundedRect(cx - 46, y + 160, 92, 16, 6);
        // star + sparkles
        this.star(g, cx, y + 94, 5, 22, 10, 0xfff3e0, 0.95);
        for (const [sx, sy, s] of [[cx - 118, y + 58, 12], [cx + 122, y + 44, 15], [cx + 104, y + 140, 10]] as const) {
            this.star(g, sx, sy, 4, s, s * 0.32, 0xffffff, 0.9);
        }
    }

    private star(g: Phaser.GameObjects.Graphics, cx: number, cy: number, points: number, outer: number, inner: number, color: number, alpha: number): void {
        const pts: Phaser.Types.Math.Vector2Like[] = [];
        for (let i = 0; i < points * 2; i++) {
            const r = i % 2 === 0 ? outer : inner;
            const a = (i / (points * 2)) * Math.PI * 2 - Math.PI / 2;
            pts.push({x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r});
        }
        g.fillStyle(color, alpha);
        g.fillPoints(pts, true);
    }

    private createPanels(root: Phaser.GameObjects.Container, interactive: boolean): void {
        const stat = this.add.container(0, 0);
        const dyn = this.add.container(0, 0);
        for (const cam of CAMERAS) {
            const {x, y, w, h} = this.panelRect(cam.id);
            if (cam.id === 0) {
                this.drawStage(stat, dyn, x, y, w, h);
            } else if (cam.id === 1) {
                this.drawCrowd(stat, dyn, x, y, w, h);
            } else if (cam.id === 2) {
                this.drawMascot(stat, dyn, x, y, w, h);
            } else {
                const g = this.add.graphics();
                this.drawTrophy(g, x, y, w, h);
                stat.add(g);
            }
            const overlay = this.add.graphics();
            this.grain(overlay, x, y, w, h, 100 + cam.id);
            overlay.fillStyle(0x12082a, 0.18);
            overlay.fillEllipse(x + w / 2, y + h + 30, w * 1.15, 90);
            overlay.lineStyle(3, 0xffffff, 0.28);
            overlay.strokeRoundedRect(x, y, w, h, 18);
            stat.add(overlay);
            const chip = this.add.graphics();
            chip.fillStyle(0x12082a, 0.82);
            chip.fillRoundedRect(x + 12, y + 10, 168, 34, 10);
            chip.fillStyle(C.rose, 1);
            chip.fillCircle(x + 30, y + 27, 6);
            stat.add(chip);
            this.text(stat, x + 44, y + 27, `CAM ${cam.id + 1} \u00b7 ${cam.name}`, 17);
            this.text(stat, x + w - 14, y + 27, `[${cam.key}]`, 16, C.amber, true, 'right');
        }
        this.bake(stat, root);
        root.add(dyn);
        for (const cam of CAMERAS) {
            const {x, y, w, h} = this.panelRect(cam.id);
            const cue = this.add.container(x + w / 2, y + h - 36);
            const cueBg = this.add.graphics();
            const cueText = this.add.text(0, 0, '', {
                fontFamily: FONT, fontSize: '31px', color: css(C.cream), fontStyle: '900', align: 'center',
            }).setOrigin(0.5).setStroke('#2a0f3d', 6);
            cue.add([cueBg, cueText]);
            cue.setVisible(false);
            root.add(cue);
            this.cues[cam.id] = cue;
            this.cueTexts[cam.id] = cueText;
            this.cueGraphics[cam.id] = cueBg;
            const ring = this.add.graphics();
            root.add(ring);
            this.rings[cam.id] = ring;
            if (interactive) {
                const zone = this.add.zone(x + w / 2, y + h / 2, w, h).setInteractive({useHandCursor: true});
                zone.on('pointerup', () => this.pickCamera(cam.id));
                root.add(zone);
            }
        }
    }

    private setRing(cam: CameraId, color: number | null, width = 6): void {
        const ring = this.rings[cam];
        if (!ring) return;
        ring.clear();
        if (color === null) return;
        const {x, y, w, h} = this.panelRect(cam);
        ring.lineStyle(width, color, 1);
        ring.strokeRoundedRect(x + 3, y + 3, w - 6, h - 6, 16);
    }

    private get motionAllowed(): boolean {
        return !this.settings.reducedMotion;
    }

    /** Big pill cue on the affected feed — readable from the back of the queue. */
    private setCue(cam: CameraId, str: string): void {
        const cue = this.cues[cam];
        const label = this.cueTexts[cam];
        const bg = this.cueGraphics[cam];
        if (!cue || !label || !bg) return;
        label.setText(str);
        const w = Math.max(118, label.width + 42);
        bg.clear();
        bg.fillStyle(0x000000, 0.38);
        bg.fillRoundedRect(-w / 2, -19, w, 48, 24);
        // Solid layered fills: Canvas gradients sample unreliably on Graphics.
        bg.fillStyle(C.rose, 1);
        bg.fillRoundedRect(-w / 2, -24, w, 48, 24);
        bg.fillStyle(C.violet, 0.55);
        bg.fillRoundedRect(-w / 2, 2, w, 22, 11);
        bg.fillStyle(0xffffff, 0.22);
        bg.fillEllipse(0, -14, w * 0.78, 17);
        bg.lineStyle(3, C.amber, 1);
        bg.strokeRoundedRect(-w / 2, -24, w, 48, 24);
        cue.setScale(1).setAlpha(1).setVisible(true);
        if (this.motionAllowed) {
            cue.setScale(0.62);
            this.tweens.add({targets: cue, scale: 1.1, duration: 170, ease: 'Back.easeOut'});
            this.tweens.add({targets: cue, scale: 1, duration: 180, delay: 190, ease: 'Sine.easeOut'});
        }
    }

    private clearIncidentFx(): void {
        this.incidentFx?.destroy();
        this.incidentFx = null;
    }

    /**
     * Festive incident entrance: corner brackets, one light sweep and symbols
     * that belong to the incident (Zzz, notes, sparks, stars, waves).
     * Reduced motion keeps only the static brackets + cue badge.
     */
    private incidentAnimation(def: ScheduledIncident['def']): void {
        this.clearIncidentFx();
        const {x, y, w, h} = this.panelRect(def.camera);
        const fx = this.add.container(0, 0);
        this.root.add(fx);
        this.incidentFx = fx;

        const brackets = this.add.graphics();
        const inset = 10, len = 42;
        brackets.lineStyle(7, C.amber, 0.98);
        for (const [cx, cy, sx, sy] of [
            [x + inset, y + inset, 1, 1], [x + w - inset, y + inset, -1, 1],
            [x + inset, y + h - inset, 1, -1], [x + w - inset, y + h - inset, -1, -1],
        ] as const) {
            brackets.lineBetween(cx, cy, cx + sx * len, cy);
            brackets.lineBetween(cx, cy, cx, cy + sy * len);
        }
        fx.add(brackets);
        if (!this.motionAllowed) return;

        this.tweens.add({
            targets: brackets, alpha: 0.45, duration: 260, yoyo: true, repeat: 3,
            ease: 'Sine.easeInOut',
        });
        // One soft broadcast sweep across the feed (never a strobe).
        const sweep = this.add.rectangle(x + 24, y + h / 2, 54, h - 18, 0xffffff, 0.13)
            .setAngle(9);
        fx.add(sweep);
        this.tweens.add({
            targets: sweep, x: x + w - 24, alpha: 0, duration: 620,
            ease: 'Cubic.easeOut', onComplete: () => sweep.destroy(),
        });
        // Expanding amber ring from the cue.
        const ring = this.add.graphics({x: x + w / 2, y: y + h - 36});
        ring.lineStyle(5, C.amber, 0.9);
        ring.strokeCircle(0, 0, 34);
        fx.add(ring);
        this.tweens.add({
            targets: ring, scaleX: 3.4, scaleY: 1.55, alpha: 0, duration: 650,
            ease: 'Cubic.easeOut', onComplete: () => ring.destroy(),
        });

        const glyphs: Record<string, { chars: string[]; color: number }> = {
            'sleepy-crowd': {chars: ['Z', 'z', 'Z', 'z'], color: C.lavender},
            'mascot-block': {chars: ['!', '★', '!', '★'], color: C.amber},
            flicker: {chars: ['⚡', '✦', '⚡', '✦'], color: C.amber},
            'trophy-wobble': {chars: ['~', '✦', '~', '✦'], color: C.amber},
            'big-play': {chars: ['★', 'WOW', '★', '✦'], color: C.teal},
            'crowd-chant': {chars: ['♪', 'OLE', '♪', '★'], color: C.rose},
            'mascot-dance': {chars: ['♪', '♫', '♪', '★'], color: C.rose},
            'trophy-shine': {chars: ['✦', '★', '✦', '★'], color: C.amber},
            'wave-rolling': {chars: ['~', '≈', '~', '≈'], color: C.teal},
            encore: {chars: ['★', '♪', '★', '♪'], color: C.amber},
            'mascot-wave': {chars: ['♥', 'HI', '♥', '★'], color: C.rose},
            'trophy-moment': {chars: ['★', '✦', '★', '✦'], color: C.amber},
        };
        const spec = glyphs[def.id] ?? {chars: ['★', '✦', '★', '✦'], color: C.amber};
        const spots = [
            [x + 46, y + 92], [x + w - 46, y + 92],
            [x + 46, y + h - 96], [x + w - 46, y + h - 96],
        ];
        spots.forEach(([gx, gy], i) => {
            const word = spec.chars[i % spec.chars.length];
            const glyph = this.add.container(gx, gy);
            const disc = this.add.graphics();
            disc.fillStyle(0x12082a, 0.72);
            disc.fillCircle(0, 0, word.length > 1 ? 27 : 21);
            disc.lineStyle(3, spec.color, 0.95);
            disc.strokeCircle(0, 0, word.length > 1 ? 27 : 21);
            const label = this.add.text(0, 0, word, {
                fontFamily: FONT, fontSize: word.length > 1 ? '21px' : '32px',
                color: css(spec.color), fontStyle: '900', align: 'center',
            }).setOrigin(0.5).setStroke('#2a0f3d', 5);
            glyph.add([disc, label]);
            glyph.setScale(0.72).setAlpha(0.96);
            fx.add(glyph);
            this.tweens.add({
                targets: glyph, y: gy - 15, angle: i % 2 ? 9 : -9,
                scale: 1.14, duration: 300, delay: i * 45, yoyo: true, repeat: 2,
                ease: 'Sine.easeInOut',
                onComplete: () => glyph.setAlpha(0.96).setScale(1),
            });
        });
    }

    private effectButtonPos(id: EffectId): { x: number; y: number } {
        const i = EFFECTS.findIndex((e) => e.id === id);
        return {x: 968 + (i % 2) * 192, y: 424 + Math.floor(i / 2) * 104};
    }

    private resetEffectButtons(): void {
        for (const btn of this.effectButtons.values()) {
            this.tweens.killTweensOf(btn);
            btn.setAlpha(1).setScale(1).setAngle(0);
        }
    }

    /** After the camera locks, the correct effect button visibly calls for the tap. */
    private highlightEffect(id: EffectId): void {
        this.resetEffectButtons();
        for (const [fxId, btn] of this.effectButtons) {
            if (fxId !== id) btn.setAlpha(0.62);
        }
        const btn = this.effectButtons.get(id);
        if (!btn) return;
        if (this.motionAllowed) {
            this.tweens.add({
                targets: btn, scale: 1.07, duration: 190, yoyo: true, repeat: 3,
                ease: 'Sine.easeInOut', onComplete: () => btn.setScale(1),
            });
        }
        const {x, y} = this.effectButtonPos(id);
        const glow = this.add.graphics();
        glow.lineStyle(6, C.amber, 0.95);
        glow.strokeRoundedRect(x - 94, y - 50, 188, 100, 18);
        this.root.add(glow);
        if (this.motionAllowed) {
            this.tweens.add({targets: glow, alpha: 0.25, duration: 240, yoyo: true, repeat: 3});
        }
        this.time.delayedCall(1150, () => glow.destroy());
    }

    private flashEffect(id: EffectId, success: boolean): void {
        const btn = this.effectButtons.get(id);
        const {x, y} = this.effectButtonPos(id);
        const glow = this.add.graphics();
        glow.lineStyle(7, success ? C.green : C.rose, 1);
        glow.strokeRoundedRect(x - 95, y - 51, 190, 102, 18);
        this.root.add(glow);
        if (btn && this.motionAllowed) {
            this.tweens.add({
                targets: btn, scale: success ? 1.09 : 0.96, angle: success ? 0 : -2,
                duration: 130, yoyo: true, ease: 'Sine.easeOut',
                onComplete: () => btn.setScale(1).setAngle(0),
            });
            this.tweens.add({targets: glow, alpha: 0, duration: 620, onComplete: () => glow.destroy()});
        } else {
            this.time.delayedCall(650, () => glow.destroy());
        }
    }

    /** Center banner over the feeds — combo milestones and combo lost. */
    private feedbackBanner(title: string, sub: string, color: number): void {
        const banner = this.add.container(440, 354);
        const bg = this.add.graphics();
        bg.fillStyle(0x000000, 0.42);
        bg.fillRoundedRect(-292, -48, 584, 112, 28);
        // Solid layered fills: Canvas gradients sample unreliably on Graphics.
        bg.fillStyle(0x241845, 0.98);
        bg.fillRoundedRect(-292, -56, 584, 112, 28);
        bg.fillStyle(color, 0.88);
        bg.fillRoundedRect(-292, -56, 584, 58, 28);
        bg.fillStyle(C.violet, 0.72);
        bg.fillRoundedRect(-292, 8, 584, 48, 24);
        bg.fillStyle(0xffffff, 0.2);
        bg.fillEllipse(0, -38, 500, 34);
        bg.lineStyle(4, C.cream, 0.95);
        bg.strokeRoundedRect(-292, -56, 584, 112, 28);
        const main = this.add.text(0, -26, title, {
            fontFamily: FONT, fontSize: '46px', color: '#ffffff', fontStyle: '900', align: 'center',
        }).setOrigin(0.5).setStroke('#2a0f3d', 7);
        const small = this.add.text(0, 32, sub, {
            fontFamily: FONT, fontSize: '21px', color: css(C.cream), fontStyle: '900', align: 'center',
        }).setOrigin(0.5);
        banner.add([bg, main, small]);
        this.root.add(banner);
        if (!this.motionAllowed) {
            this.time.delayedCall(1050, () => banner.destroy());
            return;
        }
        banner.setScale(0.55).setAlpha(0).setAngle(-2);
        this.tweens.add({
            targets: banner, scale: 1.06, alpha: 1, angle: 0, duration: 260,
            ease: 'Back.easeOut',
        });
        this.tweens.add({targets: banner, scale: 1, duration: 180, delay: 280, ease: 'Sine.easeOut'});
        this.tweens.add({
            targets: banner, y: 330, alpha: 0, duration: 320, delay: 980,
            ease: 'Cubic.easeIn', onComplete: () => banner.destroy(),
        });
        // Stars spray from the banner so the milestone feels earned.
        for (let i = 0; i < 18; i++) {
            const star = this.add.text(440, 354, i % 3 ? '★' : '✦', {
                fontFamily: FONT, fontSize: `${24 + (i % 4) * 7}px`,
                color: css([C.amber, C.teal, C.cream, C.rose][i % 4]), fontStyle: '900',
            }).setOrigin(0.5);
            this.root.add(star);
            const angle = (i / 18) * Math.PI * 2;
            this.tweens.add({
                targets: star,
                x: 440 + Math.cos(angle) * (250 + (i % 3) * 55),
                y: 354 + Math.sin(angle) * (105 + (i % 4) * 24),
                angle: i % 2 ? 220 : -220, alpha: 0,
                duration: 900 + (i % 5) * 80, ease: 'Cubic.easeOut',
                onComplete: () => star.destroy(),
            });
        }
    }

    // ---------- attract mode ----------
    private showAttract(): void {
        this.mode = 'attract';
        this.initials = 'ACE'; // next booth player starts clean
        this.initialsEdited = false;
        const root = this.resetRoot();
        this.createPanels(root, false);
        // dim + title card
        const dim = this.add.graphics();
        dim.fillStyle(0x12082a, 0.45);
        dim.fillRect(0, 0, W, H);
        root.add(dim);
        this.card(root, 322, 96, 636, 528);
        this.text(root, W / 2, 168, 'HYPE BOOTH', 84, C.cream, true, 'center')
            .setStroke('#7c3aed', 10).setShadow(0, 6, 'rgba(0,0,0,0.45)', 0, true, true);
        this.text(root, W / 2, 226, 'You are the live show director!', 27, C.amber, true, 'center');
        this.text(root, W / 2, 294,
            '75 seconds · 4 cameras · the queue shouts the call\nTap the right CAMERA, then fire the right EFFECT.\nKeep the HYPE alive — earn an S rating!\nFINAL 15 SECONDS: correct calls score 2×!',
            21, C.cream, false, 'center').setLineSpacing(8);
        this.button(root, W / 2 - 158, 402, 292, 84, '▶  START SHOW', 'SPACE · random show', C.rose,
            () => this.startShow(Math.floor(Math.random() * 1_000_000_000), false), 30);
        this.button(root, W / 2 + 158, 402, 292, 84, 'SAME SHOW', 'today’s fair seed for everyone', C.violet,
            () => this.startShow(sameShowSeed(), true), 30);
        const top = this.board[0];
        this.text(root, W / 2, 478,
            top ? `Booth best:  ${top.name}  ·  ${top.score.toLocaleString()}  ·  ${top.rating} rating`
                : 'No director on the board yet — be the first legend!',
            20, C.lavender, true, 'center');
        this.text(root, W / 2, 522, 'Keys 1–4 cameras · Q W E R effects · F fullscreen · M mute', 17, C.muted, false, 'center');
        this.settingsRow(root, W / 2, 574);
        if (!this.settings.reducedMotion) this.confettiRain(root, 26);
    }

    private settingsRow(root: Phaser.GameObjects.Container, cx: number, y: number): void {
        this.button(root, cx - 150, y, 272, 48, this.settings.muted ? 'SOUND: OFF' : 'SOUND: ON', '', C.panel, () => {
            this.settings.muted = !this.settings.muted;
            save('hype-booth-settings', this.settings);
            if (this.mode === 'attract') this.showAttract();
        }, 18);
        this.button(root, cx + 150, y, 272, 48, this.settings.reducedMotion ? 'MOTION: CALM' : 'MOTION: FULL', '', C.panel, () => {
            this.settings.reducedMotion = !this.settings.reducedMotion;
            save('hype-booth-settings', this.settings);
            if (this.mode === 'attract') this.showAttract();
        }, 18);
    }

    private confettiRain(root: Phaser.GameObjects.Container, n: number): void {
        const rand = mulberry32(1234);
        for (let i = 0; i < n; i++) {
            const p = this.add.rectangle(rand() * W, -20 - rand() * 300, 9, 5,
                [C.rose, C.amber, C.teal, C.lavender][i % 4]).setAlpha(0.85);
            root.add(p);
            this.tweens.add({
                targets: p, y: H + 30, angle: 360 + rand() * 360,
                duration: 3800 + rand() * 3200, repeat: -1, delay: rand() * 2500, ease: 'Linear',
            });
        }
    }

    // ---------- playing ----------
    private startShow(seed: number, sameShow: boolean): void {
        this.mode = 'playing';
        this.seed = seed;
        this.sameShow = sameShow;
        this.state = newShowState();
        this.schedule = buildSchedule(seed);
        this.nextIdx = 0;
        this.active = null;
        this.elapsed = 0;
        this.flatlined = false;
        this.savedResult = false;
        this.finalCallAnnounced = false;
        this.hudCache = '';
        const root = this.resetRoot();

        // top bar
        this.text(root, 24, 40, 'HYPE BOOTH', 34, C.cream, true).setStroke('#7c3aed', 6);
        this.text(root, 252, 40, 'HYPE', 20, C.amber, true);
        this.hypeBar = this.add.graphics();
        root.add(this.hypeBar);
        this.hypeText = this.text(root, 636, 40, '', 20, C.cream, true, 'right');
        this.timerText = this.text(root, 716, 40, '75', 40, C.cream, true, 'center');
        this.text(root, 716, 70, 'SECONDS', 12, C.muted, true, 'center');
        this.scoreText = this.text(root, 1010, 34, '0', 36, C.amber, true, 'right');
        this.text(root, 1010, 64, 'SCORE', 12, C.muted, true, 'right');
        this.comboHud = this.add.container(1146, 40);
        this.comboPill = this.add.graphics();
        this.comboText = this.add.text(110, 0, '', {
            fontFamily: FONT, fontSize: '27px', color: css(C.teal), fontStyle: '900', align: 'right',
        }).setOrigin(1, 0.5);
        this.comboHud.add([this.comboPill, this.comboText]);
        root.add(this.comboHud);

        this.createPanels(root, true);

        // director desk (right)
        this.card(root, 872, 92, 384, 196);
        this.text(root, 896, 118, 'DIRECTOR’S DESK', 16, C.lavender, true);
        this.promptText = this.text(root, 1064, 162, 'GET READY…', 31, C.cream, true, 'center')
            .setWordWrapWidth(348).setLineSpacing(2);
        this.instructText = this.text(root, 1064, 222, 'Watch the feeds!', 19, C.amber, true, 'center')
            .setWordWrapWidth(348);
        this.deadlineBar = this.add.graphics();
        root.add(this.deadlineBar);
        // queue shout bubble
        const bubble = this.add.graphics();
        bubble.fillStyle(C.cream, 1);
        bubble.fillRoundedRect(896, 302, 336, 52, 16);
        bubble.fillTriangle(950, 354, 978, 354, 952, 378);
        root.add(bubble);
        this.shoutText = this.text(root, 1064, 328, 'QUEUE: “You got this!”', 20, C.ink, true, 'center')
            .setWordWrapWidth(318).setLineSpacing(1);

        EFFECTS.forEach((fx, i) => {
            const bx = 968 + (i % 2) * 192;
            const by = 424 + Math.floor(i / 2) * 104;
            const btn = this.button(root, bx, by, 180, 92, fx.name, `[${fx.key}] ${fx.blurb}`,
                [C.teal, C.rose, C.amber, C.violet][i], () => this.pickEffect(fx.id), 21);
            this.effectButtons.set(fx.id, btn);
        });

        // bottom ticker
        this.text(root, 24, 664, sameShow ? `SAME SHOW · seed ${seed} — same show for every director today`
            : `Seed ${seed} · shout with the queue, director!`, 17, C.muted, false);
        this.text(root, 1256, 664, '1–4 camera · QWER effect · M mute', 17, C.muted, false, 'right');
        this.text(root, 24, 696, 'Phase 1: tap the camera. Then: camera + effect. Combo ×2 ×3 ×4!', 16, C.lavender, false);
        this.finalCallHud = this.add.container(890, 696);
        const finalCallPill = this.add.graphics();
        finalCallPill.fillStyle(C.rose, 0.98);
        finalCallPill.fillRoundedRect(-172, -18, 344, 36, 18);
        finalCallPill.lineStyle(2, C.cream, 1);
        finalCallPill.strokeRoundedRect(-172, -18, 344, 36, 18);
        const finalCallText = this.add.text(0, 0, 'FINAL CALL · DOUBLE POINTS', {
            fontFamily: FONT, fontSize: '17px', color: '#ffffff', fontStyle: '900', align: 'center',
        }).setOrigin(0.5).setStroke('#2a0f3d', 4);
        this.finalCallHud.add([finalCallPill, finalCallText]);
        root.add(this.finalCallHud);
        this.finalCallHud.setVisible(false);
        this.refreshHud();
        this.beep(659, 0.12, 'triangle', 0.06);
    }

    private refreshHud(): void {
        const hype = Math.round(this.state.hype);
        const remain0 = Math.max(0, Math.ceil(SHOW_SECONDS - this.elapsed));
        const cacheKey = `${hype}|${remain0}|${this.state.score}|${this.state.combo}`;
        if (cacheKey === this.hudCache) return;
        this.hudCache = cacheKey;
        this.hypeBar.clear();
        this.hypeBar.fillStyle(0x12082a, 0.85);
        this.hypeBar.fillRoundedRect(316, 24, 330, 32, 16);
        const col = hype > 45 ? C.teal : hype > 22 ? C.amber : C.rose;
        if (hype > 0) {
            this.hypeBar.fillStyle(col, 1);
            this.hypeBar.fillRoundedRect(320, 28, Math.max(24, 322 * (hype / HYPE_MAX)), 24, 12);
            this.hypeBar.fillStyle(0xffffff, 0.35);
            this.hypeBar.fillRoundedRect(324, 31, Math.max(16, 314 * (hype / HYPE_MAX)), 8, 4);
        }
        this.hypeBar.lineStyle(2, 0xffffff, 0.4);
        this.hypeBar.strokeRoundedRect(316, 24, 330, 32, 16);
        this.hypeText.setText(`${hype}`);
        const remain = remain0;
        this.timerText.setText(`${remain}`);
        this.timerText.setColor(css(remain <= 10 ? C.rose : C.cream));
        this.scoreText.setText(this.state.score.toLocaleString());
        const mult = comboMultiplier(this.state.combo);
        const tierColor = mult >= 4 ? C.rose : mult === 3 ? C.amber : C.teal;
        this.comboPill.clear();
        this.comboPill.fillStyle(tierColor, this.state.combo >= 2 ? 0.24 : 0.1);
        this.comboPill.fillRoundedRect(-112, -25, 224, 50, 25);
        this.comboPill.lineStyle(2, tierColor, this.state.combo >= 2 ? 0.95 : 0.4);
        this.comboPill.strokeRoundedRect(-112, -25, 224, 50, 25);
        this.comboText.setColor(css(this.state.combo >= 2 ? tierColor : C.muted));
        this.comboText.setFontSize(this.state.combo >= 2 ? 27 : 18);
        this.comboText.setText(this.state.combo >= 2
            ? `★ ×${mult} COMBO ${this.state.combo}` : 'BUILD A COMBO ★');
    }

    private spawnIncident(item: ScheduledIncident): void {
        const phase = phaseAt(this.elapsed);
        this.active = {
            item, startedAt: this.elapsed,
            deadline: this.elapsed + answerWindow(phase),
            pickedCamera: null, phase,
        };
        const def = item.def;
        this.lastDeadlineTick = -1;
        this.resetEffectButtons();
        this.promptText.setText(def.headline);
        this.instructText.setText(phase === 1
            ? `Tap CAM ${def.camera + 1} · ${CAMERAS[def.camera].name}!`
            : `CAM ${def.camera + 1} → ${EFFECTS.find((e) => e.id === def.effect)?.name}!`);
        this.shoutText.setText(`QUEUE: “${def.shout}”`);
        this.setRing(def.camera, C.amber, 7);
        this.setCue(def.camera, def.cue);
        this.incidentAnimation(def);
        if (def.camera === 0) this.performerAlert();
        if (this.motionAllowed) {
            this.tweens.killTweensOf(this.promptText);
            this.promptText.setScale(0.9);
            this.tweens.add({targets: this.promptText, scale: 1, duration: 240, ease: 'Back.easeOut'});
            this.tweens.killTweensOf(this.shoutText);
            this.shoutText.setScale(0.94);
            this.tweens.add({targets: this.shoutText, scale: 1, duration: 220, ease: 'Back.easeOut'});
        }
        this.alertSound(phase);
    }

    private pickCamera(cam: CameraId): void {
        if (this.mode !== 'playing' || !this.active) return;
        const def = this.active.item.def;
        if (this.active.phase === 1) {
            this.resolve(cam === def.camera ? 'correct' : 'wrong-camera', cam);
            return;
        }
        if (cam !== def.camera) {
            this.resolve('wrong-camera', cam);
            return;
        }
        this.active.pickedCamera = cam;
        this.setRing(cam, C.teal, 9);
        this.popup(cam, 'CAM LOCKED ✓', C.teal, 'Now fire the effect!');
        this.highlightEffect(def.effect);
        this.instructText.setText(`Now fire ${EFFECTS.find((e) => e.id === def.effect)?.name}!`);
        this.lockSound();
    }

    private pickEffect(fx: EffectId): void {
        if (this.mode !== 'playing' || !this.active) return;
        if (this.active.phase === 1) return;
        if (this.active.pickedCamera === null) {
            this.instructText.setText('Pick the CAMERA first!');
            this.tone(196, 0.12, 'square', 0.04, 0, 147);
            this.flashEffect(fx, false);
            if (this.motionAllowed) {
                this.tweens.killTweensOf(this.instructText);
                this.instructText.setX(1064);
                this.tweens.add({targets: this.instructText, x: '+=9', duration: 45, yoyo: true, repeat: 3});
            }
            return;
        }
        this.resolve(fx === this.active.item.def.effect ? 'correct' : 'wrong-effect',
            this.active.item.def.camera, fx);
    }

    private resolve(result: 'correct' | 'wrong-camera' | 'wrong-effect' | 'timeout',
                    cam: CameraId, chosenEffect?: EffectId): void {
        if (!this.active) return;
        const def = this.active.item.def;
        const phase = this.active.phase;
        const window = answerWindow(phase);
        const speed = Math.max(0, 1 - (this.elapsed - this.active.startedAt) / window);
        const comboBefore = this.state.combo;
        const finaleMultiplier = finalCallMultiplier(this.elapsed);
        const points = applyAnswer(this.state, result, speed, this.elapsed);
        const tier = feedbackTier(result, speed);
        const milestone = result === 'correct' ? comboMilestone(this.state.combo) : null;
        this.cues[def.camera].setVisible(false);
        this.clearIncidentFx();
        this.resetEffectButtons();
        CAMERAS.forEach((c) => this.setRing(c.id, null));
        this.active = null;
        this.lastDeadlineTick = -1;

        if (result === 'correct') {
            const perfect = tier === 'perfect';
            this.setRing(cam, C.green, 9);
            this.popup(cam, `+${points.toLocaleString()}`, perfect ? C.amber : C.green,
                finaleMultiplier === 2 ? 'FINAL CALL · 2× POINTS'
                    : perfect ? '★ PERFECT CALL! ★' : tier === 'great' ? 'GREAT CALL!' : 'GOT IT!');
            this.shoutText.setText(finaleMultiplier === 2 ? 'QUEUE: “2× POINTS! YES!”'
                : perfect ? 'QUEUE: “PERFECT CALL!”'
                    : this.state.combo >= 6 ? 'QUEUE: “THE BOOTH IS SHAKING!”'
                        : 'QUEUE: “YES! THAT’S THE SHOT!”');
            this.promptText.setText(perfect ? '★ PERFECT! ★' : 'GREAT CALL!');
            this.instructText.setText(milestone
                ? `Combo ×${milestone} unlocked — keep it alive!` : 'Next incident incoming…');
            if (phase > 1) this.flashEffect(def.effect, true);
            this.correctSound(this.state.combo, perfect, milestone);
            if (this.motionAllowed) {
                this.burst(cam, this.state.combo);
                this.effectCelebration(def.effect, cam);
                this.expandingRing(cam, perfect ? C.amber : C.green);
            }
            if (milestone) {
                this.feedbackBanner(`★ COMBO ${this.state.combo} · ×${milestone} ★`,
                    'Every call now scores bigger — don’t drop it!', C.teal);
            }
        } else {
            const timeout = result === 'timeout';
            this.setRing(cam, C.rose, 9);
            this.popup(cam, timeout ? 'TOO SLOW!' : result === 'wrong-effect' ? 'WRONG EFFECT!' : 'WRONG FEED!',
                C.rose, comboBefore >= 2 ? `Combo ${comboBefore} lost` : 'HYPE dips…');
            this.shoutText.setText(timeout ? 'QUEUE: “Quick, director, quick!”' : 'QUEUE: “Ooh! Shake it off!”');
            this.promptText.setText(timeout ? 'HYPE SLIPS…' : 'BROADCAST GLITCH!');
            this.instructText.setText('Combo reset — next one is yours.');
            if (chosenEffect) this.flashEffect(chosenEffect, false);
            this.wrongSound(timeout);
            this.glitchFeedback(cam);
            if (comboBefore >= 3) {
                this.feedbackBanner('COMBO LOST', `The ×${comboMultiplier(comboBefore)} streak is gone — rebuild it!`, C.rose);
            }
            if (this.motionAllowed) this.cameras.main.shake(150, 0.0045);
        }
        this.reactVisuals(result === 'correct', result === 'correct' ? this.state.combo : comboBefore);
        this.refreshHud();
        this.hudFeedback(result === 'correct');
        this.time.delayedCall(650, () => {
            if (!this.active) CAMERAS.forEach((c) => this.setRing(c.id, null));
        });
    }

    /** Score/combo/HYPE HUD pops so progress reads from the queue. */
    private hudFeedback(success: boolean): void {
        if (!this.motionAllowed) return;
        this.tweens.killTweensOf(this.comboHud);
        this.comboHud.setScale(1);
        this.tweens.add({
            targets: this.comboHud, scale: success ? 1.14 : 0.92, duration: 150,
            yoyo: true, ease: 'Back.easeOut', onComplete: () => this.comboHud.setScale(1),
        });
        this.tweens.killTweensOf(this.scoreText);
        this.scoreText.setScale(1);
        if (success) {
            this.tweens.add({
                targets: this.scoreText, scale: 1.16, duration: 150, yoyo: true,
                ease: 'Back.easeOut', onComplete: () => this.scoreText.setScale(1),
            });
        }
        const flash = this.add.graphics();
        flash.lineStyle(5, success ? C.teal : C.rose, 0.95);
        flash.strokeRoundedRect(313, 21, 336, 38, 19);
        this.root.add(flash);
        this.tweens.add({targets: flash, alpha: 0, duration: 560, onComplete: () => flash.destroy()});
        const label = this.add.text(481, 12, success ? '+HYPE ↑' : '−HYPE ↓', {
            fontFamily: FONT, fontSize: '17px', color: css(success ? C.teal : C.rose),
            fontStyle: '900', align: 'center',
        }).setOrigin(0.5).setStroke('#2a0f3d', 5);
        this.root.add(label);
        this.tweens.add({
            targets: label, y: 2, alpha: 0, duration: 720, ease: 'Cubic.easeOut',
            onComplete: () => label.destroy(),
        });
    }

    private expandingRing(cam: CameraId, color: number): void {
        const {x, y, w, h} = this.panelRect(cam);
        const ring = this.add.graphics({x: x + w / 2, y: y + h / 2});
        ring.lineStyle(6, color, 0.95);
        ring.strokeRoundedRect(-w / 2 + 5, -h / 2 + 5, w - 10, h - 10, 16);
        this.root.add(ring);
        this.tweens.add({
            targets: ring, scaleX: 1.045, scaleY: 1.07, alpha: 0, duration: 520,
            ease: 'Cubic.easeOut', onComplete: () => ring.destroy(),
        });
    }

    /** Each effect celebrates in its own language on the feed it saved. */
    private effectCelebration(effect: EffectId, cam: CameraId): void {
        const {x, y, w, h} = this.panelRect(cam);
        const cx = x + w / 2, cy = y + h / 2;
        if (effect === 'wave') {
            for (let i = 0; i < 4; i++) {
                const arc = this.add.graphics({x: cx, y: y + h - 18});
                arc.lineStyle(7, i % 2 ? C.teal : C.cream, 0.85);
                arc.beginPath();
                arc.arc(0, 0, 54 + i * 48, Math.PI * 1.12, Math.PI * 1.88, false);
                arc.strokePath();
                this.root.add(arc);
                this.tweens.add({
                    targets: arc, y: y + h - 74 - i * 18, alpha: 0,
                    duration: 720, delay: i * 70, ease: 'Cubic.easeOut',
                    onComplete: () => arc.destroy(),
                });
            }
        } else if (effect === 'confetti') {
            for (let i = 0; i < 34; i++) {
                const p = this.add.rectangle(
                    x + 24 + Math.random() * (w - 48), y + 18 + Math.random() * 44,
                    10, 5, [C.rose, C.amber, C.teal, C.lavender, C.cream][i % 5]);
                this.root.add(p);
                this.tweens.add({
                    targets: p, y: y + h - 24 - Math.random() * 70,
                    x: p.x + (Math.random() - 0.5) * 90,
                    angle: Math.random() * 720 - 360, alpha: 0,
                    duration: 780 + Math.random() * 420, ease: 'Cubic.easeIn',
                    onComplete: () => p.destroy(),
                });
            }
        } else if (effect === 'spotlight') {
            const cone = this.add.graphics();
            cone.fillStyle(C.amber, 0.3);
            cone.fillTriangle(cx, y + 8, cx - 128, y + h - 18, cx + 128, y + h - 18);
            cone.fillStyle(0xffffff, 0.2);
            cone.fillEllipse(cx, y + h - 34, 230, 46);
            cone.lineStyle(4, C.cream, 0.9);
            cone.strokeEllipse(cx, y + h - 34, 230, 46);
            this.root.add(cone);
            this.tweens.add({
                targets: cone, alpha: 0, duration: 820, ease: 'Cubic.easeOut',
                onComplete: () => cone.destroy(),
            });
            for (let i = 0; i < 8; i++) {
                const spark = this.add.text(cx + (Math.random() - 0.5) * 250, cy + (Math.random() - 0.5) * 130, '✦', {
                    fontFamily: FONT, fontSize: `${20 + (i % 3) * 8}px`, color: css(C.amber), fontStyle: '900',
                }).setOrigin(0.5);
                this.root.add(spark);
                this.tweens.add({
                    targets: spark, y: spark.y - 34, alpha: 0, angle: 120,
                    duration: 680, delay: i * 45, ease: 'Cubic.easeOut',
                    onComplete: () => spark.destroy(),
                });
            }
        } else {
            const replay = this.add.text(cx, cy, '↻', {
                fontFamily: FONT, fontSize: '150px', color: css(C.lavender), fontStyle: '900', align: 'center',
            }).setOrigin(0.5).setStroke('#2a0f3d', 8).setAlpha(0.92);
            this.root.add(replay);
            this.tweens.add({
                targets: replay, angle: 360, scale: 1.22, alpha: 0, duration: 780,
                ease: 'Cubic.easeOut', onComplete: () => replay.destroy(),
            });
            const tag = this.add.text(cx, y + h - 42, 'REPLAY!', {
                fontFamily: FONT, fontSize: '30px', color: css(C.cream), fontStyle: '900', align: 'center',
            }).setOrigin(0.5).setStroke('#2a0f3d', 6);
            this.root.add(tag);
            this.tweens.add({
                targets: tag, y: y + h - 76, alpha: 0, duration: 780,
                ease: 'Cubic.easeOut', onComplete: () => tag.destroy(),
            });
        }
    }

    /** Broadcast glitch bars + red edge; static stamp only in calm motion. */
    private glitchFeedback(cam: CameraId): void {
        const {x, y, w, h} = this.panelRect(cam);
        const edge = this.add.graphics();
        edge.lineStyle(10, C.rose, this.motionAllowed ? 0.5 : 0.32);
        edge.strokeRect(5, 5, W - 10, H - 10);
        this.root.add(edge);
        if (!this.motionAllowed) {
            this.time.delayedCall(650, () => edge.destroy());
            return;
        }
        this.tweens.add({targets: edge, alpha: 0, duration: 520, onComplete: () => edge.destroy()});
        for (let i = 0; i < 9; i++) {
            const bar = this.add.rectangle(
                x + w / 2 + (Math.random() - 0.5) * 44,
                y + 24 + Math.random() * (h - 48),
                w * (0.45 + Math.random() * 0.5), 5 + Math.random() * 11,
                [C.rose, C.teal, 0xffffff, C.violet][i % 4], 0.5);
            this.root.add(bar);
            this.tweens.add({
                targets: bar, x: bar.x + (Math.random() - 0.5) * 90, alpha: 0,
                duration: 300 + Math.random() * 260, ease: 'Cubic.easeOut',
                onComplete: () => bar.destroy(),
            });
        }
    }

    /** Performers snap to attention when a stage incident hits their feed. */
    private performerAlert(): void {
        if (this.settings.reducedMotion) return;
        for (const p of this.performerRefs) {
            this.tweens.killTweensOf(p.react);
            p.react.setPosition(0, 0).setAngle(0).setScale(1);
            this.tweens.add({
                targets: p.react, y: -9, angle: p.dir * 3, scaleX: 1.05, scaleY: 1.05,
                duration: 160, yoyo: true, ease: 'Sine.easeOut',
            });
        }
    }

    /** Performers + crowd + mascot visibly react to the director's call. */
    private reactVisuals(success: boolean, combo = 0): void {
        if (this.settings.reducedMotion) return;
        const energy = Math.min(1, combo / 10);
        for (const p of this.performerRefs) {
            this.tweens.killTweensOf(p.react);
            p.react.setPosition(0, 0).setAngle(0).setScale(1);
            this.tweens.add({
                targets: p.react,
                y: success ? -20 - energy * 10 : 6,
                angle: success ? p.dir * (4 + energy * 3) : -p.dir * 5,
                scaleX: success ? 1.08 + energy * 0.04 : 0.96,
                scaleY: success ? 1.08 + energy * 0.04 : 0.96,
                duration: success ? 190 : 150,
                yoyo: true,
                repeat: success ? (combo >= 6 ? 2 : 1) : 2,
                ease: 'Sine.easeOut',
                onComplete: () => p.react.setPosition(0, 0).setAngle(0).setScale(1),
            });
        }
        for (const b of this.bobbers) {
            const c = b as Phaser.GameObjects.Container;
            const base = (c.getData('baseScale') as number) || 1;
            this.tweens.add({
                targets: c, scaleX: base * (success ? 1.14 + energy * 0.06 : 0.94),
                scaleY: base * (success ? 1.14 + energy * 0.06 : 0.94),
                duration: 150, yoyo: true, repeat: success && combo >= 6 ? 1 : 0,
                ease: 'Sine.easeOut',
            });
        }
        if (this.mascotRef) {
            this.tweens.add({
                targets: this.mascotRef,
                angle: success ? 0 : 5,
                scaleX: success ? 1.1 : 0.95, scaleY: success ? 1.1 : 0.95,
                duration: 170, yoyo: true, repeat: success ? 1 : 0, ease: 'Sine.easeOut',
                onComplete: () => this.mascotRef?.setAngle(0),
            });
        }
        if (this.mascotArm && success) {
            this.tweens.add({targets: this.mascotArm, angle: -48, duration: 130, yoyo: true, repeat: 3});
        }
    }

    /**
     * Score/feedback stamp. Success celebrates in the middle of the feed;
     * a glitch becomes a compact, translucent lower-third so the camera
     * subject stays visible while the call still reads from the queue.
     */
    private popup(cam: CameraId, str: string, color: number, sub = ''): void {
        const {x, y, w, h} = this.panelRect(cam);
        const glitch = str.includes('WRONG') || str.includes('SLOW');
        const stampY = glitch ? y + h - 43 : y + h / 2 - 8;
        const stamp = this.add.container(x + w / 2, stampY);
        const main = this.add.text(0, sub ? (glitch ? -13 : -18) : 0, str, {
            fontFamily: FONT,
            fontSize: glitch ? '36px' : str.length > 12 ? '36px' : str.length > 9 ? '43px' : '50px',
            color: css(color), fontStyle: '900', align: 'center',
        }).setOrigin(0.5).setStroke('#1c0f38', glitch ? 7 : 8);
        const small = this.add.text(0, glitch ? 20 : 28, sub, {
            fontFamily: FONT, fontSize: glitch ? '17px' : '20px',
            color: css(C.cream), fontStyle: '900', align: 'center',
        }).setOrigin(0.5).setStroke('#1c0f38', 5);
        const pillW = glitch
            ? Math.min(w - 72, Math.max(main.width, small.width) + 42)
            : Math.min(w - 52, Math.max(main.width, small.width) + 48);
        const pillH = glitch ? 68 : sub ? 104 : 76;
        const radius = glitch ? 20 : 26;
        const bg = this.add.graphics();
        bg.fillStyle(0x12082a, glitch ? 0.58 : 0.82);
        bg.fillRoundedRect(-pillW / 2, -pillH / 2 + 5, pillW, pillH, radius);
        bg.fillStyle(color, glitch ? 0.12 : 0.2);
        bg.fillRoundedRect(-pillW / 2, -pillH / 2, pillW, pillH, radius);
        bg.lineStyle(4, color, 0.98);
        bg.strokeRoundedRect(-pillW / 2, -pillH / 2, pillW, pillH, radius);
        stamp.add([bg, main, small]);
        this.root.add(stamp);
        if (!this.motionAllowed) {
            this.time.delayedCall(900, () => stamp.destroy());
            return;
        }
        stamp.setScale(glitch ? 0.78 : 0.55).setAlpha(0).setAngle(glitch ? -3 : 2);
        this.tweens.add({
            targets: stamp, scale: glitch ? 1.03 : 1.08, alpha: 1, angle: 0, duration: 210,
            ease: 'Back.easeOut',
        });
        this.tweens.add({
            targets: stamp, y: glitch ? stampY - 18 : y + h / 2 - 58, scale: 1, alpha: 0,
            duration: 520, delay: 560, ease: 'Cubic.easeIn',
            onComplete: () => stamp.destroy(),
        });
    }

    /** Confetti/star burst that grows with the combo, capped for booth fps. */
    private burst(cam: CameraId, combo = 1): void {
        const {x, y, w, h} = this.panelRect(cam);
        const cx = x + w / 2, cy = y + h / 2;
        const count = Math.min(54, 28 + combo * 3);
        for (let i = 0; i < count; i++) {
            const color = [C.rose, C.amber, C.teal, C.lavender, C.cream][i % 5];
            const p = i % 5 === 4
                ? this.add.text(cx, cy, '★', {
                    fontFamily: FONT, fontSize: `${18 + (i % 3) * 7}px`,
                    color: css(color), fontStyle: '900',
                }).setOrigin(0.5)
                : this.add.rectangle(cx + (Math.random() - 0.5) * 90, cy + (Math.random() - 0.5) * 50,
                    11, 6, color);
            this.root.add(p);
            const angle = Math.random() * Math.PI * 2;
            const dist = 105 + Math.random() * 190;
            this.tweens.add({
                targets: p,
                x: cx + Math.cos(angle) * dist,
                y: cy + Math.sin(angle) * dist * 0.62 - 34 + Math.random() * 72,
                angle: Math.random() * 720 - 360, alpha: 0,
                duration: 680 + Math.random() * 460, ease: 'Cubic.easeOut',
                onComplete: () => p.destroy(),
            });
        }
        // Short starburst rays behind the stamp.
        for (let i = 0; i < 10; i++) {
            const ray = this.add.graphics({x: cx, y: cy});
            ray.lineStyle(5, i % 2 ? C.amber : C.cream, 0.8);
            ray.lineBetween(54, 0, 104 + (i % 3) * 22, 0);
            ray.setAngle(i * 36);
            this.root.add(ray);
            this.tweens.add({
                targets: ray, scaleX: 1.35, alpha: 0, duration: 460,
                ease: 'Cubic.easeOut', onComplete: () => ray.destroy(),
            });
        }
    }

    update(_time: number, deltaMs: number): void {
        if (this.mode !== 'playing') return;
        const dt = Math.min(deltaMs, 250) / 1000;
        this.elapsed += dt;
        const finalCall = isFinalCall(this.elapsed);
        this.finalCallHud.setVisible(finalCall);
        if (finalCall && !this.finalCallAnnounced) {
            this.finalCallAnnounced = true;
            this.feedbackBanner('FINAL CALL!', '2× POINTS · CORRECT CALLS SCORE DOUBLE!', C.rose);
            if (!this.active) this.shoutText.setText('QUEUE: “Double points!”');
        }
        drainHype(this.state, this.elapsed, dt);

        if (this.active && this.elapsed >= this.active.deadline) {
            this.resolve('timeout', this.active.item.def.camera);
        }
        if (!this.active && this.nextIdx < this.schedule.length
            && this.elapsed >= this.schedule[this.nextIdx].at) {
            this.spawnIncident(this.schedule[this.nextIdx]);
            this.nextIdx += 1;
        }
        // Deadline bar + urgency cue. Calm motion keeps color/labels, no pulsing.
        this.deadlineBar.clear();
        if (this.active) {
            const remaining = Math.max(0, this.active.deadline - this.elapsed);
            const frac = Math.max(0, remaining / answerWindow(this.active.phase));
            const urgent = frac <= 0.35;
            this.deadlineBar.fillStyle(0x12082a, 0.75);
            this.deadlineBar.fillRoundedRect(894, 259, 340, 16, 8);
            this.deadlineBar.fillStyle(urgent ? C.rose : C.amber, 1);
            this.deadlineBar.fillRoundedRect(896, 262, Math.max(8, 336 * frac), 10, 5);
            if (urgent && this.motionAllowed) {
                const pulse = 0.55 + 0.45 * Math.sin(this.elapsed * 16);
                this.deadlineBar.lineStyle(3, C.cream, pulse);
                this.deadlineBar.strokeRoundedRect(894, 259, 340, 16, 8);
                const cue = this.cues[this.active.item.def.camera];
                if (cue?.visible) cue.setScale(1 + 0.045 * Math.sin(this.elapsed * 16));
            }
            if (remaining <= 1.05 && remaining > 0) {
                const tick = Math.ceil(remaining * 4);
                if (tick !== this.lastDeadlineTick) {
                    this.lastDeadlineTick = tick;
                    this.tone(1320, 0.045, 'square', 0.022);
                }
            }
        }
        this.refreshHud();

        if (this.state.hype <= 0) {
            this.flatlined = true;
            this.endShow();
        } else if (this.elapsed >= SHOW_SECONDS) {
            this.endShow();
        }
    }

    // ---------- results ----------
    private endShow(): void {
        if (this.mode !== 'playing') return;
        this.mode = 'results';
        const rating = ratingFor(this.state);
        const root = this.resetRoot();
        this.createPanels(root, false);
        const dim = this.add.graphics();
        dim.fillStyle(0x12082a, 0.55);
        dim.fillRect(0, 0, W, H);
        root.add(dim);
        this.card(root, 272, 62, 736, 596);
        this.text(root, W / 2, 116, this.flatlined ? 'HYPE FLATLINED!' : 'SHOW COMPLETE!', 44, C.cream, true, 'center');
        const big = this.text(root, W / 2 - 190, 252, rating, 170,
            rating === 'S' ? C.amber : rating === 'A' ? C.teal : rating === 'B' ? C.lavender : C.rose,
            true, 'center').setStroke('#1c0f38', 12);
        if (!this.settings.reducedMotion) {
            big.setScale(0.4);
            this.tweens.add({targets: big, scale: 1, duration: 520, ease: 'Back.easeOut'});
            this.confettiRain(root, 30);
        }
        this.text(root, W / 2 + 150, 196, this.state.score.toLocaleString(), 62, C.amber, true, 'center');
        this.text(root, W / 2 + 150, 240, 'POINTS', 16, C.muted, true, 'center');
        const total = this.state.hits + this.state.misses;
        const acc = total ? Math.round((this.state.hits / total) * 100) : 0;
        this.text(root, W / 2 + 150, 292,
            `Calls ${this.state.hits}/${total} · ${acc}%\nBest combo ${this.state.bestCombo} · Perfects ${this.state.perfects}`,
            21, C.cream, false, 'center').setLineSpacing(8);
        this.text(root, W / 2, 386, ratingLine(rating), 23, C.teal, true, 'center')
            .setWordWrapWidth(660);
        // initials for the booth board
        this.text(root, W / 2, 432, 'TYPE OR TAP ‹ / › TO SET YOUR INITIALS', 15, C.lavender, true, 'center');
        for (let i = 0; i < 3; i++) {
            const x = W / 2 - 240 + i * 240;
            const initial = this.text(root, x, 486, this.initials[i] ?? 'A', 44, C.cream, true, 'center');
            initial.setName(`initial-${i}`);
            this.button(root, x - 72, 486, 82, 78, '‹', '', C.panel, () => this.cycleInitial(i, -1), 28);
            this.button(root, x + 72, 486, 82, 78, '›', '', C.panel, () => this.cycleInitial(i, 1), 28);
        }
        this.button(root, W / 2 - 168, 578, 312, 76, '↻  RUN IT BACK', 'SPACE · new show', C.rose,
            () => {
                this.saveResult();
                this.startShow(Math.floor(Math.random() * 1_000_000_000), false);
            }, 28);
        this.button(root, W / 2 + 168, 578, 312, 76, 'SAVE + MENU', 'booth leaderboard', C.violet,
            () => {
                this.saveResult();
                this.showAttract();
            }, 28);
        // mini board
        const lines = this.board.slice(0, 3)
            .map((e, i) => `${i + 1}. ${e.name} ${e.score.toLocaleString()} (${e.rating})`).join('   ');
        if (lines) this.text(root, W / 2, 638, `Board: ${lines}`, 17, C.muted, false, 'center');
        this.fanfare();
        this.resetResultsIdleTimer();
    }

    private resetResultsIdleTimer(): void {
        this.cancelResultsIdleTimer();
        this.resultsIdleTimer = this.time.delayedCall(RESULTS_IDLE_MS, () => {
            this.resultsIdleTimer = null;
            if (this.mode !== 'results') return;
            this.saveResult();
            this.showAttract();
        });
    }

    private cancelResultsIdleTimer(): void {
        this.resultsIdleTimer?.remove(false);
        this.resultsIdleTimer = null;
    }

    private cycleInitial(index: number, direction: -1 | 1): void {
        const letters = (this.initials || 'ACE').padEnd(3, 'A').slice(0, 3).split('');
        const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
        const offset = alphabet.indexOf(letters[index].toUpperCase());
        letters[index] = alphabet[(Math.max(0, offset) + direction + alphabet.length) % alphabet.length];
        this.initials = letters.join('');
        this.initialsEdited = true;
        this.refreshInitials();
    }

    private refreshInitials(): void {
        for (let i = 0; i < 3; i++) {
            const initial = this.root.getByName(`initial-${i}`) as Phaser.GameObjects.Text | null;
            initial?.setText(this.initials[i] ?? ' ');
        }
    }

    private saveResult(): void {
        if (this.savedResult || this.state.score <= 0 || !this.initialsEdited) return;
        this.savedResult = true;
        this.board = insertLeaderboard(this.board, {
            name: (this.initials || 'ACE').toUpperCase().slice(0, 3),
            score: this.state.score,
            rating: ratingFor(this.state),
            when: new Date().toISOString(),
        });
        save('hype-booth-board', this.board);
    }

    // ---------- input ----------
    private onKey(e: KeyboardEvent): void {
        const k = e.key.toLowerCase();
        if (this.mode === 'results') this.resetResultsIdleTimer();
        // Results screen: F and M are initials, not fullscreen/mute shortcuts.
        if (this.mode !== 'results' && k === 'f') {
            this.scale.toggleFullscreen();
            return;
        }
        if (this.mode !== 'results' && k === 'm') {
            this.settings.muted = !this.settings.muted;
            save('hype-booth-settings', this.settings);
            if (this.mode === 'attract') this.showAttract();
            return;
        }
        if (this.mode === 'attract') {
            if (k === ' ' || k === 'enter') this.startShow(Math.floor(Math.random() * 1_000_000_000), false);
            return;
        }
        if (this.mode === 'results') {
            if (k === ' ' || k === 'enter') {
                this.saveResult();
                this.startShow(Math.floor(Math.random() * 1_000_000_000), false);
            } else if (/^[a-z0-9]$/.test(k)) {
                this.initials = (this.initials === 'ACE' ? '' : this.initials) + k.toUpperCase();
                this.initials = this.initials.slice(-3);
                this.initialsEdited = true;
                this.refreshInitials();
            } else if (k === 'backspace') {
                this.initials = this.initials.slice(0, -1) || 'ACE';
                this.initialsEdited = true;
                this.refreshInitials();
            }
            return;
        }
        // playing
        const camIdx = ['1', '2', '3', '4'].indexOf(k);
        if (camIdx >= 0) {
            this.pickCamera(camIdx as CameraId);
            return;
        }
        const fx = EFFECTS.find((f) => f.key.toLowerCase() === k);
        if (fx) this.pickEffect(fx.id);
    }
}

const game = new Phaser.Game({
    // Canvas renderer: guaranteed smooth on any booth/judge device for this 2D game.
    type: new URLSearchParams(location.search).get('renderer') === 'webgl' ? Phaser.AUTO : Phaser.CANVAS,
    parent: 'game',
    width: W,
    height: H,
    backgroundColor: css(C.bg),
    scale: {mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH},
    scene: [HypeBooth],
    render: {antialias: true},
});

window.addEventListener('resize', () => {
    requestAnimationFrame(() => game.scale.refresh());
}, {passive: true});
