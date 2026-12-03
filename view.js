// The popover, in the app's dropdown look (`menu-v2`, `opencode-ui/src/popover`): a raised surface
// with 6 pt corners 2 pt around its rows, 4 pt row highlights, group titles as its list headers
// (12 pt, faint) on 28 pt rows, labels 12 pt in. Its groups are Catch up, Working and Recent, each
// row a session card that a click opens in its tab: the title, then the folder with the age (a dot
// before it in Catch up, the spinner and how long it has run while it works), and for a blocked
// session what it waits for. Under the list, a hairline and the filter; beside it, while the
// pointer rests on a blocked card, a reply card that answers it.
//
// `env` (from init.js) carries what a draw needs: I18n, the sections, the time, the filter's
// lowercased text and its editor, the hovered card's key, and the callbacks for opening a
// session, hovering, replying and moving the keyboard.

const ui = require("@opencode/ui");
const model = require("./model");
const reply = require("./reply");

// `menu-v2`'s measures, and what the hover card's placement adds up.
const INSET = 2;
const GROUP_H = 28;
// Above a group title that follows another group.
const GROUP_HEAD = 4;
const CARD_H = 46;
const LIST_MAX_H = 520;
const WIDTH = 320;
// The context card's width, and the room the popover always keeps for it beside the list: the
// popover never changes size as the card comes and goes, so nothing in it moves.
const HOVER_W = 340;
// The filter row and the hairline over it.
const FOOT_H = 37;
// About how many characters of the callout's text fit on its line, and the most it shows.
const CALLOUT_CHARS = 44;
const CALLOUT_MAX = 84;

const SURFACE = Object.freeze({
    key: "inbox-pill-card",
    w: WIDTH,
    radius: INSET + 4,
    fill: "surface-1",
    shadow: "floating",
    clip: true,
});
const LIST = Object.freeze({
    key: "inbox-pill-list",
    direction: "col",
    role: "list",
    focusGroup: true,
    w: "full",
    pad: INSET,
    maxH: LIST_MAX_H,
    scrollY: true,
});
const GROUP = Object.freeze({ w: "full", h: GROUP_H, pl: 12, pr: 6, gap: 6, align: "center" });
const GROUP_NEXT = Object.freeze({ w: "full", h: GROUP_H + GROUP_HEAD, pt: GROUP_HEAD, pl: 12, pr: 6, gap: 6, align: "center" });
// A group's title, as Rune's popovers title their lists (Session details' "Extensions"): 13 pt
// regular, faint.
const GROUP_TEXT = Object.freeze({ size: 13, lineHeight: 18, color: "text-faint", noWrap: true });

// The lit fill of a row or an answer, under its content: while the pointer is on it, or the
// keyboard is (a focus group draws no focus ring), as Rune's menus light their rows. Its row is a
// hover group, which shows it.
const LIT = Object.freeze({
    key: "lit",
    pin: { top: 0, left: 0, right: 0, bottom: 0 },
    radius: 4,
    fill: "surface-hover",
    revealOnHover: true,
    // Shows and goes at once, as the rest of the reply card does.
    enter: "none",
    exit: "none",
});

// A session's row: a frame, so a blocked one takes ← into its reply card.
const CARD = Object.freeze({
    direction: "col",
    w: "full",
    pl: 12,
    pr: 10,
    py: 6,
    gap: 2,
    radius: 4,
    role: "button",
    hoverGroup: true,
    hoverTransition: "instant",
});
const LINE1 = Object.freeze({ w: "full", h: 16, gap: 8, align: "center" });
const LINE2 = Object.freeze({ w: "full", h: 16, gap: 8, align: "center" });
function textStyle(size, color, weight, opacity) {
    const t = {
        size,
        lineHeight: 16,
        color,
        weight: weight || "regular",
        noWrap: true,
        truncate: true,
        grow: 1,
        shrink: true,
        minW: 0,
        dir: "auto",
    };
    if (opacity !== undefined) {
        t.opacity = opacity;
    }
    return Object.freeze(t);
}
const TITLE = textStyle(13, "text-chrome", "medium");
// The folder and the age, the group titles' size, as Rune's sidebar sets a session's folder
// beside its title.
const LINE = textStyle(13, "text-weak");
const AGE = Object.freeze({ size: 13, lineHeight: 16, color: "text-faint", tabular: true, noWrap: true });
// A Catch up row's age after a 6 pt dot (the accent, or the danger red for a run that failed),
// and a working row's time after the spinner.
const AGE_DOT = Object.freeze({ gap: 6, align: "center" });
// What a blocked card waits for, in an outlined box.
const CALLOUT = Object.freeze({ w: "full", mt: 4, px: 8, py: 6, gap: 1, radius: 6, fill: "surface-2", border: "border-weak" });
const CALLOUT_HEAD = Object.freeze({ size: 12, weight: "medium", lineHeight: 16, color: "text-chrome", noWrap: true, truncate: true });
const CALLOUT_TEXT = Object.freeze({ size: 12, lineHeight: 16, color: "text-weak", wrap: true, w: "full" });

