// Hover intent for the reply card beside the list, which only a blocked session has. It shows the
// moment the pointer comes onto a blocked row. While it shows, another row takes over only once
// the pointer rests on it, `AIM` for another blocked row's card and `LINGER` for a row with none:
// on the way from a row to its card (which can sit far below the row, level with its own top) the
// pointer crosses other rows, and Rune's flyouts give way the same way (`AIM_TIMEOUT`; hover
// events carry no position, so there's no safe triangle). A gap in the list (a group title) keeps
// it as a row with none does; leaving the list keeps it for `CROSS`, the crossing onto the card. Once the pointer
// reaches the card it is held: it stays, so a reply can be typed, until the pointer rests on
// another row (a blocked row's card replaces it; any other row hides it), a reply is sent, or the
// popover closes. `step` takes an event and returns the effects to run; timers come back as events.

// Seconds a card outlives its row once the pointer leaves it for nothing: enough to cross onto the
// card, too short to see.
const CROSS = 0.1;
// Seconds the pointer rests on another blocked row before its card takes over from a shown one.
const AIM = 0.15;
// Seconds it rests on a row with no card before the shown card goes: longer, since a card's answer
// field can sit far below its row, and the way there runs down the list past other rows.
const LINGER = 0.4;

const initial = { kind: "none" };

// The row whose card shows, if any.
function shown(state) {
    if (state.kind === "none") {
        return null;
    }
    return state.key;
}

// The pointer reached the card: it stays while a reply is typed (an aim at another row included).
function held(state) {
    return state.kind === "held" || (state.kind === "aiming" && state.held);
}

let issued = 0;
function timer(seconds) {
    issued += 1;
    return [issued, { type: "timer", seconds: seconds, token: issued }];
}

const REDRAW = [{ type: "redraw" }];

// The pointer has rested on a row: its card if it's blocked, else none.
function onto(state, key, blocked) {
    const before = shown(state);
    const after = blocked ? { kind: "shown", key: key } : initial;
    return [after, shown(after) !== before ? REDRAW : []];
}

// Another row while a card shows: it takes over if the pointer stays.
function aim(key, target, isHeld) {
    const [token, effect] = timer(target.blocked ? AIM : LINGER);
    return [{ kind: "aiming", key: key, target: target, token: token, held: isHeld }, [effect]];
}

function step(state, event) {
    if (event.type === "reset") {
        return [initial, shown(state) ? REDRAW : []];
    }
    if (state.kind === "none") {
        if (event.type === "entered" && event.blocked) {
            return onto(state, event.key, true);
        }
        return [state, []];
    } else if (state.kind === "shown" || state.kind === "leaving") {
        if (event.type === "entered") {
            if (event.key === state.key) {
                return [{ kind: "shown", key: state.key }, []];
            }
            return aim(state.key, { key: event.key, blocked: event.blocked }, false);
        } else if (event.type === "card.entered") {
            return [{ kind: "held", key: state.key }, []];
        } else if (state.kind === "shown" && ((event.type === "left" && event.key === state.key) || event.type === "card.left")) {
            // Over the list's gaps the card stays as over a row with none; out of the list, only for
            // the crossing onto the card.
            const [token, effect] = timer(event.type === "left" && event.inList ? LINGER : CROSS);
            return [{ kind: "leaving", key: state.key, token: token }, [effect]];
        } else if (state.kind === "leaving" && event.type === "list.left") {
            const [token, effect] = timer(CROSS);
            return [{ kind: "leaving", key: state.key, token: token }, [effect]];
        } else if (state.kind === "leaving" && event.type === "timer" && event.token === state.token) {
            return [initial, REDRAW];
        }
        return [state, []];
    } else if (state.kind === "aiming") {
        if (event.type === "card.entered") {
            return [{ kind: "held", key: state.key }, []];
        } else if (event.type === "entered") {
            if (event.key === state.key) {
                return [{ kind: state.held ? "held" : "shown", key: state.key }, []];
            }
            return aim(state.key, { key: event.key, blocked: event.blocked }, state.held);
        } else if (event.type === "left" && event.key === state.target.key) {
            // Off the crossed row, on toward the card (or out): the card stays as it was.
            if (state.held) {
                return [{ kind: "held", key: state.key }, []];
            }
            const [token, effect] = timer(event.inList ? LINGER : CROSS);
            return [{ kind: "leaving", key: state.key, token: token }, [effect]];
        } else if (event.type === "timer" && event.token === state.token) {
            return onto(state, state.target.key, state.target.blocked);
        }
        return [state, []];
    }
    // held
    if (event.type === "entered" && event.key !== state.key) {
        return aim(state.key, { key: event.key, blocked: event.blocked }, true);
    }
    return [state, []];
}

module.exports = {
    CROSS: CROSS,
    AIM: AIM,
    LINGER: LINGER,
    initial: initial,
    shown: shown,
    held: held,
    step: step,
};
