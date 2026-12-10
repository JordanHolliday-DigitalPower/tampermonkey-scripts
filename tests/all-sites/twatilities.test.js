// Checks for scripts/all-sites/twatilities.user.js. Runs in twatilities.html or under Node:
// node -e "globalThis.window = globalThis; globalThis.location = {hostname: 'shop.example.com'};
//   for (const f of ['tests/all-sites/twatilities.setup.js', 'scripts/all-sites/twatilities.user.js', 'tests/all-sites/twatilities.test.js']) require('./' + f)"
(() => {
    const out = typeof document !== 'undefined' && document.querySelector('#result');
    let failed = 0;
    function check(name, ok, detail) {
        if (!ok) failed++;
        const line = (ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  got: ' + JSON.stringify(detail));
        if (out) out.textContent += line + '\n';
        else console.log(line);
    }
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

    const tw = window.__twatilities;
    const d = tw.deep;
    check('Exposed and non-enumerable', !!tw && !Object.keys(window).includes('__twatilities'));

    // Made-up data layer, shaped like a GA4 / Tealium setup.
    window.testLayer = [
        {event: 'gtm.js', 'gtm.start': 1700000000000},
        {event: 'page_view', page: {type: 'Product', path: '/shoes/runner'}, user: {user_id: 'U-123', loggedIn: true}},
        {event: 'purchase', ecommerce: {currency: 'EUR', value: 99.95, items: [
            {item_id: 'SKU-1', item_name: 'Runner', quantity: 1, tags: ['sale', 'shoes']},
            {item_id: 'SKU-2', item_name: 'Socks', quantity: 3, tags: ['socks']}
        ]}}
    ];
    window.testUtag = {data: {'cp.consent': 'true', 'cp.utag_main_ses_id': '1700', 'qp.utm_source': 'newsletter', product_id: [123, 456]}};

    let r = d.keyEquals('testLayer', 'item_id');
    check('keyEquals finds both items', same(r.paths(), ['testLayer[2].ecommerce.items[0].item_id', 'testLayer[2].ecommerce.items[1].item_id']), r.paths());

    r = d.keyEquals('testLayer', ['user_id', 'userId']);
    check('keyEquals with array = any of', same(r.paths(), ['testLayer[1].user.user_id']), r.paths());

    r = d.keyIncludes('testLayer', 'ITEM_');
    check('keyIncludes ignores case by default', r.length === 4, r.paths());

    r = d.keyIncludes('testUtag', 'utm');
    check('Quoted path segments', same(r.paths(), ['testUtag.data["qp.utm_source"]']), r.paths());
    check('Quoted path resolves back', d.get(r[0].path) === 'newsletter');

    r = d.valueEquals('testLayer', 'purchase');
    check('valueEquals string', same(r.paths(), ['testLayer[2].event']), r.paths());

    r = d.valueEquals('testLayer', 'PURCHASE');
    check('valueEquals is case-sensitive by default', r.length === 0);

    r = d.valueEquals('testUtag', '123');
    check('valueEquals is strict about types', r.length === 0);
    r = d.valueEquals('testUtag', '123', {loose: true});
    check('loose matches number as string', same(r.paths(), ['testUtag.data.product_id[0]']), r.paths());

    r = d.valueIncludes('testLayer', 'shoe');
    check('valueIncludes substring', same(r.paths(), ['testLayer[1].page.path', 'testLayer[2].ecommerce.items[0].tags[1]']), r.paths());

    r = d.valueIncludes('testLayer', ['sale', 'shoes']);
    check('valueIncludes array = contains all', same(r.paths(), ['testLayer[2].ecommerce.items[0].tags']), r.paths());

    r = d.valueEquals('testLayer', ['socks']);
    check('valueEquals array', same(r.paths(), ['testLayer[2].ecommerce.items[1].tags']), r.paths());

    r = d.valueIncludes('testLayer', {event: 'purchase'});
    check('valueIncludes object = partial match', same(r.paths(), ['testLayer[2]']), r.paths());

    r = d.valueIncludes('testLayer', {ecommerce: {items: [{item_id: 'SKU-2'}]}});
    check('Nested partial match', same(r.paths(), ['testLayer[2]']), r.paths());

    r = d.valueIncludes('testLayer', /^SKU-\d$/);
    check('RegExp needle', r.length === 2);

    r = d.valueEquals('testLayer', v => typeof v === 'number' && v > 50 && v < 100);
    check('Predicate needle', same(r.paths(), ['testLayer[2].ecommerce.value']), r.paths());

    r = d.search('testLayer', {key: 'item_name', value: 'socks'});
    check('search key AND value', same(r.paths(), ['testLayer[2].ecommerce.items[1].item_name']) && r[0].match === 'key+value', r.paths());

    r = d.search('testUtag.data', {key: /^cp\./, value: 'true', valueMode: 'equals'});
    check('search with RegExp key and nested root', same(r.paths(), ['testUtag.data["cp.consent"]']), r.paths());

    // Noise control.
    r = d.valueIncludes('testLayer', 's');
    const fewer = r.exclude('items');
    check('exclude drops paths', fewer.length > 0 && fewer.every(m => !m.path.includes('items')) && fewer.meta === r.meta);
    check('only keeps paths', r.only(/tags/).every(m => m.path.includes('tags')));
    check('Native filter keeps Results methods', typeof r.filter(m => m.depth > 2).exclude === 'function');
    const groups = r.groups(1);
    check('groups counts per prefix', groups.reduce((n, g) => n + g.count, 0) === r.length && groups[0].path.startsWith('testLayer['), groups);
    r = d.valueIncludes('testLayer', 's', {ignore: ['ecommerce']});
    check('ignore skips subtrees', r.every(m => !m.path.includes('ecommerce')));

    // Cycles, limits, getters, Maps, JSON strings.
    const cyclic = {name: 'root', child: {name: 'child'}};
    cyclic.child.back = cyclic;
    cyclic.self = cyclic;
    r = d.keyEquals(cyclic, 'name');
    check('Cycles terminate', same(r.paths(), ['$.name', '$.child.name']), r.paths());
    r = d.valueEquals(cyclic, cyclic);
    check('Identity search finds every reference', same(r.paths(), ['$.self', '$.child.back']), r.paths());

    let deepObj = {leaf: 'x'};
    for (let i = 0; i < 30; i++) deepObj = {next: deepObj};
    r = d.keyEquals(deepObj, 'leaf');
    check('maxDepth stops descent', r.length === 0 && r.meta.depthLimited);
    check('maxDepth can be raised', d.keyEquals(deepObj, 'leaf', {maxDepth: 40}).length === 1);

    const big = Array.from({length: 50}, (_, i) => ({id: i}));
    r = d.keyEquals(big, 'id', {maxResults: 10});
    check('maxResults truncates', r.length === 10 && /maxResults/.test(r.meta.truncated));

    let reads = 0;
    const withGetter = {plain: 'secret-ish', get lazy() { reads++; return 'computed'; }};
    r = d.valueIncludes(withGetter, 'computed');
    check('Getters are not read by default', r.length === 0 && reads === 0 && r.meta.skippedGetters === 1);
    check('Getters can be read', d.valueIncludes(withGetter, 'computed', {getters: true}).length === 1);

    const map = {store: new Map([['cart', {total: 5}], [7, 'seven']])};
    r = d.keyEquals(map, 'total');
    check('Map paths', same(r.paths(), ['$.store.get("cart").total']), r.paths());

    const stored = {ls: {_state: JSON.stringify({client: {id: 'C-9'}})}};
    check('JSON strings are not parsed by default', d.keyEquals(stored, 'id').length === 0);
    r = d.keyEquals(stored, 'id', {parseJson: true});
    check('parseJson descends', same(r.paths(), ['JSON.parse($.ls._state).client.id']), r.paths());

    check('get resolves window paths', d.get('window.testLayer[2].ecommerce.items[1].item_id') === 'SKU-2');
    let threw = false;
    try { d.keyEquals('doesNotExist', 'x'); } catch { threw = true; }
    check('Unknown root throws', threw);

    // Output helpers should not throw on cycles.
    const parsed = JSON.parse(d.valueEquals(cyclic, cyclic).json());
    check('json() handles cycles', parsed.length === 2 && parsed[0].value.self === '[Circular]', parsed);
    check('toObject maps path to value', d.keyEquals('testLayer', 'currency').toObject()['testLayer[2].ecommerce.currency'] === 'EUR');

    const originals = {};
    const calls = {};
    for (const m of ['group', 'groupCollapsed', 'groupEnd', 'log', 'table', 'warn']) {
        calls[m] = 0;
        originals[m] = console[m];
        console[m] = () => { calls[m]++; };
    }
    try {
        d.valueIncludes('testLayer', 's').print({depth: 2, limit: 1});
        d.keyEquals('testLayer', 'event').table();
        tw.help();
    } finally {
        Object.assign(console, originals);
    }
    check('print/table/help run', calls.group === 1 && calls.groupCollapsed > 1 && calls.groupEnd === calls.group + calls.groupCollapsed && calls.table === 1, calls);

    // ---------- arrays option ----------
    r = d.valueIncludes('testLayer', 'sho', {arrays: 'array'});
    check('arrays: array reports the array, not the item', same(r.paths(), ['testLayer[1].page.path', 'testLayer[2].ecommerce.items[0].tags']), r.paths());
    r = d.valueIncludes('testLayer', 'sho', {arrays: 'both'});
    check('arrays: both', r.length === 3 && r.paths().includes('testLayer[2].ecommerce.items[0].tags[1]'), r.paths());
    r = d.valueEquals('testLayer', 'socks', {arrays: 'array'});
    check('arrays with equals', same(r.paths(), ['testLayer[2].ecommerce.items[1].tags']), r.paths());
    threw = false;
    try { d.valueIncludes('testLayer', 'x', {arrays: 'nope'}); } catch { threw = true; }
    check('Invalid arrays option throws', threw);

    // ---------- watchers from the stored config ----------
    const w = tw.watch;
    const status = path => w.list().find(x => x.path === path)?.status;
    check('Configured watch waits for a missing path', status('dataLayer.push') === 'waiting');
    check('Global watches apply', status('globalOnly.fn') === 'waiting');
    check('Other sites are ignored', status('neverHere.fn') === undefined);
    check('Site entry overrides global settings', w.list().find(x => x.path === 'dataLayer.push').log === 'silent');

    function pageCaller() { window.dataLayer.push({event: 'first', n: 1}); }
    window.dataLayer = window.dataLayer || [];
    pageCaller();
    let c = w.calls('dataLayer.push');
    check('Push before GTM is recorded', c.length === 1 && c[0].args[0].event === 'first' && window.dataLayer.length === 1, c.length);
    check('Stack starts at the page caller', /pageCaller/.test(c[0]?.stack) && !/__twTrap/.test(c[0]?.stack), c[0]?.stack);
    check('push stays out of keys and JSON', !Object.keys(window.dataLayer).includes('push') && JSON.stringify(window.dataLayer) === '[{"event":"first","n":1}]');

    const gtmSeen = [];
    window.dataLayer.push = function gtmPush(...items) {
        gtmSeen.push(...items);
        return Array.prototype.push.apply(this, items);
    };
    const returned = window.dataLayer.push({event: 'purchase'});
    c = w.calls('dataLayer.push');
    check('Replaced push is still recorded', c.length === 2 && gtmSeen.length === 1 && returned === 2 && window.dataLayer.length === 2);
    check('Status shows hooked', status('dataLayer.push') === 'hooked');
    window.dataLayer[1]['gtm.uniqueEventId'] = 7;
    check('Snapshot keeps args as pushed', c[1].snapshot[0]['gtm.uniqueEventId'] === undefined && c[1].args[0]['gtm.uniqueEventId'] === 7);
    window.dataLayer = [];
    window.dataLayer.push({event: 'again'});
    check('A new dataLayer array is hooked', w.calls('dataLayer.push').length === 3);
    check('Deep search reads hooked properties', d.valueEquals('window', 'again', {maxDepth: 3}).paths().includes('window.dataLayer[0].event'));

    window.utag = {link(data) { return 'linked:' + data.ev; }, view() { return this; }, data: {a: 1}};
    check('Wrapped method returns its value', window.utag.link({ev: 'click'}) === 'linked:click');
    check('Wrapped method keeps this', window.utag.view() === window.utag);
    check('path.* records each method', same(w.calls('utag.').map(x => x.path), ['utag.link', 'utag.view']), w.calls('utag.').map(x => x.path));
    check('Other properties untouched', window.utag.data.a === 1 && Object.keys(window.utag).join() === 'link,view,data');
    window.utag.track = () => 'tracked';
    w.refresh();
    window.utag.track();
    check('Methods added later are hooked by the poll', w.calls('utag.track').length === 1);

    // ---------- runtime watches ----------
    window.fbq = function fbq() { fbq.queue.push([...arguments]); };
    window.fbq.queue = [];
    window.fbq.version = '2.0';
    check('start hooks an existing function', w.start('fbq', {log: 'silent'}).status === 'hooked');
    window.fbq('track', 'Purchase');
    check('Proxy keeps function properties', window.fbq.version === '2.0' && window.fbq.queue.length === 1 && w.calls('fbq').length === 1);
    w.stop('fbq');
    window.fbq('track', 'Other');
    check('stop ends recording', w.calls('fbq').length === 1 && status('fbq') === 'stopped');

    window.Tracker = class Tracker { constructor(id) { this.id = id; } };
    w.start('Tracker', {log: 'silent'});
    const tracker = new window.Tracker('X');
    check('new works and is recorded', tracker.id === 'X' && tracker instanceof window.Tracker && w.calls('Tracker')[0]?.kind === 'new');

    w.start('later.fn', {log: 'silent'});
    Object.defineProperty(window, 'later', {value: {fn: () => 'ok'}, configurable: false, writable: true, enumerable: true});
    check('defineProperty removes the hook', status('later.fn') === 'not hooked');
    w.refresh();
    check('Poll hooks it again', window.later.fn() === 'ok' && w.calls('later.fn').length === 1);

    w.start('JSON.stringify', {log: 'silent'});
    window.dataLayer.push({event: 'guard'});
    check('Our own calls are not recorded', w.calls('JSON.stringify').length === 0);
    JSON.stringify(1);
    check('Page calls to the same function are', w.calls('JSON.stringify').length === 1);
    w.stop('JSON.stringify');

    for (let i = 0; i < 60; i++) window.dataLayer.push({event: 'bulk' + i});
    check('maxCalls caps the log', w.calls().length === 50);
    check('calls().from filters by script', w.calls().from(/twatilities\.test\.js/).length === 50);
    w.clear();
    check('clear empties the log', w.calls().length === 0);

    // ---------- config store ----------
    const cfg = tw.config;
    const here = location.hostname;
    check('Config is read from storage', cfg.get().maxCalls === 50);
    check('add saves to this site', w.add('newThing.fn', {log: 'silent'}).status === 'waiting' &&
        cfg.get().sites[here].watch.some(e => e.path === 'newThing.fn'));
    w.add('globalThing', {scope: 'global'});
    check('add with global scope', cfg.get().global.watch.some(e => e.path === 'globalThing'));
    check('Raw storage stays compact', window.__twTestStore.config.global.watch.includes('globalThing'));
    check('add for another site only saves', w.add('x.y', {site: 'elsewhere.test'}).status === 'saved for elsewhere.test' && status('x.y') === undefined);
    check('remove deletes and stops', w.remove('newThing.fn') === true && !cfg.get().sites[here].watch.some(e => e.path === 'newThing.fn') && status('newThing.fn') === 'stopped');
    check('remove keeps a watch another scope still has', w.remove('dataLayer.push') === true && status('dataLayer.push') === 'hooked');

    cfg.update(conf => { conf.sites['*.shop.test'] = {global: false, watch: ['a.b'], deep: {loose: true}}; });
    const eff = cfg.effective('www.shop.test');
    check('Wildcard site with global: false', same(eff.watch.map(e => e.path), ['a.b']) && eff.deep.loose === true && !eff.global, eff);
    check('Wildcard matches the bare domain', cfg.effective('shop.test').sites.includes('*.shop.test'));
    check('Unmatched hosts get the global watches', same(cfg.effective('nowhere.test').watch.map(e => e.path), ['dataLayer.push', 'globalOnly.fn', 'globalThing']));
    cfg.update(conf => { conf.sites['www.shop.test'] = {enabled: false}; });
    check('enabled: false turns watches off for a site', cfg.effective('www.shop.test').watch.length === 0);

    const before = JSON.stringify(window.__twTestStore.config);
    const rejects = (name, fn) => {
        let error = null;
        try { fn(); } catch (e) { error = e; }
        check(name, !!error && JSON.stringify(window.__twTestStore.config) === before, error?.message);
    };
    rejects('Invalid log mode rejected', () => cfg.set({sites: {x: {watch: [{path: 'a', log: 'loud'}]}}}));
    rejects('Invalid deep option rejected', () => cfg.set({global: {deep: {arrays: 'nope'}}}));
    rejects('Unknown deep option rejected', () => cfg.set({global: {deep: {maxDepht: 3}}}));
    rejects('Watching window.* rejected', () => w.add('window.*'));
    rejects('Missing path rejected', () => w.add(''));

    // A real browser window: must finish without throwing and find the test data.
    if (typeof document !== 'undefined') {
        r = d.valueEquals('window', 'SKU-2');
        check('Search all of window', r.paths().includes('window.testLayer[2].ecommerce.items[1].item_id'), r.paths());
    }

    const summary = failed ? failed + ' check(s) failed' : 'All checks passed';
    if (out) out.textContent += summary;
    else console.log(summary);
    if (typeof process !== 'undefined' && failed) process.exitCode = 1;
})();