const EMPTY = Object.freeze({ w: "full", h: 56, center: true });
const EMPTY_TEXT = Object.freeze({ size: 13, color: "text-faint" });
// The filter under the list, as the Search sessions dialog draws its search: an icon and a bare
// field, a hairline between it and the list.
const SEARCH_H = 36;
const SEARCH = Object.freeze({ key: "inbox-pill-search", w: "full", h: SEARCH_H, pl: 14, pr: 10, gap: 8, align: "center" });

// Rune fades each node in as it appears and out as it goes (its default presence transition),
// every node on its own. The reply card shows, changes and goes at once, so every node in it opts
// out (`enter` and `exit` "none").
function now(props) {
    return Object.freeze(Object.assign({}, props, { enter: "none", exit: "none" }));
}

// A frame's props: its style with this draw's own.
function withProps(style, props) {
    return Object.assign({}, style, props);
}

// The reply card, in the popover's own look (its surface, 6 pt corners and shadow, rows 2 pt in
// with 4 pt highlights, labels 12 pt in): the question as its heading with the progress at its
// end, its answers as rows, and under a hairline, as the Filter row sits, the typed answer
// with the next or send button.
const HOVER = now({
    key: "inbox-pill-hover",
    direction: "col",
    role: "group",
    // Back to the row it answers: Escape, or → toward the list.
    keys: ["Escape", "ArrowRight"],
    w: HOVER_W,
    maxH: LIST_MAX_H + FOOT_H,
    radius: INSET + 4,
    fill: "surface-1",
    shadow: "floating",
    clip: true,
});
const BODY = now({ w: "full", pad: INSET, scrollY: true, shrink: true, minH: 0 });
const HEADER = now({ w: "full", pl: 12, pr: 2, pt: 4, pb: 4, gap: 8, align: "start" });
const HEADING = now({ size: 13, weight: "medium", lineHeight: 18, color: "text-chrome", wrap: true, grow: 1, shrink: true, minW: 0, pt: 3, dir: "auto" });
const ACTIONS = now({ gap: 4, align: "center" });
const SEGMENTS = now({ gap: 2, align: "center" });
const SEGMENT = now({ w: 20, h: 20, radius: 4, center: true, role: "button", hover: "surface-hover", hoverTransition: "instant" });
// The answers: one Tab stop, ↑ and ↓ between them, Space or Return to pick.
const OPTIONS = now({ key: "ans-options", direction: "col", w: "full", role: "list", focusGroup: true });
const OPTION = now({ w: "full", minH: 32, pl: 12, pr: 10, py: 6, gap: 10, radius: 4, role: "button", hoverTransition: "instant" });
const MARK_SLOT = now({ w: 16, h: 18, center: true });
const OPTION_TEXTS = now({ grow: 1, shrink: true, minW: 0, gap: 1 });
const LABEL = now({ size: 13, lineHeight: 18, color: "text-chrome", wrap: true, w: "full", dir: "auto" });
const DESC = now({ size: 12, lineHeight: 16, color: "text-weak", wrap: true, w: "full", dir: "auto" });
// The typed answer's row, the Filter row's height: the button sits 4 pt from the hairline, the
// card's bottom and its end alike.
const BAR = now({ w: "full", h: 36, pl: 14, pr: 4, gap: 8, align: "center" });
const ADVANCE = now({ key: "ans-submit-wrap", w: 28, h: 28 });
// A permission: what it wants to do, the tool's arguments, and the three answers.
const REQUEST = now({ size: 13, weight: "medium", lineHeight: 18, color: "text-chrome", wrap: true, w: "full", pl: 12, pr: 10, pt: 7, pb: 4, dir: "auto" });
const ARGS_ROW = now({ w: "full", px: 10, pt: 2 });
const ARGS = now({ w: "full", px: 8, py: 6, gap: 1, radius: 4, border: "border-weak" });
const ARG = now({ size: 11, lineHeight: 15, color: "text-weak", mono: true, wrap: true, w: "full" });
const FOOTER = now({ w: "full", px: 10, pt: 8, pb: 8, gap: 6, align: "center", justify: "end" });
// The most of a permission's arguments the card lists.
const MAX_ARGS = 8;

