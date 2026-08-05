(() => {
  "use strict";

  if (window.__AFTERTONE_LOADED__) return;
  window.__AFTERTONE_LOADED__ = true;

  const STORAGE_KEY = "aftertone.v1";
  const POLL_INTERVAL = 900;
  const MATCHER_VERSION = 3;
  const rootId = "aftertone-extension-root";

  const state = {
    open: true,
    track: null,
    threads: {},
    profile: { nickname: "无名听众" },
    sort: "hot",
    replyingTo: null,
    composer: "",
    stampEnabled: true,
    neteaseMappings: {},
    netease: {
      status: "idle",
      mapping: null,
      candidates: [],
      hotComments: [],
      comments: [],
      total: 0,
      more: false,
      loadingMore: false,
      refreshing: false,
      error: ""
    },
    ready: false
  };

  let host;
  let shadow;
  let pollTimer;
  let saveTimer;
  let neteaseRequestToken = 0;
  let panelHasMounted = false;
  let lastRenderOpen = null;
  let lastRenderedTrackKey = "";
  let lastRenderedTrackSignature = "";
  let lastNeteaseBodyKey = "";
  const avatarDataCache = new Map();
  const avatarLoads = new Map();
  let traditionalToSimplified = null;
  try {
    traditionalToSimplified = globalThis.OpenCC?.Converter({ from: "t", to: "cn" }) || null;
  } catch {
    traditionalToSimplified = null;
  }

  const icons = {
    note: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V5.6l10-2.1v12.1"/><circle cx="6" cy="18" r="3"/><circle cx="16" cy="15.6" r="3"/></svg>`,
    close: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"/></svg>`,
    heart: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.8 5.8a5.5 5.5 0 0 0-7.8 0L12 6.9l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 22l8.8-8.4a5.5 5.5 0 0 0 0-7.8Z"/></svg>`,
    reply: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 17 4 12l5-5v3h5a6 6 0 0 1 6 6v2a7 7 0 0 0-6-4H9v3Z"/></svg>`,
    clock: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`,
    send: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 4 17 8-17 8 3-8-3-8Z"/><path d="M7 12h14"/></svg>`,
    edit: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 20 4.2-1 10.9-10.9a2.2 2.2 0 0 0-3.2-3.2L5 15.8 4 20Z"/><path d="m14.8 6 3.2 3.2"/></svg>`,
    trash: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5"/></svg>`,
    chevron: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 10 4 4 4-4"/></svg>`,
    refresh: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 7v5h-5"/><path d="M19 12a7 7 0 1 0-2 5"/></svg>`,
    external: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 5h5v5M19 5l-9 9"/><path d="M18 13v6H5V6h6"/></svg>`,
    cloud: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 17h9a4 4 0 0 0 .7-7.9A6 6 0 0 0 6.2 8 4.5 4.5 0 0 0 8 17Z"/><circle cx="12" cy="12.5" r="2.4"/><path d="M12 10.1v4.8"/></svg>`
  };

  function storageGet(key) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(key, (result) => resolve(result?.[key]));
      } catch {
        resolve(undefined);
      }
    });
  }

  function storageSet(value) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.set({ [STORAGE_KEY]: value }, resolve);
      } catch {
        resolve();
      }
    });
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      storageSet({
        threads: state.threads,
        profile: state.profile,
        open: state.open,
        sort: state.sort,
        stampEnabled: state.stampEnabled,
        neteaseMappings: state.neteaseMappings
      });
    }, 120);
  }

  function escapeHtml(value = "") {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function cleanText(value = "") {
    return String(value).replace(/\s+/g, " ").trim();
  }

  function uniqueTexts(elements) {
    return [...new Set([...elements].map((el) => cleanText(el.textContent)).filter(Boolean))];
  }

  function normalizeKeyPart(value = "") {
    return cleanText(value)
      .normalize("NFKC")
      .toLocaleLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80);
  }

  function uniqueCleanTexts(values = []) {
    return [...new Set(values.map(cleanText).filter(Boolean))];
  }

  function toSimplifiedChinese(value = "") {
    const text = cleanText(value);
    if (!text || !traditionalToSimplified) return text;
    try {
      return cleanText(traditionalToSimplified(text));
    } catch {
      return text;
    }
  }

  function hasHan(value = "") {
    return /\p{Script=Han}/u.test(String(value));
  }

  function stripReleaseSuffix(value = "") {
    return cleanText(value)
      .replace(/(?:\s*[-–—·]\s*|\s+)(single|ep|album|单曲|單曲|专辑|專輯|迷你专辑|迷你專輯)\s*$/iu, "")
      .trim();
  }

  function appleArtworkFingerprint(value = "") {
    try {
      const url = new URL(value, location.href);
      return url.pathname.replace(/\/[^/]+(?:\?.*)?$/, "").replace(/\/$/, "");
    } catch {
      return String(value).replace(/\/[^/]+$/, "");
    }
  }

  function appleAlbumSlug(link) {
    try {
      const url = new URL(link?.href || "", location.href);
      const match = url.pathname.match(/\/album\/([^/]+)\/\d+/i);
      if (!match) return "";
      return cleanText(decodeURIComponent(match[1]).replace(/[-_]+/g, " "));
    } catch {
      return "";
    }
  }

  function localizedAliasesForTrack({ title, artist, album, artwork }) {
    const titleAliases = [];
    const albumAliases = [];
    const currentArtwork = appleArtworkFingerprint(artwork);
    const relevantContainers = new Set();

    const addReleaseName = (value, promoteToTitle = false) => {
      const label = cleanText(value);
      if (!label) return;
      const base = stripReleaseSuffix(label);
      if (!base || base === artist) return;
      albumAliases.push(base);
      if (promoteToTitle || /(?:\bsingle\b|单曲|單曲)/iu.test(label)) titleAliases.push(base);
    };

    document.querySelectorAll('a[href*="/album/"]').forEach((link) => {
      const label = cleanText(link.textContent);
      const slug = appleAlbumSlug(link);
      const sameVisibleAlbum = label && textSimilarity(stripReleaseSuffix(label), stripReleaseSuffix(album)) >= 0.86;
      const singleRelease = /(?:\bsingle\b|单曲|單曲)/iu.test(`${label} ${slug}`);
      if (sameVisibleAlbum && slug) addReleaseName(slug, singleRelease);
    });

    if (currentArtwork) {
      document.querySelectorAll("img").forEach((image) => {
        const source = image.currentSrc || image.src || "";
        if (appleArtworkFingerprint(source) !== currentArtwork) return;
        const container = image.closest('[data-testid="grid-item"], [data-testid="track-list-item"], [data-testid="song-header-page"], article, li, section');
        if (container) relevantContainers.add(container);
      });
    }

    relevantContainers.forEach((container) => {
      const selectors = 'a, h1, h2, h3, [data-testid*="title"], [aria-label]';
      container.querySelectorAll(selectors).forEach((element) => {
        const values = [cleanText(element.textContent), cleanText(element.getAttribute("aria-label"))];
        values.forEach((value) => {
          if (!value || value.length > 120 || !hasHan(value)) return;
          const firstPart = value.split(/[,，]/u)[0];
          const singleRelease = /(?:\bsingle\b|单曲|單曲)/iu.test(firstPart);
          if (singleRelease) addReleaseName(firstPart, true);
        });
        if (element.matches('a[href*="/album/"]')) {
          const slug = appleAlbumSlug(element);
          if (slug) addReleaseName(slug, /(?:\bsingle\b|单曲|單曲)/iu.test(slug));
        }
      });
    });

    const simplifiedTitles = titleAliases.map(toSimplifiedChinese);
    const simplifiedAlbums = albumAliases.map(toSimplifiedChinese);
    return {
      titleAliases: uniqueCleanTexts([
        ...simplifiedTitles.filter(hasHan),
        title,
        ...titleAliases
      ]),
      albumAliases: uniqueCleanTexts([
        ...simplifiedAlbums.filter(hasHan),
        album,
        ...albumAliases
      ])
    };
  }

  function songIdFromUrl(url = "") {
    try {
      const parsed = new URL(String(url || ""), location.href);
      const queryId = parsed.searchParams.get("i");
      if (/^\d+$/.test(queryId || "")) return queryId;
      const match = parsed.pathname.match(/\/song\/[^/?#]+\/(\d+)/i);
      return match?.[1] || "";
    } catch {
      const match = String(url).match(/\/song\/[^/?#]+\/(\d+)/i);
      return match?.[1] || "";
    }
  }

  function captureTrack() {
    const player = document.querySelector('[data-testid="player-lcd"]');
    if (!player) return null;

    const metadata = player.querySelector('[data-testid="lcd-metadata"]') || player;
    const marquees = [...metadata.querySelectorAll('[data-testid="marquee-text-container"]')];
    const titleParts = marquees[0]
      ? uniqueTexts(marquees[0].querySelectorAll('[data-testid="marquee-text-item"]'))
      : [];
    const title = titleParts[0] || "";
    if (!title) return null;

    const metadataButtons = uniqueTexts(metadata.querySelectorAll("button"));
    const secondaryParts = marquees[1]
      ? uniqueTexts(marquees[1].querySelectorAll('[data-testid="marquee-text-item"], button'))
      : [];
    const artist = metadataButtons[0] || secondaryParts[0] || "未知艺术家";
    const album = metadataButtons[1] || secondaryParts.find((part) => part !== artist) || "";

    const rows = [...document.querySelectorAll('[data-testid="track-list-item"]')];
    const playingRow = rows.find((row) => {
      const bars = row.querySelector('[data-testid="playback-bars"]');
      return bars && (bars.classList.contains("playing") || row.classList.contains("is-playing"));
    });
    const songLink = playingRow?.querySelector('a[href*="/song/"], a[href*="?i="]');
    const songUrl = songLink?.href || (songIdFromUrl(location.href) ? location.href : "");
    const appleSongId = songIdFromUrl(songUrl);
    const audio = document.querySelector("audio");
    const artwork = player.querySelector('[data-testid="player-lcd-artwork"] img, img')?.currentSrc ||
      player.querySelector('[data-testid="player-lcd-artwork"] img, img')?.src || "";
    const fallbackKey = [title, artist, album].map(normalizeKeyPart).filter(Boolean).join("::");

    const localizedAliases = localizedAliasesForTrack({ title, artist, album, artwork });

    return {
      key: appleSongId ? `apple:${appleSongId}` : `meta:${fallbackKey}`,
      appleSongId,
      title,
      artist,
      album,
      titleAliases: localizedAliases.titleAliases,
      albumAliases: localizedAliases.albumAliases,
      artistAliases: [],
      artwork,
      url: songUrl,
      currentTime: Number.isFinite(audio?.currentTime) ? audio.currentTime : 0,
      duration: Number.isFinite(audio?.duration) ? audio.duration : 0,
      playing: audio ? !audio.paused : false
    };
  }

  function formatTime(seconds) {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const minutes = Math.floor(total / 60);
    return `${String(minutes).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
  }

  function relativeTime(timestamp) {
    const seconds = Math.round((Number(timestamp) - Date.now()) / 1000);
    const formatter = new Intl.RelativeTimeFormat("zh-CN", { numeric: "auto" });
    if (Math.abs(seconds) < 60) return formatter.format(seconds, "second");
    const minutes = Math.round(seconds / 60);
    if (Math.abs(minutes) < 60) return formatter.format(minutes, "minute");
    const hours = Math.round(minutes / 60);
    if (Math.abs(hours) < 24) return formatter.format(hours, "hour");
    const days = Math.round(hours / 24);
    if (Math.abs(days) < 30) return formatter.format(days, "day");
    return new Date(timestamp).toLocaleDateString("zh-CN", { month: "short", day: "numeric" });
  }

  function avatarText(name) {
    const text = cleanText(name);
    return escapeHtml((text.match(/[\p{L}\p{N}]/u)?.[0] || "听").toLocaleUpperCase());
  }

  function runtimeMessage(payload) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(payload, (response) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          resolve(response);
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  async function enrichTrackWithAppleMetadata(track) {
    if (!track?.appleSongId) return track;
    try {
      const response = await runtimeMessage({ type: "apple.localized", trackId: track.appleSongId });
      if (!response?.ok) return track;
      track.titleAliases = uniqueCleanTexts([
        ...(response.titleAliases || []).map(toSimplifiedChinese),
        ...(track.titleAliases || []),
        ...(response.titleAliases || [])
      ]);
      track.albumAliases = uniqueCleanTexts([
        ...(response.albumAliases || []).map(toSimplifiedChinese),
        ...(track.albumAliases || []),
        ...(response.albumAliases || [])
      ]);
      track.artistAliases = uniqueCleanTexts([
        ...(response.artistAliases || []).map(toSimplifiedChinese),
        ...(track.artistAliases || []),
        ...(response.artistAliases || [])
      ]);
    } catch {
      // Regional Apple metadata is an optional matching signal.
    }
    return track;
  }

  function cacheAvatar(url, dataUrl) {
    if (avatarDataCache.size >= 120) {
      avatarDataCache.delete(avatarDataCache.keys().next().value);
    }
    avatarDataCache.set(url, dataUrl || "");
  }

  function loadAvatarData(url) {
    if (!url) return Promise.resolve("");
    if (avatarDataCache.has(url)) return Promise.resolve(avatarDataCache.get(url));
    if (avatarLoads.has(url)) return avatarLoads.get(url);

    const request = runtimeMessage({ type: "netease.avatar", url })
      .then((response) => {
        const dataUrl = response?.ok && String(response.dataUrl || "").startsWith("data:image/")
          ? response.dataUrl
          : "";
        cacheAvatar(url, dataUrl);
        return dataUrl;
      })
      .catch(() => {
        cacheAvatar(url, "");
        return "";
      })
      .finally(() => avatarLoads.delete(url));
    avatarLoads.set(url, request);
    return request;
  }

  function setAvatarImage(node, url, dataUrl) {
    if (!node?.isConnected || node.dataset.avatarUrl !== url || !dataUrl) return;
    const image = document.createElement("img");
    image.src = dataUrl;
    image.alt = "";
    image.decoding = "async";
    image.loading = "lazy";
    node.replaceChildren(image);
    node.classList.add("has-image");
  }

  function hydrateNeteaseAvatars() {
    if (!shadow) return;
    const nodes = [...shadow.querySelectorAll(".amc-avatar--netease[data-avatar-url]")];
    const groups = new Map();
    nodes.forEach((node) => {
      const url = node.dataset.avatarUrl || "";
      if (!url) return;
      if (!groups.has(url)) groups.set(url, []);
      groups.get(url).push(node);
    });
    groups.forEach((matchingNodes, url) => {
      loadAvatarData(url).then((dataUrl) => matchingNodes.forEach((node) => setAvatarImage(node, url, dataUrl)));
    });
  }

  function matchText(value = "") {
    return cleanText(value)
      .normalize("NFKC")
      .toLocaleLowerCase()
      .replace(/\b(feat|ft|featuring|remaster(?:ed)?|version|edit|single|album)\b/gi, " ")
      .replace(/[^\p{L}\p{N}]+/gu, "")
      .trim();
  }

  function stripTitleQualifier(value = "") {
    return cleanText(value)
      .replace(/\s*[\[(（【][^\])）】]{1,120}[\])）】]\s*$/u, "")
      .replace(/\s*[-–—]\s*(?:instrumental|伴奏|纯音乐|純音樂|karaoke)\s*$/iu, "")
      .trim();
  }

  function titleVariants(values = []) {
    return uniqueCleanTexts(values.flatMap((value) => [value, stripTitleQualifier(value)]));
  }

  function textSimilarity(left, right) {
    const a = matchText(left);
    const b = matchText(right);
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (a.includes(b) || b.includes(a)) return Math.min(a.length, b.length) / Math.max(a.length, b.length) * 0.9;
    const aChars = new Set([...a]);
    const bChars = new Set([...b]);
    const intersection = [...aChars].filter((char) => bChars.has(char)).length;
    const union = new Set([...aChars, ...bChars]).size;
    return union ? intersection / union : 0;
  }

  function scoreNeteaseSong(song, track) {
    const titleNames = titleVariants([song.name, ...(song.aliases || [])]);
    const artistNames = (song.artists || []).flatMap((artist) => [artist.name, ...(artist.aliases || [])]);
    const trackTitles = titleVariants([track.title, ...(track.titleAliases || [])]);
    const trackArtists = uniqueCleanTexts([track.artist, ...(track.artistAliases || [])]);
    const trackAlbums = uniqueCleanTexts([track.album, ...(track.albumAliases || [])]);
    const titleScore = Math.max(0, ...trackTitles.flatMap((source) => titleNames.map((name) => textSimilarity(source, name))));
    const artistScore = Math.max(0, ...trackArtists.flatMap((source) => artistNames.map((name) => textSimilarity(source, name))));
    const albumScore = Math.max(0, ...trackAlbums.map((name) => textSimilarity(name, song.album)));
    const sourceDuration = Number(track.duration || 0);
    const targetDuration = Number(song.duration || 0) / 1000;
    const durationScore = sourceDuration > 100 && targetDuration > 0
      ? Math.max(0, 1 - Math.abs(sourceDuration - targetDuration) / 20)
      : 0.5;
    const localizedTitles = trackTitles.filter((name) => matchText(name) !== matchText(track.title));
    const localizedExact = localizedTitles.some((source) => titleNames.some((name) => matchText(source) === matchText(name))) ? 1 : 0;
    return Math.min(1, titleScore * 0.58 + artistScore * 0.24 + albumScore * 0.06 + durationScore * 0.12 + localizedExact * 0.06);
  }

  function searchQueriesForTrack(track) {
    const titles = titleVariants([...(track.titleAliases || []), track.title]);
    const simplifiedChinese = titles
      .map(toSimplifiedChinese)
      .filter(hasHan);
    const orderedTitles = uniqueCleanTexts([...simplifiedChinese, track.title, ...titles]);
    const localizedArtists = uniqueCleanTexts([...(track.artistAliases || []), track.artist])
      .map(toSimplifiedChinese)
      .filter(hasHan);
    const searchArtist = localizedArtists[0] || track.artist;
    return orderedTitles.slice(0, 3).map((name) => cleanText(`${name} ${searchArtist}`));
  }

  function trackSignature(track) {
    return [track?.title, track?.artist, track?.album]
      .map(matchText)
      .filter(Boolean)
      .join("::");
  }

  function mappingMatchesTrack(mapping, track) {
    if (!mapping || !track) return false;
    const signature = trackSignature(track);
    if (mapping.appleTrackSignature && mapping.appleTrackSignature !== signature) return false;
    if (mapping.confirmed) return true;
    return scoreNeteaseSong(mapping, track) >= 0.72;
  }

  function mappingForTrack(song, track, confirmed) {
    return {
      ...song,
      confirmed,
      matcherVersion: MATCHER_VERSION,
      appleTrackSignature: trackSignature(track)
    };
  }

  function resetNetease(status = "idle") {
    neteaseRequestToken += 1;
    state.netease = {
      status,
      mapping: null,
      candidates: [],
      hotComments: [],
      comments: [],
      total: 0,
      more: false,
      loadingMore: false,
      refreshing: false,
      error: ""
    };
  }

  async function fetchNeteaseComments(mapping, { append = false, preserveLoading = false } = {}) {
    if (!state.track || !mapping?.id) return;
    const requestTrackKey = state.track.key;
    const token = ++neteaseRequestToken;
    const existing = state.netease;
    const backgroundRefresh = !append &&
      existing.status === "ready" &&
      existing.mapping?.id === mapping.id &&
      Boolean(existing.hotComments.length || existing.comments.length);
    state.netease = {
      ...existing,
      status: backgroundRefresh ? "ready" : (append ? existing.status : "loading-comments"),
      mapping,
      loadingMore: append,
      refreshing: backgroundRefresh,
      error: ""
    };
    if (!preserveLoading || backgroundRefresh) render();

    try {
      const offset = append ? existing.comments.length : 0;
      const response = await runtimeMessage({
        type: "netease.comments",
        songId: mapping.id,
        offset,
        limit: 20
      });
      if (token !== neteaseRequestToken || state.track?.key !== requestTrackKey) return;
      if (!response?.ok) throw new Error(response?.error || "网易云评论读取失败");
      state.netease = {
        status: "ready",
        mapping,
        candidates: existing.candidates || [],
        hotComments: append ? existing.hotComments : (response.hotComments || []),
        comments: append ? [...existing.comments, ...(response.comments || [])] : (response.comments || []),
        total: Number(response.total || 0),
        more: Boolean(response.more),
        loadingMore: false,
        refreshing: false,
        error: ""
      };
      render();
    } catch (error) {
      if (token !== neteaseRequestToken || state.track?.key !== requestTrackKey) return;
      const message = error?.message || "网易云评论读取失败";
      state.netease = backgroundRefresh
        ? {
            ...state.netease,
            status: "ready",
            loadingMore: false,
            refreshing: false,
            error: message
          }
        : {
            ...state.netease,
            status: "error",
            loadingMore: false,
            refreshing: false,
            error: message
          };
      render();
    }
  }

  async function findNeteaseSong(track, { forceChoice = false } = {}) {
    if (!track) return;
    const requestTrackKey = track.key;
    await enrichTrackWithAppleMetadata(track);
    if (state.track?.key !== requestTrackKey) return;
    let savedMapping = state.neteaseMappings[track.key];
    if (savedMapping && !savedMapping.confirmed && savedMapping.matcherVersion !== MATCHER_VERSION) {
      delete state.neteaseMappings[track.key];
      savedMapping = null;
      scheduleSave();
    }
    if (savedMapping && !mappingMatchesTrack(savedMapping, track)) {
      delete state.neteaseMappings[track.key];
      savedMapping = null;
      scheduleSave();
    }
    if (savedMapping && !forceChoice) {
      await fetchNeteaseComments(savedMapping, { preserveLoading: state.netease.status === "searching" });
      return;
    }

    const token = ++neteaseRequestToken;
    const alreadySearching = state.netease.status === "searching" && !forceChoice;
    state.netease = {
      status: "searching",
      mapping: savedMapping || null,
      candidates: [],
      hotComments: [],
      comments: [],
      total: 0,
      more: false,
      loadingMore: false,
      refreshing: false,
      error: ""
    };
    if (!alreadySearching) render();

    try {
      const queries = searchQueriesForTrack(track);
      const responses = await Promise.all(queries.map(async (query, queryIndex) => {
        try {
          const response = await runtimeMessage({ type: "netease.search", query });
          if (!response?.ok) throw new Error(response?.error || "网易云歌曲搜索失败");
          return { ok: true, query, queryIndex, songs: response.songs || [] };
        } catch (error) {
          return { ok: false, query, queryIndex, error };
        }
      }));
      if (token !== neteaseRequestToken || state.track?.key !== requestTrackKey) return;
      const successful = responses.filter((response) => response.ok);
      if (!successful.length) throw successful[0]?.error || responses[0]?.error || new Error("网易云歌曲搜索失败");

      const mergedSongs = new Map();
      successful.forEach((response) => response.songs.forEach((song, rank) => {
        const existing = mergedSongs.get(song.id);
        const searchEvidence = Math.max(0, 0.035 - response.queryIndex * 0.004 - rank * 0.003);
        if (!existing) {
          mergedSongs.set(song.id, { ...song, searchEvidence });
          return;
        }
        existing.searchEvidence = Math.max(existing.searchEvidence || 0, searchEvidence);
      }));

      const candidates = [...mergedSongs.values()]
        .map((song) => ({ ...song, score: Math.min(1, scoreNeteaseSong(song, track) + (song.searchEvidence || 0)) }))
        .sort((a, b) => b.score - a.score);
      const top = candidates[0];

      if (!forceChoice && top && top.score >= 0.72) {
        state.neteaseMappings[track.key] = mappingForTrack(top, track, false);
        scheduleSave();
        await fetchNeteaseComments(state.neteaseMappings[track.key], { preserveLoading: true });
        return;
      }

      state.netease = {
        ...state.netease,
        status: "choose-match",
        refreshing: false,
        candidates,
        mapping: savedMapping || null
      };
      render();
    } catch (error) {
      if (token !== neteaseRequestToken || state.track?.key !== requestTrackKey) return;
      state.netease = {
        ...state.netease,
        status: "error",
        refreshing: false,
        error: error?.message || "网易云歌曲搜索失败"
      };
      render();
    }
  }

  function chooseNeteaseSong(songId) {
    if (!state.track) return;
    const song = state.netease.candidates.find((candidate) => candidate.id === String(songId));
    if (!song) return;
    state.neteaseMappings[state.track.key] = mappingForTrack(song, state.track, true);
    scheduleSave();
    fetchNeteaseComments(state.neteaseMappings[state.track.key]);
  }

  function formatNeteaseDate(comment) {
    if (comment.timeLabel) return comment.timeLabel;
    if (!comment.time) return "";
    return new Date(comment.time).toLocaleDateString("zh-CN", { year: "numeric", month: "short", day: "numeric" });
  }

  function currentComments() {
    if (!state.track) return [];
    return state.threads[state.track.key]?.comments || [];
  }

  function currentThread() {
    if (!state.track) return null;
    if (!state.threads[state.track.key]) {
      state.threads[state.track.key] = {
        track: { ...state.track, currentTime: 0, duration: 0, playing: false },
        comments: []
      };
    }
    return state.threads[state.track.key];
  }

  function sortedRoots(comments) {
    const roots = comments.filter((comment) => !comment.parentId);
    if (state.sort === "new") return roots.sort((a, b) => b.createdAt - a.createdAt);
    if (state.sort === "timeline") {
      return roots.sort((a, b) => {
        if (a.time == null && b.time == null) return b.createdAt - a.createdAt;
        if (a.time == null) return 1;
        if (b.time == null) return -1;
        return a.time - b.time;
      });
    }
    return roots.sort((a, b) => (b.likes - a.likes) || (b.createdAt - a.createdAt));
  }

  function renderComment(comment, comments, isReply = false) {
    const replies = isReply
      ? []
      : comments.filter((candidate) => candidate.parentId === comment.id).sort((a, b) => a.createdAt - b.createdAt);
    const likedClass = comment.liked ? " is-liked" : "";
    const own = comment.localAuthor !== false;
    const replyContext = comment.replyToName
      ? `<span class="amc-reply-context">回复 ${escapeHtml(comment.replyToName)}</span>`
      : "";

    return `
      <article class="amc-comment${isReply ? " amc-comment--reply" : ""}" data-comment-id="${escapeHtml(comment.id)}">
        <div class="amc-avatar">${avatarText(comment.author)}</div>
        <div class="amc-comment-body">
          <div class="amc-comment-meta">
            <span class="amc-author">${escapeHtml(comment.author)}</span>
            ${replyContext}
            <time>${relativeTime(comment.createdAt)}</time>
          </div>
          <p>${escapeHtml(comment.text).replaceAll("\n", "<br>")}</p>
          <div class="amc-comment-actions">
            ${comment.time == null ? "" : `
              <button class="amc-timecode" data-action="seek" data-time="${comment.time}" title="跳到 ${formatTime(comment.time)}">
                ${icons.clock}<span>${formatTime(comment.time)}</span>
              </button>`}
            <button class="amc-action-button${likedClass}" data-action="like" data-id="${escapeHtml(comment.id)}" title="${comment.liked ? "取消赞" : "赞"}">
              ${icons.heart}<span>${comment.likes || 0}</span>
            </button>
            <button class="amc-action-button" data-action="reply" data-id="${escapeHtml(comment.id)}" title="回复">
              ${icons.reply}<span>回复</span>
            </button>
            ${own ? `<button class="amc-action-button amc-delete" data-action="delete" data-id="${escapeHtml(comment.id)}" title="删除">${icons.trash}</button>` : ""}
          </div>
          ${replies.length ? `<div class="amc-replies">${replies.map((reply) => renderComment(reply, comments, true)).join("")}</div>` : ""}
        </div>
      </article>`;
  }

  function renderComposer() {
    const replyingComment = currentComments().find((comment) => comment.id === state.replyingTo);
    return `
      <section class="amc-composer ${replyingComment ? "is-replying" : ""}">
        ${replyingComment ? `
          <div class="amc-reply-banner">
            <span>回复 <strong>${escapeHtml(replyingComment.author)}</strong></span>
            <button data-action="cancel-reply" aria-label="取消回复">${icons.close}</button>
          </div>` : ""}
        <div class="amc-composer-row">
          <div class="amc-avatar amc-avatar--self">${avatarText(state.profile.nickname)}</div>
          <textarea rows="2" maxlength="500" placeholder="说说你听见了什么…" aria-label="评论内容">${escapeHtml(state.composer)}</textarea>
        </div>
        <div class="amc-composer-footer">
          <div class="amc-composer-tools">
            <button class="amc-name-button" data-action="edit-name" title="修改昵称">
              <span>${escapeHtml(state.profile.nickname)}</span>${icons.edit}
            </button>
            <button class="amc-stamp-button${state.stampEnabled ? " is-active" : ""}" data-action="toggle-stamp" title="${state.stampEnabled ? "移除时间点" : "附上当前时间"}">
              ${icons.clock}<span class="amc-now-time">${formatTime(state.track?.currentTime)}</span>
            </button>
          </div>
          <button class="amc-submit" data-action="submit">
            <span>${replyingComment ? "回复" : "发布"}</span>${icons.send}
          </button>
        </div>
      </section>`;
  }

  function renderNeteaseComment(comment) {
    const reply = comment.replyTo
      ? `<div class="amc-net-reply"><strong>@${escapeHtml(comment.replyTo.author)}</strong><span>${escapeHtml(comment.replyTo.content)}</span></div>`
      : "";
    const avatarUrl = cleanText(comment.avatar);
    const avatarData = avatarUrl ? avatarDataCache.get(avatarUrl) : "";
    const avatarMarkup = avatarData
      ? `<img src="${escapeHtml(avatarData)}" alt="" loading="lazy" decoding="async">`
      : avatarText(comment.author);
    return `
      <article class="amc-comment amc-net-comment" data-netease-comment-id="${escapeHtml(comment.id)}">
        <div class="amc-avatar amc-avatar--netease${avatarData ? " has-image" : ""}"${avatarUrl ? ` data-avatar-url="${escapeHtml(avatarUrl)}"` : ""}>${avatarMarkup}</div>
        <div class="amc-comment-body">
          <div class="amc-comment-meta">
            <span class="amc-author">${escapeHtml(comment.author)}</span>
            ${comment.location ? `<span class="amc-net-location">${escapeHtml(comment.location)}</span>` : ""}
            <time>${escapeHtml(formatNeteaseDate(comment))}</time>
          </div>
          ${reply}
          <p>${escapeHtml(comment.content).replaceAll("\n", "<br>")}</p>
          <div class="amc-comment-actions">
            <span class="amc-net-likes" title="网易云点赞数">${icons.heart}<span>${comment.likedCount || 0}</span></span>
            <span class="amc-net-origin">来自网易云音乐</span>
          </div>
        </div>
      </article>`;
  }

  function renderNeteaseCandidate(song) {
    const artists = song.artists?.map((artist) => artist.name).filter(Boolean).join(" / ") || "未知歌手";
    const duration = song.duration ? formatTime(song.duration / 1000) : "";
    const score = Math.round((song.score || 0) * 100);
    return `
      <button class="amc-candidate" data-action="choose-netease" data-song-id="${escapeHtml(song.id)}">
        <span class="amc-candidate-mark">${icons.cloud}</span>
        <span class="amc-candidate-copy">
          <strong>${escapeHtml(song.name)}</strong>
          <small>${escapeHtml(artists)}${song.album ? ` · ${escapeHtml(song.album)}` : ""}</small>
        </span>
        <span class="amc-candidate-side"><em>${score}%</em>${duration ? `<small>${duration}</small>` : ""}</span>
      </button>`;
  }

  function displayedNeteaseComments() {
    const netease = state.netease;
    if (state.sort !== "hot") return netease.comments;
    const seen = new Set();
    return [...netease.hotComments, ...netease.comments]
      .filter((comment) => {
        const key = comment.id || `${comment.author}:${comment.time}:${comment.content}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((left, right) => Number(right.likedCount || 0) - Number(left.likedCount || 0));
  }

  function renderNeteaseBody() {
    const netease = state.netease;
    if (["idle", "searching", "loading-comments"].includes(netease.status)) {
      const label = netease.status === "searching" ? "正在匹配网易云歌曲" : "正在读取真实评论";
      return `
        <div class="amc-net-loading">
          <div class="amc-net-pulse">${icons.cloud}</div>
          <strong>${label}</strong>
          <span>歌名、艺术家与版本正在交叉核验</span>
          <div class="amc-skeleton"><i></i><i></i><i></i></div>
        </div>`;
    }

    if (netease.status === "error") {
      return `
        <div class="amc-net-state">
          <span class="amc-net-state-icon">!</span>
          <h3>暂时没读到网易云评论</h3>
          <p>${escapeHtml(netease.error)}</p>
          <button data-action="refresh-netease">${icons.refresh}<span>重新读取</span></button>
        </div>`;
    }

    if (netease.status === "choose-match") {
      const candidates = netease.candidates.slice(0, 6);
      return `
        <div class="amc-match-picker">
          <div class="amc-match-intro">
            <span>${icons.cloud}</span>
            <div><strong>确认网易云中的对应歌曲</strong><small>避免把相似版本的评论混进来</small></div>
          </div>
          ${candidates.length
            ? `<div class="amc-candidates">${candidates.map(renderNeteaseCandidate).join("")}</div>`
            : `<div class="amc-no-match"><h3>网易云没有搜到候选</h3><p>可能是地区曲库、译名或版本差异。</p></div>`}
          <a class="amc-search-link" href="https://music.163.com/#/search/m/?s=${encodeURIComponent(`${state.track.title} ${state.track.artist}`)}&type=1" target="_blank" rel="noreferrer">
            在网易云手动搜索 ${icons.external}
          </a>
        </div>`;
    }

    const source = netease.mapping;
    const sourceUrl = source?.url || `https://music.163.com/#/song?id=${source?.id || ""}`;
    const comments = displayedNeteaseComments();

    return `
      <div class="amc-source-card">
        <span class="amc-source-logo">${icons.cloud}</span>
        <div>
          <strong>${escapeHtml(source?.name || state.track.title)}</strong>
          <small>${escapeHtml(source?.artists?.map((artist) => artist.name).join(" / ") || state.track.artist)} · ${source?.confirmed ? "手动选择" : "TOP 1 自动匹配"} · 网易云 song ${escapeHtml(source?.id || "")}</small>
        </div>
        <button data-action="change-netease" title="切换网易云版本">切换</button>
        <a href="${escapeHtml(sourceUrl)}" target="_blank" rel="noreferrer" title="在网易云打开">${icons.external}</a>
      </div>
      ${comments.length
        ? comments.map(renderNeteaseComment).join("")
        : `<div class="amc-net-state"><span class="amc-net-state-icon">0</span><h3>网易云还没有评论</h3><p>已匹配到歌曲，但评论总数为零。</p></div>`}
      ${netease.more
        ? `<button class="amc-load-more" data-action="load-more-netease" ${netease.loadingMore ? "disabled" : ""}>
            ${netease.loadingMore ? "正在加载下一页…" : "继续加载真实评论"}
          </button>`
        : ""}`;
  }

  function neteaseBodyKey() {
    const netease = state.netease;
    const comments = displayedNeteaseComments();
    return JSON.stringify({
      status: netease.status,
      sort: state.sort,
      mapping: netease.mapping ? [netease.mapping.id, Boolean(netease.mapping.confirmed)] : null,
      candidates: netease.candidates.map((song) => [song.id, song.score]),
      comments: comments.map((comment) => [
        comment.id,
        comment.author,
        comment.content,
        comment.avatar,
        comment.timeLabel,
        comment.likedCount,
        comment.location,
        comment.replyTo?.commentId || "",
        comment.replyTo?.content || ""
      ]),
      total: netease.total,
      more: netease.more,
      loadingMore: netease.loadingMore,
      error: netease.status === "error" ? netease.error : ""
    });
  }

  function panelClassName() {
    return `amc-panel${panelHasMounted ? " amc-panel--stable" : ""}`;
  }

  function renderEmptyPlayer() {
    return `
      <div class="${panelClassName()}">
        <header class="amc-header">
          <div class="amc-brand"><span class="amc-brand-mark">${icons.note}</span><span>Apple Music评论区</span><em>LIVE</em></div>
          <button class="amc-icon-button" data-action="close" aria-label="关闭评论区">${icons.close}</button>
        </header>
        <div class="amc-idle">
          <div class="amc-idle-disc"><span></span></div>
          <p class="amc-kicker">APPLE MUSIC COMMENTS</p>
          <h2>先播放一首歌</h2>
          <p>评论区会随着 Apple Music 当前播放的歌曲自动切换。</p>
          <div class="amc-idle-hint">自动匹配 · 网易云真实评论 · 实时读取</div>
        </div>
      </div>`;
  }

  function renderOpenPanel() {
    if (!state.track) return renderEmptyPlayer();
    const artworkStyle = state.track.artwork
      ? `style="background-image:url('${escapeHtml(state.track.artwork)}')"`
      : "";

    return `
      <div class="${panelClassName()}">
        <div class="amc-ambient" ${artworkStyle}></div>
        <header class="amc-header">
          <div class="amc-brand"><span class="amc-brand-mark">${icons.note}</span><span>Apple Music评论区</span><em>LIVE</em></div>
          <button class="amc-icon-button" data-action="close" aria-label="关闭评论区">${icons.close}</button>
        </header>
        <section class="amc-track">
          <div class="amc-artwork" ${artworkStyle}>
            ${state.track.artwork ? "" : `<span>${icons.note}</span>`}
            <i></i>
          </div>
          <div class="amc-track-copy">
            <p class="amc-kicker">NOW PLAYING · <span class="amc-now-time">${formatTime(state.track.currentTime)}</span></p>
            <h1 title="${escapeHtml(state.track.title)}">${escapeHtml(state.track.title)}</h1>
            <p title="${escapeHtml([state.track.artist, state.track.album].filter(Boolean).join(" — "))}">${escapeHtml(state.track.artist)}${state.track.album ? ` <span>—</span> ${escapeHtml(state.track.album)}` : ""}</p>
          </div>
        </section>
        <section class="amc-thread-head">
          <div class="amc-sort" role="tablist" aria-label="评论排序">
            <button role="tab" data-action="sort" data-sort="hot" class="${state.sort === "hot" ? "is-active" : ""}">热评</button>
            <button role="tab" data-action="sort" data-sort="new" class="${state.sort === "new" ? "is-active" : ""}">最新</button>
          </div>
        </section>
        <div class="amc-comments" aria-live="polite" aria-busy="${state.netease.refreshing || ["idle", "searching", "loading-comments"].includes(state.netease.status)}">
          ${renderNeteaseBody()}
        </div>
        <footer class="amc-net-footer">
          <span title="${escapeHtml(state.netease.error)}"><i></i> ${state.netease.error && state.netease.status === "ready" ? "刷新失败 · 已保留现有评论" : "网易云公开评论 · 只读"}</span>
          <button class="${state.netease.refreshing ? "is-refreshing" : ""}" data-action="refresh-netease" title="${state.netease.refreshing ? "正在后台刷新" : "刷新网易云评论"}" aria-label="${state.netease.refreshing ? "正在后台刷新网易云评论" : "刷新网易云评论"}">${icons.refresh}</button>
        </footer>
      </div>`;
  }

  function patchOpenPanel() {
    const commentsNode = shadow.querySelector(".amc-comments");
    if (!commentsNode) return false;

    shadow.querySelectorAll('[data-action="sort"]').forEach((button) => {
      const active = button.dataset.sort === state.sort;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", String(active));
    });

    commentsNode.setAttribute("aria-busy", String(state.netease.refreshing || ["idle", "searching", "loading-comments"].includes(state.netease.status)));
    const nextBodyKey = neteaseBodyKey();
    if (nextBodyKey !== lastNeteaseBodyKey) {
      const scrollTop = commentsNode.scrollTop;
      commentsNode.classList.add("amc-comments--stable");
      commentsNode.innerHTML = renderNeteaseBody();
      commentsNode.scrollTop = scrollTop;
      lastNeteaseBodyKey = nextBodyKey;
    }

    const footerLabel = shadow.querySelector(".amc-net-footer > span");
    if (footerLabel) {
      footerLabel.lastChild.textContent = state.netease.error && state.netease.status === "ready"
        ? " 刷新失败 · 已保留现有评论"
        : " 网易云公开评论 · 只读";
      footerLabel.title = state.netease.error || "";
    }
    const refreshButton = shadow.querySelector('.amc-net-footer [data-action="refresh-netease"]');
    if (refreshButton) {
      refreshButton.classList.toggle("is-refreshing", state.netease.refreshing);
      refreshButton.title = state.netease.refreshing ? "正在后台刷新" : "刷新网易云评论";
      refreshButton.setAttribute("aria-label", state.netease.refreshing ? "正在后台刷新网易云评论" : "刷新网易云评论");
    }
    queueMicrotask(hydrateNeteaseAvatars);
    return true;
  }

  function render() {
    if (!shadow) return;
    const count = state.netease.total || 0;
    const app = shadow.querySelector(".amc-app");
    const nextTrackKey = state.track?.key || "";
    const nextTrackSignature = state.track
      ? `${trackSignature(state.track)}::${state.track.artwork || ""}`
      : "";
    const canPatch = state.open &&
      Boolean(state.track) &&
      lastRenderOpen === true &&
      lastRenderedTrackKey === nextTrackKey &&
      lastRenderedTrackSignature === nextTrackSignature &&
      app.querySelector(".amc-panel");

    if (canPatch && patchOpenPanel()) return;

    app.innerHTML = state.open
      ? renderOpenPanel()
      : `<button class="amc-launcher" data-action="open" aria-label="打开 Apple Music评论区" title="打开 Apple Music评论区">
          <span>${icons.note}</span>
          ${count ? `<b>${count > 99 ? "99+" : count}</b>` : ""}
        </button>`;
    if (state.open) panelHasMounted = true;
    lastRenderOpen = state.open;
    lastRenderedTrackKey = nextTrackKey;
    lastRenderedTrackSignature = nextTrackSignature;
    lastNeteaseBodyKey = state.track ? neteaseBodyKey() : "";
    queueMicrotask(hydrateNeteaseAvatars);
  }

  function updateLiveTime() {
    if (!shadow || !state.track) return;
    shadow.querySelectorAll(".amc-now-time").forEach((node) => {
      node.textContent = formatTime(state.track.currentTime);
    });
  }

  function findComment(id) {
    return currentComments().find((comment) => comment.id === id);
  }

  function postComment() {
    const textarea = shadow.querySelector("textarea");
    const text = cleanText(textarea?.value || state.composer);
    if (!text || !state.track) {
      textarea?.focus();
      shadow.querySelector(".amc-composer")?.classList.add("is-shaking");
      setTimeout(() => shadow.querySelector(".amc-composer")?.classList.remove("is-shaking"), 350);
      return;
    }

    const replying = findComment(state.replyingTo);
    const rootParent = replying ? (replying.parentId || replying.id) : null;
    currentThread().comments.push({
      id: `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      author: state.profile.nickname,
      text,
      time: state.stampEnabled ? Math.floor(state.track.currentTime || 0) : null,
      createdAt: Date.now(),
      likes: 0,
      liked: false,
      localAuthor: true,
      parentId: rootParent,
      replyToName: replying?.author || ""
    });
    state.composer = "";
    state.replyingTo = null;
    scheduleSave();
    render();
  }

  function toggleLike(id) {
    const comment = findComment(id);
    if (!comment) return;
    comment.liked = !comment.liked;
    comment.likes = Math.max(0, (comment.likes || 0) + (comment.liked ? 1 : -1));
    scheduleSave();
    render();
  }

  function deleteComment(id) {
    const thread = currentThread();
    if (!thread) return;
    const target = thread.comments.find((comment) => comment.id === id);
    if (!target?.localAuthor) return;
    const ids = new Set([id]);
    if (!target.parentId) {
      thread.comments.filter((comment) => comment.parentId === id).forEach((comment) => ids.add(comment.id));
    }
    thread.comments = thread.comments.filter((comment) => !ids.has(comment.id));
    if (ids.has(state.replyingTo)) state.replyingTo = null;
    scheduleSave();
    render();
  }

  function seek(seconds) {
    const audio = document.querySelector("audio");
    if (!audio || !Number.isFinite(Number(seconds))) return;
    try {
      audio.currentTime = Math.max(0, Number(seconds));
      audio.play?.().catch?.(() => {});
    } catch {
      // Apple Music may reject seeking during a transition; the next click can retry.
    }
  }

  function beginRename() {
    const button = shadow.querySelector('[data-action="edit-name"]');
    if (!button || shadow.querySelector(".amc-name-editor")) return;
    const input = document.createElement("input");
    input.className = "amc-name-editor";
    input.value = state.profile.nickname;
    input.maxLength = 20;
    input.setAttribute("aria-label", "你的昵称");
    button.replaceWith(input);
    input.focus();
    input.select();
    const commit = () => {
      const name = cleanText(input.value).slice(0, 20);
      if (name) state.profile.nickname = name;
      scheduleSave();
      render();
    };
    input.addEventListener("blur", commit, { once: true });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") input.blur();
      if (event.key === "Escape") render();
    });
  }

  function onClick(event) {
    const target = event.target.closest("[data-action]");
    if (!target) return;
    const { action, id, sort, time, songId } = target.dataset;

    if (action === "choose-netease") return chooseNeteaseSong(songId);
    if (action === "change-netease") return findNeteaseSong(state.track, { forceChoice: true });
    if (action === "refresh-netease") {
      return state.netease.mapping
        ? fetchNeteaseComments(state.netease.mapping)
        : findNeteaseSong(state.track);
    }
    if (action === "load-more-netease") return fetchNeteaseComments(state.netease.mapping, { append: true });

    if (action === "open") state.open = true;
    if (action === "close") state.open = false;
    if (action === "sort" && ["hot", "new"].includes(sort)) state.sort = sort;
    if (action === "like") return toggleLike(id);
    if (action === "delete") return deleteComment(id);
    if (action === "seek") return seek(time);
    if (action === "reply") state.replyingTo = id;
    if (action === "cancel-reply") state.replyingTo = null;
    if (action === "toggle-stamp") state.stampEnabled = !state.stampEnabled;
    if (action === "submit") return postComment();
    if (action === "edit-name") return beginRename();

    scheduleSave();
    render();
  }

  function onInput(event) {
    if (event.target.matches("textarea")) state.composer = event.target.value;
  }

  function onKeydown(event) {
    if (event.target.matches("textarea") && event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      postComment();
    }
  }

  function onScroll(event) {
    const scroller = event.target;
    if (!scroller?.classList?.contains("amc-comments")) return;
    if (state.netease.status !== "ready" || state.netease.loadingMore || !state.netease.more || !state.netease.mapping) return;
    const remaining = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    if (remaining <= 240) fetchNeteaseComments(state.netease.mapping, { append: true });
  }

  function poll() {
    const next = captureTrack();
    if (!next && !state.track) return;
    if (!next && state.track) {
      state.track = null;
      state.replyingTo = null;
      resetNetease();
      render();
      return;
    }
    const trackChanged = next.key !== state.track?.key ||
      normalizeKeyPart(next.title) !== normalizeKeyPart(state.track?.title) ||
      normalizeKeyPart(next.artist) !== normalizeKeyPart(state.track?.artist);
    if (trackChanged) {
      state.track = next;
      state.replyingTo = null;
      state.composer = "";
      resetNetease("searching");
      render();
      findNeteaseSong(next);
      return;
    }
    state.track = { ...state.track, ...next };
    updateLiveTime();
  }

  async function init() {
    const saved = await storageGet(STORAGE_KEY);
    if (saved) {
      state.threads = saved.threads || {};
      state.profile = saved.profile || state.profile;
      state.open = saved.open ?? true;
      state.sort = ["hot", "new"].includes(saved.sort) ? saved.sort : "hot";
      state.stampEnabled = saved.stampEnabled ?? true;
      state.neteaseMappings = saved.neteaseMappings || {};
    }

    host = document.getElementById(rootId) || document.createElement("div");
    host.id = rootId;
    host.style.setProperty("all", "initial", "important");
    host.style.setProperty("position", "fixed", "important");
    host.style.setProperty("z-index", "2147483647", "important");
    document.documentElement.appendChild(host);
    shadow = host.shadowRoot || host.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    try {
      style.textContent = await fetch(chrome.runtime.getURL("panel.css")).then((response) => response.text());
    } catch {
      style.textContent = ":host{all:initial}.amc-launcher{position:fixed;right:24px;bottom:24px}";
    }
    const app = document.createElement("div");
    app.className = "amc-app";
    shadow.append(style, app);
    shadow.addEventListener("click", onClick);
    shadow.addEventListener("input", onInput);
    shadow.addEventListener("keydown", onKeydown);
    shadow.addEventListener("scroll", onScroll, true);

    state.track = captureTrack();
    if (state.track) resetNetease("searching");
    state.ready = true;
    render();
    if (state.track) findNeteaseSong(state.track);
    pollTimer = setInterval(poll, POLL_INTERVAL);
  }

  init();

  window.addEventListener("pagehide", () => {
    clearInterval(pollTimer);
    clearTimeout(saveTimer);
  }, { once: true });
})();
