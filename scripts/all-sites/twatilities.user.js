// ==UserScript==
// @name         TWA - twatilities
// @namespace    twatilities
// @version      0.2.0
// @description  Console helpers for TWA work on window.__twatilities: deep search of nested objects and call watchers with stack traces.
// @match        *://*/*
// @run-at       document-start
// @sandbox      raw
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// ==/UserScript==

(() => {
    'use strict';

    // Grants enable Tampermonkey's wrapper, so always work on the real page window.
    const page = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    if (page.__twatilities) return;

    const VERSION = '0.2.0';
    const host = page.location?.hostname ?? '';
    const isTop = (() => { try { return page === page.top; } catch { return false; } })();
    const NativeError = page.Error;

    const DEFAULTS = {
        maxDepth: 12,        // Levels below the root to descend.
        maxNodes: 250000,    // Properties to inspect before giving up.
        maxResults: 1000,    // Matches to collect before stopping.
        getters: false,      // Read accessor properties. Getters can throw or have side effects.
        parseJson: false,    // Descend into strings that hold JSON objects or arrays.
        arrays: 'items',     // Primitive needles: report matching 'items', the containing 'array', or 'both'.
        ignore: [],          // Keys, exact paths, RegExps on the path, or (key, value, path) => bool.
        ignoreCase: undefined, // Defaults to true for includes and false for equals.
        loose: false,        // Compare primitives as strings, so 123 equals "123".
        skipDom: true,       // Don't descend into DOM nodes and other windows.
        name: undefined      // Root label in paths. Defaults to the string root, "window" or "$".
    };
    const ARRAY_MODES = ['items', 'array', 'both'];
    const LOG_MODES = ['collapsed', 'expanded', 'silent'];
    let siteDeep = {};       // Deep search defaults from the stored config for this site.

    /* ---------- paths ---------- */

    const identifier = /^[A-Za-z_$][\w$]*$/;

    function literal(key) {
        if (typeof key === 'string') return JSON.stringify(key);
        if (typeof key === 'number' || typeof key === 'boolean' || typeof key === 'bigint') return String(key);
        return '<' + typeOf(key) + '>';
    }

    function formatPath(rootName, segments) {
        let out = rootName;
        for (const s of segments) {
            if (s.kind === 'json') out = 'JSON.parse(' + out + ')';
            else if (s.kind === 'index') out += '[' + s.key + ']';
            else if (s.kind === 'map') out += '.get(' + literal(s.key) + ')';
            else if (s.kind === 'set') out += '{Set#' + s.key + '}';
            else out += identifier.test(s.key) ? '.' + s.key : '[' + JSON.stringify(s.key) + ']';
        }
        return out;
    }

    function segmentsOf(node) {
        const out = [];
        for (let n = node; n && n.parent; n = n.parent) out.push({kind: n.kind, key: n.key});
        return out.reverse();
    }

    // Splits a.b[0]["c.d"]['e'] into keys and drops a leading "window".
    function pathKeys(path) {
        if (typeof path !== 'string' || !path.trim()) throw new Error('[twatilities] A path must be a non-empty string');
        const tokens = /([^.[\]]+)|\[(\d+)\]|\[(["'])((?:\\.|(?!\3).)*)\3\]/g;
        const keys = [];
        let match;
        while ((match = tokens.exec(path))) keys.push((match[1] ?? match[2] ?? match[4].replace(/\\(.)/g, '$1')).trim());
        if (keys[0] === 'window') keys.shift();
        return keys;
    }

    function labelOf(keys) {
        return formatPath(keys[0], keys.slice(1).map(key => ({kind: /^\d+$/.test(key) ? 'index' : 'prop', key})));
    }

    function resolve(path) {
        let value = page;
        for (const key of pathKeys(path)) {
            if (value == null) return undefined;
            value = value[key];
        }
        return value;
    }

    /* ---------- types and comparison ---------- */

    function typeOf(value) {
        if (value === null) return 'null';
        if (Array.isArray(value)) return 'array';
        if (value instanceof Map) return 'map';
        if (value instanceof Set) return 'set';
        return typeof value;
    }

    const isObject = value => value !== null && typeof value === 'object';
    const isPrimitive = value => value === null || (typeof value !== 'object' && typeof value !== 'function');
    const canHold = value => value !== null && (typeof value === 'object' || typeof value === 'function');

    function tagOf(value) {
        try { return Object.prototype.toString.call(value).slice(8, -1); } catch { return 'Unknown'; }
    }

    const opaque = new Set(['Window', 'global', 'ArrayBuffer', 'SharedArrayBuffer', 'DataView',
        'WeakMap', 'WeakSet', 'WeakRef', 'Promise', 'RegExp', 'Date', 'Error']);

    function descendable(value, root, o) {
        if (!isObject(value)) return false;
        if (value === root) return true;
        const tag = tagOf(value);
        if (tag === 'Unknown' || opaque.has(tag) || ArrayBuffer.isView(value)) return false;
        if (o.skipDom && typeof Node === 'function' && value instanceof Node) return false;
        return true;
    }

    function eq(a, b, o) {
        if (!isPrimitive(a) || !isPrimitive(b)) return a === b;
        if (Object.is(a, b) || a === b) return true;
        if (!o.loose && typeof a !== typeof b) return false;
        if (!o.loose && !o.ignoreCase) return false;
        if (a == null || b == null) return false;
        const x = String(a);
        const y = String(b);
        return o.ignoreCase ? x.toLowerCase() === y.toLowerCase() : x === y;
    }

    function ownKeys(value) {
        return value instanceof Map ? [...value.keys()] : Object.keys(value);
    }

    function read(value, key) {
        return value instanceof Map ? value.get(key) : value[key];
    }

    function deepEqual(a, b, o, depth = 0) {
        if (eq(a, b, o)) return true;
        if (!isObject(a) || !isObject(b) || depth > 20) return false;
        if (Array.isArray(a) !== Array.isArray(b)) return false;
        if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i], o, depth + 1));
        const ka = ownKeys(a);
        const kb = ownKeys(b);
        return ka.length === kb.length && kb.every(k => ka.includes(k) && deepEqual(read(a, k), read(b, k), o, depth + 1));
    }

    // Partial match: every element or property of the needle appears in the candidate.
    function contains(candidate, needle, o, depth = 0) {
        if (isPrimitive(needle)) return eq(candidate, needle, o);
        if (!isObject(candidate) || depth > 20) return false;
        if (candidate === needle) return true;
        if (Array.isArray(needle)) {
            if (!Array.isArray(candidate) && !(candidate instanceof Set)) return false;
            const items = [...candidate];
            return needle.every(n => items.some(c => contains(c, n, o, depth + 1)));
        }
        const keys = ownKeys(candidate);
        return ownKeys(needle).every(k => keys.includes(k) && contains(read(candidate, k), read(needle, k), o, depth + 1));
    }

    function testRegExp(re, text) {
        re.lastIndex = 0;
        return re.test(text);
    }

    /* ---------- matchers ---------- */

    // Returns (candidate, context) => boolean. elementwise marks matchers that also apply to array items.
    function compileMatcher(needle, mode, target, options) {
        if (mode !== 'equals' && mode !== 'includes') throw new Error('[twatilities] mode must be "equals" or "includes"');
        const o = {...options, ignoreCase: options.ignoreCase ?? mode === 'includes'};
        const elementwise = fn => Object.assign(fn, {elementwise: true});
        if (typeof needle === 'function') return needle;
        if (needle instanceof RegExp) return elementwise(candidate => isPrimitive(candidate) && candidate !== undefined && testRegExp(needle, String(candidate)));

        if (target === 'key') {
            // A key is always a single value, so an array needle means "any of these keys".
            const list = (Array.isArray(needle) ? needle : [needle]).map(n => n instanceof RegExp ? n : String(n));
            const norm = s => o.ignoreCase ? s.toLowerCase() : s;
            return candidate => {
                const key = norm(String(candidate));
                return list.some(n => n instanceof RegExp ? testRegExp(n, String(candidate))
                    : mode === 'equals' ? key === norm(n) : key.includes(norm(n)));
            };
        }

        if (mode === 'equals') {
            const match = candidate => deepEqual(candidate, needle, o);
            return isPrimitive(needle) ? elementwise(match) : match;
        }
        if (!isPrimitive(needle)) return candidate => contains(candidate, needle, o);
        // Substring match for a primitive needle. Numbers and booleans are compared as text.
        const text = o.ignoreCase ? String(needle).toLowerCase() : String(needle);
        return elementwise(candidate => {
            if (!isPrimitive(candidate) || candidate == null) return false;
            const value = o.ignoreCase ? String(candidate).toLowerCase() : String(candidate);
            return value.includes(text);
        });
    }

    function makeIgnore(list) {
        const rules = [].concat(list ?? []);
        if (!rules.length) return null;
        return (key, value, pathOf) => rules.some(rule => {
            if (typeof rule === 'function') return rule(key, value, pathOf());
            if (rule instanceof RegExp) return testRegExp(rule, pathOf());
            return String(key) === rule || pathOf() === rule;
        });
    }

    /* ---------- output helpers ---------- */

    function preview(value, max = 80) {
        if (isPrimitive(value)) return value;
        let text;
        try { text = JSON.stringify(value, safeReplacer(4)); } catch { text = undefined; }
        text = text ?? '[' + tagOf(value) + ']';
        return text.length > max ? text.slice(0, max - 1) + '…' : text;
    }

    function short(value, max = 40) {
        const p = preview(value, max);
        if (typeof value === 'string') return JSON.stringify(p.length > max ? p.slice(0, max - 1) + '…' : p);
        return typeof value === 'function' ? 'ƒ ' + (value.name || 'anonymous') : String(p);
    }

    function safeReplacer(maxDepth) {
        const stack = [];
        return function (key, value) {
            while (stack.length && stack[stack.length - 1] !== this) stack.pop();
            if (typeof value === 'bigint') return value.toString();
            if (typeof value === 'function') return '[Function ' + (value.name || 'anonymous') + ']';
            if (value === undefined) return '[undefined]';
            if (!isObject(value)) return value;
            if (stack.includes(value)) return '[Circular]';
            if (stack.length > maxDepth) return '[' + tagOf(value) + ']';
            if (typeof Node === 'function' && value instanceof Node) return '[' + tagOf(value) + ']';
            if (value instanceof Map) value = Object.fromEntries([...value].map(([k, v]) => [String(k), v]));
            else if (value instanceof Set) value = [...value];
            stack.push(value);
            return value;
        };
    }

    function patternTests(patterns, field) {
        return patterns.map(p => {
            if (typeof p === 'function') return r => p(r);
            if (p instanceof RegExp) return r => [].concat(field(r)).some(text => testRegExp(p, text));
            return r => [].concat(field(r)).some(text => text.includes(String(p)));
        });
    }

    /* ---------- deep search results ---------- */

    class Match {
        constructor(node, rootName, matched) {
            const segments = segmentsOf(node);
            this.path = formatPath(rootName, segments);
            this.match = matched;
            this.type = typeOf(node.value);
            this.key = node.key;
            this.value = node.value;
            this.depth = node.depth;
            Object.defineProperties(this, {
                parent: {value: node.parent.value},
                segments: {value: segments},
                rootName: {value: rootName}
            });
        }
    }

    class Results extends Array {
        withMeta(meta) {
            Object.defineProperty(this, 'meta', {value: meta, configurable: true, writable: true});
            return this;
        }

        // Drop matches whose path contains a string, matches a RegExp, or passes a predicate.
        exclude(...patterns) {
            const tests = patternTests(patterns, r => r.path);
            return this.filter(r => !tests.some(t => t(r))).withMeta(this.meta);
        }

        // Keep only matches whose path contains a string, matches a RegExp, or passes a predicate.
        only(...patterns) {
            const tests = patternTests(patterns, r => r.path);
            return this.filter(r => tests.some(t => t(r))).withMeta(this.meta);
        }

        paths() {
            return Array.from(this, r => r.path);
        }

        // {path: value} with live references.
        toObject() {
            return Object.fromEntries(Array.from(this, r => [r.path, r.value]));
        }

        // Counts per path prefix, for spotting where the noise comes from.
        groups(depth = 1) {
            const counts = new Map();
            for (const r of this) {
                const prefix = formatPath(r.rootName, r.segments.slice(0, depth));
                counts.set(prefix, (counts.get(prefix) || 0) + 1);
            }
            return [...counts].map(([path, count]) => ({path, count})).sort((a, b) => b.count - a.count);
        }

        table() {
            console.table(Array.from(this, r => ({path: r.path, match: r.match, type: r.type, value: preview(r.value)})));
            return this;
        }

        // Collapsible console output, grouped by path prefix.
        print({depth = 1, limit = 50, expanded = false} = {}) {
            const meta = this.meta || {};
            const status = meta.truncated ? '  ⚠ stopped at ' + meta.truncated : '';
            console.group('%c[twatilities]%c ' + (meta.query || 'results') + ' → ' + this.length + ' match' +
                (this.length === 1 ? '' : 'es') + (meta.visited != null ? ' (' + meta.visited + ' nodes, ' + meta.ms + ' ms)' : '') + status,
            'color:#7c3aed;font-weight:bold', '');
            const buckets = new Map();
            for (const r of this) {
                const prefix = formatPath(r.rootName, r.segments.slice(0, depth));
                if (!buckets.has(prefix)) buckets.set(prefix, []);
                buckets.get(prefix).push(r);
            }
            const natural = (a, b) => a[0].localeCompare(b[0], undefined, {numeric: true});
            for (const [prefix, items] of [...buckets].sort(natural)) {
                console[expanded ? 'group' : 'groupCollapsed'](prefix + '  (' + items.length + ')');
                for (const r of items.slice(0, limit)) {
                    const rel = r.path.startsWith(prefix) && r.path !== prefix ? '…' + r.path.slice(prefix.length) : r.path;
                    console.log('%c' + rel + '%c [' + r.match + ']', 'color:#2563eb', 'color:#9ca3af', r.value);
                }
                if (items.length > limit) console.log('… ' + (items.length - limit) + ' more. Use .only(' + JSON.stringify(prefix) + ').print({limit: Infinity})');
                console.groupEnd();
            }
            if (meta.skippedGetters) console.log('%c' + meta.skippedGetters + ' getter properties skipped. Pass {getters: true} to read them.', 'color:#9ca3af');
            if (meta.depthLimited) console.log('%cSome objects were deeper than maxDepth ' + meta.options.maxDepth + '.', 'color:#9ca3af');
            console.groupEnd();
            return this;
        }

        json(space = 2) {
            return JSON.stringify(Array.from(this, r => ({path: r.path, match: r.match, type: r.type, value: r.value})), safeReplacer(8), space);
        }
    }

    /* ---------- deep search ---------- */

    function describe(needle) {
        if (needle instanceof RegExp) return String(needle);
        if (typeof needle === 'function') return 'fn';
        return String(preview(needle, 60));
    }

    function rootLabel(root, options) {
        return options?.name ?? (typeof root === 'string' ? root : root === page ? 'window' : '$');
    }

    /**
     * Breadth-first search, so shallow (shortest) paths are found first and each object is entered once.
     * criteria: {key?, value?, mode?, keyMode?, valueMode?}. With both key and value, both must match.
     */
    function search(root, criteria = {}, options = {}) {
        const o = {...DEFAULTS, ...siteDeep, ...options};
        if (!ARRAY_MODES.includes(o.arrays)) throw new Error('[twatilities] arrays must be one of ' + ARRAY_MODES.join(', '));
        const rootName = rootLabel(root, o);
        const start = typeof root === 'string' ? resolve(root) : root;
        if (!isObject(start) && typeof start !== 'function') throw new Error('[twatilities] Root is not an object: ' + rootName);
        const hasKey = 'key' in criteria;
        const hasValue = 'value' in criteria;
        if (!hasKey && !hasValue) throw new Error('[twatilities] Give criteria.key, criteria.value or both');
        const mode = criteria.mode ?? 'includes';
        const keyMatch = hasKey && compileMatcher(criteria.key, criteria.keyMode ?? mode, 'key', o);
        const valueMatch = hasValue && compileMatcher(criteria.value, criteria.valueMode ?? mode, 'value', o);
        const arrayMode = valueMatch && valueMatch.elementwise ? o.arrays : 'items';
        const ignore = makeIgnore(o.ignore);
        const query = criteria.label ?? ((hasKey ? 'key ' + (criteria.keyMode ?? mode) + ' ' + describe(criteria.key) : '') +
            (hasKey && hasValue ? ' and ' : '') + (hasValue ? 'value ' + (criteria.valueMode ?? mode) + ' ' + describe(criteria.value) : '') +
            ' in ' + rootName);

        const t0 = performance.now();
        const results = new Results();
        const meta = {query, visited: 0, ms: 0, truncated: null, depthLimited: false, skippedGetters: 0, options: o};
        const seen = new WeakSet([start]);
        const queue = [{value: start, parent: null, depth: 0}];

        function matchValue(kind, value, ctx) {
            let v = !!valueMatch(value, ctx);
            if (arrayMode === 'items') return v;
            if (!v && (Array.isArray(value) || value instanceof Set)) v = [...value].some(item => isPrimitive(item) && valueMatch(item, ctx));
            else if (v && arrayMode === 'array' && (kind === 'index' || kind === 'set')) v = false;
            return v;
        }

        function visit(parent, kind, key, value) {
            const node = {value, parent, kind, key, depth: parent.depth + 1};
            if (++meta.visited > o.maxNodes) {
                meta.truncated = 'maxNodes ' + o.maxNodes;
                return false;
            }
            let path;
            const pathOf = () => path ?? (path = formatPath(rootName, segmentsOf(node)));
            if (ignore && ignore(key, value, pathOf)) return true;

            const ctx = {key, value, depth: node.depth, parent: parent.value, get path() { return pathOf(); }};
            const keyable = kind === 'prop' || kind === 'map';
            let k = false;
            let v = false;
            try {
                k = hasKey && keyable && !!keyMatch(key, ctx);
                v = hasValue && (!hasKey || k) && matchValue(kind, value, ctx);
            } catch { /* A hostile getter or user predicate threw: treat as no match. */ }
            if ((hasKey ? k : true) && (hasValue ? v : true)) {
                results.push(new Match(node, rootName, hasKey && hasValue ? 'key+value' : hasKey ? 'key' : 'value'));
                if (results.length >= o.maxResults) {
                    meta.truncated = 'maxResults ' + o.maxResults;
                    return false;
                }
            }

            let child = node;
            if (o.parseJson && typeof value === 'string' && /^\s*[[{]/.test(value)) {
                // Parsed strings get a "json" segment, which prints as JSON.parse(<path>).
                try { child = {value: JSON.parse(value), parent: node, kind: 'json', key: undefined, depth: node.depth}; } catch { /* not JSON */ }
            }
            if (descendable(child.value, start, o) && !seen.has(child.value)) {
                if (child.depth >= o.maxDepth) meta.depthLimited = true;
                else {
                    seen.add(child.value);
                    queue.push(child);
                }
            }
            return true;
        }

        outer:
        for (let i = 0; i < queue.length; i++) {
            const node = queue[i];
            queue[i] = undefined;
            const value = node.value;
            if (Array.isArray(value)) {
                for (let j = 0; j < value.length; j++) {
                    let item;
                    try { item = value[j]; } catch { continue; }
                    if (!visit(node, 'index', j, item)) break outer;
                }
            } else if (value instanceof Map) {
                for (const [key, item] of value) if (!visit(node, 'map', key, item)) break outer;
            } else if (value instanceof Set) {
                let j = 0;
                for (const item of value) if (!visit(node, 'set', j++, item)) break outer;
            } else {
                let keys;
                try { keys = Object.keys(value); } catch { continue; }
                for (const key of keys) {
                    let item;
                    try {
                        if (!o.getters) {
                            const desc = Object.getOwnPropertyDescriptor(value, key);
                            // Watcher hooks are our own side-effect-free getters, so they are always read.
                            if (desc && desc.get && !hookedGetters.has(desc.get)) {
                                meta.skippedGetters++;
                                continue;
                            }
                        }
                        item = value[key];
                    } catch { continue; }
                    if (!visit(node, 'prop', key, item)) break outer;
                }
            }
        }

        meta.ms = Math.round(performance.now() - t0);
        if (meta.truncated) console.warn('[twatilities] Search stopped at ' + meta.truncated + '. Narrow the root or raise the limit.');
        return results.withMeta(meta);
    }

    const shortcut = (target, mode, name) => (root, needle, options) =>
        search(root, {[target]: needle, mode, label: name + '(' + describe(needle) + ') in ' + rootLabel(root, options)}, options);

    const deep = {
        search,
        keyEquals: shortcut('key', 'equals', 'keyEquals'),
        keyIncludes: shortcut('key', 'includes', 'keyIncludes'),
        valueEquals: shortcut('value', 'equals', 'valueEquals'),
        valueIncludes: shortcut('value', 'includes', 'valueIncludes'),
        get: resolve,
        defaults: DEFAULTS
    };

    /* ---------- config store ---------- */

    // Tampermonkey script storage: survives updates, never touches the repo or the site's own storage.
    const store = typeof GM_getValue === 'function' && typeof GM_setValue === 'function'
        ? {read: () => GM_getValue('config', null), write: value => GM_setValue('config', value), persistent: true}
        : (() => {
            let memory = null;
            return {read: () => memory, write: value => { memory = value; }, persistent: false};
        })();

    const EXAMPLE = {
        maxCalls: 1000,
        global: {watch: ['dataLayer.push'], deep: {arrays: 'items'}},
        sites: {
            'www.example.com': {watch: [{path: 'utag.*', log: 'silent'}, 'fbq']},
            '*.example.nl': {global: false, watch: ['_satellite.track'], deep: {loose: true}}
        }
    };

    const blankConfig = () => ({global: {watch: [], deep: {}}, sites: {}});
    const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

    function normalizeWatch(entry, where) {
        const watch = typeof entry === 'string' ? {path: entry} : entry;
        if (!plainObject(watch) || typeof watch.path !== 'string') throw new Error('[twatilities] ' + where + ': a watch needs a path string');
        parseWatchPath(watch.path);
        if (watch.log !== undefined && !LOG_MODES.includes(watch.log)) throw new Error('[twatilities] ' + where + ': log must be one of ' + LOG_MODES.join(', '));
        return {...watch, path: watch.path.trim()};
    }

    function checkDeep(options, where) {
        for (const [key, value] of Object.entries(options)) {
            if (!(key in DEFAULTS)) throw new Error('[twatilities] ' + where + ': unknown deep option ' + key);
            if (key === 'arrays' && !ARRAY_MODES.includes(value)) throw new Error('[twatilities] ' + where + ': arrays must be one of ' + ARRAY_MODES.join(', '));
            if (key === 'ignore' && !(Array.isArray(value) && value.every(v => typeof v === 'string'))) {
                throw new Error('[twatilities] ' + where + ': a stored ignore list can only hold strings');
            }
        }
    }

    function normalizeScope(scope, where) {
        if (scope == null) return {watch: [], deep: {}};
        if (!plainObject(scope)) throw new Error('[twatilities] ' + where + ' must be an object');
        if (scope.watch !== undefined && !Array.isArray(scope.watch)) throw new Error('[twatilities] ' + where + '.watch must be an array');
        if (scope.deep !== undefined && !plainObject(scope.deep)) throw new Error('[twatilities] ' + where + '.deep must be an object');
        checkDeep(scope.deep ?? {}, where + '.deep');
        return {...scope, watch: (scope.watch ?? []).map((e, i) => normalizeWatch(e, where + '.watch[' + i + ']')), deep: {...scope.deep}};
    }

    function normalizeConfig(cfg) {
        if (cfg == null) return blankConfig();
        if (!plainObject(cfg)) throw new Error('[twatilities] Config must be an object');
        if (cfg.sites !== undefined && !plainObject(cfg.sites)) throw new Error('[twatilities] sites must be an object keyed by hostname');
        if (cfg.maxCalls !== undefined && !(Number.isInteger(cfg.maxCalls) && cfg.maxCalls > 0)) throw new Error('[twatilities] maxCalls must be a positive integer');
        const sites = {};
        for (const [pattern, scope] of Object.entries(cfg.sites ?? {})) sites[pattern] = normalizeScope(scope, 'sites[' + JSON.stringify(pattern) + ']');
        // A JSON round trip keeps the stored value plain data.
        return JSON.parse(JSON.stringify({...cfg, global: normalizeScope(cfg.global, 'global'), sites}));
    }

    function readConfig() {
        try {
            return normalizeConfig(store.read());
        } catch (error) {
            console.warn(error.message + '. Ignoring the stored config. Fix it with __twatilities.config.set().');
            return blankConfig();
        }
    }

    // Stored form keeps plain-path watches as strings, so the JSON stays easy to edit by hand.
    function compact(cfg) {
        const scope = s => ({...s, watch: s.watch.map(e => Object.keys(e).length === 1 ? e.path : e)});
        return {...cfg, global: scope(cfg.global), sites: Object.fromEntries(Object.entries(cfg.sites).map(([p, s]) => [p, scope(s)]))};
    }

    function saveConfig(cfg) {
        const next = normalizeConfig(cfg);
        store.write(compact(next));
        if (!store.persistent) console.warn('[twatilities] No Tampermonkey storage here: the config lasts until reload.');
        return next;
    }

    // "*" matches every host, "*.example.com" matches example.com and its subdomains.
    function hostMatches(pattern, hostname) {
        if (pattern === '*') return true;
        if (pattern.startsWith('*.')) {
            const base = pattern.slice(2);
            return hostname === base || hostname.endsWith('.' + base);
        }
        return pattern === hostname;
    }

    function effective(hostname = host, cfg = readConfig()) {
        const matched = Object.entries(cfg.sites).filter(([pattern]) => hostMatches(pattern, hostname));
        const scopes = matched.map(([, scope]) => scope);
        const enabled = cfg.global.enabled !== false && scopes.every(s => s.enabled !== false);
        const useGlobal = scopes.every(s => s.global !== false);
        const watch = new Map();
        // Site entries come last, so they override a global entry for the same path.
        if (enabled) for (const scope of useGlobal ? [cfg.global, ...scopes] : scopes) {
            for (const entry of scope.watch) if (entry.enabled !== false) watch.set(entry.path, entry);
        }
        return {
            host: hostname,
            sites: matched.map(([pattern]) => pattern),
            enabled,
            global: useGlobal,
            watch: [...watch.values()],
            deep: Object.assign({}, useGlobal ? cfg.global.deep : {}, ...scopes.map(s => s.deep)),
            maxCalls: cfg.maxCalls ?? 1000
        };
    }

    const config = {
        get: readConfig,
        set(cfg) {
            const saved = saveConfig(cfg);
            console.log('[twatilities] Config saved. Reload the page to apply watches.');
            return saved;
        },
        // Read, change and save in one step: config.update(c => { c.maxCalls = 200; })
        update(change) {
            const cfg = normalizeConfig(store.read());
            const result = change(cfg);
            return saveConfig(result === undefined ? cfg : result);
        },
        reset() {
            return saveConfig(blankConfig());
        },
        effective: hostname => effective(hostname),
        example: () => JSON.parse(JSON.stringify(EXAMPLE)),
        get persistent() { return store.persistent; }
    };

    /* ---------- watchers ---------- */

    const hookedGetters = new WeakSet(); // Our accessors, so deep search knows they are safe to read.
    const hooks = new WeakMap();         // object -> Map(key -> hook)
    const baseOf = new WeakMap();        // proxy -> original function
    const proxyOf = new WeakMap();       // original function -> proxy
    const watchersOf = new WeakMap();    // proxy -> Map(watch -> label)
    const watches = new Map();           // path -> watch
    let maxCalls = 1000;
    let busy = false;
    let nextId = 1;
    let poller = null;

    function parseWatchPath(path) {
        const keys = pathKeys(path);
        const all = keys[keys.length - 1] === '*';
        if (all) keys.pop();
        if (!keys.length || keys.includes('*')) throw new Error('[twatilities] Cannot watch ' + JSON.stringify(path) + '. Use a path such as dataLayer.push or utag.*');
        return {keys, all};
    }

    class CallLog extends Array {
        // Keep calls whose path contains a string, matches a RegExp, or passes a predicate.
        only(...patterns) {
            const tests = patternTests(patterns, c => c.path);
            return this.filter(c => tests.some(t => t(c)));
        }

        // Keep calls with a stack frame from a script URL that contains a string or matches a RegExp.
        from(...patterns) {
            const tests = patternTests(patterns, c => c.sources);
            return this.filter(c => tests.some(t => t(c)));
        }

        table() {
            console.table(Array.from(this, c => ({id: c.id, time: c.time.slice(11, 23), path: c.path, args: preview(c.args, 80), initiator: c.initiator})));
            return this;
        }

        print() {
            for (const c of this) report(c, 'collapsed');
            return this;
        }
    }
    const calls = new CallLog();

    function captureStack() {
        const adjustable = typeof NativeError.stackTraceLimit === 'number';
        const limit = adjustable && NativeError.stackTraceLimit;
        let text = '';
        try {
            if (adjustable) NativeError.stackTraceLimit = 50;
            text = String(new NativeError().stack || '');
        } catch { /* no stack available */ } finally {
            if (adjustable) NativeError.stackTraceLimit = limit;
        }
        const lines = text.split('\n').map(line => line.trim()).filter(line => line && line !== 'Error');
        const trap = lines.findIndex(line => line.includes('__twTrap'));
        return trap >= 0 ? lines.slice(trap + 1) : lines;
    }

    const frameUrl = line => /((?:[a-z][\w+.-]*:\/\/|\/)[^\s()]+?):\d+:\d+/i.exec(line)?.[1];

    function snapshotOf(args) {
        try { return JSON.parse(JSON.stringify(args, safeReplacer(8))); } catch { return undefined; }
    }

    function report(entry, mode) {
        if (mode === 'silent') return;
        const head = '%c[twatilities]%c ' + (entry.kind === 'new' ? 'new ' : '') + entry.path + '(' +
            entry.args.map(a => short(a)).join(', ') + ')%c' + (entry.initiator ? '  ← ' + entry.initiator : '');
        console[mode === 'expanded' ? 'group' : 'groupCollapsed'](head, 'color:#7c3aed;font-weight:bold', '', 'color:#9ca3af');
        console.log('args', ...entry.args);
        if (entry.snapshot !== undefined) console.log('snapshot at call time', entry.snapshot);
        console.log(entry.stack || '(no stack)');
        console.groupEnd();
    }

    function notify(watchers, args, kind) {
        if (busy) return; // Our own logging may call watched functions such as console.log.
        busy = true;
        try {
            const active = [...watchers].filter(([watch]) => watch.active);
            if (!active.length) return;
            const stack = captureStack();
            const sources = [...new Set(stack.map(frameUrl).filter(Boolean))];
            const snapshot = active.some(([watch]) => watch.snapshot) ? snapshotOf(args) : undefined;
            for (const [watch, label] of active) {
                const entry = {
                    id: nextId++, path: label, kind, time: new Date().toISOString(), args,
                    snapshot: watch.snapshot ? snapshot : undefined,
                    initiator: sources[0] ?? null, sources, stack: stack.join('\n')
                };
                watch.count++;
                calls.push(entry);
                if (calls.length > maxCalls) calls.splice(0, calls.length - maxCalls);
                report(entry, watch.log);
            }
        } catch { /* Recording must never break the page's call. */ } finally {
            busy = false;
        }
    }

    // One Proxy per original function, shared by every watch on it. Keeps this, return values and properties.
    function wrap(watch, fn, label) {
        const base = baseOf.get(fn) ?? fn;
        let proxy = proxyOf.get(base);
        if (!proxy) {
            const watchers = new Map();
            proxy = new Proxy(base, {
                apply: function __twTrapApply(target, thisArg, args) {
                    notify(watchers, args, 'call');
                    return Reflect.apply(target, thisArg, args);
                },
                construct: function __twTrapConstruct(target, args, newTarget) {
                    notify(watchers, args, 'new');
                    return Reflect.construct(target, args, newTarget);
                }
            });
            proxyOf.set(base, proxy);
            baseOf.set(proxy, base);
            watchersOf.set(proxy, watchers);
        }
        watchersOf.get(proxy).set(watch, label);
        return proxy;
    }

    /**
     * Replaces obj[key] with an accessor that runs every registered transform on each new value.
     * That catches values assigned later (window.dataLayer = [], dataLayer.push = gtmPush) and
     * chains to an accessor the page defined itself.
     */
    function intercept(obj, key, transform) {
        let desc;
        try { desc = Object.getOwnPropertyDescriptor(obj, key); } catch { return; }
        let table = hooks.get(obj);
        const previous = table?.get(key);
        if (previous && desc?.get === previous.get) {
            if (!previous.transforms.includes(transform)) {
                previous.transforms.push(transform);
                previous.refresh();
            }
            return;
        }
        // The page replaced our accessor: keep the transforms of every watch that used it.
        const transforms = previous ? previous.transforms : [];
        if (!transforms.includes(transform)) transforms.push(transform);
        const run = value => transforms.reduce((v, t) => { try { return t(v); } catch { return v; } }, value);

        if (desc && !desc.configurable) {
            // Can't intercept. Transform the current value once; the poll catches later replacements.
            if ('value' in desc) {
                const next = run(desc.value);
                if (next !== desc.value && desc.writable) try { obj[key] = next; } catch { /* read-only */ }
            }
            return;
        }
        try { if (!desc && !Object.isExtensible(obj)) return; } catch { return; }

        const origGet = desc?.get;
        const origSet = desc?.set;
        let raw;
        let exposed;
        try { raw = desc ? (origGet ? origGet.call(obj) : desc.value) : obj[key]; } catch { raw = undefined; }
        const hook = {
            transforms,
            refresh() { exposed = run(raw); },
            get: function () {
                if (origGet) {
                    const current = origGet.call(this);
                    if (current !== raw) {
                        raw = current;
                        exposed = run(current);
                    }
                }
                return exposed;
            },
            set: function (value) {
                if (origSet) return void origSet.call(this, value);
                if (origGet) return;
                raw = value;
                exposed = run(value);
            }
        };
        hookedGetters.add(hook.get);
        try {
            Object.defineProperty(obj, key, {
                get: hook.get, set: hook.set, configurable: true,
                // Inherited methods such as Array.prototype.push stay out of Object.keys and JSON.
                enumerable: desc ? desc.enumerable : !(key in obj)
            });
        } catch { return; }
        hook.refresh();
        if (!table) hooks.set(obj, table = new Map());
        table.set(key, hook);
    }

    function transformFor(watch, i) {
        if (!watch.transforms[i]) {
            watch.transforms[i] = value => {
                if (!watch.active) return value;
                if (i < watch.keys.length - 1) attach(watch, value, i + 1);
                else if (watch.all) attachMethods(watch, value);
                else if (typeof value === 'function') return wrap(watch, value, watch.label);
                return value;
            };
        }
        return watch.transforms[i];
    }

    function methodTransform(watch, key) {
        if (!watch.methodTransforms.has(key)) {
            const label = labelOf([...watch.keys, key]);
            watch.methodTransforms.set(key, value => watch.active && typeof value === 'function' ? wrap(watch, value, label) : value);
        }
        return watch.methodTransforms.get(key);
    }

    function ensureWrapped(watch, obj, key, value, label) {
        if (typeof value !== 'function' || watchersOf.get(value)?.has(watch)) return;
        // The accessor was lost or could not be installed: assign the proxy directly.
        try { obj[key] = wrap(watch, value, label); } catch { /* read-only */ }
    }

    // Idempotent: safe to call again whenever the path may have changed.
    function attach(watch, obj, i) {
        if (!canHold(obj) || !watch.active) return;
        const key = watch.keys[i];
        intercept(obj, key, transformFor(watch, i));
        let value;
        try { value = obj[key]; } catch { return; }
        if (i < watch.keys.length - 1) attach(watch, value, i + 1);
        else if (watch.all) attachMethods(watch, value);
        else ensureWrapped(watch, obj, key, value, watch.label);
    }

    // For "path.*": every own function property of the object at path.
    function attachMethods(watch, obj) {
        if (!canHold(obj)) return;
        let keys;
        try { keys = Object.keys(obj); } catch { return; }
        for (const key of keys) {
            let desc;
            try { desc = Object.getOwnPropertyDescriptor(obj, key); } catch { continue; }
            if (!(desc?.get && hookedGetters.has(desc.get)) && typeof desc?.value !== 'function') continue;
            intercept(obj, key, methodTransform(watch, key));
            let value;
            try { value = obj[key]; } catch { continue; }
            ensureWrapped(watch, obj, key, value, labelOf([...watch.keys, key]));
        }
    }

    function refreshWatches() {
        for (const watch of watches.values()) if (watch.active) attach(watch, page, 0);
    }

    function ensurePolling() {
        if (poller) return;
        // Pages sometimes redefine a property instead of assigning it, which removes our accessor.
        poller = setInterval(refreshWatches, 1000);
        poller?.unref?.();
        page.document?.addEventListener?.('readystatechange', refreshWatches);
    }

    function startWatch(entry, source = 'console') {
        const normalized = normalizeWatch(entry, 'watch');
        let watch = watches.get(normalized.path);
        if (!watch) {
            const {keys, all} = parseWatchPath(normalized.path);
            watch = {path: normalized.path, keys, all, label: labelOf(keys), source, count: 0, transforms: [], methodTransforms: new Map()};
            watches.set(watch.path, watch);
        }
        Object.assign(watch, {active: true, log: normalized.log ?? 'collapsed', snapshot: normalized.snapshot !== false});
        attach(watch, page, 0);
        ensurePolling();
        return statusOf(watch);
    }

    function stopWatch(path) {
        const watch = watches.get(String(path).trim());
        if (!watch) return false;
        watch.active = false;
        return true;
    }

    function statusOf(watch) {
        let status;
        if (!watch.active) status = 'stopped';
        else {
            let value = page;
            try { for (const key of watch.keys) value = value == null ? undefined : value[key]; } catch { value = undefined; }
            if (watch.all) {
                let hooked = 0;
                try { for (const key of canHold(value) ? Object.keys(value) : []) if (watchersOf.get(value[key])?.has(watch)) hooked++; } catch { /* unreadable */ }
                status = value === undefined ? 'waiting' : hooked + ' methods hooked';
            } else if (value === undefined) status = 'waiting';
            else if (typeof value !== 'function') status = 'not a function (' + typeOf(value) + ')';
            else status = watchersOf.get(value)?.has(watch) ? 'hooked' : 'not hooked';
        }
        return {path: watch.path, status, calls: watch.count, log: watch.log, source: watch.source};
    }

    function scopeTarget(cfg, scope, site) {
        if (scope === 'global') return cfg.global;
        if (scope !== 'site') throw new Error('[twatilities] scope must be "site" or "global"');
        if (!cfg.sites[site]) cfg.sites[site] = {watch: [], deep: {}};
        return cfg.sites[site];
    }

    const watch = {
        // Save a watch to the config (this site by default) and start it now.
        add(path, {scope = 'site', site = host, ...settings} = {}) {
            const entry = normalizeWatch({path, ...settings}, 'watch.add');
            const stored = Object.keys(entry).length === 1 ? entry.path : entry;
            config.update(cfg => {
                const target = scopeTarget(cfg, scope, site);
                target.watch = target.watch.filter(e => e.path !== entry.path).concat(stored);
            });
            const applies = effective().watch.some(e => e.path === entry.path);
            return applies ? startWatch(entry, scope === 'global' ? 'global' : 'site ' + site) : {path: entry.path, status: 'saved for ' + site};
        },
        // Remove a saved watch. Stops it here unless another scope still configures it.
        remove(path, {scope = 'site', site = host} = {}) {
            const target = String(path).trim();
            let removed = false;
            config.update(cfg => {
                const scoped = scopeTarget(cfg, scope, site);
                const before = scoped.watch.length;
                scoped.watch = scoped.watch.filter(e => e.path !== target);
                removed = scoped.watch.length !== before;
            });
            if (!effective().watch.some(e => e.path === target)) stopWatch(target);
            return removed;
        },
        // Watch for this page view only, without saving.
        start: (path, settings = {}) => startWatch({...settings, path}),
        stop: stopWatch,
        refresh: refreshWatches,
        list() {
            return [...watches.values()].map(statusOf);
        },
        calls(...patterns) {
            const all = CallLog.from(calls);
            return patterns.length ? all.only(...patterns) : all;
        },
        clear() {
            calls.length = 0;
        }
    };

    /* ---------- API ---------- */

    const helpText = `twatilities ${VERSION}   (shorten it first:  const tw = __twatilities)

Deep search  tw.deep
  keyEquals(root, needle, options)      key is exactly needle. Array needle = any of these keys.
  keyIncludes(root, needle, options)    key contains needle (case-insensitive by default).
  valueEquals(root, needle, options)    primitive ===, or deep equality for arrays/objects.
  valueIncludes(root, needle, options)  substring for primitives; for arrays/objects every
                                        element/property of the needle is present (partial match).
  search(root, {key, value, mode, keyMode, valueMode}, options)  key AND value together.
  root     an object, or a path string such as "dataLayer", "utag.data" or "window".
  needle   string, number, array, object, RegExp, or (candidate, ctx) => boolean.
  options  ${Object.keys(DEFAULTS).join(', ')}
  Results: .print({depth, limit}) .table() .groups(depth) .exclude() .only() .paths() .toObject() .json() .meta

Watchers  tw.watch  (record args and a stack trace whenever a function is called)
  add('dataLayer.push')                 save for this site, start now and on every load
  add('utag.*', {scope: 'global'})      every method of utag, on all sites
  add('fbq', {log: 'silent'})           log: collapsed | expanded | silent; snapshot: false skips the arg copy
  remove(path, {scope})  start(path) stop(path)  list()  clear()
  calls(pattern?)  → .table() .print() .only(path) .from(scriptUrl)
  The path does not need to exist yet. Hooks are set up before page scripts run.

Config  tw.config  (stored in Tampermonkey, per browser profile)
  get() set(cfg) update(c => {...}) reset() effective(hostname?) example()
  Sites are keyed by hostname or "*.example.com". A site can set global: false or enabled: false.`;

    const api = {
        version: VERSION,
        deep,
        watch,
        config,
        help() { console.log(helpText); }
    };

    // Non-enumerable so it stays out of searches of window.
    // No short global alias: on every site it could clash with page code.
    Object.defineProperty(page, '__twatilities', {value: Object.freeze(api), configurable: true});

    /* ---------- startup: hook configured paths before any page script runs ---------- */

    const startup = effective();
    siteDeep = startup.deep;
    maxCalls = startup.maxCalls;
    for (const entry of startup.watch) {
        try { startWatch(entry, 'config'); } catch (error) { console.warn('[twatilities] Watch ' + entry.path + ' failed:', error); }
    }

    if (isTop && typeof GM_registerMenuCommand === 'function') {
        const ask = (scope, question) => () => {
            const path = page.prompt(question);
            if (!path) return;
            try { console.log('[twatilities] Watching', watch.add(path.trim(), {scope})); } catch (error) { page.alert(error.message); }
        };
        GM_registerMenuCommand('Watch a function on ' + (host || 'this site') + '…', ask('site', 'Path to watch on ' + host + ', for example dataLayer.push or utag.*'));
        GM_registerMenuCommand('Watch a function on all sites…', ask('global', 'Path to watch on every site, for example dataLayer.push'));
        GM_registerMenuCommand('Edit config (JSON)…', () => {
            const text = page.prompt('twatilities config. Changes apply on reload.', JSON.stringify(store.read() ?? blankConfig()));
            if (text == null) return;
            try { config.set(JSON.parse(text)); } catch (error) { page.alert(error.message); }
        });
        GM_registerMenuCommand('Show watches and calls in console', () => {
            console.table(watch.list());
            watch.calls().table();
        });
    }
})();
