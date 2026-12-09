// ==UserScript==
// @name         Tealium iQ - Publish Guard
// @namespace    tealium-publish-guard
// @version      1.4.0
// @description  Validate version names and confirm PROD overwrites on Save and Publish.
// @match        https://my.tealiumiq.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(() => {
    'use strict';

    const debug = false;
    const titleSelector = 'input[data-testid="PublishSlideoutTitle"]';
    const checkboxSelector = 'input[data-testid="OverwriteCurrentVersion"]';
    const footerSelector = '[class*="BasicSlideoutFooter__StyledSlideoutFooterWrap"], [data-testid="undefined-footer"]';
    const primarySelector = '[class*="PrimaryButtonWrapper"] button';
    const actions = new Set(['save', 'publish', 'save / publish', 'save and publish']);
    const format = /^V \d+\.\d+\.\d{3} (?:PROD|PREVIEW|(?:DEV|TEST-READY|TEST-OK) \(([^()]+)\))$/;
    const namingPhrase = 'ALLOW INVALID TITLE';
    const prodPhrase = 'OVERWRITE PROD';
    const unavailable = 'Cannot verify the version title or overwrite setting.';
    const examples = 'Use V 3.1.143 PROD, V 3.1.143 PREVIEW or V 3.1.146 DEV (Short description). TEST-READY and TEST-OK also require a description.';

    function visible(selector) {
        return [...document.querySelectorAll(selector)].filter(element =>
            element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden'
        );
    }

    function readState() {
        const titles = visible(titleSelector);
        const boxes = visible(checkboxSelector);
        const field = titles.length === 1 ? titles[0] : null;
        const box = boxes.length === 1 ? boxes[0] : null;
        const title = field?.value ?? '';
        const match = format.exec(title);
        const valid = !!match && (match[1] === undefined || !!match[1].trim());
        const prod = !!box?.checked && /\bPROD\b/i.test(title);
        let error = '';
        if (!field || !box || box.type !== 'checkbox' || box.indeterminate) error = unavailable;
        else if (!title.trim()) error = 'The version title cannot be empty.';
        return {field, title, valid, prod, error};
    }

    const panel = document.createElement('div');
    panel.id = 'tealium-publish-guard';
    panel.setAttribute('role', 'status');
    panel.setAttribute('aria-live', 'polite');
    panel.style.cssText = 'flex:0 0 auto;padding:10px 16px;font:14px/1.5 system-ui,sans-serif;white-space:pre-line;border-left:4px solid currentColor';
    const style = document.createElement('style');
    style.textContent = [
        'input[data-tiq-guard] {outline:2px solid var(--guard-color)!important;outline-offset:2px}',
        'input[data-tiq-guard="green"] {--guard-color:#16845b}',
        'input[data-tiq-guard="amber"] {--guard-color:#d97706}',
        'input[data-tiq-guard="red"] {--guard-color:#bc202d}'
    ].join('\n');

    let marked;
    function refresh() {
        // The footer label can change while the slideout stays open.
        const footers = visible(footerSelector);
        const footer = footers.length === 1 && visible(titleSelector).length ? footers[0] : null;
        const state = footer && readState();
        if (marked && marked !== state?.field) marked.removeAttribute('data-tiq-guard');
        marked = state?.field;
        if (!footer) {
            panel.remove();
            return;
        }
        if (!style.isConnected) (document.head || document.documentElement).append(style);
        const tone = state.error || state.prod ? 'red' : state.valid ? 'green' : 'amber';
        if (marked && marked.dataset.tiqGuard !== tone) marked.dataset.tiqGuard = tone;
        const messages = [];
        if (state.prod) messages.push('You are overwriting a PROD version. Uncheck overwrite to create a new version.');
        if (state.error) messages.push('Action blocked. ' + state.error);
        else if (!state.valid) messages.push('Non-standard title. You can approve an exception when saving or publishing.\n' + examples);
        else messages.push('Version title is valid.');
        const message = messages.join('\n');
        if (panel.textContent !== message) {
            panel.style.backgroundColor = {red:'#fff1f1', amber:'#fffbeb', green:'#ecfdf5'}[tone];
            panel.style.color = {red:'#961b24', amber:'#92400e', green:'#07583c'}[tone];
            panel.textContent = message;
            if (debug) console.debug('[Tealium Guard]', message);
        }
        if (footer.previousElementSibling !== panel) footer.before(panel);
    }

    function approved(state, action) {
        if (state.error) {
            window.alert('Action blocked. ' + state.error);
            return false;
        }
        const heading = action + '\n\n' + state.title + '\n\n';
        if (!state.valid && window.prompt(heading + 'Non-standard version title.\n' + examples +
            '\n\nType ' + namingPhrase + ' to continue.') !== namingPhrase) return false;
        // Approving a name never approves a PROD overwrite.
        return !state.prod || window.prompt(heading + 'You are overwriting a PROD version.\n\nType ' +
            prodPhrase + ' to continue.') === prodPhrase;
    }

    window.addEventListener('click', event => {
        if (!(event.target instanceof Element)) return;
        const button = event.target.closest(primarySelector);
        if (!button?.closest(footerSelector)) return;
        const action = button.textContent.trim().toLowerCase().replace(/\s+/g, ' ');
        if (!actions.has(action)) return;
        // Avoid unrelated slideouts that use the same footer component.
        if (!visible(titleSelector).length && !visible(checkboxSelector).length) return;
        try {
            if (debug) console.debug('[Tealium Guard] Checking', action);
            if (approved(readState(), action.toUpperCase())) return;
        } catch (error) {
            console.error('[Tealium Guard] Validation failed', error);
        }
        event.preventDefault();
        event.stopImmediatePropagation();
    }, true);

    let pending = false;
    function schedule() {
        if (pending) return;
        pending = true;
        setTimeout(() => {
            pending = false;
            refresh();
        }, 30);
    }
    window.addEventListener('input', schedule, true);
    window.addEventListener('change', schedule, true);
    new MutationObserver(schedule).observe(document, {childList:true, subtree:true});
    // React can update input properties without changing DOM attributes.
    setInterval(() => {
        if (panel.isConnected || document.querySelector(titleSelector)) schedule();
    }, 500);
    schedule();
})();
