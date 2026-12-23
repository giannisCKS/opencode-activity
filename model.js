// The Inbox's groups, from the sessions the app holds: every root session of every connected
// server, sorted by what it needs from you. It mirrors the built-in Inbox layout's rules as far as
// the plugin API reaches: a permission or a question anywhere in a session's subagent family blocks
// it, and a blocked session or one that finished since anyone looked (unread) is in Catch up; a
// running family is in Working, and the rest is Recent, newest first. What a blocked session waits
// for comes from the server (`Extra`), and so does which sessions are archived or deleted, which
// never show.

/** A session's row key: `<server>:<id>` is built in view; families key by server and id. */
function uid(server, id) {
    return server + "\u0000" + id;
}

function empty() {
    return { needs: [], archivedPending: [], working: [], recent: [], unread: 0 };
}

function emptyExtra() {
    // Maps the app and server key by id: prototype-less, so a session named `constructor` is not
    // found from Object.prototype.
    return { reads: dict(), blocked: dict(), routed: dict() };
}

// A map keyed by ids the caller supplies.
function dict() {
    return Object.create(null);
}

// Lua's `a or b` keeps a 0; these timestamps only ever fall back when absent.
function firstSet(...values) {
    for (const v of values) {
        if (v != null) {
            return v;
        }
    }
    return 0;
}

// An archived or deleted session of the app's own server, as far as the last read and the
// server's own archive events know. An event's explicit state wins over a stale read, the read's
// clock slack for a new session, and a partial page.
function gone(s, live) {
    if (live == null || s.serverId !== "local") {
        return false;
    }
    if (live.deleted && live.deleted[s.id]) {
        return true;
    }
    if (live.archived && live.archived[s.id]) {
        return true;
    }
    if (live.unarchived && live.unarchived[s.id]) {
        return false;
    }
    if (live.ids == null || live.ids[s.id]) {
        return false;
    }
    // Made after the read (a little slack for the server's clock).
    if (firstSet(s.created) > live.at - 5000) {
        return false;
    }
    return live.complete || firstSet(s.updated, s.created) >= live.cutoff;
}

