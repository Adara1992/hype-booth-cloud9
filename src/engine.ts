/**
 * HYPE BOOTH — deterministic show engine.
 * Pure TypeScript, no rendering: the same seed always produces the same show,
 * which powers the fair "Same Show" booth mode and the unit tests.
 */

export type CameraId = 0 | 1 | 2 | 3;
export type EffectId = 'wave' | 'confetti' | 'spotlight' | 'replay';

export interface IncidentDef {
    id: string;
    camera: CameraId;
    effect: EffectId;
    /** Big readable prompt shown to the player and the queue. */
    headline: string;
    /** What the queue shouts — the co-pilot line. */
    shout: string;
    /** Short cue drawn on the affected camera feed. */
    cue: string;
}

export const CAMERAS: ReadonlyArray<{ id: CameraId; name: string; key: string }> = [
    {id: 0, name: 'STAGE', key: '1'},
    {id: 1, name: 'CROWD', key: '2'},
    {id: 2, name: 'MASCOT', key: '3'},
    {id: 3, name: 'TROPHY', key: '4'},
];

export const EFFECTS: ReadonlyArray<{ id: EffectId; name: string; key: string; blurb: string }> = [
    {id: 'wave', name: 'CROWD WAVE', key: 'Q', blurb: 'Wake the stands'},
    {id: 'confetti', name: 'CONFETTI', key: 'W', blurb: 'Celebrate loud'},
    {id: 'spotlight', name: 'SPOTLIGHT', key: 'E', blurb: 'Fix the light'},
    {id: 'replay', name: 'REPLAY', key: 'R', blurb: 'Show it again'},
];

export const INCIDENTS: ReadonlyArray<IncidentDef> = [
    {id: 'sleepy-crowd', camera: 1, effect: 'wave', headline: 'CROWD IS SLEEPY!', shout: 'CAM 2! WAVE!', cue: 'Z z z'},
    {
        id: 'mascot-block',
        camera: 2,
        effect: 'spotlight',
        headline: 'MASCOT BLOCKS THE SHOT!',
        shout: 'CAM 3! SPOTLIGHT!',
        cue: 'HEY!'
    },
    {
        id: 'flicker',
        camera: 0,
        effect: 'spotlight',
        headline: 'STAGE LIGHTS FLICKER!',
        shout: 'CAM 1! SPOTLIGHT!',
        cue: 'bzzzt'
    },
    {
        id: 'trophy-wobble',
        camera: 3,
        effect: 'replay',
        headline: 'TROPHY IS WOBBLING!',
        shout: 'CAM 4! REPLAY!',
        cue: 'whoa…'
    },
    {
        id: 'big-play',
        camera: 0,
        effect: 'replay',
        headline: 'HUGE PLAY ON STAGE!',
        shout: 'CAM 1! REPLAY!',
        cue: 'WOW!'
    },
    {
        id: 'crowd-chant',
        camera: 1,
        effect: 'confetti',
        headline: 'CROWD STARTS A CHANT!',
        shout: 'CAM 2! CONFETTI!',
        cue: 'OLE OLE'
    },
    {
        id: 'mascot-dance',
        camera: 2,
        effect: 'confetti',
        headline: 'MASCOT IS DANCING!',
        shout: 'CAM 3! CONFETTI!',
        cue: '♪ ♪ ♪'
    },
    {
        id: 'trophy-shine',
        camera: 3,
        effect: 'spotlight',
        headline: 'TROPHY NEEDS ITS SHINE!',
        shout: 'CAM 4! SPOTLIGHT!',
        cue: '✦ ✦'
    },
    {
        id: 'wave-rolling',
        camera: 1,
        effect: 'wave',
        headline: 'A WAVE IS ROLLING IN!',
        shout: 'CAM 2! WAVE!',
        cue: '~ ~ ~'
    },
    {
        id: 'encore',
        camera: 0,
        effect: 'confetti',
        headline: 'THE CROWD WANTS AN ENCORE!',
        shout: 'CAM 1! CONFETTI!',
        cue: 'ENCORE!'
    },
    {
        id: 'mascot-wave',
        camera: 2,
        effect: 'wave',
        headline: 'MASCOT WAVES AT THE QUEUE!',
        shout: 'CAM 3! WAVE!',
        cue: 'HI ALL!'
    },
    {
        id: 'trophy-moment',
        camera: 3,
        effect: 'confetti',
        headline: 'CHAMPION LIFTS THE TROPHY!',
        shout: 'CAM 4! CONFETTI!',
        cue: 'CHAMPS!'
    },
];

export const SHOW_SECONDS = 75;
export const FINAL_CALL_START = SHOW_SECONDS - 15;
export const HYPE_START = 62;
export const HYPE_MAX = 100;

export function isFinalCall(elapsedSeconds: number): boolean {
    return elapsedSeconds >= FINAL_CALL_START && elapsedSeconds < SHOW_SECONDS;
}

export function finalCallMultiplier(elapsedSeconds: number): 1 | 2 {
    return isFinalCall(elapsedSeconds) ? 2 : 1;
}

/** mulberry32 — small, fast, seedable PRNG. */
export function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Phase 1 teaches (0–15s, camera only), phase 2 adds effects, phase 3 speeds up. */
export function phaseAt(elapsedSeconds: number): 1 | 2 | 3 {
    if (elapsedSeconds < 15) return 1;
    if (elapsedSeconds < 50) return 2;
    return 3;
}

