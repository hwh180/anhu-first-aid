/**
 * history.js —— 本机记录（替代原云数据库记录）
 *
 * 只写当前浏览器的 localStorage，不发任何网络请求。
 * 页面需提供 <div id="historyPanel"></div> 与 window.AppSnapshot.get()。
 * 记录内容：测算/识别的摘要 + 费用明细 + 当时的政策依据，最多保留 20 条。
 */
(function () {
  'use strict';

  var KEY = 'wb_history_v1';
  var MAX = 20;

  function store() { try { return window.localStorage; } catch (e) { return null; } }
  var st = store();

  function read() {
    if (!st) return [];
    try {
      var raw = st.getItem(KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }
  function write(arr) {
    if (!st) throw new Error('当前浏览器不允许本地存储（可能处于无痕模式）');
    st.setItem(KEY, JSON.stringify(arr.slice(0, MAX)));
  }
  function uid() {
    return 'h' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function money0(v) { return '¥' + Math.round(Number(v) || 0).toLocaleString('zh-CN'); }
  function money2(v) { return '¥' + (Number(v) || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function fmtTime(ts) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  /* ---------------- 数据 ---------------- */

  function save(snap) {
    if (!snap || !snap.kind) throw new Error('请先完成一次测算');
    if (!st) throw new Error('当前浏览器不允许本地存储（可能处于无痕模式），记录无法保存');
    var row = {};
    for (var k in snap) if (Object.prototype.hasOwnProperty.call(snap, k)) row[k] = snap[k];
    row.id = uid();
    row.ts = Date.now();
    var arr = read();
    arr.unshift(row);
    write(arr);
    return row;
  }

  function remove(id) {
    write(read().filter(function (x) { return x.id !== id; }));
  }
  function clear() { write([]); }

  /* ---------------- 渲染 ---------------- */

  var CSS = [
    '.wbc-card{background:#fffdf8;border:1px solid #e8dac5;border-radius:16px;padding:20px;margin-bottom:16px;box-shadow:0 1px 2px rgba(112,80,52,.05),0 10px 28px rgba(112,80,52,.07);font-size:15.5px;color:#3b2f26}',
    '.wbc-h{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:4px}',
    '.wbc-h b{font-size:17px;font-weight:650}',
    '.wbc-state{font-size:14px;border-radius:20px;padding:3px 10px;background:#f3e8d4;color:#6b4a2c}',
    '.wbc-state.off{background:#f9e9e3;color:#8f463a}',
    '.wbc-note{font-size:14px;color:#73604e;line-height:1.65;margin:6px 0 14px}',
    '.wbc-btns{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}',
    '.wbc-btn{background:linear-gradient(180deg,#a56238,#9a5a31);color:#fff;border:1px solid #7d4726;border-radius:9px;padding:8px 15px;font-size:14px;font-weight:600;cursor:pointer;min-height:36px}',
    '.wbc-btn:hover{filter:brightness(1.07)}',
    '.wbc-btn:disabled{background:#cbb49c;border-color:#cbb49c;cursor:not-allowed;filter:none}',
    '.wbc-btn.ghost{background:#fffdf8;color:#9a5a31;border-color:#e2d2bd}',
    '.wbc-btn.ghost:hover{background:#f8ecd8}',
    '.wbc-empty{text-align:center;color:#73604e;font-size:14px;padding:14px}',
    '.hist-list{display:grid;gap:8px}',
    '.hist-row{border:1px solid #f2e8d9;border-radius:10px;background:#fff}',
    '.hist-row>summary{list-style:none;cursor:pointer;display:flex;justify-content:space-between;gap:12px;align-items:center;padding:10px 12px}',
    '.hist-row>summary::-webkit-details-marker{display:none}',
    '.hist-row>summary .l{color:#5b4a3b;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px}',
    '.hist-row>summary .l b{font-weight:600}',
    '.hist-row>summary .d{color:#73604e;font-size:14px;display:block;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.hist-row>summary .r{font-variant-numeric:tabular-nums;font-weight:650;color:#9a5a31;white-space:nowrap;font-size:14px}',
    '.hist-body{padding:0 12px 12px;font-size:14px;color:#5b4a3b;line-height:1.7}',
    '.hist-src{border-top:1px dashed #eadcc8;padding-top:8px;margin-top:8px;font-size:14px;color:#73604e;word-break:break-all}',
    '.hist-tbl{width:100%;border-collapse:collapse;margin-top:6px;font-size:14px}',
    '.hist-tbl th,.hist-tbl td{border-bottom:1px solid #f2e8d9;padding:5px 6px;text-align:left}',
    '.hist-tbl th{color:#73604e;font-weight:600}',
    '.hist-tbl td.num,.hist-tbl th.num{text-align:right;font-variant-numeric:tabular-nums}',
    '.hist-del{margin-top:10px;background:none;border:1px solid #e2d2bd;color:#8f463a;border-radius:7px;padding:4px 9px;font-size:14px;cursor:pointer}',
    '.hist-del:hover{background:#f9e9e3}'
  ].join('');

  function rowOfCalc(r) {
    var title = '<b>医保测算</b> · ' + esc(r.region || '未选参保地');
    var sub = esc(r.scenario || '') + ' · ' + fmtTime(r.ts) + ' · 总额 ' + money0(r.total);
    var body =
      '<div>' + esc(r.insuredType || '') + (r.visitType ? ' · ' + esc(r.visitType) : '') +
      (r.hospital ? ' · ' + esc(r.hospital) : '') + '</div>' +
      '<table class="hist-tbl"><thead><tr><th>项目</th><th>类别</th><th class="num">金额</th><th class="num">计入基数</th></tr></thead><tbody>' +
      (r.items || []).map(function (x) {
        return '<tr><td>' + esc(x.name) + '</td><td>' + (x.type === 'A' ? '甲类' : x.type === 'B' ? '乙类' : '丙类') +
          '</td><td class="num">' + money0(x.amount) + '</td><td class="num">' + money0(x.compliant) + '</td></tr>';
      }).join('') +
      '</tbody></table>' +
      '<div style="margin-top:8px">医保报销 ' + money0(r.reimbursed) + '（基本 ' + money0(r.basic) +
      (r.critical ? ' · 大病 ' + money0(r.critical) : '') +
      (r.rescue ? ' · 救助 ' + money0(r.rescue) : '') + '），个人自付 <b>' + money2(r.selfPay) + '</b>，综合报销率 ' +
      (Math.round((Number(r.rate) || 0) * 100) / 100) + '%。</div>' +
      (r.source ? '<div class="hist-src">依据：' + esc(r.source) + '</div>' : '');
    return {
      title: title,
      sub: sub,
      right: '自付 ' + money2(r.selfPay),
      body: body
    };
  }

  function rowOfExpense(r) {
    var title = '<b>拍照识别</b> · ' + (r.itemCount || (r.items || []).length || 0) + ' 项';
    var sub = fmtTime(r.ts) + ' · 总额 ' + money0(r.total);
    var body =
      '<table class="hist-tbl"><thead><tr><th>项目</th><th>类别</th><th class="num">金额</th></tr></thead><tbody>' +
      (r.items || []).map(function (x) {
        return '<tr><td>' + esc(x.name) + '</td><td>' + (x.type === 'A' ? '甲类' : x.type === 'B' ? '乙类' : '丙类') +
          '</td><td class="num">' + money0(x.amount) + '</td></tr>';
      }).join('') +
      '</tbody></table>' +
      '<div style="margin-top:8px">医保报销 ' + money0(r.reimbursed) + '，个人自付 <b>' + money2(r.selfPay) + '</b>。</div>' +
      (r.source ? '<div class="hist-src">依据：' + esc(r.source) + '</div>' : '');
    return {
      title: title,
      sub: sub,
      right: '报销 ' + money2(r.reimbursed),
      body: body
    };
  }

  function listHtml() {
    var arr = read();
    if (!arr.length) {
      return '<div class="wbc-empty">还没有记录。点上方「保存到本机」才会写入；不点就什么都不留。</div>';
    }
    return '<div class="hist-list">' + arr.map(function (r) {
      var v = r.kind === 'expense' ? rowOfExpense(r) : rowOfCalc(r);
      return '<details class="hist-row"><summary>' +
        '<span class="l">' + v.title + '<span class="d">' + v.sub + '</span></span>' +
        '<span class="r">' + v.right + '</span></summary>' +
        '<div class="hist-body">' + v.body +
        '<button class="hist-del" data-hist-del="' + esc(r.id) + '">删除这条</button></div></details>';
    }).join('') + '</div>';
  }

  function render() {
    var slot = document.getElementById('historyPanel');
    if (!slot) return;
    slot.innerHTML =
      '<div class="wbc-card">' +
        '<div class="wbc-h"><b>本机记录</b>' +
          '<span class="wbc-state' + (st ? '' : ' off') + '">' + (st ? '仅此浏览器 · 最多 ' + MAX + ' 条' : '本地存储不可用') + '</span></div>' +
        '<div class="wbc-note">记录只写入这台设备的浏览器，不上传；清理浏览器数据或换设备后就看不到。' +
          (st ? '每条含当时的费用明细与政策依据，点标题可展开。' : '当前可能处于无痕模式，记录无法保存。') + '</div>' +
        '<div class="wbc-btns">' +
          '<button class="wbc-btn" data-hist-save="1">保存到本机</button>' +
          '<button class="wbc-btn ghost" data-hist-clear="1">清空记录</button>' +
        '</div>' +
        listHtml() +
      '</div>';
  }

  function rerenderList() {
    var slot = document.getElementById('historyPanel');
    if (!slot) return;
    var box = slot.querySelector('.hist-list, .wbc-empty');
    if (!box) { render(); return; }
    var tmp = document.createElement('div');
    tmp.innerHTML = listHtml();
    box.parentNode.replaceChild(tmp.firstElementChild, box);
  }

  /* ---------------- 事件 ---------------- */

  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;

    if (t.closest('[data-hist-save]')) {
      var btn = t.closest('[data-hist-save]');
      var snap = window.AppSnapshot && typeof window.AppSnapshot.get === 'function' ? window.AppSnapshot.get() : null;
      if (!snap) { window.AppHistory._flash('请先完成一次测算，再保存', true); return; }
      btn.disabled = true;
      try {
        save(snap);
        render();
        window.AppHistory._flash('已保存到本机记录，展开可看明细与依据', false);
      } catch (err) {
        btn.disabled = false;
        window.AppHistory._flash(err && err.message ? err.message : String(err), true);
      }
      return;
    }

    if (t.closest('[data-hist-clear]')) {
      if (!read().length) { window.AppHistory._flash('还没有记录可清空', true); return; }
      if (!window.confirm('清空全部本机记录？清空后无法恢复。')) return;
      clear();
      render();
      window.AppHistory._flash('已清空本机记录', false);
      return;
    }

    var del = t.closest('[data-hist-del]');
    if (del) {
      remove(del.getAttribute('data-hist-del'));
      rerenderList();
      window.AppHistory._flash('已删除这条记录', false);
    }
  });

  // 从「结果处理」卡片保存时，面板若已渲染则同步刷新
  document.addEventListener('app-history-saved', function () { render(); });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      var s = document.createElement('style');
      s.textContent = CSS;
      document.head.appendChild(s);
      render();
    });
  } else {
    var s2 = document.createElement('style');
    s2.textContent = CSS;
    document.head.appendChild(s2);
    render();
  }

  window.AppHistory = {
    ready: !!st,
    save: save,
    list: read,
    remove: remove,
    clear: clear,
    refresh: render,
    _flash: function (msg, isWarn) {
      var slot = document.getElementById('historyPanel');
      if (!slot) return;
      var old = slot.querySelector('.wbc-msg');
      if (old) old.parentNode.removeChild(old);
      var d = document.createElement('div');
      d.className = 'wbc-msg ' + (isWarn ? 'err' : 'ok');
      d.textContent = msg;
      var note = slot.querySelector('.wbc-note');
      if (note && note.nextSibling) slot.querySelector('.wbc-card').insertBefore(d, note.nextSibling);
      else slot.querySelector('.wbc-card').appendChild(d);
      if (window.AppHistory._t) clearTimeout(window.AppHistory._t);
      window.AppHistory._t = setTimeout(function () {
        if (d.parentNode) d.parentNode.removeChild(d);
      }, 4000);
    }
  };
})();
