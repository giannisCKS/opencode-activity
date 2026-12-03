// A question form's answer, as Rune's question dock builds it (`session-view` `dock::question`
// `Dock::answer`): a typed answer wins over a picked one for text, a multi-select sends its picks
// and any typed one, a yes/no sends a boolean and a number field its typed number. A required
// field without an answer (or the only field) means there is nothing to send yet.
//
// Draft: { picks (picked option values by field key), typed (typed text by field key) }

const reply = {};

reply.emptyDraft = function () {
    return { picks: {}, typed: {} };
};

// Whether a field takes typed text: free text, a text field that allows its own answer, a number.
reply.typable = function (f) {
    if (f.kind === "number") {
        return true;
    } else if (f.kind === "text") {
        return f.custom || f.options.length === 0;
    } else if (f.kind === "multi") {
        return f.custom;
    }
    return false;
};

// The options a field offers to pick from: a yes/no's two, else its own.
reply.options = function (f, I18n) {
    if (f.kind === "boolean") {
        return [
            { value: "true", label: I18n.T("answer.yes") },
            { value: "false", label: I18n.T("answer.no") },
        ];
    }
    return f.options;
};

// Whether a pick sends the form at once: a single field you answer with one pick.
reply.instant = function (b) {
    const f = b.fields[0];
    return b.fields.length === 1 && f !== undefined && (f.kind === "boolean" || (f.kind === "text" && f.options.length > 0));
};

reply.picked = function (draft, key, value) {
    return (draft.picks[key] || []).includes(value);
};

// Picks `value` for field `f`: a multi-select toggles it, anything else replaces its pick.
reply.pick = function (draft, f, value) {
    if (f.kind !== "multi") {
        draft.picks[f.key] = [value];
        return;
    }
    const list = draft.picks[f.key] || [];
    const at = list.indexOf(value);
    if (at !== -1) {
        list.splice(at, 1);
    } else {
        list.push(value);
    }
    draft.picks[f.key] = list;
};

// The answer to send, or null while a required field (or the only one) is empty.
reply.answer = function (fields, draft) {
    const answer = {};
    for (const f of fields) {
        const typedRaw = draft.typed[f.key];
        const typed = typedRaw ? typedRaw.trim() : "";
        const picks = draft.picks[f.key] || [];
        let value;
        if (f.kind === "multi") {
            const all = picks.slice();
            if (typed !== "") {
                all.push(typed);
            }
            value = all.length > 0 ? all : undefined;
        } else if (f.kind === "boolean") {
            value = picks.length > 0 ? picks[0] === "true" : undefined;
        } else if (f.kind === "number") {
            const n = typed !== "" ? Number(typed) : NaN;
            value = Number.isFinite(n) ? n : undefined;
        } else {
            value = typed !== "" ? typed : picks[0];
        }
        if (value !== undefined) {
            answer[f.key] = value;
        } else if (f.required || fields.length === 1) {
            return null;
        }
    }
    return answer;
};

module.exports = reply;