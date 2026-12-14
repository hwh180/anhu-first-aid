/*!
 * policy-health.js — 政策库核验时效雷达（只读诊断）
 * ---------------------------------------------------------------------------
 * 解决的问题：「政策悄悄变了，但没人知道该去复核哪一条」。
 * 它不修改任何数据，只把每个地区的待复核风险算出来，按紧迫度排序，
 * 并给出下次复核日与建议动作。
 *
 * 三类规则：
 *   ① 生效期：年度滚动型是否跨年度、日期型是否未施行或长期未更新、有效期是否将届满
 *   ② 来源质量：是否缺原文链接、缺文号、只有解读稿（B）、还是推算值（C）
 *   ③ 核验时效：距上次核验的天数（90 天提醒 / 180 天升级）
 *
 * 无第三方依赖；浏览器挂 window.PolicyHealth，Node 下 module.exports。
 * ---------------------------------------------------------------------------
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PolicyHealth = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DAY = 86400000;
  var LV = { high: 3, mid: 2, low: 1, ok: 0 };
  var CHECK_SOON = 90;     // 超过 90 天未核验 → 轻微提醒
  var CHECK_HALF = 180;    // 超过 180 天未核验 → 提醒
  var CHECK_STALE = 365;   // 超过 365 天未核验 → 升级为高优先
  var LONG_LIVED = 540;    // 日期型文件生效超过 540 天 → 提示可能已修订
  var EXPIRE_WARN = 90;    // 有效期剩余不足 90 天 → 高优先
  var REVIEW_CYCLE = 90;   // 常规复核周期

  /* ============================ 日期工具 ============================ */
  function iso(ms) {
    var d = new Date(ms);
    var y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, dd = d.getUTCDate();
    return y + '-' + (m < 10 ? '0' + m : m) + '-' + (dd < 10 ? '0' + dd : dd);
  }
  function parseISO(s) {
    if (typeof s !== 'string') return null;
    var m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (!m) return null;
    return Date.UTC(+m[1], +m[2] - 1, +m[3]);
  }
  function diffDays(a, b) { return Math.round((a - b) / DAY); }
  function addDays(t, n) { return t + n * DAY; }
  function todayT(opt) {
    if (opt && opt.today) {
      var t = parseISO(opt.today);
      if (t !== null) return t;
    }
    var n = new Date();
    return Date.UTC(n.getFullYear(), n.getMonth(), n.getDate());
  }

  /* ======================= 生效期文本 → 结构化 ======================= */
  /**
   * 政策库里的 effective 是人写的自由文本，形如：
   *   "2026-05-01" / "2026-06-26 实施，有效期至 2027-06-30" / "2026 年度" / "现行" / "2024"
   * 这里把它归成四类，后续规则只认 kind，不再猜文本。
   */
  function parseEffective(text) {
    var s = String(text == null ? '' : text).trim();
    var out = { kind: 'unknown', from: null, until: null, year: null, raw: s };
    if (!s) return out;

    var um = s.match(/有效期至\s*(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (um) out.until = Date.UTC(+um[1], +um[2] - 1, +um[3]);

    var fm = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (fm) {
      out.kind = 'date';
      out.from = Date.UTC(+fm[1], +fm[2] - 1, +fm[3]);
      return out;
    }
    if (/(现行|沿用|继续执行|有效)/.test(s) && !/\d{4}/.test(s)) {
      out.kind = 'current';
      return out;
    }
    var ym = s.match(/(\d{4})/);
    if (ym) {
      // 「2026 年度」「2026 执行」是待遇年度口径（每年会变）；
      // 只写「2024」通常是文件年份（办法类文件多年不修订），两者不能同等对待。
      if (/(年度|执行|待遇标准|标准表)/.test(s)) {
        out.kind = 'annual';
        out.year = +ym[1];
      } else {
        out.kind = 'doc_year';
        out.year = +ym[1];
      }
      return out;
    }
    out.kind = 'current';
    return out;
  }

  function reason(code, level, text, action) {
    return { code: code, level: level, text: text, action: action || '' };
  }

  /** djb2：用来把复核日错开，同一地区每次算出来一样，稳定可复现 */
  function djb2(s) {
    var h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) & 0x7fffffff;
    return h;
  }

  /* ========================= 单地区评估 ========================= */
  function assessRegion(r, meta, T) {
    var s = r.source || {};
    var eff = parseEffective(s.effective);
    var Ty = new Date(T).getUTCFullYear();
    var Tm = new Date(T).getUTCMonth() + 1;
    var rs = [];

    /* ① 生效期 */
    if (eff.kind === 'date') {
      var fromDays = diffDays(T, eff.from);        // >0 已生效天数
      if (fromDays < 0) {
        rs.push(reason('NOT_YET', 'mid',
          '文件 ' + iso(eff.from) + ' 起施行，还有 ' + (-fromDays) + ' 天',
          '施行当日核对正式待遇参数，确认与文件一致'));
      } else if (fromDays > LONG_LIVED) {
        rs.push(reason('LONG_LIVED', 'low',
          '文件已生效 ' + fromDays + ' 天，期间可能有修订或补充通知',
          '查一次该文件是否仍现行有效、有无新文号替代'));
      }
    } else if (eff.kind === 'annual') {
      if (!eff.year) {
        rs.push(reason('NO_DATE', 'mid', '生效期写作「' + eff.raw + '」，无法解析出年度', '补录明确的年度或生效日期'));
      } else if (eff.year < Ty) {
        rs.push(reason('ANNUAL_STALE', 'high',
          '标注「' + eff.raw + '」，已是 ' + (Ty - eff.year) + ' 年前的标准，而医保待遇通常按年度调整',
          '检索 ' + Ty + ' 年度待遇标准通知，确认是否已替换'));
      } else if (eff.year === Ty && Tm <= 2) {
        rs.push(reason('ANNUAL_EARLY', 'mid',
          Ty + ' 年初，本年度待遇标准可能刚发布或尚未发布',
          '核对本年度通知，确认起付线与比例是否有变'));
      }
    } else if (eff.kind === 'doc_year') {
      // 办法类文件（多年不修订）只记文件年份，不按年度滚动判断，只在年头久时轻提示
      if (eff.year && eff.year <= Ty - 3) {
        rs.push(reason('DOC_AGED', 'low',
          '所依据文件为 ' + eff.year + ' 年印发，距今 ' + (Ty - eff.year) + ' 年',
          '确认该办法是否已被修订或废止'));
      }
    } else {
      rs.push(reason('NO_DATE', 'mid',
        '生效期只写「' + (eff.raw || '空') + '」，没有具体日期，无法判断是否跨年调整',
        '补录文号与生效日期（至少到年）'));
    }

    /* 有效期届满 */
    if (eff.until != null) {
      var untilDays = diffDays(eff.until, T);
      if (untilDays < 0) {
        rs.push(reason('EXPIRED', 'high',
          '文件有效期已于 ' + iso(eff.until) + ' 届满（' + (-untilDays) + ' 天前）',
          '确认是否已有接续文件，否则本条数据可能已失效'));
      } else if (untilDays <= EXPIRE_WARN) {
        rs.push(reason('EXPIRING', 'high',
          '有效期至 ' + iso(eff.until) + '，仅剩 ' + untilDays + ' 天',
          '提前检索接续文件，避免过期后仍按旧标准计算'));
      } else if (untilDays <= 180) {
        rs.push(reason('EXPIRING_SOON', 'mid',
          '有效期至 ' + iso(eff.until) + '，剩 ' + untilDays + ' 天',
          '排入下季度复核'));
      }
    }

    /* ② 来源质量 */
    if (!s.url) rs.push(reason('NO_URL', 'mid', '没有原文链接，无法复核', '补录官方原文地址'));
    if (!s.docNo) rs.push(reason('DOCNO_MISSING', 'low', '未记录文号，引用与追溯不便', '尽量补录文号'));
    if (s.level === 'C') {
      rs.push(reason('LEVEL_C', 'high', '数值系按官方公式与公布参数推算，非文件直引', '找到发布原文并替换推算值'));
    } else if (s.level === 'B') {
      rs.push(reason('LEVEL_B', 'low', '来源为解读稿 / 答复 / 办事指南，不是规范性文件本身', '优先替换为规范性文件原文'));
    }

    /* ③ 核验时效 */
    var checked = s.checkedAt || (meta && meta.verifiedAt) || '';
    var cT = parseISO(checked);
    var checkAge = cT === null ? null : diffDays(T, cT);
    if (checkAge === null) {
      rs.push(reason('NEVER_CHECKED', 'mid', '没有核验记录', '做一次原文核对并记录核验日期'));
    } else if (checkAge > CHECK_STALE) {
      rs.push(reason('CHECK_STALE', 'high', '距上次核验已 ' + checkAge + ' 天（超过一年）', '重新核对原文，或确认无需变更后刷新核验日'));
    } else if (checkAge > CHECK_HALF) {
      rs.push(reason('CHECK_HALF', 'mid', '距上次核验已 ' + checkAge + ' 天（超过半年）', '安排一次复核'));
    } else if (checkAge > CHECK_SOON) {
      rs.push(reason('CHECK_SOON', 'low', '距上次核验 ' + checkAge + ' 天', '可排入下轮复核'));
    }

    /* 汇总等级与得分 */
    var level = 'ok', score = 0;
    rs.forEach(function (x) {
      score += LV[x.level];
      if (LV[x.level] > LV[level]) level = x.level;
    });
    rs.sort(function (a, b) { return LV[b.level] - LV[a.level]; });

    /* 下次复核日：取各约束里最早的。常规复核日按地区错开，避免全部同日到期 */
    var cands = [];
    if (cT !== null) cands.push(addDays(cT, 60 + (djb2(String(r.id)) % 60)));
    if (eff.kind === 'annual' && eff.year) {
      cands.push(eff.year < Ty ? T : parseISO((eff.year + 1) + '-01-10'));
    }
    if (eff.kind === 'date' && eff.from > T) cands.push(eff.from);
    if (eff.until != null) cands.push(addDays(eff.until, -30));
    if (!cands.length) cands.push(addDays(T, REVIEW_CYCLE));
    var due = cands.reduce(function (a, b) { return a < b ? a : b; });

    return {
      regionId: r.id,
      name: r.name,
      level: level,
      score: score,
      reasons: rs,
      action: rs.length ? rs[0].action : '',
      topCode: rs.length ? rs[0].code : '',
      due: iso(due),
      reviewIn: diffDays(due, T),
      checkedAt: cT === null ? '' : iso(cT),
      checkAge: checkAge,
      effective: eff.raw,
      effKind: eff.kind,
      docNo: s.docNo || '',
      url: s.url || '',
      sourceLevel: s.level || ''
    };
  }

  /* ============================ 总入口 ============================ */
  /**
   * assess(bundle, {today:'2026-12-09'}) →
   *   { today, items[], counts:{high,mid,low,ok}, total, rules[] }
   */
  function assess(bundle, opt) {
    var T = todayT(opt);
    var meta = (bundle && bundle.meta) || {};
    var regions = (bundle && bundle.regions) || [];
    var items = regions.map(function (r) { return assessRegion(r, meta, T); });

    items.sort(function (a, b) {
      if (LV[b.level] !== LV[a.level]) return LV[b.level] - LV[a.level];
      if (a.reviewIn !== b.reviewIn) return a.reviewIn - b.reviewIn;
      return String(a.name).localeCompare(String(b.name), 'zh');
    });

    var counts = { high: 0, mid: 0, low: 0, ok: 0 };
    items.forEach(function (x) { counts[x.level] += 1; });

    return {
      today: iso(T),
      items: items,
      counts: counts,
      total: items.length,
      rules: RULES
    };
  }

  /** 轻量版：只算几个数，给页面角标用 */
  function quick(bundle, opt) {
    var res = assess(bundle, opt);
    var overdue = res.items.filter(function (x) { return x.reviewIn < 0 && x.level !== 'ok'; }).length;
    var soon = res.items.filter(function (x) { return x.reviewIn >= 0 && x.reviewIn <= 30 && x.level !== 'ok'; }).length;
    return {
      today: res.today,
      high: res.counts.high,
      mid: res.counts.mid,
      low: res.counts.low,
      ok: res.counts.ok,
      overdue: overdue,
      soon: soon,
      total: res.total,
      top: res.items.filter(function (x) { return x.level === 'high'; }).slice(0, 3)
    };
  }

  /** 导出待复核清单（Markdown，可直接贴进任务系统或发给人） */
  function toMarkdown(res, opt) {
    opt = opt || {};
    var only = opt.only || 'actionable';
    var rows = res.items.filter(function (x) {
      if (only === 'high') return x.level === 'high';
      if (only === 'actionable') return x.level !== 'ok';
      return true;
    });
    var out = [];
    out.push('# 政策库核验待办（' + res.today + '）');
    out.push('');
    out.push('共 ' + res.total + ' 个地区：高优先 ' + res.counts.high +
      ' · 中 ' + res.counts.mid + ' · 低 ' + res.counts.low + ' · 无需处理 ' + res.counts.ok);
    out.push('');
    out.push('| 地区 | 优先级 | 待复核原因 | 建议动作 | 下次复核 | 上次核验 | 原文 |');
    out.push('|---|---|---|---|---|---|---|');
    rows.forEach(function (x) {
      var why = x.reasons.map(function (r2) { return r2.text; }).join('；');
      var dueTxt = x.reviewIn < 0 ? '已逾期 ' + (-x.reviewIn) + ' 天' : (x.reviewIn === 0 ? '今日' : '还剩 ' + x.reviewIn + ' 天');
      out.push('| ' + x.name + ' | ' + LVNAME[x.level] + ' | ' + why + ' | ' + x.action +
        ' | ' + x.due + '（' + dueTxt + '） | ' + (x.checkedAt || '无') + ' | ' + (x.url ? '[原文](' + x.url + ')' : '缺') + ' |');
    });
    out.push('');
    out.push('> 核验办法：打开原文核对起付线、报销比例、封顶线三项；有变化则到「政策变更台」粘贴原文生成补丁，校验通过后发布。');
    return out.join('\n');
  }

  var LVNAME = { high: '高', mid: '中', low: '低', ok: '—' };

  var RULES = [
    { code: 'ANNUAL_STALE', level: 'high', name: '跨年度未更新', desc: '生效期写作「2026 年度」等年度口径，而当前已是之后的年度' },
    { code: 'EXPIRED', level: 'high', name: '有效期已届满', desc: '文件写明有效期至某日，且该日已过' },
    { code: 'EXPIRING', level: 'high', name: '有效期将届满', desc: '剩余有效期不足 90 天，需提前找接续文件' },
    { code: 'LEVEL_C', level: 'high', name: '推算值', desc: '数值非文件直引，由官方公式与参数推算' },
    { code: 'CHECK_STALE', level: 'high', name: '超一年未核验', desc: '距上次核对原文超过 12 个月' },
    { code: 'NOT_YET', level: 'mid', name: '尚未施行', desc: '文件载明的施行日在未来，到期需切换参数' },
    { code: 'NO_DATE', level: 'mid', name: '无生效日期', desc: '生效期只写「现行」或缺失，无法判断年度滚动' },
    { code: 'NO_URL', level: 'mid', name: '缺原文链接', desc: '无法回溯核对' },
    { code: 'CHECK_HALF', level: 'mid', name: '超半年未核验', desc: '距上次核对原文超过 180 天' },
    { code: 'ANNUAL_EARLY', level: 'mid', name: '年初待确认', desc: '1–2 月是年度标准集中调整期' },
    { code: 'EXPIRING_SOON', level: 'mid', name: '有效期临近', desc: '剩余有效期不足 180 天' },
    { code: 'CHECK_SOON', level: 'low', name: '超 90 天未核验', desc: '可排入下轮复核' },
    { code: 'DOC_AGED', level: 'low', name: '依据文件年代久', desc: '所依据办法印发已满 3 年' },
    { code: 'LONG_LIVED', level: 'low', name: '长期未修订', desc: '文件生效超过 540 天仍在使用' },
    { code: 'DOCNO_MISSING', level: 'low', name: '缺文号', desc: '引用与追溯不便' },
    { code: 'LEVEL_B', level: 'low', name: '来源为解读稿', desc: '非规范性文件本身，建议替换' }
  ];

  return {
    assess: assess,
    quick: quick,
    toMarkdown: toMarkdown,
    parseEffective: parseEffective,
    RULES: RULES,
    LEVEL_NAME: LVNAME,
    _iso: iso,
    _parseISO: parseISO
  };
});
