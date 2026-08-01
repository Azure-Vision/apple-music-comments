(() => {
  "use strict";

  const STORAGE_KEY = "aftertone.v1";

  chrome.storage.local.get(STORAGE_KEY, (result) => {
    const mappings = result?.[STORAGE_KEY]?.neteaseMappings || {};
    const trackCount = Object.keys(mappings).length;
    document.getElementById("track-count").textContent = String(trackCount);
  });

  document.getElementById("open-music").addEventListener("click", () => {
    chrome.tabs.create({ url: "https://music.apple.com/" });
  });
})();
