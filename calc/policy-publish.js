/*!
 * policy-publish.js — 把本地校验通过的政策库发布到线上，让所有访客生效
 * ---------------------------------------------------------------------------
 * 为什么需要它：纯静态站点没有后端，但 GitHub 仓库本身就是「后端」。
 * 这个模块用 GitHub REST API 直接改写仓库里的 data/policy-regions.json，
 * GitHub Pages 重新构建（约 40 秒）后，所有访客拿到的就是新政策。
 *
 * 设计要点：
 *   1. 演练模式：只读远端、不写任何东西，先让你看清将要发生什么
 *   2. 冲突保护：本地基线版本与线上不一致时中止，避免覆盖别人的改动
 *   3. 回滚点：提交前记录 HEAD commit，失败或发现不对可一键回退引用
 *   4. 回读校验：提交后绕过缓存重新拉取线上文件，核对版本号/地区数/具体字段
 *   5. 凭据只存在本机 localStorage，不写入任何导出文件
 *
 * 无第三方依赖；浏览器挂 window.PolicyPublish，Node 下 module.exports。
 * ---------------------------------------------------------------------------
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PolicyPublish = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var CFG = {
    owner: 'hwh180',
    repo: 'anhu-first-aid',
    branch: 'main',
    path: 'calc/data/policy-regions.json'
  };

  var API = 'https://api.github.com';
  var RAW = 'https://raw.githubusercontent.com';
  var LS_TOKEN = 'wb_gh_pub_v1';
  var UA = 'anhu-policy-console';

  /* ============================ 小工具 ============================ */
  function store() {
    try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (e) { return null; }
  }
  function lsGet(k) { var s = store(); try { return s ? s.getItem(k) : null; } catch (e) { return null; } }
  function lsSet(k, v) { var s = store(); try { if (s) s.setItem(k, v); } catch (e) {} }
  function lsDel(k) { var s = store(); try { if (s) s.removeItem(k); } catch (e) {} }

  function getToken() {
    try {
      var j = JSON.parse(lsGet(LS_TOKEN) || 'null');
      return (j && j.token) ? String(j.token) : '';
    } catch (e) { return ''; }
  }
  function setToken(t) {
    var v = String(t || '').trim();
    if (!v) return clearToken();
    lsSet(LS_TOKEN, JSON.stringify({ token: v, savedAt: new Date().toISOString() }));
    return true;
  }
  function clearToken() { lsDel(LS_TOKEN); return true; }
  function tokenInfo() {
    var t = getToken();
    var savedAt = '';
    try { savedAt = (JSON.parse(lsGet(LS_TOKEN) || 'null') || {}).savedAt || ''; } catch (e) {}
    return {
      has: !!t,
      hint: t ? '••••••••' + t.slice(-4) : '',
      savedAt: savedAt,
      looksFine: /^(ghp_|github_pat_)/.test(t)
    };
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function fmtSize(n) {
    if (!n && n !== 0) return '—';
    return n < 1024 ? n + ' B' : (n / 1024).toFixed(1) + ' KB';
  }
  function shortSha(s) { return s ? String(s).slice(0, 7) : '—'; }

  /**
   * 版本号规则：YYYY-MM-DD + 小写字母。当天第一次发布用 a，之后 b/c/d…
   * 之所以要换版本号：① 让覆盖层知道「基线换代了」② CDN 与回读校验能判断是否已生效
   */
  function nextVersion(cur, day) {
    var d = day || new Date().toISOString().slice(0, 10);
    var m = String(cur || '').match(/^(\d{4}-\d{2}-\d{2})([a-z])$/);
    if (m && m[1] === d) return m[1] + String.fromCharCode(m[2].charCodeAt(0) + 1);
    return d + 'a';
  }

  function b64(str) {
    var bytes = new TextEncoder().encode(str);
    var bin = '', CH = 0x8000;
    for (var i = 0; i < bytes.length; i += CH) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    }
    return btoa(bin);
  }
  function unb64(s) {
    var bin = atob(String(s).replace(/\s/g, ''));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  }

  function mkErr(msg, steps) {
    var e = new Error(msg);
    e.steps = steps || [];
    return e;
  }

  function describe(status, data) {
    var m = (data && (data.message || data.raw)) || '';
    if (status === 401) return '凭据无效或已过期（HTTP 401）' + (m ? '：' + m : '');
    if (status === 403) return '权限不足或触发限流（HTTP 403）' + (m ? '：' + m : '') + '；请确认 token 勾选了该仓库 Contents 的 Read and write';
    if (status === 404) return '找不到仓库/分支/文件（HTTP 404），或该 token 无权访问此仓库';
    if (status === 409) return '提交冲突（HTTP 409）：线上文件在你操作期间被改动过，请刷新后重试';
    if (status === 422) return '提交被拒绝（HTTP 422）：' + m;
    return 'HTTP ' + status + (m ? '：' + m : '');
  }

  /* ============================ API 封装 ============================ */
  function api(path, opt) {
    opt = opt || {};
    var token = opt.token || getToken();
    var headers = {
      'accept': 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': UA
    };
    if (token) headers['authorization'] = 'Bearer ' + token;
    if (opt.body) headers['content-type'] = 'application/json';

    var url = opt.absolute ? path : API + path;
    return fetch(url, {
      method: opt.method || 'GET',
      headers: headers,
      body: opt.body ? JSON.stringify(opt.body) : undefined
    }).then(function (r) {
      return r.text().then(function (txt) {
        var data = null;
        try { data = txt ? JSON.parse(txt) : null; } catch (e) { data = { raw: txt }; }
        if (!r.ok) {
          var e = new Error(describe(r.status, data));
          e.status = r.status;
          e.data = data;
          throw e;
        }
        return data;
      });
    });
  }

  /* ============================ 读远端状态 ============================ */
  function configure(o) {
    if (!o) return CFG;
    if (o.owner) CFG.owner = o.owner;
    if (o.repo) CFG.repo = o.repo;
    if (o.branch) CFG.branch = o.branch;
    if (o.path) CFG.path = o.path;
    return CFG;
  }

  function probe(opt) {
    return api('/repos/' + CFG.owner + '/' + CFG.repo, opt).then(function (d) {
      var p = d.permissions || {};
      return {
        ok: true,
        fullName: d.full_name,
        isPrivate: !!d.private,
        defaultBranch: d.default_branch,
        canPush: !!p.push,
        canAdmin: !!p.admin,
        htmlUrl: d.html_url
      };
    });
  }

  /** 读线上文件：优先 Contents API（sha 是提交时做乐观并发控制的凭据） */
  function remoteState(opt) {
    opt = opt || {};
    var q = '/repos/' + CFG.owner + '/' + CFG.repo + '/contents/' + CFG.path + '?ref=' + encodeURIComponent(CFG.branch);
    return api(q, opt).then(function (d) {
      var text = '';
      if (d.content && d.encoding === 'base64') text = unb64(d.content);
      return {
        sha: d.sha,
        size: d.size,
        text: text,
        commitUrl: d.html_url,
        meta: parseMeta(text)
      };
    });
  }

  function parseMeta(text) {
    var out = { version: '', regions: 0, verifiedAt: '', error: '' };
    if (!text) { out.error = '文件内容为空（可能超过 1 MB，需用 raw 地址读取）'; return out; }
    try {
      var j = JSON.parse(text);
      out.version = (j.meta && j.meta.version) || '';
      out.verifiedAt = (j.meta && j.meta.verifiedAt) || '';
      out.regions = (j.regions || []).length;
    } catch (e) { out.error = '线上文件不是合法 JSON'; }
    return out;
  }

  /* ======================= 提交信息（commit message） ======================= */
  /**
   * ctx = {changes:[{regionName, label, beforeText, afterText}], sourceTitle, sourceUrl, regionNames, version}
   */
  function buildMessage(ctx) {
    ctx = ctx || {};
    var changes = ctx.changes || [];
    var names = ctx.regionNames || [];
    var head = '政策库更新：';
    if (!changes.length && !ctx.summary) {
      head += '同步本地变更';
    } else if (ctx.summary) {
      head += ctx.summary;
    } else {
      var first = changes[0];
      head += (first.regionName || first.regionId || '') + ' ' + (first.label || '') +
        (first.beforeText != null ? ' ' + first.beforeText + ' → ' + first.afterText : '');
      if (changes.length > 1) head += ' 等 ' + changes.length + ' 项';
      if (names.length) head += '（' + names.slice(0, 4).join('、') + (names.length > 4 ? '等 ' + names.length + ' 地区' : '') + '）';
    }

    var body = [];
    body.push(head);
    body.push('');
    if (ctx.sourceTitle) body.push('依据：' + ctx.sourceTitle + (ctx.docNo ? '（' + ctx.docNo + '）' : ''));
    if (ctx.sourceUrl) body.push('原文：' + ctx.sourceUrl);
    if (ctx.version) body.push('政策库版本：' + ctx.version);
    body.push('');
    changes.slice(0, 14).forEach(function (c) {
      body.push('- ' + (c.regionName || c.regionId) + ' · ' + (c.label || c.path) + '：' +
        (c.beforeText == null ? '（无）' : c.beforeText) + ' → ' + (c.afterText == null ? '（无）' : c.afterText));
    });
    if (changes.length > 14) body.push('- …其余 ' + (changes.length - 14) + ' 项见变更记录');
    body.push('');
    body.push('由政策变更台发布；已通过 schema / 取值域 / 引擎试算三重校验。');
    return {
      title: head,
      full: body.join('\n')
    };
  }

  /* ============================ 等待 Pages 构建 ============================ */
  function waitPages(opt) {
    opt = opt || {};
    var token = opt.token || getToken();
    var maxMs = opt.maxMs || 150000;
    var everyMs = opt.everyMs || 6000;
    var t0 = Date.now();
    var last = null;

    function loop() {
      return api('/repos/' + CFG.owner + '/' + CFG.repo + '/pages/builds/latest', { token: token })
        .then(function (b) {
          last = b;
          if (b.status === 'built') return { status: 'built', builtAt: b.updated_at || '', commit: b.commit };
          if (b.status === 'errored') return { status: 'errored', error: (b.error && b.error.message) || '构建失败', commit: b.commit };
          if (Date.now() - t0 > maxMs) return { status: 'timeout', commit: b.commit };
          return sleep(everyMs).then(loop);
        })
        .catch(function (e) {
          if (e.status === 404) return { status: 'skip', reason: '该仓库未开启 Pages 或接口不可用' };
          if (e.status === 403) return { status: 'skip', reason: '凭据没有 Pages 读取权限，跳过构建等待' };
          if (Date.now() - t0 > maxMs) return { status: 'timeout', error: e.message };
          return sleep(everyMs).then(loop);
        });
    }
    return loop();
  }

  /* ============================ 回读校验 ============================ */
  /**
   * 绕过缓存读 raw，确认线上真的变成新版本。
   * expect: [{regionId, path, value}] —— 抽查 1~2 个改动字段，防止「版本号变了但内容没变」。
   */
  function verifyRemote(opt) {
    opt = opt || {};
    var url = RAW + '/' + CFG.owner + '/' + CFG.repo + '/' + CFG.branch + '/' + CFG.path + '?t=' + Date.now();
    return fetch(url, { cache: 'no-store', headers: { 'user-agent': UA } })
      .then(function (r) {
        if (!r.ok) throw new Error('raw 读取失败 HTTP ' + r.status);
        return r.text();
      })
      .then(function (txt) {
        var j = JSON.parse(txt);
        var meta = j.meta || {};
        var regions = j.regions || [];
        var problems = [];
        if (opt.expectVersion && meta.version !== opt.expectVersion) {
          problems.push('版本号不符：线上 ' + meta.version + '，期望 ' + opt.expectVersion);
        }
        if (opt.expectRegions && regions.length !== opt.expectRegions) {
          problems.push('地区数不符：线上 ' + regions.length + '，期望 ' + opt.expectRegions);
        }
        (opt.expect || []).forEach(function (x) {
          var r2 = regions.filter(function (q) { return q.id === x.regionId; })[0];
          if (!r2) { problems.push('线上缺少地区 ' + x.regionId); return; }
          var got = getPath(r2, x.path);
          if (JSON.stringify(got) !== JSON.stringify(x.value)) {
            problems.push(x.regionId + ' 的 ' + x.path + ' 为 ' + JSON.stringify(got) + '，期望 ' + JSON.stringify(x.value));
          }
        });
        return {
          ok: problems.length === 0,
          version: meta.version,
          regions: regions.length,
          verifiedAt: meta.verifiedAt || '',
          problems: problems
        };
      });
  }

  function getPath(obj, path) {
    var parts = String(path).split('.');
    var cur = obj;
    for (var i = 0; i < parts.length; i++) {
      if (cur == null) return undefined;
      cur = cur[parts[i]];
    }
    return cur;
  }

  /* ============================ 发布主流程 ============================ */
  /**
   * opt = {
   *   text,           必填，要提交的文件全文（由 PS.serializeBundle 生成）
   *   bundle,         可选，用于统计地区数与新版本号
   *   baseVersion,    可选，本页载入的基线版本，用于冲突检测
   *   message,        可选，自定义 commit 标题
   *   messageCtx,     可选，交给 buildMessage
   *   token,          可选，默认读本机已保存的
   *   dryRun,         演练模式
   *   allowVersionJump 允许跳过版本一致性检查（谨慎）
   *   expect,         回读校验要抽查的字段
   *   onStep          每步回调
   * }
   */
  async function publish(opt) {
    opt = opt || {};
    var steps = [];
    function step(key, label, status, detail) {
      var s = { key: key, label: label, status: status, detail: detail || '', at: Date.now() };
      steps.push(s);
      if (typeof opt.onStep === 'function') { try { opt.onStep(s, steps); } catch (e) {} }
      return s;
    }
    function last(key, status, detail) {
      for (var i = steps.length - 1; i >= 0; i--) {
        if (steps[i].key === key) {
          steps[i].status = status;
          if (detail) steps[i].detail = detail;
          /* 状态回写后要再通知一次，否则界面上会永远停在「运行中」 */
          if (typeof opt.onStep === 'function') { try { opt.onStep(steps[i], steps); } catch (e) {} }
          return steps[i];
        }
      }
      return step(key, key, status, detail);
    }

    var token = opt.token || getToken();
    var text = opt.text || '';
    if (!text) throw mkErr('没有可提交的内容：请先生成合并后的政策库', steps);
    if (!token) throw mkErr('尚未配置 GitHub 凭据，无法发布', steps);

    var bundle = opt.bundle || {};
    var regions = bundle.regions || [];
    var newVer = (bundle.meta && bundle.meta.version) || '';
    var bytes = 0;
    try { bytes = new TextEncoder().encode(text).length; } catch (e) { bytes = text.length; }

    /* 0. 凭据与仓库 */
    step('auth', '校验凭据与仓库权限', 'run');
    var repoInfo;
    try {
      repoInfo = await probe({ token: token });
    } catch (e) {
      last('auth', 'err', e.message);
      throw mkErr(e.message, steps);
    }
    if (!repoInfo.canPush) {
      last('auth', 'err', '该凭据对 ' + repoInfo.fullName + ' 没有写入权限（permissions.push = false）');
      throw mkErr('凭据没有写权限。需要 fine-grained token，并在 Repository permissions 里把 Contents 设为 Read and write。', steps);
    }
    last('auth', 'ok', repoInfo.fullName + ' · 分支 ' + CFG.branch + ' · 有写入权限');

    /* 1. 线上现状 */
    step('remote', '读取线上文件', 'run');
    var remote;
    try {
      remote = await remoteState({ token: token });
    } catch (e) {
      last('remote', 'err', e.message);
      throw mkErr(e.message, steps);
    }
    if (remote.meta.error) {
      last('remote', 'warn', remote.meta.error);
    } else {
      last('remote', 'ok', '线上 ' + remote.meta.version + ' · ' + remote.meta.regions + ' 个地区 · ' + fmtSize(remote.size));
    }

    /* 2. 版本一致性（防止覆盖别人的发布） */
    step('conflict', '版本一致性检查', 'run');
    var localBase = opt.baseVersion || '';
    if (localBase && remote.meta.version && localBase !== remote.meta.version && !opt.allowVersionJump) {
      last('conflict', 'err', '线上已是 ' + remote.meta.version + '，本页载入的是 ' + localBase);
      throw mkErr('线上政策库已被更新过（' + remote.meta.version + '），为避免覆盖他人改动已中止。请刷新本页重新载入基线后再发布。', steps);
    }
    last('conflict', 'ok', localBase ? '本地基线 ' + localBase + ' 与线上一致' : '未提供本地基线版本，跳过比对');

    /* 3. 内容准备 */
    var msg = opt.message
      ? { title: opt.message, full: opt.message }
      : buildMessage(Object.assign({ version: newVer }, opt.messageCtx || {}));
    step('prepare', '准备提交内容', 'ok', fmtSize(bytes) + ' · ' + regions.length + ' 个地区 · 新版本 ' + (newVer || '未标注') + ' · ' + shortSha(remote.sha) + ' 为当前文件版本');

    if (opt.dryRun) {
      step('dry', '演练结束（未写入）', 'warn', '以上为将要执行的动作；去掉演练模式才会真正提交');
      return { ok: true, dryRun: true, steps: steps, remote: remote, message: msg };
    }

    /* 4. 回滚点 */
    step('head', '记录回滚点', 'run');
    var head = null;
    try {
      head = await api('/repos/' + CFG.owner + '/' + CFG.repo + '/git/ref/heads/' + CFG.branch, { token: token });
      last('head', 'ok', 'HEAD ' + shortSha(head.object.sha) + '，如需回退可一键恢复');
    } catch (e) {
      last('head', 'warn', '未能读取 HEAD（' + e.message + '），回退功能将不可用');
    }

    /* 5. 提交 */
    step('put', '提交到 ' + CFG.branch, 'run');
    var put;
    try {
      put = await api('/repos/' + CFG.owner + '/' + CFG.repo + '/contents/' + CFG.path, {
        method: 'PUT',
        token: token,
        body: {
          message: msg.full,
          content: b64(text),
          sha: remote.sha,
          branch: CFG.branch
        }
      });
      last('put', 'ok', 'commit ' + shortSha(put.commit.sha) + ' · ' + (put.commit.html_url || ''));
    } catch (e) {
      last('put', 'err', e.message);
      throw mkErr('提交失败：' + e.message, steps);
    }

    var commitSha = put.commit && put.commit.sha;
    var commitUrl = put.commit && put.commit.html_url;

    /* 6. 等 Pages 构建 */
    step('pages', '等待站点构建', 'run');
    var pages = await waitPages({ token: token });
    if (pages.status === 'built') {
      last('pages', 'ok', '构建完成 ' + (pages.builtAt || ''));
    } else if (pages.status === 'skip') {
      last('pages', 'warn', pages.reason + '，改用回读校验判断是否已生效');
    } else if (pages.status === 'errored') {
      last('pages', 'err', pages.error);
    } else {
      last('pages', 'warn', '等待超时，改为回读校验');
    }

    /* 7. 回读校验 */
    step('verify', '回读线上文件', 'run');
    var verified = null, tries = 0;
    while (tries < 6) {
      tries++;
      try {
        verified = await verifyRemote({
          expectVersion: newVer || undefined,
          expectRegions: regions.length || undefined,
          expect: opt.expect
        });
        if (verified.ok) break;
      } catch (e) {
        verified = { ok: false, problems: [e.message] };
      }
      if (tries < 6) await sleep(8000);
    }
    if (verified && verified.ok) {
      last('verify', 'ok', '线上已是 ' + verified.version + ' · ' + verified.regions + ' 个地区');
    } else {
      last('verify', 'warn', (verified && verified.problems && verified.problems.length
        ? verified.problems.join('；')
        : '暂时无法确认') + '（CDN 可能有 5–10 分钟延迟，可稍后点「重新核对」）');
    }

    return {
      ok: true,
      dryRun: false,
      steps: steps,
      message: msg,
      commit: { sha: commitSha, url: commitUrl, head: head && head.object.sha },
      pages: pages,
      verify: verified
    };
  }

  /* ============================ 回退 ============================ */
  /** 把分支引用指回某个 commit（不新增 commit，历史保留） */
  async function revert(opt) {
    opt = opt || {};
    var token = opt.token || getToken();
    if (!token) throw new Error('尚未配置 GitHub 凭据');
    var target = opt.targetSha;
    if (!target) throw new Error('缺少要回退到的 commit');

    var ref = await api('/repos/' + CFG.owner + '/' + CFG.repo + '/git/ref/heads/' + CFG.branch, { token: token });
    if (ref.object.sha === target) {
      return { ok: true, unchanged: true, sha: target };
    }
    await api('/repos/' + CFG.owner + '/' + CFG.repo + '/git/refs/heads/' + CFG.branch, {
      method: 'PATCH',
      token: token,
      body: { sha: target, force: true }
    });
    return { ok: true, unchanged: false, sha: target, from: ref.object.sha };
  }

  return {
    CFG: CFG,
    configure: configure,
    // 凭据
    getToken: getToken,
    setToken: setToken,
    clearToken: clearToken,
    tokenInfo: tokenInfo,
    // 只读
    probe: probe,
    remoteState: remoteState,
    verifyRemote: verifyRemote,
    waitPages: waitPages,
    buildMessage: buildMessage,
    nextVersion: nextVersion,
    // 写
    publish: publish,
    revert: revert,
    // 工具
    _b64: b64,
    _unb64: unb64,
    _describe: describe,
    _fmtSize: fmtSize
  };
});
