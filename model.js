// The Inbox's groups, from the sessions the app holds: every root session of every connected
// server, sorted by what it needs from you. It mirrors the built-in Inbox layout's rules
// (`session/inbox/model.rs`) as far as the plugin API reaches: a permission or a question
// anywhere in a session's subagent family blocks it, and a blocked session or one that finished
// since anyone looked (unread) is in Catch up; a running family is in Working, and the rest is
// Recent, newest first. What a blocked session waits for comes from the server (`Extra`), and
// so does which sessions are archived or deleted, which never show.
//
// Shapes (plain objects):
//   Status: "approval" | "input" | "working" | "failed" | "unread" | "idle"
//   Option: { value, label, description? }
//   Field: { key, title, description, kind: "text" | "number" | "boolean" | "multi", options,
//            custom (it takes a typed answer beside its options), required }
//   Question: { kind: "question", id, sessionId, title, text, fields }: a pending form, on the
//             session that asked (maybe a subagent's).
//   Permission: { kind: "permission", id, sessionId, text, input }: `text` says what it wants to
//               do, `input` the tool's arguments as `key: value` lines.
//   Read: { idle?, viewed?, busy? }: when a session's last run ended, when someone last looked
//         at it, and when its current run started (ms since the Unix epoch).
//   Live: { ids, at, complete, cutoff }: the app's own server's sessions that are neither
//         archived nor deleted, as of a read that began at `at`. `complete`: the read held every
//         live session; else it held those updated since `cutoff` only.
//   Extra: { reads (by session id, the app's own server's only), live (null until the first
//            read), blocked (by root session id), routed (the open session's id and its
//            parent's: it is being read, so it is never unread) }
//   Entry: { session, status, unread, since, blocked? }: `since` is when the row's age counts
//          from: when it started waiting, when its run started (Working), or when it finished.
//   Sections: { needs (Catch up), working, recent, unread (how many of Catch up are unread
//               rather than blocked) }

const M = {};

function uid(server, id) {
    return `${server}\u0000${id}`;
}

M.empty = function () {
    return { needs: [], working: [], recent: [], unread: 0 };
};

M.emptyExtra = function () {
    return { reads: {}, live: null, blocked: {}, routed: {} };
};

// An archived or deleted session of the app's own server, as far as the last read knows.
function gone(s, live) {
    if (!live || s.serverId !== "local" || live.ids[s.id]) {
        return false;
    }
    // Made after the read (a little slack for the server's clock).
    if ((s.created || 0) > live.at - 5000) {
        return false;
    }
    return live.complete || (s.updated || s.created || 0) >= live.cutoff;
}

// Ties break on the id, so rows never trade places between renders.
function older(a, b) {
    if (a.since !== b.since) {
        return a.since - b.since;
    }
    return a.session.id < b.session.id ? -1 : a.session.id > b.session.id ? 1 : 0;
}

function newer(a, b) {
    return older(b, a);
}

// `list` is every session the app holds, roots and subagents, across servers.
M.sections = function (list, extra) {
    const byUid = {};
    for (const s of list) {
        byUid[uid(s.serverId, s.id)] = s;
    }

    // A subagent's root: up its parents while the app holds them.
    function rootOf(s) {
        let cur = s;
        for (let i = 0; i < 32; i++) {
            const parent = cur.parentId;
            if (!parent) {
                break;
            }
            const up = byUid[uid(cur.serverId, parent)];
            if (!up) {
                break;
            }
            cur = up;
        }
        return cur;
    }

    const families = {};
    const order = [];
    for (const s of list) {
        const root = rootOf(s);
        // A subagent whose root the app doesn't hold has no row of its own; an archived or
        // deleted session has none either.
        if (!root.parentId && !gone(root, extra.live)) {
            const key = uid(root.serverId, root.id);
            let f = families[key];
            if (!f) {
                f = { root, approval: false, input: false, busy: false };
                families[key] = f;
                order.push(key);
            }
            if (s.status === "waiting-permission") {
                f.approval = true;
            } else if (s.status === "waiting-question") {
                f.input = true;
            }
            if (s.busy || s.status === "busy") {
                f.busy = true;
            }
        }
    }

    const out = M.empty();
    const settled = [];
    // Finished or failed since anyone last looked: Catch up, after what's blocked.
    const unseen = [];
    for (const key of order) {
        const f = families[key];
        const s = f.root;
        const updated = s.updated || s.created || 0;
        const read = s.serverId === "local" ? extra.reads[s.id] : undefined;
        const idle = read ? read.idle : undefined;
        const viewed = read ? read.viewed : undefined;
        const unread = idle != null && (viewed == null || idle > viewed) && !extra.routed[s.id];
        // What the server has pending counts too: the app marks a session waiting only while a
        // window has it loaded.
        const pending = s.serverId === "local" ? extra.blocked[s.id] : undefined;
        let status;
        if (f.approval || (pending && pending.kind === "permission")) {
            status = "approval";
        } else if (f.input || (pending && pending.kind === "question")) {
            status = "input";
        } else if (f.busy) {
            status = "working";
        } else if (s.status === "error") {
            status = "failed";
        } else if (unread) {
            status = "unread";
        } else {
            status = "idle";
        }
        const busy = read ? read.busy : undefined;
        let since;
        if (status === "working") {
            since = busy || s.created || updated;
        } else if (status === "approval" || status === "input") {
            since = updated;
        } else {
            since = idle || updated;
        }
        const e = { session: s, status, since, unread };
        if (status === "approval" || status === "input") {
            e.blocked = s.serverId === "local" ? extra.blocked[s.id] : undefined;
            out.needs.push(e);
        } else if (status === "working") {
            out.working.push(e);
        } else if (unread) {
            unseen.push(e);
        } else {
            settled.push(e);
        }
    }

    // Catch up: what's blocked, the longest waiting first, then what's unread, newest first.
    out.needs.sort(older);
    unseen.sort(newer);
    for (const e of unseen) {
        out.needs.push(e);
    }
    out.unread = unseen.length;
    // Working: in the order runs started, so a busy session's stream of updates doesn't
    // reshuffle the group.
    out.working.sort(older);
    // Recent: newest first.
    settled.sort(newer);
    out.recent = settled;
    return out;
};

// What the titlebar button and a closed popover care about: the counts, and which sessions wait.
M.digest = function (s) {
    const ids = s.needs.map((e) => e.session.id);
    return `${s.needs.length}:${s.working.length}:${s.unread}:${ids.join(",")}`;
};

// A folder's last part, for the line under a row's title.
M.folder = function (directory) {
    const m = /([^/\\]+)[/\\]*$/.exec(directory || "");
    return m ? m[1] : directory || "";
};

// A folder with the home folder as `~`, for the hover card.
M.short = function (directory) {
    const m = /^\/Users\/[^/]+/.exec(directory) || /^\/home\/[^/]+/.exec(directory);
    if (m) {
        return "~" + directory.slice(m[0].length);
    }
    return directory;
};

// Whether `e` matches every word of the lowercased filter: in its title, folder or what it
// waits for.
M.matches = function (e, query) {
    if (query === "") {
        return true;
    }
    const blocked = e.blocked;
    const hay = `${e.session.title || ""} ${M.folder(e.session.directory)} ${blocked ? blocked.text : ""}`.toLowerCase();
    for (const word of query.split(/\s+/)) {
        if (word !== "" && !hay.includes(word)) {
            return false;
        }
    }
    return true;
};

module.exports = M;