const M = {};

M.key = function (e) {
    return `${e.session.serverId}:${e.session.id}`;
};

// Characters, not UTF-16 units.
function length(text) {
    return Array.from(text).length;
}

// "now" under a minute, then minutes, hours and days, as the built-in Inbox writes ages.
function age(I18n, ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    if (s < 60) {
        return I18n.T("age.now");
    } else if (s < 3600) {
        return I18n.T("age.minutes", { count: Math.floor(s / 60) });
    } else if (s < 86400) {
        return I18n.T("age.hours", { count: Math.floor(s / 3600) });
    }
    return I18n.T("age.days", { count: Math.floor(s / 86400) });
}

function waits(e) {
    return e.status === "approval" || e.status === "input";
}

// How long a run has gone: seconds under a minute, then as an age.
function elapsed(I18n, ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    if (s < 60) {
        return I18n.T("age.seconds", { count: s });
    }
    return age(I18n, ms);
}

function line(env, e) {
    const folder = model.folder(e.session.directory);
    if (e.status === "failed") {
        return `${env.I18n.T("status.failed")} · ${folder}`;
    }
    return folder;
}

function clip(text, max) {
    const flat = text.replace(/\s+/g, " ");
    const chars = Array.from(flat);
    if (chars.length > max) {
        return chars.slice(0, max - 1).join("") + "…";
    }
    return flat;
}

// The callout's text and about how many lines it takes.
function calloutText(e) {
    const blocked = e.blocked;
    if (!blocked || !blocked.text) {
        return [null, 0];
    }
    const text = clip(blocked.text, CALLOUT_MAX);
    return [text, length(text) > CALLOUT_CHARS ? 2 : 1];
}

function cardHeight(e) {
    if (!waits(e)) {
        return CARD_H;
    }
    const [, lines] = calloutText(e);
    return CARD_H + 4 + 6 + 16 + (lines > 0 ? 1 + lines * 16 : 0) + 6;
}

// What a row reads as: its title, what it waits for (or its state), its folder and its age.
function rowLabel(env, e, title) {
    const I18n = env.I18n;
    const parts = [title];
    if (e.status === "approval" || e.status === "input") {
        parts.push(I18n.T(e.status === "approval" ? "waiting.permission" : "waiting.answer"));
        const [text] = calloutText(e);
        if (text) {
            parts.push(text);
        }
    } else if (e.status === "working") {
        parts.push(I18n.T("badge.working") + " " + elapsed(I18n, env.now - e.since));
    } else if (e.status === "failed") {
        parts.push(I18n.T("badge.failed"));
    } else if (e.unread) {
        parts.push(I18n.T("badge.unread"));
    }
    parts.push(model.folder(e.session.directory));
    if (e.status !== "working") {
        parts.push(age(I18n, env.now - e.since));
    }
    return parts.join(", ");
}

