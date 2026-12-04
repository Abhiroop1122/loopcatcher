// Loopcatcher service worker: opens the side panel, relays keyboard commands, and keeps the
// content script registered for exactly the sites the user has allowed (nothing at install).

const CS_ID = 'loopcatcher';
const CS_FILES = ['content/dropouts.js', 'content/content.js'];

// The toolbar icon opens the panel from our own click handler (not openPanelOnActionClick):
// only a click the extension receives grants activeTab, which lets Loopcatcher hear that tab
// without any site-wide permission.
function enablePanelOnClick() {
  if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
  }
}

/** Must run synchronously inside the click / shortcut (Chrome requires a user gesture). */
function openPanel(tab) {
  if (tab && tab.windowId !== undefined && chrome.sidePanel && chrome.sidePanel.open) {
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  } else if (globalThis.browser && browser.sidebarAction && browser.sidebarAction.open) {
    browser.sidebarAction.open().catch(() => {}); // Firefox build
  }
}

function tellPanel(msg) {
  chrome.runtime.sendMessage(msg).catch(() => { /* panel not open yet: it reads the tab itself */ });
}

// Every open Loopcatcher page hears these: each one checks the window / tab is its own.
chrome.action.onClicked.addListener((tab) => {
  openPanel(tab);
  if (tab) tellPanel({ type: 'activate', tabId: tab.id, windowId: tab.windowId });
});

/** Registers the content script on every allowed site (all frames, so embedded players work).
 *  Calls are queued: two at once (install + a permission change) would both try to register. */
let syncChain = Promise.resolve();
function syncContentScripts() {
  const run = syncChain.then(syncNow, syncNow);
  syncChain = run.catch(() => {});
  return run;
}
async function syncNow() {
  const { origins = [] } = await chrome.permissions.getAll();
  const matches = origins.filter((o) => o === '<all_urls>' || /^(https?|\*):\/\//.test(o));
  let existing = [];
  try { existing = await chrome.scripting.getRegisteredContentScripts({ ids: [CS_ID] }); } catch (e) { existing = []; }
  if (!matches.length) {
    if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: [CS_ID] }).catch(() => {});
    return [];
  }
  const def = { id: CS_ID, matches, js: CS_FILES, runAt: 'document_idle', allFrames: true };
  const apply = async (d) => (existing.length ? chrome.scripting.updateContentScripts([d]) : chrome.scripting.registerContentScripts([d]));
  try { await apply({ ...def, persistAcrossSessions: true }); } catch (e) { await apply(def); } // Firefox: session-only
  return matches;
}

chrome.runtime.onInstalled.addListener(() => { enablePanelOnClick(); syncContentScripts(); });
chrome.runtime.onStartup.addListener(() => { enablePanelOnClick(); syncContentScripts(); });
chrome.permissions.onAdded.addListener(() => { syncContentScripts(); });
chrome.permissions.onRemoved.addListener(() => { syncContentScripts(); });
enablePanelOnClick();

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m && m.type === 'sync-sites') { syncContentScripts().then(reply, () => reply([])); return true; }
  return false;
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== 'grab-loop') return;
  openPanel(tab);
  if (!tab) return;
  tellPanel({ type: 'activate', tabId: tab.id, windowId: tab.windowId });
  tellPanel({ type: 'command', command: 'grab', tabId: tab.id, windowId: tab.windowId });
});