/** Seconds the player has to answer an incident in each phase. */
export function answerWindow(phase: 1 | 2 | 3): number {
    return phase === 1 ? 5.2 : phase === 2 ? 4.2 : 3.4;
}

/** Hype drained per second while the show runs. */
export function hypeDrain(phase: 1 | 2 | 3): number {
    return phase === 1 ? 1.15 : phase === 2 ? 1.55 : 2.0;
}

export interface ScheduledIncident {
    at: number; // seconds into the show
    def: IncidentDef;
}

/**
 * Build the full incident schedule for a seed. Deterministic, no immediate
 * repeats, guaranteed coverage of all four cameras in the first minute.
 */
export function buildSchedule(seed: number): ScheduledIncident[] {
    const rand = mulberry32(seed);
    const schedule: ScheduledIncident[] = [];
    let t = 1.2;
    let lastId = '';
    const camerasSeen = new Set<CameraId>();
    while (t < SHOW_SECONDS - 3) {
        const phase = phaseAt(t);
        let pool = INCIDENTS.filter((d) => d.id !== lastId);
        // Fairness: force unseen cameras in early so every feed matters.
        if (t < 40 && camerasSeen.size < 4) {
            const unseen = pool.filter((d) => !camerasSeen.has(d.camera));
            if (unseen.length > 0 && rand() < 0.75) pool = unseen;
        }
        const def = pool[Math.floor(rand() * pool.length)];
        schedule.push({at: t, def});
        camerasSeen.add(def.camera);
        lastId = def.id;
        const gap = phase === 1 ? 5.6 : phase === 2 ? 4.6 : 3.8;
        t += gap + rand() * 0.9;
    }
    return schedule;
}

export type AnswerResult = 'correct' | 'wrong-camera' | 'wrong-effect' | 'timeout';

export interface ShowState {
    score: number;
    combo: number;
    bestCombo: number;
    hype: number;
    hits: number;
    misses: number;
    perfects: number;
}

export function newShowState(): ShowState {
    return {score: 0, combo: 0, bestCombo: 0, hype: HYPE_START, hits: 0, misses: 0, perfects: 0};
}

export function comboMultiplier(combo: number): number {
    if (combo >= 10) return 4;
    if (combo >= 6) return 3;
    if (combo >= 3) return 2;
    return 1;
}

/** Multiplier newly unlocked at this exact streak, or null between milestones. */
export function comboMilestone(combo: number): number | null {
    return combo === 3 || combo === 6 || combo === 10 ? comboMultiplier(combo) : null;
}

export type FeedbackTier = 'perfect' | 'great' | 'good' | 'glitch' | 'timeout';

/** Presentation tier for a resolved call; labels never rely on color alone. */
export function feedbackTier(result: AnswerResult, speedRatio: number): FeedbackTier {
    if (result === 'timeout') return 'timeout';
    if (result !== 'correct') return 'glitch';
    if (speedRatio >= 0.72) return 'perfect';
    if (speedRatio >= 0.42) return 'great';
    return 'good';
}

/**
 * Score one answered incident. `speedRatio` is 1 for an instant answer,
 * 0 at the deadline. Returns points earned (0 on a miss).
 */
export function applyAnswer(
    state: ShowState,
    result: AnswerResult,
    speedRatio: number,
    elapsedSeconds = 0,
): number {
    if (result === 'correct') {
        state.combo += 1;
        state.bestCombo = Math.max(state.bestCombo, state.combo);
        state.hits += 1;
        const speedBonus = Math.round(120 * Math.max(0, Math.min(1, speedRatio)));
        if (speedRatio >= 0.72) state.perfects += 1;
        const points = (180 + speedBonus) * comboMultiplier(state.combo) * finalCallMultiplier(elapsedSeconds);
        state.score += points;
        state.hype = Math.min(HYPE_MAX, state.hype + 7 + speedBonus / 24);
        return points;
    }
    state.combo = 0;
    state.misses += 1;
    state.hype = Math.max(0, state.hype - (result === 'timeout' ? 9 : 6));
    return 0;
}

export function drainHype(state: ShowState, elapsedSeconds: number, dt: number): void {
    state.hype = Math.max(0, state.hype - hypeDrain(phaseAt(elapsedSeconds)) * dt);
}

export type Rating = 'S' | 'A' | 'B' | 'C';

export function ratingFor(state: ShowState): Rating {
    const total = state.hits + state.misses;
    const accuracy = total === 0 ? 0 : state.hits / total;
    if (state.score >= 5200 && accuracy >= 0.85) return 'S';
    if (state.score >= 3600 && accuracy >= 0.7) return 'A';
    if (state.score >= 2000) return 'B';
    return 'C';
}

export function ratingLine(rating: Rating): string {
    switch (rating) {
        case 'S':
            return 'LEGENDARY SHOWCALLER — the queue is chanting your name!';
        case 'A':
            return 'PRIME-TIME DIRECTOR — the booth is buzzing!';
        case 'B':
            return 'SOLID SHOW — the crowd stayed awake!';
        case 'C':
            return 'THE SHOW SURVIVED — run it back for a better rating!';
    }
}

/** Seed for the fair daily "Same Show" mode: everyone directs the same show. */
export function sameShowSeed(date: Date = new Date()): number {
    return date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
}

export interface LeaderboardEntry {
    name: string;
    score: number;
    rating: Rating;
    when: string;
}

export function insertLeaderboard(
    board: LeaderboardEntry[],
    entry: LeaderboardEntry,
    limit = 8,
): LeaderboardEntry[] {
    return [...board, entry].sort((a, b) => b.score - a.score).slice(0, limit);
}
