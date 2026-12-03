// A question form's answer, as Rune's question dock builds it: a typed answer wins over a picked
// one for text, a multi-select sends its picks and any typed one, a yes/no sends a boolean and a
// number field its typed number. A required field without an answer (or the only field) means
// there is nothing to send yet.

// A dictionary keyed by field keys the server supplies. `constructor`, `toString` and `__proto__`
// are legal field names: a plain object would answer those from its prototype or swallow
// `__proto__` as its prototype, so every such map is prototype-less, as Lua's table was.
function dict() {
    return Object.create(null);
}

function emptyDraft() {
    return { picks: dict(), typed: dict() };
}

// A request body: a plain object (what the host's JSON encoder takes) holding each key as its own
// property, so a field named `__proto__` reaches the server instead of setting a prototype.
function body(entries) {
    const out = {};
    for (const key of Object.keys(entries)) {
        Object.defineProperty(out, key, { value: entries[key], enumerable: true, writable: true, configurable: true });
    }
    return out;
}

// The answer to one field, as `arm()` returns it: for a pick that sends a form at once.
function ownAnswer(key, value) {
    const entries = dict();
    entries[key] = value;
    return body(entries);
}

function trim(text) {
    return text.replace(/^\s+/, "").replace(/\s+$/, "");
}

// Whether a field takes typed text: free text, a text field that allows its own answer, a number.
function typable(f) {
    if (f.kind === "number") {
        return true;
    } else if (f.kind === "text") {
        return f.custom || f.options.length === 0;
    } else if (f.kind === "multi") {
        return f.custom;
    }
    return false;
}

// The options a field offers to pick from: a yes/no's two, else its own.
function options(f, I18n) {
    if (f.kind === "boolean") {
        return [
            { value: "true", label: I18n.T("answer.yes") },
            { value: "false", label: I18n.T("answer.no") },
        ];
    }
    return f.options;
}

// Whether a pick sends the form at once: a single field you answer with one pick.
function instant(b) {
    const f = b.fields[0];
    return b.fields.length === 1 && f != null && (f.kind === "boolean" || (f.kind === "text" && f.options.length > 0));
}

function picked(draft, key, value) {
    for (const v of draft.picks[key] || []) {
        if (v === value) {
            return true;
        }
    }
    return false;
}

// Picks `value` for field `f`: a multi-select toggles it, anything else replaces its pick.
function pick(draft, f, value) {
    if (f.kind !== "multi") {
        draft.picks[f.key] = [value];
        return;
    }
    const list = draft.picks[f.key] || [];
    for (let i = 0; i < list.length; i++) {
        if (list[i] === value) {
            list.splice(i, 1);
            draft.picks[f.key] = list;
            return;
        }
    }
    list.push(value);
    draft.picks[f.key] = list;
}

// The answer to send, or null while a required field (or the only one) is empty.
function answer(fields, draft) {
    // Keyed by the server's field names, then copied to own properties for the host's JSON.
    const out = dict();
    for (const f of fields) {
        const typedRaw = draft.typed[f.key];
        const typed = typedRaw ? trim(typedRaw) : "";
        const picks = draft.picks[f.key] || [];
        let value = null;
        if (f.kind === "multi") {
            const all = picks.slice();
            if (typed !== "") {
                all.push(typed);
            }
            value = all.length > 0 ? all : null;
        } else if (f.kind === "boolean") {
            value = picks[0] ? picks[0] === "true" : null;
        } else if (f.kind === "number") {
            const n = typed !== "" ? Number(typed) : NaN;
            value = typed !== "" && Number.isFinite(n) ? n : null;
        } else {
            value = typed !== "" ? typed : picks[0] != null ? picks[0] : null;
        }
        if (value !== null) {
            out[f.key] = value;
        } else if (f.required || fields.length === 1) {
            return null;
        }
    }
    return body(out);
}

module.exports = {
    emptyDraft: emptyDraft,
    typable: typable,
    options: options,
    instant: instant,
    picked: picked,
    pick: pick,
    answer: answer,
    ownAnswer: ownAnswer,
};