function card(v, env, e) {
    const s = e.session;
    const I18n = env.I18n;
    const title = s.title ? s.title : I18n.T("untitled");
    const head = [ui.text(title, TITLE)];
    const foot = [ui.text(line(env, e), LINE)];
    if (e.status === "working") {
        // Working: Rune's activity spinner before how long the run has gone.
        const spinner = ui.icon("radar", { size: 12, color: "icon-weak" });
        foot.push(ui.row(AGE_DOT, [spinner, ui.text(elapsed(I18n, env.now - e.since), AGE)]));
    } else {
        const when = ui.text(age(I18n, env.now - e.since), AGE);
        // In Catch up (waiting on you, or finished since anyone looked): a dot before the age.
        if (waits(e) || e.unread) {
            const dot = ui.box({ w: 6, h: 6, radius: 3, fill: e.status === "failed" ? "status-danger" : "accent" });
            foot.push(ui.row(AGE_DOT, [dot, when]));
        } else {
            foot.push(when);
        }
    }
    const kids = [ui.box(LIT), ui.row(LINE1, head), ui.row(LINE2, foot)];
    if (waits(e)) {
        const heading = I18n.T(e.status === "approval" ? "waiting.permission" : "waiting.answer");
        const [text] = calloutText(e);
        const body = [ui.text(heading, CALLOUT_HEAD)];
        if (text) {
            body.push(ui.text(text, CALLOUT_TEXT));
        }
        kids.push(ui.col(CALLOUT, body));
    }
    const props = {
        key: `row-${M.key(e)}`,
        label: rowLabel(env, e, title),
        press: "surface-press",
        onPress: v.Handler(() => {
            env.open(e);
        }),
        onHover: v.Handler((ev) => {
            env.hover(e, ev.entered === true);
        }),
    };
    // ← on a blocked row: into its reply card, which sits on that side.
    if (waits(e)) {
        props.keys = ["ArrowLeft"];
        props.onKey = v.Handler(() => {
            env.enterCard(e);
        });
    }
    return ui.frame(withProps(CARD, props), kids);
}

function lines(text, chars) {
    return Math.max(1, Math.ceil(length(text) / chars));
}

// About how tall the reply card draws, so it can stay inside the popover's height.
function hovercardHeight(env, e) {
    const b = e.blocked;
    if (!b) {
        return 4 + 29 + 44;
    } else if (b.kind === "permission") {
        let h = 4 + 11 + lines(b.text, 40) * 18 + 44;
        if (b.input.length > 0) {
            h += 14 + Math.min(b.input.length, MAX_ARGS) * 15;
        }
        return h;
    }
    const f = b.fields[env.tab(b) - 1];
    if (!f) {
        return 80;
    }
    let h = 4 + 11 + lines(f.description !== "" ? f.description : f.title, 34) * 18;
    for (const o of reply.options(f, env.I18n)) {
        h += 12 + lines(o.label, 34) * 18 + (o.description ? 1 + lines(o.description, 38) * 16 : 0);
    }
    return h + 37;
}

// An answer's mark (`question-option-check`): a circle for one answer, a square for several,
// accent with a dot or a tick once picked.
function mark(multi, on, busy) {
    if (busy) {
        return ui.box(MARK_SLOT, [ui.loader(now({ size: 12 }))]);
    }
    const radius = multi ? 4 : 8;
    if (on) {
        const inner = multi
            ? ui.icon("check", now({ size: 14, color: "icon-on-accent" }))
            : ui.box(now({ w: 6, h: 6, radius: 3, fill: "icon-on-accent" }));
        return ui.box(MARK_SLOT, [ui.box(now({ w: 16, h: 16, radius, center: true, fill: "accent" }), [inner])]);
    }
    return ui.box(MARK_SLOT, [ui.box(now({ w: 16, h: 16, radius, fill: "surface-1", border: "border-strong" }))]);
}