// `list` is every session the app holds, roots and subagents, across servers.
function sections(list, extra) {
    const byUid = {};
    for (const s of list) {
        byUid[uid(s.serverId, s.id)] = s;
    }

    // A subagent's root: up its parents while the app holds them.
    function rootOf(s) {
        let cur = s;
        for (let i = 0; i < 32; i++) {
            const parent = cur.parentId;
            if (parent == null) {
                break;
            }
            const up = byUid[uid(cur.serverId, parent)];
            if (up == null) {
                break;
            }
            cur = up;
        }
        return cur;
    }

    // Whether the session or a known ancestor is archived or deleted. A gone child or ancestor
    // contributes nothing to its family's state.
    function goneChain(s) {
        let cur = s;
        for (let i = 0; i <= 32; i++) {
            if (gone(cur, extra.live)) {
                return true;
            }
            if (i === 32) {
                return false;
            }
            const parent = cur.parentId;
            if (parent == null) {
                return false;
            }
            const up = byUid[uid(cur.serverId, parent)];
            if (up == null) {
                return false;
            }
            cur = up;
        }
        return false;
    }

    const families = {};
    const order = [];
    for (const s of list) {
        if (goneChain(s)) {
            continue;
        }
        const root = rootOf(s);
        // A subagent whose root the app doesn't hold has no row of its own; an archived or
        // deleted session has none either.
        if (root.parentId == null) {
            const key = uid(root.serverId, root.id);
            let f = families[key];
            if (f == null) {
                f = { root: root, approval: false, input: false, busy: false };
                families[key] = f;
                order.push(key);
            }
            const resolvedHost = s.serverId === "local" && extra.resolvedWaiting && extra.resolvedWaiting[s.id];
            if (!resolvedHost) {
                if (s.status === "waiting-permission") {
                    f.approval = true;
                } else if (s.status === "waiting-question") {
                    f.input = true;
                }
            }
            if (s.busy || s.status === "busy") {
                f.busy = true;
            }
        }
    }

    const out = empty();
    const settled = [];
    // Finished or failed since anyone last looked: Catch up, after what's blocked.
    const unseen = [];
    for (const key of order) {
        const f = families[key];
        const s = f.root;
        const updated = firstSet(s.updated, s.created);
        const read = s.serverId === "local" ? extra.reads[s.id] : null;
        const idle = read ? read.idle : undefined;
        const viewed = read ? read.viewed : undefined;
        const unread = idle != null && (viewed == null || idle > viewed) && !extra.routed[s.id];
        // What the server has pending counts too: the app marks a session waiting only while a
        // window has it loaded.
        const pending = s.serverId === "local" ? extra.blocked[s.id] : null;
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
            since = firstSet(busy, s.created, updated);
        } else if (status === "approval" || status === "input") {
            since = updated;
        } else {
            since = firstSet(idle, updated);
        }
        const e = { session: s, status: status, since: since, unread: unread };
        if (status === "approval" || status === "input") {
            e.blocked = s.serverId === "local" ? extra.blocked[s.id] || null : null;
            out.needs.push(e);
        } else if (status === "working") {
            out.working.push(e);
        } else if (unread) {
            unseen.push(e);
        } else {
            settled.push(e);
        }
    }

    // Ties break on the id, so rows never trade places between renders.
    function older(a, b) {
        if (a.since !== b.since) {
            return a.since < b.since;
        }
        return a.session.id < b.session.id;
    }
    const ascending = function (a, b) {
        return older(a, b) ? -1 : older(b, a) ? 1 : 0;
    };
    const descending = function (a, b) {
        return older(b, a) ? -1 : older(a, b) ? 1 : 0;
    };
    // Catch up: what's blocked, the longest waiting first, then what's unread, newest first.
    out.needs.sort(ascending);
    unseen.sort(descending);
    for (const e of unseen) {
        out.needs.push(e);
    }
    out.unread = unseen.length;
    // Working: in the order runs started, so a busy session's stream of updates doesn't
    // reshuffle the group.
    out.working.sort(ascending);
    // Recent: newest first.
    settled.sort(descending);
    out.recent = settled;

    // Pending requests under a confirmed archived owner or ancestor: navigation-only, one row
    // per owner (permission priority), never part of the live family ranking, unread total or
    // archive-unconfirmed group. Deletion wins; unarchiving one link keeps another archived
    // ancestor's evidence until no confirmed archived link remains.
    const archivedOwners = dict();
    const rawArchived = Array.isArray(extra.archivedPending) ? extra.archivedPending : [];
    for (const item of rawArchived) {
        if (item == null || typeof item !== "object") {
            continue;
        }
        const b = item.blocked;
        const ownerId = item.ownerId;
        if (b == null || typeof b !== "object" || typeof ownerId !== "string" || b.sessionId !== ownerId) {
            continue;
        }
        if (b.kind !== "permission" && b.kind !== "question") {
            continue;
        }
        const chain = Array.isArray(item.chain) && item.chain.length > 0 ? item.chain : [ownerId];
        let skip = false;
        for (const id of chain) {
            if (extra.live != null && extra.live.deleted && extra.live.deleted[id]) {
                skip = true;
                break;
            }
        }
        if (skip) {
            continue;
        }
        const confirmed = Array.isArray(item.archivedChain) && item.archivedChain.length > 0 ? item.archivedChain : chain;
        let stillArchived = false;
        for (const id of confirmed) {
            if (extra.live == null) {
                stillArchived = true;
                break;
            }
            const deleted = extra.live.deleted && extra.live.deleted[id];
            const unarchived = extra.live.unarchived && extra.live.unarchived[id];
            if (!deleted && !unarchived) {
                stillArchived = true;
                break;
            }
        }
        if (!stillArchived) {
            continue;
        }
        const ownerKey = uid("local", ownerId);
        const held = byUid[ownerKey];
        const session = held != null ? held : item.session != null && typeof item.session === "object" ? item.session : {
            id: ownerId,
            serverId: "local",
            title: "",
            directory: typeof item.directory === "string" ? item.directory : "",
            location: { directory: typeof item.directory === "string" ? item.directory : "" },
            created: 0,
            updated: 0,
        };
        const status = b.kind === "permission" ? "approval" : "input";
        const since = firstSet(item.since, session.updated, session.created);
        const current = archivedOwners[ownerKey];
        if (current == null || (current.blocked.kind !== "permission" && b.kind === "permission")) {
            archivedOwners[ownerKey] = { session: session, status: status, since: since, unread: false, blocked: b };
        }
    }
    const archived = [];
    for (const ownerKey of Object.keys(archivedOwners)) {
        archived.push(archivedOwners[ownerKey]);
    }
    archived.sort(ascending);
    out.archivedPending = archived;

    // A confirmed archived owner is navigation-only there and must not also have a normal row.
    if (archived.length > 0) {
        const drop = function (list) {
            return list.filter(function (e) {
                return archivedOwners[uid(e.session.serverId, e.session.id)] == null;
            });
        };
        out.needs = drop(out.needs);
        out.working = drop(out.working);
        out.recent = drop(out.recent);
        let unreadLeft = 0;
        for (const e of out.needs) {
            if (e.unread) {
                unreadLeft += 1;
            }
        }
        for (const e of out.working) {
            if (e.unread) {
                unreadLeft += 1;
            }
        }
        for (const e of out.recent) {
            if (e.unread) {
                unreadLeft += 1;
            }
        }
        out.unread = unreadLeft;
    }

    // Uncertain archive visibility (detail unresolved/partial/offline): safe owner navigation
    // only, in Catch up with no blocked action, never in archivedPending and never duplicating
    // an owner already shown elsewhere: an owner in Working/Recent moves to Catch up.
    const needKeys = dict();
    for (const e of out.needs) {
        needKeys[uid(e.session.serverId, e.session.id)] = true;
    }
    const uncertainOwners = dict();
    const rawUncertain = Array.isArray(extra.uncertainPending) ? extra.uncertainPending : [];
    for (const item of rawUncertain) {
        if (item == null || typeof item !== "object") {
            continue;
        }
        const b = item.blocked;
        const ownerId = item.ownerId;
        if (b == null || typeof b !== "object" || typeof ownerId !== "string" || b.sessionId !== ownerId) {
            continue;
        }
        if (b.kind !== "permission" && b.kind !== "question") {
            continue;
        }
        const ownerKey = uid("local", ownerId);
        if (archivedOwners[ownerKey] != null || needKeys[ownerKey]) {
            continue;
        }
        const held = byUid[ownerKey];
        const session = held != null ? held : item.session != null && typeof item.session === "object" ? item.session : {
            id: ownerId,
            serverId: "local",
            title: "",
            directory: typeof item.directory === "string" ? item.directory : "",
            location: { directory: typeof item.directory === "string" ? item.directory : "" },
            created: 0,
            updated: 0,
        };
        const status = b.kind === "permission" ? "approval" : "input";
        const since = firstSet(item.since, session.updated, session.created);
        const current = uncertainOwners[ownerKey];
        if (current == null || (current.status !== "approval" && b.kind === "permission")) {
            uncertainOwners[ownerKey] = { session: session, status: status, since: since, unread: false, blocked: null };
        }
    }
    if (Object.keys(uncertainOwners).length > 0) {
        const move = function (list) {
            return list.filter(function (e) {
                const k = uid(e.session.serverId, e.session.id);
                if (uncertainOwners[k] == null) {
                    return true;
                }
                if (e.unread) {
                    out.unread = Math.max(0, out.unread - 1);
                }
                return false;
            });
        };
        out.working = move(out.working);
        out.recent = move(out.recent);
        for (const ownerKey of Object.keys(uncertainOwners)) {
            out.needs.push(uncertainOwners[ownerKey]);
        }
    }
    return out;
}

