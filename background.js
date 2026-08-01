"use strict";

const NETEASE_ORIGIN = "https://music.163.com";
const avatarCache = new Map();

function asHttps(url = "") {
  return String(url).replace(/^http:\/\//i, "https://");
}

function normalizeSong(song) {
  const artists = song.ar || song.artists || [];
  const album = song.al || song.album || {};
  return {
    id: String(song.id || ""),
    name: song.name || "",
    aliases: song.alia || song.alias || [],
    artists: artists.map((artist) => ({
      name: artist.name || "",
      aliases: artist.alias || artist.alia || artist.tns || []
    })),
    album: album.name || "",
    duration: Number(song.dt || song.duration || 0),
    artwork: asHttps(album.picUrl || ""),
    url: `${NETEASE_ORIGIN}/#/song?id=${song.id}`
  };
}

function normalizeComment(comment) {
  const reply = comment.beReplied?.[0];
  return {
    id: String(comment.commentId || ""),
    author: comment.user?.nickname || "网易云用户",
    avatar: asHttps(comment.user?.avatarUrl || ""),
    content: comment.content || "",
    time: Number(comment.time || 0),
    timeLabel: comment.timeStr || "",
    likedCount: Number(comment.likedCount || 0),
    location: comment.ipLocation?.location || "",
    parentCommentId: String(comment.parentCommentId || ""),
    replyTo: reply ? {
      author: reply.user?.nickname || "",
      content: reply.content || "",
      commentId: String(reply.beRepliedCommentId || "")
    } : null
  };
}

async function fetchJson(url) {
  const response = await fetch(url, {
    method: "GET",
    cache: "no-store",
    credentials: "omit",
    referrer: `${NETEASE_ORIGIN}/`,
    headers: { "Accept": "application/json, text/plain, */*" }
  });
  if (!response.ok) throw new Error(`网易云接口返回 ${response.status}`);
  const data = await response.json();
  if (data.code !== 200) throw new Error(`网易云接口错误 ${data.code || "unknown"}`);
  return data;
}

async function searchSongs(query) {
  const url = new URL(`${NETEASE_ORIGIN}/api/cloudsearch/pc`);
  url.searchParams.set("s", query);
  url.searchParams.set("type", "1");
  url.searchParams.set("limit", "8");
  url.searchParams.set("offset", "0");
  const data = await fetchJson(url.href);
  return (data.result?.songs || []).map(normalizeSong).filter((song) => song.id);
}

async function getComments(songId, offset = 0, limit = 20) {
  if (!/^\d+$/.test(String(songId))) throw new Error("无效的网易云歌曲 ID");
  const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
  const safeLimit = Math.min(50, Math.max(1, Math.floor(Number(limit) || 20)));
  const url = new URL(`${NETEASE_ORIGIN}/api/v1/resource/comments/R_SO_4_${songId}`);
  url.searchParams.set("limit", String(safeLimit));
  url.searchParams.set("offset", String(safeOffset));
  const data = await fetchJson(url.href);
  return {
    total: Number(data.total || 0),
    more: Boolean(data.more),
    hotComments: (data.hotComments || []).map(normalizeComment),
    comments: (data.comments || []).map(normalizeComment)
  };
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

async function getAvatarData(rawUrl) {
  const url = new URL(asHttps(rawUrl));
  const allowedHost = url.hostname === "music.126.net" || url.hostname.endsWith(".music.126.net");
  if (url.protocol !== "https:" || !allowedHost) throw new Error("头像地址不属于网易云图片 CDN");
  url.searchParams.set("param", "96y96");
  const cacheKey = url.href;
  if (avatarCache.has(cacheKey)) return avatarCache.get(cacheKey);

  const response = await fetch(cacheKey, {
    method: "GET",
    cache: "force-cache",
    credentials: "omit",
    referrer: `${NETEASE_ORIGIN}/`
  });
  if (!response.ok) throw new Error(`网易云头像返回 ${response.status}`);
  const contentType = response.headers.get("content-type") || "";
  if (!contentType.startsWith("image/")) throw new Error("网易云头像格式无效");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > 512 * 1024) throw new Error("网易云头像文件过大");
  const dataUrl = `data:${contentType.split(";")[0]};base64,${bytesToBase64(bytes)}`;
  if (avatarCache.size >= 120) avatarCache.delete(avatarCache.keys().next().value);
  avatarCache.set(cacheKey, dataUrl);
  return dataUrl;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !["netease.search", "netease.comments", "netease.avatar"].includes(message.type)) return false;

  (async () => {
    try {
      if (message.type === "netease.search") {
        const query = String(message.query || "").trim().slice(0, 160);
        if (!query) throw new Error("缺少搜索词");
        sendResponse({ ok: true, songs: await searchSongs(query) });
        return;
      }
      if (message.type === "netease.avatar") {
        sendResponse({ ok: true, dataUrl: await getAvatarData(String(message.url || "")) });
        return;
      }
      sendResponse({
        ok: true,
        ...(await getComments(message.songId, message.offset, message.limit))
      });
    } catch (error) {
      sendResponse({ ok: false, error: error?.message || "网易云请求失败" });
    }
  })();

  return true;
});
