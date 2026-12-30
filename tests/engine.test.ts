import {describe, expect, it} from 'vitest';
import {
    CAMERAS, EFFECTS, INCIDENTS, SHOW_SECONDS,
    answerWindow, applyAnswer, buildSchedule, comboMilestone, comboMultiplier, drainHype, feedbackTier,
    finalCallMultiplier, isFinalCall,
    hypeDrain, insertLeaderboard, mulberry32, newShowState, phaseAt,
    ratingFor, ratingLine, sameShowSeed,
} from '../src/engine';

describe('deterministic show engine', () => {
    it('same seed produces the identical schedule (Same Show fairness)', () => {
        expect(buildSchedule(20261216)).toEqual(buildSchedule(20261216));
    });

    it('different seeds produce different shows', () => {
        const a = buildSchedule(1).map((s) => s.def.id).join(',');
        const b = buildSchedule(2).map((s) => s.def.id).join(',');
        expect(a).not.toBe(b);
    });

    it('schedule fits inside the 75-second show with room to answer', () => {
        for (const seed of [1, 42, 20261216, 987654]) {
            const schedule = buildSchedule(seed);
            expect(schedule.length).toBeGreaterThanOrEqual(13);
            expect(schedule[0].at).toBeGreaterThan(0);
            expect(schedule[schedule.length - 1].at).toBeLessThan(SHOW_SECONDS - 2);
            for (let i = 1; i < schedule.length; i++) {
                expect(schedule[i].at).toBeGreaterThan(schedule[i - 1].at);
            }
        }
    });

    it('never repeats the same incident back to back', () => {
        for (let seed = 0; seed < 60; seed++) {
            const schedule = buildSchedule(seed);
            for (let i = 1; i < schedule.length; i++) {
                expect(schedule[i].def.id).not.toBe(schedule[i - 1].def.id);
            }
        }
    });

    it('covers all four cameras early so every feed matters', () => {
        for (let seed = 0; seed < 40; seed++) {
            const early = buildSchedule(seed).filter((s) => s.at < 45);
            expect(new Set(early.map((s) => s.def.camera)).size).toBe(4);
        }
    });

    it('every incident maps to a real camera and effect', () => {
        for (const def of INCIDENTS) {
            expect(CAMERAS.some((c) => c.id === def.camera)).toBe(true);
            expect(EFFECTS.some((e) => e.id === def.effect)).toBe(true);
            expect(def.headline.length).toBeGreaterThan(8);
            expect(def.shout).toContain(`CAM ${def.camera + 1}`);
        }
    });

    it('mulberry32 is deterministic and bounded', () => {
        const a = mulberry32(7);
        const b = mulberry32(7);
        for (let i = 0; i < 100; i++) {
            const v = a();
            expect(v).toBe(b());
            expect(v).toBeGreaterThanOrEqual(0);
            expect(v).toBeLessThan(1);
        }
    });
});

describe('phases and pressure', () => {
    it('teaches first, then adds effects, then speeds up', () => {
        expect(phaseAt(0)).toBe(1);
        expect(phaseAt(14.9)).toBe(1);
        expect(phaseAt(15)).toBe(2);
        expect(phaseAt(49.9)).toBe(2);
        expect(phaseAt(50)).toBe(3);
        expect(answerWindow(1)).toBeGreaterThan(answerWindow(2));
        expect(answerWindow(2)).toBeGreaterThan(answerWindow(3));
        expect(hypeDrain(3)).toBeGreaterThan(hypeDrain(1));
    });

    it('hype drains but never below zero', () => {
        const s = newShowState();
        drainHype(s, 60, 1000);
        expect(s.hype).toBe(0);
    });
});