function questionBody(v, env, b, kids, foot) {
    const I18n = env.I18n;
    const draft = env.draft(b);
    const sending = env.sending;
    const busy = sending.kind === "sending" && sending.id === b.id;
    const tab = env.tab(b);
    const f = b.fields[tab - 1];
    if (!f) {
        return;
    }
    const last = tab === b.fields.length;
    const multi = f.kind === "multi";
    const question = f.description !== "" ? f.description : f.title;

    // The heading: the question, and the progress when there are several.
    const actions = [];
    if (b.fields.length > 1) {
        const segments = b.fields.map((g, index) => {
            const i = index + 1;
            const done = env.answered(b, g);
            return ui.box(
                SEGMENT,
                {
                    key: `ans-seg-${i}`,
                    label: I18n.T(i === tab ? "answer.question.current" : "answer.question", { number: i, total: b.fields.length }),
                    onPress: v.Handler(() => {
                        env.setTab(b, i);
                    }),
                },
                [ui.box(now({ w: 14, h: 2, fill: i === tab ? "icon-weak" : done ? "accent" : "surface-4" }))]
            );
        });
        actions.push(ui.row(SEGMENTS, segments));
    }
    const heading = [ui.text(question, HEADING)];
    if (actions.length > 0) {
        heading.push(ui.row(ACTIONS, actions));
    }
    kids.push(ui.row(HEADER, heading));

    // The answers.
    const options = reply.options(f, I18n).map((o) => {
        const on = reply.picked(draft, f.key, o.value);
        const texts = [ui.text(o.label, LABEL)];
        if (o.description) {
            texts.push(ui.text(o.description, DESC));
        }
        const props = {
            key: `ans-${f.key}-${o.value}`,
            // Assistive tech doesn't read a button's selected state, so the label says it.
            label: on ? I18n.T("answer.picked", { label: o.label }) : o.label,
            // Buttons (Rune moves a radio group's pick with its focus, and a pick here goes on to
            // the next question), picked by their fill and label: a selected-capable row draws no
            // focus ring.
            role: "button",
            disabled: busy,
            align: o.description ? "start" : "center",
            hoverGroup: true,
            press: "surface-press",
            onPress: v.Handler(() => {
                env.pick(b, f, o.value);
            }),
        };
        if (on) {
            props.fill = "surface-3";
        }
        return ui.row(OPTION, props, [ui.box(LIT), mark(multi, on, busy && sending.choice === `${f.key}=${o.value}`), ui.col(OPTION_TEXTS, texts)]);
    });
    if (options.length > 0) {
        kids.push(ui.frame(OPTIONS, options));
    }

    // The bar: the typed answer and the next or send button. A single question answered with one
    // pick needs neither: the pick sends it.
    const field = reply.typable(f) ? env.answers[env.typedIndex(b, f) - 1] : undefined;
    // One answer to pick and no typing: the pick sends it (a lone question) or goes on.
    if (!field && !multi && (reply.instant(b) || !last)) {
        return;
    }
    const bar = [];
    if (field) {
        bar.push(
            ui.row(now({ key: `ans-typed-row-${f.key}`, grow: 1, shrink: true, minW: 0, h: 28, align: "center" }), [
                ui.field(
                    now({
                        key: `ans-typed-${f.key}`,
                        // Escape: back to the row (the editor's `KeyPressed`).
                        keys: ["Escape"],
                        editor: field,
                        variant: "bare",
                        placeholder: I18n.T(f.kind === "number" ? "answer.number" : f.options.length > 0 ? "answer.custom" : "answer.text"),
                        label: question,
                        disabled: busy,
                        grow: 1,
                    })
                ),
            ])
        );
    }
    const ready = !last || env.answer(b) !== null;
    const sendingNow = busy && sending.choice === "submit";
    // The composer's advance button (`composer_advance_button`): 28 pt, the submit look on the
    // last question and the neutral one before it, faded (not disabled, which drops its fill)
    // while there's nothing to send. `ui.button` draws those looks, but sets an icon-only
    // button's icon off centre (it keeps room for a label) and fades it in on its own;
    // `ui.iconButton` draws no look at all. So it's a bare `ui.button` for the look and the press,
    // with the arrow (or the spinner while it sends) drawn over its centre; presses pass through
    // to the button.
    const glyph = sendingNow
        ? ui.loader(now({ size: 14, pin: { top: 7, left: 7 } }))
        : ui.icon(
              last ? "arrow-up" : "arrow-right",
              now({ size: 16, color: last ? "bg-base" : "text-base", pin: { top: 6, left: 6 } })
          );
    const advanceProps = {};
    if (!(ready || sendingNow)) {
        advanceProps.opacity = last ? 0.4 : 0.5;
    }
    bar.push(
        ui.box(ADVANCE, advanceProps, [
            ui.button(
                now({
                    key: "ans-submit",
                    variant: last ? "submit" : "neutral",
                    label: I18n.T(last ? "answer.send" : "answer.next"),
                    help: I18n.T(last ? "answer.send" : "answer.next"),
                    w: 28,
                    h: 28,
                    disabled: busy,
                    onPress: v.Handler(() => {
                        if (ready && !busy) {
                            env.advance(b);
                        }
                    }),
                })
            ),
            glyph,
        ])
    );
    // A press anywhere on the bar but its button types into the field: its padding is part of it.
    const barProps = {
        // Pressable, but no control of its own: not a Tab stop.
        role: "group",
        focusable: false,
    };
    if (field) {
        barProps.onPress = v.Handler(() => {
            env.focusAnswer(field);
        });
    } else {
        barProps.justify = "end";
    }
    foot.push(ui.row(BAR, barProps, bar));
}

