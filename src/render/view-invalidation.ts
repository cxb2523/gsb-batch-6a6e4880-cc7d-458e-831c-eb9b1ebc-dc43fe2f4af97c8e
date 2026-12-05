// The runtime switches that can make a SplatView's frame resources (the temporal history's
// validity and folded targets, the projected cache and its ordered list, the occlusion grid, the
// per-specialisation projector computes and the compose bindings) describe another renderer than
// the one the next frame needs.
//
// The contract is deliberately all-or-nothing: coverage, taaHistory, stereo, warp and cull all
// feed the same frame, so a change to any of them drops the view's whole frame-resource bundle and
// the next frame's prepare/ensure passes build it again. The history's colour textures are
// re-formatted by their own path (setTaaHalf); everything else is destroyed here, so no frame
// mixes an old texture or buffer with new parameters and no old allocation survives the rebuild.
//
// Kept free of the engine and the renderer class, so the switch -> invalidation contract is
// exercisable in a plain node test.

/** The switches whose resources a view remembers between frames. */
export type SwitchState = {
    coverage: string;
    taaHistory: string;
    stereo: string;
    warp: string;
    cull: string;
    // whether this frame runs in a stereo XR session at all: a session starting or ending changes
    // every projector specialisation even while the variant string stays the same
    stereoActive: boolean;
};

/** The frame resources a switch takes away from a view; they are rebuilt and re-bound together. */
export type ViewInvalidations = {
    /** cacheBuffer and orderedBuffer: the projection's layout and the interleaved sets' slots. */
    cache: boolean;
    /** the occlusion grid the previous frame's depth was reduced into. */
    occlusion: boolean;
    /** the view's projector computes, specialised per cull, coverage, warp and stereo. */
    projectors: boolean;
    /** the interleaved pixel sets' folded taa targets, which bind the raster's depth texture. */
    taaSetTargets: boolean;
};

export const noInvalidations = (): ViewInvalidations => ({
    cache: false,
    occlusion: false,
    projectors: false,
    taaSetTargets: false
});

export const allInvalidations = (): ViewInvalidations => ({
    cache: true,
    occlusion: true,
    projectors: true,
    taaSetTargets: true
});

export const anyInvalidation = (value: ViewInvalidations) =>
    value.cache || value.occlusion || value.projectors || value.taaSetTargets;

// One key over every switch the frame resources depend on: any difference means the bundle the
// resident views hold was built for another renderer and must be rebuilt as a whole
export const switchKey = (state: SwitchState) =>
    [
        state.coverage,
        state.taaHistory,
        state.stereo,
        state.warp,
        state.cull,
        // booleans stringify unambiguously beside the word-valued switches
        String(state.stereoActive)
    ].join('|');

/**
 * The frame resources that must be rebuilt between two frames' switches. A null `before` is the
 * renderer's construction, whose empty views have nothing to invalidate. Any switch the frame
 * depends on invalidates the whole bundle together.
 */
export const invalidationsBetween = (before: SwitchState | null, after: SwitchState): ViewInvalidations => {
    if (!before) return noInvalidations();
    return switchKey(before) === switchKey(after) ? noInvalidations() : allInvalidations();
};