// What the titlebar button and a closed popover care about: the counts, and which sessions wait.
function digest(s) {
    const ids = [];
    for (const e of s.needs) {
        ids.push(e.session.id);
    }
    const archived = [];
    for (const e of s.archivedPending || []) {
        archived.push(e.session.id + ":" + (e.blocked ? e.blocked.id : ""));
    }
    return s.needs.length + ":" + s.working.length + ":" + s.unread + ":" + ids.join(",") + "|" + archived.join(",");
}

// A folder's last part, for the line under a row's title.
function folder(directory) {
    const name = directory.match(/([^/\\]+)[/\\]*$/);
    return name ? name[1] : directory;
}

// A folder with the home folder as `~`, for the hover card.
function short(directory) {
    const home = directory.match(/^\/Users\/[^/]+/) || directory.match(/^\/home\/[^/]+/);
    if (home) {
        return "~" + directory.slice(home[0].length);
    }
    return directory;
}

// Whether `e` matches every word of the lowercased filter: in its title, folder or what it
// waits for.
function matches(e, query) {
    if (query === "") {
        return true;
    }
    const blocked = e.blocked;
    const hay = (e.session.title + " " + folder(e.session.directory) + " " + (blocked ? blocked.text : "")).toLowerCase();
    for (const word of query.split(/\s+/)) {
        if (word !== "" && !hay.includes(word)) {
            return false;
        }
    }
    return true;
}

module.exports = {
    empty: empty,
    emptyExtra: emptyExtra,
    gone: gone,
    sections: sections,
    digest: digest,
    folder: folder,
    short: short,
    matches: matches,
};
