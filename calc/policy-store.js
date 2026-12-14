/*!
 * policy-store.js — 医保政策库的变更管理内核
 * ---------------------------------------------------------------------------
 * 设计目标（对应需求）：
 *   1. 接入变更：支持三种来源——政策原文文本、补丁 JSON、远端补丁地址
 *   2. 差异识别：字段级 diff，按 rule（规则数值）/ config（口径元信息）/ text（文案）
 *      三类分别标注，附带原始证据片段与置信度
 *   3. 同步更新：基线文件只读，变更写入「覆盖层」（localStorage），运行时合并
 *   4. 可追溯：每次应用写入审计日志（来源、时间、前后值、执行结果）
 *   5. 失败保护：先校验 schema + 取值域 + 引擎试算，全部通过才落盘；
 *      落盘过程任一步失败则回滚到原覆盖层，基线永不改动
 *
 * 无第三方依赖；浏览器挂到 window.PolicyStore，Node 下 module.exports。
 * ---------------------------------------------------------------------------
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PolicyStore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SCHEMA = 'policy-patch/v1';
  var LS_OVERLAY = 'wb_policy_overlay_v1';
  var LS_AUDIT = 'wb_policy_audit_v1';
  var LS_PREFS = 'wb_policy_admin_prefs_v1';
  var AUDIT_LIMIT = 200;

  /* =========================================================
   * 一、基础工具
   * =======================================================*/

  function clone(o) { return o === undefined ? o : JSON.parse(JSON.stringify(o)); }
  function isNil(v) { return v === null || v === undefined || v === ''; }
  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }

  /** 稳定字符串化：用于前后快照比对（键序固定） */
  function stable(v) {
    if (v === null || v === undefined) return String(v);
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
    if (typeof v === 'object') {
      return '{' + Object.keys(v).sort().map(function (k) {
        return JSON.stringify(k) + ':' + stable(v[k]);
      }).join(',') + '}';
    }
    return JSON.stringify(v);
  }

  /** 轻量指纹（djb2），只用于日志里肉眼区分两次变更，不做安全用途 */
  function hash(str) {
    var h = 5381, i = 0, s = String(str);
    for (; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(16).slice(0, 10);
  }

  function nowIso() { return new Date().toISOString(); }

  function uid(prefix) {
    return (prefix || 'chg') + '-' + Date.now().toString(36) + '-' +
      Math.random().toString(36).slice(2, 7);
  }

  function store(kind) {
    try {
      if (typeof localStorage === 'undefined') return null;
      return localStorage;
    } catch (e) { return null; }
  }

  function readJson(key, fallback) {
    var ls = store();
    if (!ls) return fallback;
    try {
      var raw = ls.getItem(key);
      if (!raw) return fallback;
      var v = JSON.parse(raw);
      return v === null || v === undefined ? fallback : v;
    } catch (e) { return fallback; }
  }

  function writeJson(key, val) {
    var ls = store();
    if (!ls) throw new Error('浏览器本地存储不可用，无法保存变更');
    ls.setItem(key, JSON.stringify(val));
  }

  /* =========================================================
   * 二、地区字段的扁平化与差异识别
   * =======================================================*/

  // 只有这些路径参与比对：policy.* 与口径元信息、文案
  var RULE_KEYS = ['deductible', 'prepayRate', 'ceiling', 'rateAdjust', 'retireBonus', 'deductibleUplift'];
  var CONFIG_KEYS = ['name', 'insuranceType', 'hospitalLevel', 'visitType', 'year'];
  var SOURCE_KEYS = ['title', 'docNo', 'published', 'effective', 'url', 'level', 'short'];

  var FIELD_LABELS = {
    'policy.deductible': '起付线',
    'policy.prepayRate': '乙类先自付比例',
    'policy.ceiling': '年度最高支付限额',
    'policy.rateAdjust': '比例调整',
    'policy.retireBonus': '退休 / 身份加成',
    'policy.deductibleUplift': '起付线上浮',
    'policy.segments': '分段报销比例',
    'policy.critical': '大病保险参数',
    'policy.rescue': '医疗救助参数',
    'name': '地区名称',
    'insuranceType': '参保类型',
    'hospitalLevel': '医院等级',
    'visitType': '就诊类型',
    'year': '适用年度',
    'caveats': '口径说明（文案）',
    'source.title': '依据文件标题',
    'source.docNo': '文号',
    'source.published': '发布时间',
    'source.effective': '生效时间',
    'source.url': '原文链接',
    'source.level': '来源等级',
    'source.short': '来源简称'
  };

  // 大病 / 救助的常用子字段
  var CRIT_KEYS = ['enabled', 'deductible', 'rate', 'highStart', 'highRate', 'ceiling'];
  var RESCUE_KEYS = ['enabled', 'rate', 'ceiling'];

  /** 把地区对象摊平成 { path: value }，用于逐字段比较 */
  function flattenRegion(r) {
    var out = {};
    if (!r) return out;

    CONFIG_KEYS.forEach(function (k) {
      if (r[k] !== undefined) out[k] = r[k];
    });

    var p = r.policy || {};
    RULE_KEYS.forEach(function (k) {
      out['policy.' + k] = p[k] === undefined ? null : p[k];
    });

    // 分段：统一成 [{cap, rate}]，便于逐段比较
    out['policy.segments'] = Array.isArray(p.segments)
      ? p.segments.map(function (s) { return { cap: isNil(s.cap) ? null : num(s.cap), rate: num(s.rate) }; })
      : null;

    // 大病
    if (p.critical && typeof p.critical === 'object') {
      var c = {};
      CRIT_KEYS.forEach(function (k) { c[k] = p.critical[k] === undefined ? null : p.critical[k]; });
      out['policy.critical'] = c;
    } else out['policy.critical'] = null;

    // 救助
    if (p.rescue && typeof p.rescue === 'object') {
      var s2 = {};
      RESCUE_KEYS.forEach(function (k) { s2[k] = p.rescue[k] === undefined ? null : p.rescue[k]; });
      out['policy.rescue'] = s2;
    } else out['policy.rescue'] = null;

    out['caveats'] = Array.isArray(r.caveats) ? r.caveats.slice() : [];

    var src = r.source || {};
    SOURCE_KEYS.forEach(function (k) {
      if (src[k] !== undefined) out['source.' + k] = src[k];
    });

    return out;
  }

  /** 差异分类：rule 影响算钱的数；config 影响口径匹配；text 只影响展示 */
  function classify(path) {
    if (path.indexOf('caveats') === 0) return 'text';
    if (path.indexOf('source.short') === 0 || path.indexOf('source.title') === 0) return 'text';
    if (path.indexOf('policy.') === 0) return 'rule';
    return 'config';
  }

  /** 面向人读的“旧值 → 新值” */
  function displayValue(path, v) {
    if (path === 'policy.segments') {
      if (!v || !v.length) return '（无分段）';
      return v.map(function (s, i) {
        return (isNil(s.cap) ? '起付线以上' : (i === 0 ? '起付线以上–' : '')) +
          (isNil(s.cap) ? '' : (s.cap >= 10000 ? (s.cap / 10000) + '万' : s.cap + '元')) +
          ' ' + s.rate + '%';
      }).join(' / ');
    }
    if (path === 'policy.critical') {
      if (!v || v.enabled !== true) return v ? '未启用' : '（无）';
      return '起付 ' + num(v.deductible).toLocaleString('zh-CN') + ' 元 / ' + num(v.rate) + '%' +
        (isNil(v.highStart) ? '' : '，超 ' + num(v.highStart).toLocaleString('zh-CN') + ' 元按 ' + num(v.highRate) + '%') +
        (isNil(v.ceiling) ? '' : '，年限 ' + num(v.ceiling).toLocaleString('zh-CN') + ' 元');
    }
    if (path === 'policy.rescue') {
      if (!v || v.enabled !== true) return v ? '未启用' : '（无）';
      return '救助比例 ' + num(v.rate) + '%' + (isNil(v.ceiling) ? '' : '，年限 ' + num(v.ceiling).toLocaleString('zh-CN') + ' 元');
    }
    if (path === 'caveats') {
      if (!v || !v.length) return '（空）';
      return v.length + ' 条说明';
    }
    if (isNil(v)) return '（空）';
    if (typeof v === 'number' && (path.indexOf('ceiling') >= 0 || path.indexOf('deductible') >= 0)) {
      return v.toLocaleString('zh-CN') + ' 元';
    }
    return String(v);
  }

  /**
   * 逐字段 diff
   * @returns [{path, label, kind, before, after, beforeText, afterText}]
   */
  function diffRegion(before, after) {
    var a = flattenRegion(before), b = flattenRegion(after);
    var paths = {};
    Object.keys(a).forEach(function (k) { paths[k] = 1; });
    Object.keys(b).forEach(function (k) { paths[k] = 1; });

    var changes = [];
    Object.keys(paths).forEach(function (path) {
      var va = a[path], vb = b[path];
      if (stable(va) === stable(vb)) return;
      changes.push({
        path: path,
        label: FIELD_LABELS[path] || path,
        kind: classify(path),
        before: clone(va === undefined ? null : va),
        after: clone(vb === undefined ? null : vb),
        beforeText: displayValue(path, va),
        afterText: displayValue(path, vb)
      });
    });
    return changes;
  }

  /* =========================================================
   * 三、校验：schema + 取值域 + 引擎试算
   * =======================================================*/

  function validateRegion(r, ctx) {
    var errors = [], warnings = [];
    var tag = (ctx || '') + (r && r.name ? r.name : (r && r.id) || '');
    if (!r || !r.id) { errors.push((tag || '地区') + '：缺少 id'); return { errors: errors, warnings: warnings }; }

    var p = r.policy || {};

    // 起付线
    if (!isNil(p.deductible)) {
      var d = Number(p.deductible);
      if (!isFinite(d) || d < 0) errors.push(tag + '：起付线必须是不小于 0 的数字');
      else if (d > 20000) warnings.push(tag + '：起付线 ' + d + ' 元偏高（全省上限约 1.37 万元），请复核');
    }

    // 比例
    ['rateAdjust', 'retireBonus', 'prepayRate', 'deductibleUplift'].forEach(function (k) {
      if (isNil(p[k])) return;
      var v = Number(p[k]);
      if (!isFinite(v)) { errors.push(tag + '：' + (FIELD_LABELS['policy.' + k] || k) + ' 不是数字'); return; }
      if (k === 'prepayRate' && (v < 0 || v > 100)) errors.push(tag + '：乙类先自付比例应在 0–100%');
      if (k === 'retireBonus' && (v < 0 || v > 30)) warnings.push(tag + '：退休加成 ' + v + ' 个百分点偏高，请复核');
      if (k === 'rateAdjust' && (v < -100 || v > 100)) errors.push(tag + '：比例调整超出 ±100 个百分点');
    });

    // 封顶
    if (!isNil(p.ceiling)) {
      var c = Number(p.ceiling);
      if (!isFinite(c) || c < 0) errors.push(tag + '：年度最高支付限额必须是不小于 0 的数字');
      else if (!isNil(p.deductible) && c > 0 && c <= Number(p.deductible)) {
        errors.push(tag + '：年度最高支付限额（' + c + '）不得小于起付线（' + p.deductible + '）');
      } else if (c > 5000000) warnings.push(tag + '：封顶线 ' + c + ' 元异常高，请确认不是把“万元”写成了“元”');
    }

    // 分段
    if (p.segments !== null && p.segments !== undefined) {
      if (!Array.isArray(p.segments) || !p.segments.length) {
        errors.push(tag + '：分段比例必须是非空数组');
      } else {
        var lastCap = -1, firstRate = null;
        p.segments.forEach(function (s, i) {
          var rate = Number(s && s.rate);
          if (!isFinite(rate) || rate < 0 || rate > 100) {
            errors.push(tag + '：第 ' + (i + 1) + ' 段比例必须在 0–100%');
          }
          if (i === 0) firstRate = rate;
          else if (rate < firstRate) {
            warnings.push(tag + '：第 ' + (i + 1) + ' 段比例低于第 1 段，请确认是否按费用递增设计');
          }
          if (!isNil(s && s.cap)) {
            var cap = Number(s.cap);
            if (!isFinite(cap) || cap <= 0) errors.push(tag + '：第 ' + (i + 1) + ' 段上限无效');
            else if (cap <= lastCap) errors.push(tag + '：分段上限必须逐段递增（第 ' + (i + 1) + ' 段）');
            else lastCap = cap;
          } else if (i !== p.segments.length - 1) {
            errors.push(tag + '：只有最后一段可以不设上限');
          }
        });
      }
    } else if (!isNil(p.ceiling) && Number(p.ceiling) > 0 && isNil(p.rateAdjust) && true) {
      // 无分段且无比例时，引擎会得到 0% 报销 —— 不阻断，仅提示
      warnings.push(tag + '：未设置分段比例，测算将按 0% 报销');
    }

    // 大病
    if (p.critical && p.critical.enabled === true) {
      var cr = Number(p.critical.rate);
      if (!isFinite(cr) || cr < 0 || cr > 100) errors.push(tag + '：大病保险比例必须在 0–100%');
      if (isNil(p.critical.deductible)) warnings.push(tag + '：大病保险未设起付标准，将按 0 元起付计算');
      if (!isNil(p.critical.highStart) && !isNil(p.critical.rate)) {
        if (Number(p.critical.highStart) < Number(p.critical.deductible || 0)) {
          errors.push(tag + '：大病保险高分段的起点不得低于起付标准');
        }
        var hr = p.critical.highRate;
        if (hr !== null && hr !== undefined && (!isFinite(Number(hr)) || Number(hr) < 0 || Number(hr) > 100)) {
          errors.push(tag + '：大病保险高分段比例必须在 0–100%');
        }
      }
    }

    return { errors: errors, warnings: warnings };
  }

  /** 引擎试算：验证变更后的规则能跑出合理结果（不抛错、不为负、不超过合规费用） */
  function smokeTest(region, engine) {
    var E = engine ||
      (typeof window !== 'undefined' ? (window.E || window.__MED_ENGINE__) : null);
    if (!E || typeof E.calculate !== 'function') {
      return { ok: true, skipped: true, rows: [], message: '未加载测算引擎，已跳过试算' };
    }
    var cases = [
      { label: '小额（8,000 元）', items: [{ name: '甲类', type: 'A', amount: 6000 }, { name: '乙类', type: 'B', amount: 2000, prepay: 10 }] },
      { label: '中额（3 万元）', items: [{ name: '甲类', type: 'A', amount: 20000 }, { name: '乙类', type: 'B', amount: 10000, prepay: 10 }] },
      { label: '高额（15 万元）', items: [{ name: '甲类', type: 'A', amount: 100000 }, { name: '乙类', type: 'B', amount: 50000, prepay: 10 }] }
    ];
    var p = region.policy || {};
    var rows = [], ok = true, problems = [];

    cases.forEach(function (cs) {
      var policy = {
        insured: true,
        prepayRate: isNil(p.prepayRate) ? 10 : num(p.prepayRate),
        deductible: isNil(p.deductible) ? 0 : num(p.deductible),
        deductibleUplift: isNil(p.deductibleUplift) ? 0 : num(p.deductibleUplift),
        ceiling: isNil(p.ceiling) ? '' : num(p.ceiling),
        rateAdjust: isNil(p.rateAdjust) ? 0 : num(p.rateAdjust),
        retireBonus: 0,
        usedDeductible: 0, usedBasicReimburse: 0,
        segments: Array.isArray(p.segments) && p.segments.length
          ? p.segments.map(function (s) { return { cap: isNil(s.cap) ? '' : num(s.cap), rate: num(s.rate) }; })
          : [{ cap: '', rate: 0 }],
        critical: p.critical && p.critical.enabled ? p.critical : { enabled: false },
        rescue: p.rescue && p.rescue.enabled ? p.rescue : { enabled: false }
      };
      try {
        var r = E.calculate({ items: cs.items, policy: policy });
        var bad = !isFinite(r.total) || !isFinite(r.totalReimburse) || !isFinite(r.finalSelf) ||
          r.totalReimburse < -0.01 || r.totalReimburse > r.total + 0.01 || r.finalSelf < -0.01;
        if (bad) { ok = false; problems.push(cs.label + '：结果异常（报销 ' + r.totalReimburse + ' / 总额 ' + r.total + '）'); }
        rows.push({
          label: cs.label,
          total: r.total,
          reimburse: r.totalReimburse,
          self: r.finalSelf,
          rate: r.total > 0 ? r.totalReimburse / r.total * 100 : 0,
          bad: bad
        });
      } catch (e) {
        ok = false;
        problems.push(cs.label + '：引擎报错 ' + (e && e.message ? e.message : e));
      }
    });

    return { ok: ok, skipped: false, rows: rows, message: ok ? '试算通过' : problems.join('；'), problems: problems };
  }

  /**
   * 校验整个补丁包
   * @param baseBundle {meta, regions}
   * @param patch {schema, id, source, baseVersion, changes[]}
   */
  function validatePatch(baseBundle, patch, opts) {
    var errors = [], warnings = [], o = opts || {};
    if (!patch || typeof patch !== 'object') return { ok: false, errors: ['补丁内容为空或不是对象'], warnings: [] };

    if (patch.schema && patch.schema !== SCHEMA) errors.push('补丁格式版本不支持：' + patch.schema);
    if (!Array.isArray(patch.changes) || !patch.changes.length) errors.push('补丁里没有任何变更项');
    if (!patch.source || !patch.source.title) warnings.push('补丁未注明来源文件标题，审计记录会缺少依据');

    var regions = (baseBundle && baseBundle.regions) || [];
    var byId = {};
    regions.forEach(function (r) { byId[r.id] = r; });

    var baseVersion = (baseBundle && baseBundle.meta && baseBundle.meta.version) || '';
    if (patch.baseVersion && baseVersion && patch.baseVersion !== baseVersion) {
      warnings.push('补丁基于库版本 ' + patch.baseVersion + '，当前为 ' + baseVersion + '，建议复核后再应用');
    }

    // 逐条 change 检查路径合法性
    var touched = {};
    (patch.changes || []).forEach(function (ch, i) {
      var tag = '第 ' + (i + 1) + ' 项';
      if (!ch || !ch.regionId) { errors.push(tag + '：缺少 regionId'); return; }
      if (!byId[ch.regionId]) { errors.push(tag + '：地区 ' + ch.regionId + ' 不在当前政策库中'); return; }
      if (!ch.path) { errors.push(tag + '：缺少 path'); return; }
      var allowed = FIELD_LABELS[ch.path] ||
        /^policy\.(critical|rescue)\./.test(ch.path);
      if (!allowed) { errors.push(tag + '：未知字段路径 ' + ch.path); return; }
      touched[ch.regionId] = 1;
    });

    // 组装变更后的地区对象，再校验每个地区
    var patched = {}, smoke = {};
    Object.keys(touched).forEach(function (rid) {
      var next = clone(byId[rid]);
      (patch.changes || []).forEach(function (ch) {
        if (ch.regionId !== rid) return;
        setPath(next, ch.path, clone(ch.after));
      });
      patched[rid] = next;
      var vr = validateRegion(next, '');
      vr.errors.forEach(function (e) { errors.push(e); });
      vr.warnings.forEach(function (w) { warnings.push(w); });
      if (o.engine !== false) {
        smoke[rid] = smokeTest(next, o.engineInstance);
        if (!smoke[rid].ok) smoke[rid].problems.forEach(function (m) { errors.push(next.name + '：' + m); });
      }
    });

    return {
      ok: errors.length === 0,
      errors: errors,
      warnings: warnings,
      patched: patched,
      smoke: smoke
    };
  }

  /** 按 a.b.c 路径写值（segments / critical 这类整体替换） */
  function setPath(obj, path, value) {
    var parts = String(path).split('.');
    var cur = obj;
    for (var i = 0; i < parts.length - 1; i++) {
      if (cur[parts[i]] === null || cur[parts[i]] === undefined || typeof cur[parts[i]] !== 'object') {
        cur[parts[i]] = {};
      }
      cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = value;
    return obj;
  }

  function getPath(obj, path) {
    var parts = String(path).split('.'), cur = obj;
    for (var i = 0; i < parts.length; i++) {
      if (cur === null || cur === undefined) return undefined;
      cur = cur[parts[i]];
    }
    return cur;
  }

  /* =========================================================
   * 四、应用与覆盖层
   * =======================================================*/

  /** 纯函数：返回合并后的新 bundle，不改动传入对象 */
  function applyPatch(baseBundle, patch) {
    var bundle = clone(baseBundle);
    var idx = {};
    bundle.regions.forEach(function (r, i) { idx[r.id] = i; });
    (patch.changes || []).forEach(function (ch) {
      var i = idx[ch.regionId];
      if (i === undefined) return;
      var target = bundle.regions[i];
      setPath(target, ch.path, clone(ch.after));
      target.updatedAt = patch.appliedAt || nowIso();
      target.updatedFrom = patch.id || '';
    });
    bundle.meta = bundle.meta || {};
    bundle.meta.overlay = bundle.meta.overlay || {};
    bundle.meta.overlay.patches = (bundle.meta.overlay.patches || []).concat([{
      id: patch.id, at: patch.appliedAt || nowIso(),
      source: patch.source ? patch.source.title : '', count: (patch.changes || []).length
    }]);
    bundle.meta.overlayCount = (bundle.meta.overlayCount || 0) + (patch.changes || []).length;
    return bundle;
  }

  function getOverlay() {
    var o = readJson(LS_OVERLAY, null);
    if (!o || !Array.isArray(o.patches)) return { version: 1, baseVersion: '', patches: [], at: '' };
    return o;
  }

  /**
   * 合并覆盖层。任何异常都返回原 bundle —— 保证主站功能不受影响。
   * @returns 合并后的 bundle（meta.overlay 里有说明）
   */
  function mergeOverlay(baseBundle) {
    var bundle = baseBundle;
    try {
      var ov = getOverlay();
      if (!ov.patches || !ov.patches.length) return bundle;

      // 基线版本变了（站点发新版）就丢弃旧覆盖层，避免旧补丁打在新规则上
      var baseVersion = (baseBundle && baseBundle.meta && baseBundle.meta.version) || '';
      if (ov.baseVersion && baseVersion && ov.baseVersion !== baseVersion) {
        return withMeta(bundle, {
          overlayStale: true,
          overlayNote: '本地有 ' + ov.patches.length + ' 条未发布变更，基于旧库版本 ' + ov.baseVersion + '，已忽略'
        });
      }

      var out = clone(baseBundle);
      var applied = 0, failed = 0;
      ov.patches.forEach(function (p) {
        try {
          var v = validatePatch(out, p, { engine: false });
          if (!v.ok) { failed++; return; }
          out = applyPatch(out, p);
          applied++;
        } catch (e) { failed++; }
      });
      out.meta = out.meta || {};
      out.meta.overlayCount = applied;
      out.meta.overlayFailed = failed;
      out.meta.overlayAppliedAt = ov.at;
      return out;
    } catch (e) {
      // 静默降级：主站继续用基线
      return withMeta(bundle, { overlayError: e && e.message ? e.message : String(e) });
    }
  }

  function withMeta(bundle, extra) {
    if (!bundle) return bundle;
    var out = clone(bundle);
    out.meta = out.meta || {};
    Object.keys(extra).forEach(function (k) { out.meta[k] = extra[k]; });
    return out;
  }

  /**
   * 提交一条补丁：校验 → 写入覆盖层 → 记录审计。
   * 任一步失败：恢复旧覆盖层，不改动任何现有数据，返回 {ok:false, errors}
   */
  function commitPatch(baseBundle, patch, meta) {
    var audit = {
      id: patch.id || uid('chg'),
      at: nowIso(),
      source: patch.source || {},
      baseVersion: (baseBundle && baseBundle.meta && baseBundle.meta.version) || '',
      changeCount: (patch.changes || []).length,
      regionIds: uniq((patch.changes || []).map(function (c) { return c.regionId; })),
      changes: (patch.changes || []).map(function (c) {
        return {
          regionId: c.regionId, path: c.path, label: FIELD_LABELS[c.path] || c.path,
          kind: classify(c.path), before: c.before, after: c.after,
          beforeText: displayValue(c.path, c.before), afterText: displayValue(c.path, c.after)
        };
      }),
      result: 'pending',
      error: '',
      beforeHash: '',
      afterHash: '',
      operator: (meta && meta.operator) || '本机操作'
    };

    var oldOverlay = null, oldRaw = null;
    try {
      var v = validatePatch(baseBundle, patch, meta && meta.engineInstance ? { engineInstance: meta.engineInstance } : {});
      if (!v.ok) {
        audit.result = 'failed';
        audit.error = v.errors.join('；');
        audit.warnings = v.warnings;
        addAudit(audit);
        return { ok: false, errors: v.errors, warnings: v.warnings, audit: audit, validation: v };
      }

      audit.warnings = v.warnings;

      // 记录前后快照指纹
      var patchedBundle = applyPatch(baseBundle, patch);
      audit.beforeHash = hash(stable(baseBundle.regions));
      audit.afterHash = hash(stable(patchedBundle.regions));

      // 落盘：先备份旧值，失败即回滚
      oldOverlay = getOverlay();
      oldRaw = JSON.stringify(oldOverlay);

      var nextOverlay = clone(oldOverlay);
      nextOverlay.baseVersion = (baseBundle && baseBundle.meta && baseBundle.meta.version) || '';
      nextOverlay.at = audit.at;
      nextOverlay.patches = (nextOverlay.patches || []).concat([{
        schema: SCHEMA,
        id: audit.id,
        baseVersion: patch.baseVersion || nextOverlay.baseVersion,
        source: patch.source || {},
        appliedAt: audit.at,
        changes: patch.changes
      }]);
      writeJson(LS_OVERLAY, nextOverlay);

      // 回读校验：确认写进去的能正常合并
      var check = mergeOverlay(baseBundle);
      if (!check || (check.meta && check.meta.overlayFailed)) {
        throw new Error('写入后回读校验失败（覆盖层合并异常）');
      }

      audit.result = 'success';
      addAudit(audit);
      return { ok: true, errors: [], warnings: v.warnings, audit: audit, bundle: check, validation: v };
    } catch (e) {
      // 回滚覆盖层
      try {
        if (oldRaw !== null) {
          var ls = store();
          if (ls) ls.setItem(LS_OVERLAY, oldRaw);
        }
      } catch (e2) { /* 回滚失败也不能影响主站，仅记录 */ }

      audit.result = 'failed';
      audit.error = (e && e.message ? e.message : String(e)) + '（已恢复原有状态）';
      addAudit(audit);
      return { ok: false, errors: [audit.error], audit: audit };
    }
  }

  function uniq(a) {
    var s = {}, out = [];
    a.forEach(function (x) { if (x && !s[x]) { s[x] = 1; out.push(x); } });
    return out;
  }

  /* =========================================================
   * 五、审计日志
   * =======================================================*/

  function listAudit() {
    var a = readJson(LS_AUDIT, []);
    return Array.isArray(a) ? a : [];
  }

  function addAudit(entry) {
    try {
      var a = listAudit();
      a.unshift(entry);
      if (a.length > AUDIT_LIMIT) a = a.slice(0, AUDIT_LIMIT);
      writeJson(LS_AUDIT, a);
      return entry;
    } catch (e) { return entry; }
  }

  function clearAudit() {
    try {
      var ls = store();
      if (ls) ls.removeItem(LS_AUDIT);
    } catch (e) {}
  }

  /** 撤销整个覆盖层，回到基线 */
  function rollbackAll() {
    var before = getOverlay();
    try {
      var ls = store();
      if (ls) ls.removeItem(LS_OVERLAY);
      addAudit({
        id: uid('rb'),
        at: nowIso(),
        source: { title: '手动回滚（撤销全部本地变更）', type: 'rollback' },
        baseVersion: before.baseVersion,
        changeCount: (before.patches || []).reduce(function (n, p) { return n + (p.changes || []).length; }, 0),
        regionIds: uniq((before.patches || []).reduce(function (acc, p) {
          return acc.concat((p.changes || []).map(function (c) { return c.regionId; }));
        }, [])),
        changes: [],
        result: 'success',
        error: '',
        beforeHash: hash(stable(before.patches)),
        afterHash: hash(stable('')),
        operator: '本机操作'
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  /** 撤销到指定审计点之前（按补丁 id 逐个移除） */
  function rollbackTo(auditId) {
    var ov = getOverlay();
    var keep = [], dropped = 0;
    (ov.patches || []).forEach(function (p) {
      if (p.id === auditId) { dropped = 1; return; }
      if (dropped === 1) return;       // 该条及其之后的都移除
      keep.push(p);
    });
    if (dropped !== 1) return { ok: false, error: '未找到该变更记录，可能已被回滚' };
    try {
      var ls = store();
      if (!keep.length) { if (ls) ls.removeItem(LS_OVERLAY); }
      else {
        ov.patches = keep;
        ov.at = nowIso();
        writeJson(LS_OVERLAY, ov);
      }
      addAudit({
        id: uid('rb'), at: nowIso(),
        source: { title: '回滚到变更前状态', type: 'rollback' },
        baseVersion: ov.baseVersion, changeCount: 0, regionIds: [], changes: [],
        result: 'success', error: '', target: auditId, operator: '本机操作'
      });
      return { ok: true };
    } catch (e) { return { ok: false, error: e.message }; }
  }

  /* =========================================================
   * 六、政策原文 → 候选变更（启发式，需人工确认）
   * =======================================================*/

  var CN_NUM = { '零': 0, '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };

  function toAmount(raw, unit) {
    var v = parseFloat(raw);
    if (!isFinite(v)) return null;
    if (unit && /万/.test(unit)) v = v * 10000;
    return Math.round(v * 100) / 100;
  }

  /** 把文本切成句子（保留原句作为证据） */
  function sentences(text) {
    return String(text || '')
      .replace(/\r/g, '')
      .split(/(?<=[。；;！？\n])/)
      .map(function (s) { return s.trim(); })
      .filter(function (s) { return s.length > 1; });
  }

  /**
   * 从政策原文里抽取候选字段。
   * 只对“三级医院 / 住院 / 职工”口径做定向抽取；命中多个值时全部返回，标不同置信度，
   * 交给人工在差异表里挑一个 —— 不做静默猜测。
   *
   * @param {string} text 政策原文
   * @param {object} opt  { hospitalLevel:'三级', insuranceType:'职工' }
   * @returns {object} { values:{...}, candidates:[{path,value,confidence,evidence}], warnings:[] }
   */
  function parsePolicyText(text, opt) {
    var o = opt || {};
    var level = o.hospitalLevel || '三级';
    var want = o.insuranceType || '职工';
    var sents = sentences(text);
    var candidates = [], warnings = [];

    function push(path, value, confidence, evidence, why) {
      candidates.push({ path: path, value: value, confidence: confidence, evidence: evidence, why: why || '' });
    }

    // --- 起付线 ---
    // 真实文件常见两种写法：
    //   a) 三级定点医疗机构1000元/次（省略“起付”二字）
    //   b) 起付标准…三级…800 元（等级在金额之后）
    // 采用句子级抽取：句中出现该等级时，取等级之后最近的“金额”，
    // 同句含“起付”才给高置信度，否则降为低置信度交人工核对。
    var amtRe0 = /(\d+(?:\.\d+)?)\s*(万?元)/g;
    sents.forEach(function (sent) {
      if (sent.indexOf(level) < 0) return;
      var hasDed = /起付/.test(sent);
      var tail = sent.slice(sent.indexOf(level));
      var m0, found = null;
      amtRe0.lastIndex = 0;
      while ((m0 = amtRe0.exec(tail)) !== null) {
        var amt0 = toAmount(m0[1], m0[2]);
        if (amt0 === null || amt0 <= 0) continue;
        found = amt0;
        break;
      }
      if (found !== null) {
        push('policy.deductible', found, hasDed ? 'high' : 'low', sent,
          hasDed ? '起付线（同句含“起付”）' : '同级医院首个金额，请核对是否为起付线');
      }
    });
    // 等级在金额之后的写法
    var dPat2 = new RegExp('起付(?:标准|线)?[^。；;]{0,40}?' + level + '[^。；;0-9]{0,12}?(\\d+(?:\\.\\d+)?)\\s*(万?元)', 'g');
    var mD;
    while ((mD = dPat2.exec(text)) !== null) {
      var amtD = toAmount(mD[1], mD[2]);
      if (amtD === null || amtD <= 0) continue;
      push('policy.deductible', amtD, 'medium', snippet(text, mD.index), '起付线（起付在前、等级在后）');
    }

    // --- 支付比例 ---
    // 句子里出现“支付比例 / 报销比例 / 共付段”时，同句的“等级 + 百分比”可信度高。
    var rPat1 = new RegExp(level + '[^。；;]{0,30}?(?:支付|报销)比例?[^。；;0-9]{0,10}?(\\d+(?:\\.\\d+)?)\\s*%', 'g');
    var rPat2 = new RegExp(level + '[^。；;]{0,20}?(\\d{2}(?:\\.\\d+)?)\\s*%', 'g');
    var rPat3 = new RegExp('(?:支付|报销)比例[^。；;]{0,40}?' + level + '[^。；;0-9]{0,12}?(\\d{2}(?:\\.\\d+)?)\\s*%', 'g');
    [[rPat1, 'high'], [rPat2, 'auto'], [rPat3, 'medium']].forEach(function (pair) {
      var re = pair[0], m, guard = 0;
      while ((m = re.exec(text)) !== null && guard++ < 40) {
        var v = parseFloat(m[1]);
        if (!isFinite(v) || v <= 0 || v > 100) continue;
        var conf = pair[1];
        if (conf === 'auto') {
          conf = /(?:支付|报销)比例|共付段|统筹基金支付/.test(sentAt(text, m.index)) ? 'high' : 'low';
        }
        push('policy.segments', v, conf, snippet(text, m.index), '报销比例（按单段整体替换）');
      }
    });

    // --- 封顶线 ---
    // 关键词后 60 字内取第一个“金额”，但要跳过年份（“2026年”这类）。
    // 政策原文常写成“最高支付限额……2026年为695022元”，中间夹着年份。
    var cKey = /(?:年度)?(?:最高支付限额|封顶线|统筹基金[^。；;]{0,10}限额)/g;
    var cm;
    while ((cm = cKey.exec(text)) !== null) {
      var seg = text.slice(cm.index, cm.index + 60);
      var amtRe2 = /(\d+(?:\.\d+)?)\s*(万?元)/g, am;
      while ((am = amtRe2.exec(seg)) !== null) {
        var rest = seg.slice(am.index + am[0].length);
        // 4 位数字且后面紧跟「年」→ 判定为年份，跳过
        if (/^\s*年/.test(rest) && /^\d{4}$/.test(am[1])) continue;
        var amt2 = toAmount(am[1], am[2]);
        if (amt2 === null || amt2 <= 0) continue;
        push('policy.ceiling', amt2, 'high', snippet(text, cm.index), '年度最高支付限额');
        break;
      }
    }

    // “不设封顶线 / 无上限”
    if (/(?:不设|无|取消)\s*(?:年度)?(?:最高支付限额|封顶线)/.test(text)) {
      push('policy.ceiling', null, 'medium', snippet(text, text.search(/(?:不设|无|取消)\s*(?:年度)?(?:最高支付限额|封顶线)/)), '明确不设封顶线，置空表示不限');
    }

    // --- 文号 ---
    var docRe = /([\u4e00-\u9fa5]{1,10}[〔\[【]\s*\d{4}\s*[〕\]】]\s*\d+\s*号)/g;
    var dm;
    while ((dm = docRe.exec(text)) !== null) {
      push('source.docNo', dm[1].replace(/\s+/g, ''), 'high', snippet(text, dm.index), '文号');
      break;
    }

    // --- 生效日期 ---
    var effRe = /自?\s*(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日起(?:施行|执行|实施|生效)?/;
    var em = effRe.exec(text);
    if (em) {
      var iso = em[1] + '-' + ('0' + em[2]).slice(-2) + '-' + ('0' + em[3]).slice(-2);
      push('source.effective', iso, 'high', snippet(text, em.index), '生效时间');
    }

    // --- 口径提示（不改数据，只提示） ---
    if (/居民医保/.test(text) && !/职工/.test(text)) {
      warnings.push('原文主要讲居民医保，与本地条目的职工医保口径不一致，请勿直接套用');
    }
    if (!new RegExp(level).test(text)) {
      warnings.push('原文中没有出现「' + level + '」，抽取结果可能来自其他医院等级');
    }
    if (/(二级|一级)/.test(text) && new RegExp(level).test(text)) {
      warnings.push('原文同时提到多个医院等级，请注意核对抽取值对应的是哪一级');
    }

    // 去重：同一 path+value 只留置信度最高的
    var seen = {};
    candidates = candidates.filter(function (c) {
      var k = c.path + '=' + stable(c.value);
      if (seen[k]) return false;
      seen[k] = 1;
      return true;
    });
    var order = { high: 0, medium: 1, low: 2 };
    candidates.sort(function (a, b) { return order[a.confidence] - order[b.confidence]; });

    return { candidates: candidates, warnings: warnings, sentenceCount: sents.length };
  }

  function snippet(text, idx) {
    var s = Math.max(0, idx - 30), e = Math.min(text.length, idx + 90);
    return (s > 0 ? '…' : '') + text.slice(s, e).replace(/\s+/g, ' ').trim() + (e < text.length ? '…' : '');
  }

  /** 取包含指定位置的整句（用于判断上下文） */
  function sentAt(text, idx) {
    var start = 0, i;
    for (i = idx; i > 0; i--) {
      if (/[。；;！？\n]/.test(text.charAt(i - 1))) { start = i; break; }
    }
    var end = text.length;
    for (i = idx; i < text.length; i++) {
      if (/[。；;！？\n]/.test(text.charAt(i))) { end = i + 1; break; }
    }
    return text.slice(start, end);
  }

  /** 把人工选定的候选项组装成补丁包 */
  function buildPatch(regionId, picks, meta) {
    var m = meta || {};
    return {
      schema: SCHEMA,
      id: m.id || uid('patch'),
      baseVersion: m.baseVersion || '',
      createdAt: nowIso(),
      source: m.source || { title: '未注明来源', type: m.type || 'text' },
      changes: (picks || []).map(function (p) {
        return {
          regionId: regionId,
          path: p.path,
          before: p.before === undefined ? null : p.before,
          after: p.after,
          kind: classify(p.path),
          note: p.note || '',
          confidence: p.confidence || '',
          evidence: p.evidence || ''
        };
      })
    };
  }

  /** 生成可发布的合并结果（供下载后覆盖基线文件） */
  function serializeBundle(bundle) {
    var out = clone(bundle);
    if (out.meta) {
      delete out.meta.overlay;
      delete out.meta.overlayCount;
      delete out.meta.overlayFailed;
      delete out.meta.overlayAppliedAt;
      delete out.meta.overlayStale;
      delete out.meta.overlayNote;
      delete out.meta.overlayError;
    }
    return JSON.stringify(out, null, 2);
  }

  return {
    SCHEMA: SCHEMA,
    // 比对
    flattenRegion: flattenRegion,
    diffRegion: diffRegion,
    displayValue: displayValue,
    classify: classify,
    FIELD_LABELS: FIELD_LABELS,
    // 校验
    validateRegion: validateRegion,
    validatePatch: validatePatch,
    smokeTest: smokeTest,
    // 应用
    applyPatch: applyPatch,
    commitPatch: commitPatch,
    mergeOverlay: mergeOverlay,
    getOverlay: getOverlay,
    // 审计
    listAudit: listAudit,
    addAudit: addAudit,
    clearAudit: clearAudit,
    rollbackAll: rollbackAll,
    rollbackTo: rollbackTo,
    // 接入
    parsePolicyText: parsePolicyText,
    buildPatch: buildPatch,
    serializeBundle: serializeBundle,
    // 工具
    hash: hash,
    stable: stable,
    uid: uid,
    setPath: setPath,
    getPath: getPath
  };
});
