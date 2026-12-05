import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

// The switch -> view resource invalidation contract behind the stochastic renderer's
// setMode/setVariant (src/render/view-invalidation.ts). The renderer itself needs WebGPU, but the
// contract deciding which frame resources a switch makes stale is pure, so it is tested here.
// Run `npm run build` first (`npm test` does both).
import {
    allInvalidations,
    anyInvalidation,
    invalidationsBetween,
    noInvalidations,
    switchKey
} from '../../dist/test-only-view-invalidation.js';

const base = (overrides = {}) => ({
    coverage: 'pixel',
    taaHistory: 'auto',
    stereo: 'shared',
    warp: 'auto',
    cull: 'auto',
    stereoActive: false,
    ...overrides
});

const nothing = noInvalidations();
const everything = allInvalidations();

// the five switches the task names, each on its own, must each invalidate the whole bundle
const NAMED_SWITCHES = [
    ['coverage', 'interleaved'],
    ['taaHistory', 'half'],
    ['stereo', 'separate'],
    ['warp', '2'],
    ['cull', 'off']
];

describe('view invalidation contract', () => {
    it('leaves a freshly constructed renderer with nothing to invalidate', () => {
        assert.deepEqual(invalidationsBetween(null, base()), nothing);
        assert.equal(anyInvalidation(invalidationsBetween(null, base())), false);
    });

    it('invalidates nothing when the same switches are applied again', () => {
        const state = base();
        assert.deepEqual(invalidationsBetween(state, { ...state }), nothing);
        // a separately built but field-identical state is the same key, so no rebuild
        assert.deepEqual(invalidationsBetween(base({ coverage: 'splat' }), base({ coverage: 'splat' })), nothing);
    });

    NAMED_SWITCHES.forEach(([name, value]) => {
        it(`invalidates every frame resource when ${name} changes`, () => {
            assert.deepEqual(invalidationsBetween(base(), base({ [name]: value })), everything);
        });

        it(`re-invalidates when ${name} changes back, so a round trip keeps nothing stale`, () => {
            const switched = base({ [name]: value });
            assert.deepEqual(invalidationsBetween(switched, base()), everything);
        });
    });

    it('treats a stereo session starting or ending as a switch even with the same variant', () => {
        assert.deepEqual(invalidationsBetween(base(), base({ stereoActive: true })), everything);
        assert.deepEqual(invalidationsBetween(base({ stereoActive: true }), base()), everything);
    });

    it('distinguishes the warp number from the auto/off words', () => {
        assert.notEqual(switchKey(base({ warp: '2' })), switchKey(base({ warp: 'off' })));
        assert.equal(switchKey(base({ warp: '2' })), switchKey(base({ warp: '2' })));
    });

    it('marks any resource-bearing invalidation, and none for an empty one', () => {
        assert.equal(anyInvalidation(noInvalidations()), false);
        assert.equal(anyInvalidation(allInvalidations()), true);
        assert.equal(anyInvalidation(invalidationsBetween(base(), base({ cull: 'off' }))), true);
    });

    it('re-invalidates on every round trip, so rapid repeated switches never settle on stale state', () => {
        let state = base();
        for (let i = 0; i < 10; i++) {
            const toggled = base({
                coverage: i % 2 ? 'pixel' : 'interleaved',
                cull: i % 2 ? 'auto' : 'off',
                taaHistory: i % 2 ? 'auto' : 'half'
            });
            // each step differs from the last, so every step rebuilds the whole bundle
            assert.deepEqual(invalidationsBetween(state, toggled), everything);
            state = toggled;
        }
        // a switch away from the settled state rebuilds too, rather than trusting the past
        assert.deepEqual(invalidationsBetween(state, base({ warp: '3' })), everything);
    });
});
