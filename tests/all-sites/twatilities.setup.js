// Stand-in for Tampermonkey storage, loaded before the userscript. The config is made up for the tests.
(() => {
    const data = {
        config: {
            maxCalls: 50,
            global: {watch: ['dataLayer.push', {path: 'globalOnly.fn', log: 'silent'}]},
            sites: {
                // file:// pages have an empty hostname.
                [location.hostname]: {watch: [{path: 'utag.*', log: 'silent'}, {path: 'dataLayer.push', log: 'silent'}], deep: {loose: false}},
                'other.invalid': {watch: ['neverHere.fn']}
            }
        }
    };
    const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    window.__twTestStore = data;
    window.GM_getValue = (key, fallback) => key in data ? copy(data[key]) : fallback;
    window.GM_setValue = (key, value) => { data[key] = copy(value); };
})();
