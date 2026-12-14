/* ==========================================================================
   kb/sw.js —— 离线可用（急诊现场经常没网，这是刚需不是加分项）
   策略只有三条，够用且不烧脑：
     1) 页面导航：不预缓存全站（含 8 个插画、6 个 mp4 会到 30MB+），只钉住
        knowledge.html 与 article.html 的 shell：先网络，3 秒不回退缓存（断网/弱网都能开）
     2) 同源静态（css / js / jpg / png）：stale-while-revalidate，先用旧的，后台静默更新
     3) 视频与带 Range 的请求：直接放行，不进缓存 —— SW 缓存 mp4 会破坏拖动进度
   ========================================================================== */
'use strict';

const VERSION = 'kb-v5-20261214b';
const SHELL = [
  './knowledge.html',
  './article.html',
  './kb.css',
  './data/injuries.js',
  /* 视觉与外壳来自上级目录：离线时也要能还原页面，否则回到无样式的裸 HTML */
  '../assets/theme.css',
  '../assets/site-header.css',
  '../assets/site-layout.css',
  '../js/site.js'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(VERSION)
      /* cache:'reload' 绕过 HTTP 缓存：宿主页面常有 max-age=600，
         用普通请求会把刚上线的改动又装回缓存里（这是"改了没变"的根源之一） */
      .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* 网络优先，超时回退缓存：弱网下不要让人盯着白屏 */
function networkFirst(req, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      caches.match(req).then((hit) => {
        if (hit && !settled) { settled = true; resolve(hit); }
      });
    }, timeoutMs);

    /* 导航文档一定要拿网络上的最新版本，不能吃 HTTP 缓存里 10 分钟的旧 HTML */
    fetch(new Request(req.url, { cache: 'reload', credentials: 'same-origin' })).then((res) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put(req, copy));
        resolve(res);
      }
    }).catch(() => {
      clearTimeout(timer);
      if (settled) return;
      caches.match(req).then((hit) => {
        settled = true;
        resolve(hit || caches.match('./knowledge.html').then((k) => k || Response.error()));
      });
    });
  });
}

/* 先用缓存，后台更新：css/js 改动不必等下一次访问 */
function staleWhileRevalidate(req) {
  return caches.match(req).then((hit) => {
    const refresh = fetch(req).then((res) => {
      if (res && res.ok) caches.open(VERSION).then((c) => c.put(req, res.clone()));
      return res;
    }).catch(() => hit || caches.match(req, { ignoreSearch: true }));
    return hit || refresh;
  });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== location.origin) return;                 /* 跨域（高德 POI 等）不接管 */

  /* 视频：带 Range 的请求必须直连网络，否则无法拖动进度 */
  if (/\.(mp4|webm)$/i.test(url.pathname) || req.headers.has('range')) return;

  if (req.mode === 'navigate') {
    e.respondWith(networkFirst(req, 3000));
    return;
  }

  if (/\.(css|js|jpg|jpeg|png|webp|svg|woff2?)$/i.test(url.pathname)) {
    e.respondWith(staleWhileRevalidate(req));
  }
});