function permissionBody(v, env, b, kids, foot) {
    const I18n = env.I18n;
    const sending = env.sending;
    const busy = sending.kind === "sending" && sending.id === b.id;
    kids.push(ui.text(b.text !== "" ? b.text : I18n.T("waiting.permission"), REQUEST));
    if (b.input.length > 0) {
        const args = b.input.slice(0, MAX_ARGS).map((l) => ui.text(l, ARG));
        kids.push(ui.box(ARGS_ROW, [ui.col(ARGS, args)]));
    }
    function answer(decision, label, variant) {
        return ui.button(
            now({
                key: `perm-${decision}`,
                text: I18n.T(label),
                variant,
                size: "small",
                disabled: busy,
                loading: busy && sending.choice === decision,
                onPress: v.Handler(() => {
                    env.decide(b, decision);
                }),
            })
        );
    }
    foot.push(
        ui.row(FOOTER, [
            answer("reject", "permission.deny", "ghost"),
            answer("always", "permission.always", "neutral"),
            answer("once", "permission.once", "primary"),
        ])
    );
}

// The answer field of the question a blocked entry's card shows, when it takes typing.
function typedField(env, e) {
    const b = e.blocked;
    if (!b || b.kind !== "question") {
        return undefined;
    }
    const f = b.fields[env.tab(b) - 1];
    if (!f || !reply.typable(f)) {
        return undefined;
    }
    return env.answers[env.typedIndex(b, f) - 1];
}

// The reply card of a blocked session: the question with its answers, or the permission request
// with its decisions, answerable here.
function hovercard(v, env, e) {
    const I18n = env.I18n;
    const kids = [];
    const foot = [];
    const b = e.blocked;
    if (b && b.kind === "question") {
        questionBody(v, env, b, kids, foot);
    } else if (b && b.kind === "permission") {
        permissionBody(v, env, b, kids, foot);
    } else {
        // What it waits for isn't known here (another server's session): answer it in its tab.
        kids.push(ui.text(I18n.T(e.status === "approval" ? "waiting.permission" : "waiting.answer"), REQUEST));
        foot.push(
            ui.row(FOOTER, [
                ui.button(
                    now({
                        key: "ans-open",
                        text: I18n.T("answer.open"),
                        variant: "primary",
                        size: "small",
                        onPress: v.Handler(() => {
                            env.open(e);
                        }),
                    })
                ),
            ])
        );
    }
    const parts = [ui.col(BODY, kids)];
    if (foot.length > 0) {
        // The typed answer sits under a hairline as the Filter row does; the permission's
        // answers sit under the request without one.
        if (b && b.kind === "question") {
            parts.push(ui.divider(now({})));
        }
        for (const node of foot) {
            parts.push(node);
        }
    }
    const title = e.session.title ? e.session.title : I18n.T("untitled");
    return ui.frame(
        withProps(HOVER, {
            label: I18n.T("reply.label", { title }),
            onKey: v.Handler(() => {
                env.leaveCard(e);
            }),
        }),
        parts
    );
}

