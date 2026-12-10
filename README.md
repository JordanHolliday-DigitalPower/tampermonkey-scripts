# Tampermonkey scripts

Personal browser helpers, grouped by website. Each userscript runs independently and needs no build step.

| Website | Script | Purpose |
| --- | --- | --- |
| Tealium iQ | [Publish Guard](scripts/my.tealiumiq.com/publish-guard.user.js) | Check version names and confirm PROD overwrites on Save and Publish. |
| All sites | [twatilities](scripts/all-sites/twatilities.user.js) | Console helpers for TWA work on `window.__twatilities`, deep search of nested objects and call watchers with stack traces. |

## Install or update

Open the linked script and copy the entire file into the Tampermonkey editor. Replace the previous version if installed, save, then reload the matching website.

## Add a script

1. Put the file under the site's hostname in the scripts folder, for example scripts/example.com/copy-links.user.js. Scripts for every site go in scripts/all-sites.
2. Give it a unique name, a stable namespace, a version and a narrow @match rule. Request only the permissions it needs.
3. Add a row above and note any setup or safety considerations. Bump @version when changing an installed script.
4. Run node --check on the file and test it on a safe page. Browser fixtures live in tests under the corresponding hostname.

## Tealium iQ

Green indicates a standard title. For an amber naming warning, type **ALLOW INVALID TITLE** to approve just that action. A checked overwrite box and the word PROD anywhere in the displayed title require **OVERWRITE PROD** separately. PREVIEW has no extra prompt. Blank titles and unreadable settings block recognised actions.

Open the [local test page](tests/my.tealiumiq.com/publish-guard.html) in a browser to exercise the guard with simulated buttons and prompts. It does not contact Tealium.

The guard relies on Tealium's visible controls and click events. It cannot verify the actual deployment environment or protect actions it doesn't recognise. Check the banner and test cancellation on a disposable version after UI changes.

## twatilities

Runs on every page and in iframes. It adds `window.__twatilities` without a short global alias, so it cannot clash with page code. In the console, run `const tw = __twatilities` and then `tw.help()`.

### Deep search

```js
tw.deep.valueIncludes('dataLayer', 'purchase').print()            // collapsible groups per path
tw.deep.valueIncludes('dataLayer', {event: 'purchase'}).table()   // partial object match
tw.deep.keyEquals('window', ['user_id', 'userId']).exclude('gtm').print({depth: 2})
tw.deep.search('utag.data', {key: /^cp\./, value: 'true'})        // key AND value
```

- **Keys:** `keyEquals` is exact. `keyIncludes` matches substrings and ignores case. An array needle means any of these keys.
- **Values:** `valueEquals` is exact (`===` for primitives, deep equality for arrays and objects). `valueIncludes` matches substrings for primitives. For arrays and objects it requires every element or property of the needle (a partial match).
- **Arrays:** `arrays: 'items'` (default) reports matching items, such as `tags[1]`. `'array'` reports the array that holds them, and `'both'` reports both.
- RegExp needles and `(candidate, ctx) => boolean` predicates work everywhere.
- **Results** are an Array of `{path, match, type, key, value, depth}`. Each path can be pasted into the console. Reduce noise with `.exclude()`, `.only()` and `.groups(depth)`. Output with `.print()`, `.table()`, `.toObject()` or `.json()`.
- **Options:** `maxDepth`, `maxNodes`, `maxResults`, `arrays`, `ignore`, `ignoreCase`, `loose` (123 equals "123"), `getters`, `parseJson`, `skipDom` and `name`.

The search is breadth-first, so each object is reported under its shortest path. It skips getters by default because reading them can have side effects; the summary shows how many were skipped. It also skips DOM nodes and other windows.

### Watchers

A watcher records the arguments, a copy of them at call time, and the stack trace each time a function is called. It also logs a collapsed console group. The path does not have to exist yet. Configured watches are hooked at `document-start`, before page scripts run, so pushes made before GTM loads are captured. A function that is replaced later, such as GTM replacing `dataLayer.push` or a new `dataLayer` array, is still recorded.

```js
tw.watch.add('dataLayer.push')                   // save for this site and start now
tw.watch.add('utag.*', {scope: 'global'})        // every method of utag, on all sites
tw.watch.add('fbq', {log: 'silent'})             // record without console output
tw.watch.start('_satellite.track')               // this page view only, not saved
tw.watch.list()                                  // waiting / hooked / stopped, with call counts
tw.watch.calls('dataLayer').from('gtm.js').table()
```

The Tampermonkey menu also lets you add a watch for the current site or for all sites, edit the config as JSON, or show watches and calls.

### Config

The config is stored in Tampermonkey's storage for this script, never in this repository. It lives in your browser profile and survives script updates. View it with `tw.config.get()` and the Tampermonkey menu, or in the script's Storage tab in advanced mode. Changes apply on the next page load.

```js
tw.config.set({
  maxCalls: 1000,                                   // calls kept in memory per page
  global: {watch: ['dataLayer.push'], deep: {arrays: 'items'}},
  sites: {
    'www.example.com': {watch: [{path: 'utag.*', log: 'silent'}, 'fbq']},
    '*.example.nl': {global: false, watch: ['_satellite.track'], deep: {loose: true}},
    'internal.example.org': {enabled: false}       // no watches here
  }
})
tw.config.effective()   // what applies to this page
```

Sites are keyed by hostname. `*.example.com` also matches `example.com`. A site's watches are added to the global ones unless it sets `global: false`, and a site entry for the same path overrides the global one. `deep` sets the default deep-search options; a stored `ignore` list can only hold strings.

Each watch entry is a path or `{path, log, snapshot}`. `log` is `collapsed` (default), `expanded` or `silent`, and `snapshot: false` skips the JSON copy of the arguments.

### Caveats

Hooks replace the property with a getter/setter and the function with a `Proxy`. Calls, `this`, return values, `new` and properties such as `fbq.queue` behave as before, but `fn === originalFn` is false and the property becomes an own accessor. Remove a watch if a site behaves differently with it on. A check every second re-hooks properties that the page redefines; calls made before that check are missed. If a site's Content Security Policy stops Tampermonkey from injecting into the page, watchers cannot see page code.

Open the [local test page](tests/all-sites/twatilities.html) to run the checks in a browser, including a search of the whole `window`. The setup file replaces Tampermonkey storage with made-up test config.