describe('scoring', () => {
    it('activates Final Call at 60 seconds and ends with the show', () => {
        expect(isFinalCall(59.999)).toBe(false);
        expect(isFinalCall(60)).toBe(true);
        expect(isFinalCall(60.001)).toBe(true);
        expect(isFinalCall(SHOW_SECONDS - 0.001)).toBe(true);
        expect(isFinalCall(SHOW_SECONDS)).toBe(false);
        expect(finalCallMultiplier(59.999)).toBe(1);
        expect(finalCallMultiplier(60)).toBe(2);
        expect(finalCallMultiplier(60.001)).toBe(2);
        expect(finalCallMultiplier(SHOW_SECONDS)).toBe(1);
    });

    it('doubles correct answers resolved during Final Call and keeps old calls unchanged', () => {
        const before = newShowState();
        const atStart = newShowState();
        const afterStart = newShowState();
        const legacy = newShowState();
        const miss = newShowState();

        const beforePoints = applyAnswer(before, 'correct', 0.5, 59.999);
        const finalePoints = applyAnswer(atStart, 'correct', 0.5, 60);
        const afterPoints = applyAnswer(afterStart, 'correct', 0.5, 60.001);
        const legacyPoints = applyAnswer(legacy, 'correct', 0.5);
        const missPoints = applyAnswer(miss, 'wrong-camera', 0, 60);

        expect(beforePoints).toBe(legacyPoints);
        expect(finalePoints).toBe(beforePoints * 2);
        expect(afterPoints).toBe(beforePoints * 2);
        expect(atStart.score).toBe(finalePoints);
        expect(atStart.hits).toBe(1);
        expect(missPoints).toBe(0);
        expect(miss.score).toBe(0);
        expect(miss.misses).toBe(1);
    });

    it('correct fast answers score more and build combo', () => {
        const fast = newShowState();
        const slow = newShowState();
        const fastPts = applyAnswer(fast, 'correct', 1);
        const slowPts = applyAnswer(slow, 'correct', 0);
        expect(fastPts).toBeGreaterThan(slowPts);
        expect(fast.combo).toBe(1);
        expect(fast.perfects).toBe(1);
        expect(slow.perfects).toBe(0);
        expect(fast.hype).toBeGreaterThan(62);
    });

    it('clamps out-of-range speed ratios to the scoring endpoints', () => {
        const belowZero = newShowState();
        const zero = newShowState();
        const aboveOne = newShowState();
        const one = newShowState();
        const belowZeroPts = applyAnswer(belowZero, 'correct', -0.5);
        const zeroPts = applyAnswer(zero, 'correct', 0);
        const aboveOnePts = applyAnswer(aboveOne, 'correct', 1.5);
        const onePts = applyAnswer(one, 'correct', 1);

        expect(belowZeroPts).toBe(zeroPts);
        expect(belowZero).toEqual(zero);
        expect(aboveOnePts).toBe(onePts);
        expect(aboveOne).toEqual(one);
    });

    it('combo multiplier steps at 3, 6 and 10', () => {
        expect(comboMultiplier(0)).toBe(1);
        expect(comboMultiplier(2)).toBe(1);
        expect(comboMultiplier(3)).toBe(2);
        expect(comboMultiplier(6)).toBe(3);
        expect(comboMultiplier(10)).toBe(4);
        expect(comboMultiplier(25)).toBe(4);
    });

    it('combo milestones fire only when a multiplier unlocks', () => {
        expect(comboMilestone(2)).toBeNull();
        expect(comboMilestone(3)).toBe(2);
        expect(comboMilestone(5)).toBeNull();
        expect(comboMilestone(6)).toBe(3);
        expect(comboMilestone(10)).toBe(4);
        expect(comboMilestone(11)).toBeNull();
    });

    it('feedback tiers separate perfect, great, good, glitch and timeout', () => {
        expect(feedbackTier('correct', 0.9)).toBe('perfect');
        expect(feedbackTier('correct', 0.5)).toBe('great');
        expect(feedbackTier('correct', 0.1)).toBe('good');
        expect(feedbackTier('wrong-camera', 0.9)).toBe('glitch');
        expect(feedbackTier('wrong-effect', 0.9)).toBe('glitch');
        expect(feedbackTier('timeout', 0)).toBe('timeout');
    });

    it('a long streak outscores the same hits broken by misses', () => {
        const streak = newShowState();
        const broken = newShowState();
        for (let i = 0; i < 10; i++) applyAnswer(streak, 'correct', 0.6);
        for (let i = 0; i < 10; i++) {
            applyAnswer(broken, 'correct', 0.6);
            if (i % 2 === 1) applyAnswer(broken, 'wrong-camera', 0);
        }
        expect(streak.score).toBeGreaterThan(broken.score);
        expect(streak.bestCombo).toBe(10);
    });

    it('misses reset combo and cost hype; timeout costs most', () => {
        const s = newShowState();
        applyAnswer(s, 'correct', 0.5);
        const hypeBefore = s.hype;
        applyAnswer(s, 'wrong-effect', 0);
        expect(s.combo).toBe(0);
        expect(s.misses).toBe(1);
        expect(s.hype).toBeLessThan(hypeBefore);
        const t = newShowState();
        applyAnswer(t, 'timeout', 0);
        expect(t.hype).toBeLessThan(s.hype);
    });

    it('hype is capped at 100', () => {
        const s = newShowState();
        for (let i = 0; i < 30; i++) applyAnswer(s, 'correct', 1);
        expect(s.hype).toBeLessThanOrEqual(100);
    });
});

describe('ratings and leaderboard', () => {
    it('perfect play earns S, idle play earns C', () => {
        const pro = newShowState();
        for (let i = 0; i < 16; i++) applyAnswer(pro, 'correct', 0.85);
        expect(ratingFor(pro)).toBe('S');
        const idle = newShowState();
        for (let i = 0; i < 10; i++) applyAnswer(idle, 'timeout', 0);
        expect(ratingFor(idle)).toBe('C');
        for (const r of ['S', 'A', 'B', 'C'] as const) expect(ratingLine(r).length).toBeGreaterThan(10);
    });

    it('leaderboard stays sorted and capped', () => {
        let board = insertLeaderboard([], {name: 'AAA', score: 100, rating: 'C', when: 'x'});
        board = insertLeaderboard(board, {name: 'BBB', score: 900, rating: 'A', when: 'x'});
        board = insertLeaderboard(board, {name: 'CCC', score: 500, rating: 'B', when: 'x'});
        expect(board.map((e) => e.name)).toEqual(['BBB', 'CCC', 'AAA']);
        for (let i = 0; i < 20; i++) {
            board = insertLeaderboard(board, {name: `P${i}`, score: i, rating: 'C', when: 'x'});
        }
        expect(board.length).toBe(8);
    });

    it('same-show seed is stable within a day', () => {
        const d = new Date(2026, 11, 16, 9, 0);
        expect(sameShowSeed(d)).toBe(20261216);
        expect(sameShowSeed(new Date(2026, 11, 16, 23, 59))).toBe(20261216);
    });
});