M.render = function (v, env) {
    const I18n = env.I18n;
    const sec = env.sections;
    const rows = [];
    // How far down the list the next row's top sits.
    let y = INSET;
    let hovered = null;
    let hoveredTop = 0;

    function group(id, title, entries) {
        const shown = entries.filter((e) => model.matches(e, env.query));
        if (shown.length === 0) {
            return;
        }
        const first = rows.length === 0;
        const after = ui.text(String(shown.length), GROUP_TEXT);
        rows.push(ui.row(first ? GROUP : GROUP_NEXT, { key: `group-${id}` }, [ui.text(title, GROUP_TEXT), after]));
        y += first ? GROUP_H : GROUP_H + GROUP_HEAD;
        for (const e of shown) {
            if (env.hovered === M.key(e)) {
                hovered = e;
                hoveredTop = y;
            }
            rows.push(card(v, env, e));
            y += cardHeight(e);
        }
    }

    group("catchup", I18n.T("section.catchup"), sec.needs);
    group("working", I18n.T("section.working"), sec.working);
    group("recent", I18n.T("section.recent"), sec.recent);
    if (rows.length === 0) {
        rows.push(ui.box(EMPTY, [ui.text(I18n.T(env.query !== "" ? "empty.filter" : "empty"), EMPTY_TEXT)]));
    }

    // First in the tree, so Tab goes Filter → the list → the reply card, but drawn at the bottom.
    const search = ui.row(SEARCH, { pin: { left: 0, right: 0, bottom: 0 } }, [
        ui.icon("filter", { size: 16, color: "icon-weak" }),
        ui.field({
            key: "inbox-pill-filter",
            editor: env.filter,
            // ↓ and ↑ to the first and last row (the editor's `KeyPressed`).
            keys: ["ArrowDown", "ArrowUp"],
            placeholder: I18n.T("filter"),
            variant: "bare",
            label: I18n.T("filter"),
            grow: 1,
        }),
    ]);
    const list = ui.col(SURFACE, { role: "group", label: I18n.T("inbox") }, [
        search,
        // One Tab stop: ↑ ↓ Home End and type-ahead move between rows, Return opens one, and ←
        // on a blocked row goes into its reply card (the row's own key).
        ui.frame(
            withProps(LIST, {
                onHover: v.Handler((ev) => {
                    env.hoverList(ev.entered === true);
                }),
            }),
            rows
        ),
        ui.divider(),
        // The filter's room, under the hairline.
        ui.box({ w: "full", h: SEARCH_H }),
    ]);
    // The context card, pinned in the room kept beside the list: level with the card it tells
    // about, kept inside the popover's height.
    const listH = Math.min(y + INSET, LIST_MAX_H) + FOOT_H;
    const h = hovered;
    const slot = [];
    if (h && waits(h)) {
        // Where it first showed, so rows moving under it don't move it while it's being answered.
        const top = env.cardTop(M.key(h), Math.max(0, Math.min(hoveredTop, listH - hovercardHeight(env, h))));
        slot.push(
            ui.box(
                now({
                    key: `inbox-pill-hover-pin-${M.key(h)}`,
                    pin: { top, right: 0 },
                    onHover: v.Handler((ev) => {
                        env.hoverCard(ev.entered === true);
                    }),
                    // A press on the card's heading or padding stays on the card (else it reaches
                    // the room beside the list, whose press closes the popover), and the keyboard
                    // goes back to the field that had it.
                    onPress: v.Handler(() => {
                        env.keepFocus(typedField(env, h));
                    }),
                    role: "group",
                    focusable: false,
                }),
                [hovercard(v, env, h)]
            )
        );
    }
    const beside = ui.box(
        {
            key: "inbox-pill-hover-slot",
            w: HOVER_W,
            h: "full",
            pin: { top: 0, left: 0 },
            // A press beside the list closes the popover, but it's no Tab stop (Rune makes
            // anything pressable a button, and a Tab stop, unless it's a group).
            role: "group",
            focusable: false,
            onPress: v.Handler(() => {
                env.dismiss();
            }),
        },
        slot
    );
    // The card meets the list's edge with no gap and draws over it, as Rune's flyouts do: the
    // list comes first, and the card's room, kept by the padding, is pinned after it.
    return ui.row({ key: "inbox-pill-root", pl: HOVER_W, align: "start" }, [list, beside]);
};

module.exports = M;