# Tampermonkey scripts

Personal browser helpers, grouped by website. Each userscript runs independently and needs no build step.

| Website | Script | Purpose |
| --- | --- | --- |
| Tealium iQ | [Publish Guard](scripts/my.tealiumiq.com/publish-guard.user.js) | Check version names and confirm PROD overwrites on Save and Publish. |

## Install or update

Open the linked script and copy the entire file into the Tampermonkey editor. Replace the previous version if installed, save, then reload the matching website.

## Add a script

1. Put the file under the site's hostname in the scripts folder, for example scripts/example.com/copy-links.user.js.
2. Give it a unique name, a stable namespace, a version and a narrow @match rule. Request only the permissions it needs.
3. Add a row above and note any setup or safety considerations. Bump @version when changing an installed script.
4. Run node --check on the file and test it on a safe page. Browser fixtures live in tests under the corresponding hostname.

## Tealium iQ

Green indicates a standard title. For an amber naming warning, type **ALLOW INVALID TITLE** to approve just that action. A checked overwrite box and the word PROD anywhere in the displayed title require **OVERWRITE PROD** separately. PREVIEW has no extra prompt. Blank titles and unreadable settings block recognised actions.

Open the [local test page](tests/my.tealiumiq.com/publish-guard.html) in a browser to exercise the guard with simulated buttons and prompts. It does not contact Tealium.

The guard relies on Tealium's visible controls and click events. It cannot verify the actual deployment environment or protect actions it doesn't recognise. Check the banner and test cancellation on a disposable version after UI changes.
