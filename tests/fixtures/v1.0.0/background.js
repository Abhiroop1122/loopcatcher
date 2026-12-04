// Loopcatcher service worker: opens the side panel and relays keyboard commands.

function enablePanelOnClick() {
  if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
}

chrome.runtime.onInstalled.addListener(enablePanelOnClick);
chrome.runtime.onStartup.addListener(enablePanelOnClick);
enablePanelOnClick();

chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== 'grab-loop') return;
  // Opening must happen synchronously inside the command's user gesture.
  if (tab && tab.windowId !== undefined && chrome.sidePanel && chrome.sidePanel.open) {
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  }
  chrome.runtime.sendMessage({ type: 'command', command: 'grab' }).catch(() => {
    // Panel was not open yet; it will open and the user can grab from there.
  });
});
