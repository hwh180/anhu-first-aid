/* 本机局域网信息，由 serve.js 自动生成；分发版留空 */
window.NavNetwork = { ip: '', ips: [], port: 5199 };
;
/* ==========================================================================
   assets/location.js · 智能定位模块（零依赖，可给全组复用）
   --------------------------------------------------------------------------
   引用方式：<script src="assets/location.js"></script>
   对外接口：window.NavLocation
   设计前提：
     1. 拿坐标用浏览器原生 Geolocation，不需要任何地图 API、不需要 key、可离线。
     2. 把坐标变成看得懂的地址才需要 key（逆地理编码）。没 key 时自动降级，
        用内置区域表做最近匹配，页面照样完整可用。
     3. 浏览器 GPS 多为 WGS-84，高德用 GCJ-02，直接混用会有数百米偏移，
        因此调高德前先做本地坐标转换（可用 configure 关掉）。
   合规：国内位置服务仅使用具备测绘资质的服务商（高德/腾讯/百度）。
   ========================================================================== */
(function (root) {
  'use strict';

  /* ------------------------------------------------------------------
     配置区：拿到高德 Web服务 Key 后，只改下面这一行即可
     ------------------------------------------------------------------ */
  var CONFIG = {
    amapKey: '',              // ← 把 Key 粘进引号里，例如 'a1b2c3...'
    provider: 'auto',         // 'auto' 有key走高德 | 'offline' 强制离线 | 'amap' 强制高德
    convertCoord: true,       // WGS-84 → GCJ-02；若发现地址偏了，改成 false
    highAccuracy: true,       // 先尝试高精度；超时后自动用低精度重试一次
    timeout: 15000,
    fallbackTimeout: 10000,
    maximumAge: 600000,
    apiTimeout: 6000,
    outOfRangeKm: 60,
    cityName: '演示城市 · 杭州市',
    // 离线兜底用的区域表；整合真实数据后可整体替换
    regions: [
      { id: 'east',  name: '城东 · 居民区', district: '城东片区', lat: 30.290, lng: 120.230 },
      { id: 'west',  name: '城西 · 商圈',   district: '城西片区', lat: 30.270, lng: 120.130 },
      { id: 'south', name: '城南 · 车站',   district: '城南片区', lat: 30.230, lng: 120.200 },
      { id: 'north', name: '城北 · 学校',   district: '城北片区', lat: 30.330, lng: 120.170 }
    ]
  };

  var state = { current: null, busy: false, listeners: [], seq: 0,
                lastGps: null, lastPermission: null };

  /* ---------------------------- 基础工具 ---------------------------- */

  function hasKey() { return !!(CONFIG.amapKey && String(CONFIG.amapKey).trim()); }
  function useAmap() {
    if (CONFIG.provider === 'offline') return false;
    if (CONFIG.provider === 'amap') return true;
    return hasKey();
  }

  function distanceKm(a, b) {
    var R = 6371, rad = Math.PI / 180;
    var dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    var s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(a.lat * rad) * Math.cos(b.lat * rad) *
            Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.sqrt(s));
  }

  /* WGS-84 → GCJ-02：公开标准算法，纯本地计算，不额外发请求 */
  function outOfChina(lat, lng) {
    return (lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271);
  }
  function transformLat(x, y) {
    var r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    r += (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3;
    r += (20 * Math.sin(y * Math.PI) + 40 * Math.sin(y / 3 * Math.PI)) * 2 / 3;
    r += (160 * Math.sin(y / 12 * Math.PI) + 320 * Math.sin(y * Math.PI / 30)) * 2 / 3;
    return r;
  }
  function transformLng(x, y) {
    var r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    r += (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3;
    r += (20 * Math.sin(x * Math.PI) + 40 * Math.sin(x / 3 * Math.PI)) * 2 / 3;
    r += (150 * Math.sin(x / 12 * Math.PI) + 300 * Math.sin(x / 30 * Math.PI)) * 2 / 3;
    return r;
  }
  function wgs84ToGcj02(lat, lng) {
    if (outOfChina(lat, lng)) return { lat: lat, lng: lng, converted: false };
    var a = 6378245.0, ee = 0.00669342162296594323;
    var dLat = transformLat(lng - 105.0, lat - 35.0);
    var dLng = transformLng(lng - 105.0, lat - 35.0);
    var radLat = lat / 180 * Math.PI;
    var magic = Math.sin(radLat);
    magic = 1 - ee * magic * magic;
    var sqrtMagic = Math.sqrt(magic);
    dLat = (dLat * 180.0) / ((a * (1 - ee)) / (magic * sqrtMagic) * Math.PI);
    dLng = (dLng * 180.0) / (a / sqrtMagic * Math.cos(radLat) * Math.PI);
    return { lat: lat + dLat, lng: lng + dLng, converted: true };
  }

  /* GCJ-02 → WGS-84：迭代逼近反解。高德 IP 定位与地理编码返回的是 GCJ-02，
     统一转回 WGS-84，页面其余部分就只用一套坐标系。 */
  function gcj02ToWgs84(lat, lng) {
    var w = { lat: lat, lng: lng };
    for (var i = 0; i < 3; i++) {
      var g = wgs84ToGcj02(w.lat, w.lng);
      w.lat += lat - g.lat;
      w.lng += lng - g.lng;
    }
    return w;
  }

  /* JSONP：file:// 下也能跨域，不需要后端代理 */
  function jsonp(url, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var cb = '__navloc_' + (++state.seq) + '_' + Date.now();
      var s = document.createElement('script');
      var done = false;
      var timer = setTimeout(function () { finish(new Error('接口超时')); }, timeoutMs || CONFIG.apiTimeout);
      function finish(err, data) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { delete root[cb]; } catch (e) { root[cb] = undefined; }
        if (s.parentNode) s.parentNode.removeChild(s);
        if (err) reject(err); else resolve(data);
      }
      root[cb] = function (data) { finish(null, data); };
      s.src = url + (url.indexOf('?') >= 0 ? '&' : '?') + 'callback=' + cb + '&_=' + Date.now();
      s.onerror = function () { finish(new Error('网络不可达')); };
      document.head.appendChild(s);
    });
  }

  /* ---------------------- 离线兜底：最近区域匹配 ---------------------- */

  function offlineLabel(lat, lng) {
    var best = null, bestKm = Infinity;
    CONFIG.regions.forEach(function (r) {
      var d = distanceKm({ lat: lat, lng: lng }, r);
      if (d < bestKm) { bestKm = d; best = r; }
    });
    if (!best) return { district: '当前位置', name: '当前位置', km: 0 };
    return {
      district: best.district,
      name: best.name,
      km: bestKm,
      label: best.name + '附近（离线估算）'
    };
  }

  /* ---------------------- 高德：逆地理编码 ---------------------- */

  function fetchAmapAddress(lat, lng) {
    var g = CONFIG.convertCoord ? wgs84ToGcj02(lat, lng) : { lat: lat, lng: lng, converted: false };
    // 高德 location 顺序是「经度,纬度」，小数点后不超过 6 位
    var loc = g.lng.toFixed(6) + ',' + g.lat.toFixed(6);
    var url = 'https://restapi.amap.com/v3/geocode/regeo' +
              '?location=' + encodeURIComponent(loc) +
              '&output=JSON&extensions=base&radius=1000' +
              '&key=' + encodeURIComponent(String(CONFIG.amapKey).trim());
    return jsonp(url).then(function (data) {
      if (!data || String(data.status) !== '1') {
        throw new Error((data && data.info) || '接口未返回地址');
      }
      var rg = data.regeocode || {};
      var ac = rg.addressComponent || {};
      var sn = ac.streetNumber || {};
      var city = typeof ac.city === 'string' ? ac.city : (typeof ac.province === 'string' ? ac.province : '');
      var district = typeof ac.district === 'string' ? ac.district : '';
      var addr = rg.formatted_address || '';
      // 有些返回会把省市区重复拼一遍，这里拼一个更简短的展示名
      var short = [city, district].filter(Boolean).join(' · ') ||
                  (typeof ac.township === 'string' ? ac.township : '') || addr;
      return {
        address: addr,
        shortLabel: short,
        district: district,
        city: city,
        street: typeof sn.street === 'string' ? sn.street : '',
        number: typeof sn.number === 'string' ? sn.number : '',
        coordSys: g.converted ? 'GCJ-02' : 'WGS-84',
        gcjLat: g.lat, gcjLng: g.lng,
        apiOk: true,
        info: data.info
      };
    });
  }

  /* ---------------------- 高德 IP 定位：不依赖浏览器 GPS ----------------------
     国内桌面 Chrome 的 geolocation 常因无法访问境外位置服务而超时。
     v3/ip 依据公网出口返回真实省 / 市 / 区与城市矩形范围，无需授权、无需 GPS。 */
  function fetchIpLocation() {
    var key = String(CONFIG.amapKey).trim();
    var url = 'https://restapi.amap.com/v3/ip?output=JSON&key=' + encodeURIComponent(key);
    return jsonp(url).then(function (data) {
      if (!data || String(data.status) !== '1') throw new Error((data && data.info) || 'IP 定位失败');
      var rect = String(data.rectangle || '').split(';');
      var lat, lng;
      if (rect.length === 2) {
        var a = rect[0].split(','), b = rect[1].split(',');
        lng = (parseFloat(a[0]) + parseFloat(b[0])) / 2;
        lat = (parseFloat(a[1]) + parseFloat(b[1])) / 2;
      }
      if (!isFinite(lat) || !isFinite(lng)) throw new Error('IP 定位未返回坐标范围');
      var w = CONFIG.convertCoord ? gcj02ToWgs84(lat, lng) : { lat: lat, lng: lng };
      var province = typeof data.province === 'string' ? data.province : '';
      var city = typeof data.city === 'string' ? data.city : '';
      var district = typeof data.district === 'string' ? data.district : '';
      return {
        lat: w.lat, lng: w.lng,
        province: province, city: city, district: district,
        adcode: typeof data.adcode === 'string' ? data.adcode : '',
        address: [province, city, district].filter(Boolean).join(' ')
      };
    });
  }

  function ipLocate(opts) {
    opts = opts || {};
    if (!useAmap()) return Promise.reject(new Error('未配置 Web服务 Key'));
    return fetchIpLocation().then(function (ip) {
      var loc = makeResult({
        lat: ip.lat, lng: ip.lng, accuracy: null,
        address: ip.address, shortLabel: ip.city || ip.address,
        label: ip.address, district: ip.district, city: ip.city,
        province: ip.province, adcode: ip.adcode,
        mode: 'ip', source: 'amap-ip', coordSys: 'WGS-84',
        locationLevel: 'city',
        message: '网络位置只能确认到城市（' + (ip.city || ip.province || '') +
                 '），坐标用的是城市范围的中心点，不代表你的实际位置。选一下所在区或输入小区名，距离和用时才算得准。',
        provider: 'amap'
      });
      if (!opts.silent) emit(loc, opts.force);
      return loc;
    });
  }

  /* 地址输入提示：用户可精确到街道 / 小区 / 路口 */
  function suggest(keyword, city) {
    var key = String(CONFIG.amapKey).trim();
    var url = 'https://restapi.amap.com/v3/assistant/inputtips' +
              '?keywords=' + encodeURIComponent(keyword) +
              '&city=' + encodeURIComponent(city || '') +
              '&output=JSON&key=' + encodeURIComponent(key);
    return jsonp(url).then(function (data) {
      if (!data || String(data.status) !== '1') throw new Error((data && data.info) || '地址检索失败');
      return (data.tips || []).filter(function (t) { return t.location && String(t.location).indexOf(',') > 0; })
        .slice(0, 6).map(function (t) {
          return {
            id: t.id || '', name: t.name || '', district: t.district || '',
            address: t.address || '', location: t.location
          };
        });
    });
  }

  /* 选中一条地址：把高德返回的 GCJ-02 坐标转回 WGS-84 后作为精确起点 */
  function setByTip(tip) {
    var ll = String(tip.location).split(',');
    var lng = parseFloat(ll[0]), lat = parseFloat(ll[1]);
    if (!isFinite(lat) || !isFinite(lng)) return Promise.resolve(state.current);
    var w = CONFIG.convertCoord ? gcj02ToWgs84(lat, lng) : { lat: lat, lng: lng };
    var full = [tip.district, tip.name].filter(Boolean).join(' ');
    var loc = makeResult({
      lat: w.lat, lng: w.lng, accuracy: null,
      address: full, shortLabel: tip.name, label: full,
      district: tip.district, city: state.current && state.current.city || '',
      adcode: state.current && state.current.adcode || '',
      mode: 'address', source: 'amap-geocode', coordSys: 'WGS-84',
      locationLevel: 'address',
      message: '位置来自高德地址检索，已精确到这个地点。',
      provider: 'amap'
    });
    emit(loc);
    return Promise.resolve(loc);
  }

  /* 用户所在区：行政区中心是 GCJ-02，转回 WGS-84 后作为精确起点 */
  function setByDistrict(d, city, message) {
    var ll = String(d.center || '').split(',');
    var lng = parseFloat(ll[0]), lat = parseFloat(ll[1]);
    if (!isFinite(lat) || !isFinite(lng)) return Promise.resolve(state.current);
    var w = CONFIG.convertCoord ? gcj02ToWgs84(lat, lng) : { lat: lat, lng: lng };
    var full = (city ? city + ' · ' : '') + d.name;
    var loc = makeResult({
      lat: w.lat, lng: w.lng, accuracy: null,
      address: full, shortLabel: full, label: full,
      district: d.name, city: city || '',
      adcode: state.current && state.current.adcode || '',   // 保持城市级，供认证索引 / 区列表使用
      districtCode: d.adcode || '',
      mode: 'district', source: 'amap-district', coordSys: 'WGS-84',
      locationLevel: 'district',
      message: message || '已按你选的区重新找附近医院。想更精确，再输入小区或街道名。',
      provider: 'amap'
    });
    emit(loc);
    return Promise.resolve(loc);
  }

  /* 已授权时静默尝试浏览器精确定位；未授权不打扰，交给 IP 定位 */
  function permissionState() { return permissionHint(); }

  /* ---------------------- 错误分类（温柔文案） ---------------------- */

  function describeError(e) {
    var code = e && e.code;
    if (code === 1) return {
      kind: 'denied',
      text: '浏览器没给定位权限。点地址栏左边的小锁，把「位置」改成允许再试；也可以直接用下面的手动选择。'
    };
    if (code === 2) return {
      kind: 'unavailable',
      text: '这会儿拿不到位置信号，先手动挑一个起点就好，后面的建议一样能用。'
    };
    if (code === 3) return {
      kind: 'timeout',
      text: '定位花的时间有点久。已经切到低精度重试过了，还是不行就用手动选择。'
    };
    return { kind: 'unknown', text: '定位没成功，先用手动选择，不影响后面的功能。' };
  }

  /* ---------------------- 标准化结果对象 ---------------------- */

  function makeResult(o) {
    var r = {
      lat: o.lat, lng: o.lng,
      accuracy: (typeof o.accuracy === 'number' && isFinite(o.accuracy)) ? Math.round(o.accuracy) : null,
      address: o.address || '',
      shortLabel: o.shortLabel || o.label || '当前位置',
      label: o.label || o.shortLabel || '当前位置',
      district: o.district || '',
      city: o.city || '',
      mode: o.mode || 'gps',
      source: o.source || 'browser',
      coordSys: o.coordSys || 'WGS-84',
      coordConverted: !!o.coordConverted,
      outOfRange: !!o.outOfRange,
      degraded: !!o.degraded,
      message: o.message || '',
      timestamp: o.timestamp || Date.now(),
      provider: o.provider || 'offline',
      adcode: o.adcode || '',
      districtCode: o.districtCode || '',
      restored: !!o.restored,
      province: o.province || '',
      district: o.district || '',
      locationLevel: o.locationLevel || ''
    };
    if (!r.label || r.label === '当前位置') r.label = r.shortLabel;
    return r;
  }

  function nearestRegionKm(lat, lng) {
    return offlineLabel(lat, lng).km;
  }

  /* ---------------------- 本机记住精确位置 ----------------------
     第一次选区 / 输入地址 / GPS 成功后记下来，下次打开 0 秒恢复到街道级。
     只存本机 localStorage，不上传；用户可随时清除。城市级 IP 结果不记。 */
  var STORE_KEY = 'nav.location.precise.v1';
  function remember(loc) {
    if (!loc || loc.mode === 'fail' || loc.locationLevel === 'city' || loc.degraded) return;
    try {
      root.localStorage.setItem(STORE_KEY, JSON.stringify({
        lat: loc.lat, lng: loc.lng, address: loc.address, shortLabel: loc.shortLabel,
        label: loc.label, district: loc.district, city: loc.city, province: loc.province,
        adcode: loc.adcode, mode: loc.mode, source: loc.source,
        coordSys: loc.coordSys, accuracy: loc.accuracy,
        locationLevel: loc.locationLevel, at: Date.now()
      }));
    } catch (e) { /* 隐私模式 / 禁用存储时忽略 */ }
  }
  function recall() {
    try {
      var raw = root.localStorage.getItem(STORE_KEY);
      if (!raw) return null;
      var d = JSON.parse(raw);
      if (!isFinite(d.lat) || !isFinite(d.lng)) return null;
      return d;
    } catch (e) { return null; }
  }
  function forget() {
    try { root.localStorage.removeItem(STORE_KEY); } catch (e) {}
  }
  function restoreSaved() {
    var d = recall();
    if (!d) return null;
    var loc = makeResult({
      lat: d.lat, lng: d.lng, accuracy: d.accuracy,
      address: d.address, shortLabel: d.shortLabel, label: d.label,
      district: d.district, city: d.city, province: d.province, adcode: d.adcode,
      mode: d.mode || 'address', source: 'saved', restored: true,
      coordSys: d.coordSys || 'WGS-84', locationLevel: d.locationLevel || 'address',
      message: '已恢复你上次的位置。', provider: 'amap'
    });
    emit(loc);
    return loc;
  }

  /* ---------------------- 后台持续监听精确坐标 ----------------------
     getCurrentPosition 在国内常 3–6 秒就超时，但 watchPosition 有时要
     10–30 秒才补到 WiFi / 系统缓存的位置。这里后台静默监听 60 秒，成功就升级到街道级，
     失败完全不打扰用户，也不阻塞页面。 */
  var watchId = null, watchDone = false;
  function stopWatch() {
    if (watchId != null && root.navigator && root.navigator.geolocation &&
        root.navigator.geolocation.clearWatch) {
      try { root.navigator.geolocation.clearWatch(watchId); } catch (e) {}
    }
    watchId = null;
  }
  function watchPrecise() {
    if (watchDone || watchId != null) return Promise.resolve(state.current);
    var geo = root.navigator && root.navigator.geolocation;
    if (!geo || !geo.watchPosition) return Promise.resolve(null);
    return new Promise(function (resolve) {
      var settled = false;
      function done(v) { if (settled) return; settled = true; stopWatch(); resolve(v); }
      try {
        var watchT0 = Date.now();
        watchId = geo.watchPosition(function (pos) {
          if (!pos || !pos.coords) return;
          state.lastGps = { ok: true, ms: Date.now() - watchT0,
            accuracy: pos.coords.accuracy, code: 0, at: Date.now() };
          watchDone = true;
          var c = pos.coords;
          enrich({ lat: c.latitude, lng: c.longitude, accuracy: c.accuracy, mode: 'gps' })
            .then(function (loc) { emit(loc); done(loc); })
            .catch(function () { done(null); });
        }, function (err) {
          // 记录失败原因供诊断面板显示；不弹提示打扰用户
          if (!state.lastGps || state.lastGps.ok) {
            state.lastGps = { ok: false, ms: Date.now() - watchT0,
              code: err && err.code || 3, message: err && err.message || '', at: Date.now() };
          }
        },
        { enableHighAccuracy: true, maximumAge: 600000, timeout: 60000 });
      } catch (e) { done(null); }
      setTimeout(function () { done(null); }, 65000);
    });
  }

  function isPreciseLevel(x) {
    return !!(x && x.mode !== 'fail' && (
      x.locationLevel === 'address' || x.locationLevel === 'district' ||
      x.mode === 'gps' || x.mode === 'manual'));
  }
  function emit(loc, force) {
    // 迟到的 IP 城市级结果不能覆盖已拿到的精确坐标：
    // 否则页面显示街道级，对外复制/分享的却是城市中心，等于又骗一次。
    // force 用于用户主动「这不是我的位置」后强制回到城市级。
    if (!force && isPreciseLevel(state.current) && loc && loc.locationLevel === 'city') return;
    remember(loc);
    state.current = loc;
    state.listeners.slice().forEach(function (fn) {
      try { fn(loc); } catch (e) { /* 订阅者出错不影响定位主流程 */ }
    });
  }

  /* ---------------------- 地址补全（可失败，失败即降级） ---------------------- */

  function enrich(base) {
    if (!useAmap()) {
      var off = offlineLabel(base.lat, base.lng);
      return Promise.resolve(makeResult({
        lat: base.lat, lng: base.lng, accuracy: base.accuracy,
        shortLabel: off.name, label: off.label, district: off.district,
        mode: base.mode, source: 'offline-region',
        coordSys: 'WGS-84', outOfRange: off.km > CONFIG.outOfRangeKm,
        message: hasKey() ? '' : '未配置地图 Key，位置按内置区域估算；填 Key 后可显示完整街道地址。',
        provider: 'offline'
      }));
    }
    return fetchAmapAddress(base.lat, base.lng).then(function (a) {
      return makeResult({
        lat: base.lat, lng: base.lng, accuracy: base.accuracy,
        address: a.address, shortLabel: a.shortLabel, district: a.district, city: a.city,
        label: a.address || a.shortLabel,
        mode: base.mode, source: 'amap-regeo',
        coordSys: a.coordSys, coordConverted: CONFIG.convertCoord,
        adcode: state.current && state.current.adcode || '',
        city: a.city, province: state.current && state.current.province || '',
        locationLevel: 'address',
        outOfRange: nearestRegionKm(base.lat, base.lng) > CONFIG.outOfRangeKm,
        message: a.address ? '地址来自高德逆地理编码，附近医院为高德真实数据。' : '',
        provider: 'amap'
      });
    }).catch(function (err) {
      // 接口失败不阻断主流程：退回离线区域名，并明确说明原因
      var off = offlineLabel(base.lat, base.lng);
      return makeResult({
        lat: base.lat, lng: base.lng, accuracy: base.accuracy,
        shortLabel: off.name, label: off.label, district: off.district,
        mode: base.mode, source: 'offline-fallback',
        coordSys: 'WGS-84', outOfRange: off.km > CONFIG.outOfRangeKm,
        degraded: true,
        message: '地图接口暂时没连上（' + (err.message || '未知原因') + '），已改用内置区域估算，功能不受影响。',
        provider: 'amap-failed'
      });
    });
  }

  /* ---------------------- 浏览器取坐标（含分级重试） ---------------------- */

  function getCoords(options) {
    return new Promise(function (resolve, reject) {
      if (!root.navigator || !root.navigator.geolocation) {
        reject({ kind: 'unsupported', text: '这个浏览器不支持定位，手动选一个起点就好。' });
        return;
      }
      var t0 = Date.now();
      root.navigator.geolocation.getCurrentPosition(
        function (pos) {
          state.lastGps = { ok: true, ms: Date.now() - t0,
            accuracy: pos.coords.accuracy, code: 0, at: Date.now() };
          resolve({
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
            timestamp: pos.timestamp
          });
        },
        function (err) {
          state.lastGps = { ok: false, ms: Date.now() - t0,
            code: err.code, message: err.message || '', at: Date.now() };
          reject(describeError(err));
        },
        options
      );
    });
  }

  function permissionHint() {
    if (!root.navigator || !root.navigator.permissions ||
        !root.navigator.permissions.query) return Promise.resolve(null);
    try {
      return root.navigator.permissions.query({ name: 'geolocation' }).then(function (p) {
        state.lastPermission = p.state; // 'granted' | 'prompt' | 'denied'
        return p.state;
      }).catch(function () { return null; });
    } catch (e) { return Promise.resolve(null); }
  }

  /* ---------------------------- 主入口 ---------------------------- */

  function locate(opts) {
    opts = opts || {};
    if (state.busy) return Promise.resolve(state.current);
    state.busy = true;

    var first = {
      enableHighAccuracy: CONFIG.highAccuracy,
      timeout: CONFIG.timeout,
      maximumAge: CONFIG.maximumAge
    };
    var second = {
      enableHighAccuracy: false,
      timeout: CONFIG.fallbackTimeout,
      maximumAge: CONFIG.maximumAge
    };

    return permissionHint().then(function (perm) {
      if (perm === 'denied') {
        throw { kind: 'denied', text: '浏览器已经把定位权限关掉了。点地址栏左边的小锁改回「允许」，或者直接用手动选择。' };
      }
      return getCoords(first).catch(function (e) {
        // 超时/无信号时，用低精度再试一次；被明确拒绝则不重复打扰
        if (e && e.kind === 'denied') throw e;
        return getCoords(second);
      });
    }).then(function (c) {
      return enrich({ lat: c.lat, lng: c.lng, accuracy: c.accuracy, mode: 'gps' });
    }).catch(function (e) {
      var info = (e && e.text) ? e : { kind: 'unknown', text: '定位没成功，先用手动选择，不影响后面的功能。' };
      // 调用方已经单独做过 IP 定位时，失败就直接保持现状，不再重复等待
      if (opts.skipIpFallback && state.current) {
        var keep = {};
        Object.keys(state.current).forEach(function (k) { keep[k] = state.current[k]; });
        keep.noEmit = true;
        return keep;
      }
      // GPS 超时在国内很常见（浏览器位置服务不可达）。降级到 IP 定位拿真实城市，
      // 只有 IP 定位也失败时才回退到内置演示起点。
      return ipLocate({ silent: true }).catch(function () {
        var fallback = CONFIG.regions[0];
        return makeResult({
          lat: fallback.lat, lng: fallback.lng, accuracy: null,
          shortLabel: fallback.name, label: fallback.name, district: fallback.district,
          mode: 'fail', source: 'fallback', coordSys: 'WGS-84',
          degraded: true, message: info.text, provider: 'offline'
        });
      }).then(function (fallback) {
        // 已经有区级 / 地址级精确位置时，GPS 失败不该把它退回城市中心
        if (state.current && state.current.mode !== 'fail' &&
            state.current.locationLevel !== 'city') {
          var keep = {};
          Object.keys(state.current).forEach(function (k) { keep[k] = state.current[k]; });
          keep.noEmit = true;
          return keep;
        }
        return fallback;
      });
    }).then(function (loc) {
      state.busy = false;
      if (loc && loc.noEmit) return state.current;
      if (!opts.silent) emit(loc);
      else state.current = loc;
      return loc;
    });
  }

  /* 手动指定位置（组员模块传入坐标时走这里），同样会尝试补全地址 */
  function setManual(lat, lng, label) {
    lat = Number(lat); lng = Number(lng);
    if (!isFinite(lat) || !isFinite(lng)) return Promise.resolve(state.current);
    var immediate = makeResult({
      lat: lat, lng: lng, accuracy: null,
      shortLabel: label || offlineLabel(lat, lng).name,
      label: label || offlineLabel(lat, lng).name,
      district: offlineLabel(lat, lng).district,
      mode: 'manual', source: 'external', coordSys: 'WGS-84', provider: 'offline'
    });
    emit(immediate);
    return enrich({ lat: lat, lng: lng, accuracy: null, mode: 'manual' }).then(function (loc) {
      // 外部传入的名字优先保留，避免把组员给的标签覆盖掉
      if (label && !loc.address) { loc.shortLabel = label; loc.label = label; }
      emit(loc);
      return loc;
    });
  }

  /* 定位诊断：把真实环境信息交给页面，不再含糊地说「已定位」 */
  function diagnostics() {
    return {
      protocol: root.location ? root.location.protocol : '',
      secureContext: !!root.isSecureContext,
      geolocationSupported: !!(root.navigator && root.navigator.geolocation),
      permission: state.lastPermission,
      lastGps: state.lastGps,
      savedLocation: recall(),
      currentLevel: state.current && state.current.locationLevel || '',
      currentSource: state.current && state.current.source || ''
    };
  }

  /* ---------------------------- 对外 API ---------------------------- */

  root.NavLocation = {
    version: '1.0.0',
    configure: function (o) {
      o = o || {};
      Object.keys(o).forEach(function (k) { if (k in CONFIG) CONFIG[k] = o[k]; });
      return this.status();
    },
    status: function () {
      return {
        hasKey: hasKey(), provider: useAmap() ? 'amap' : 'offline',
        configuredProvider: CONFIG.provider,
        convertCoord: CONFIG.convertCoord,
        secureContext: !!root.isSecureContext,
        geolocationSupported: !!(root.navigator && root.navigator.geolocation),
        regionCount: CONFIG.regions.length,
        city: state.current && state.current.city || '',
        adcode: state.current && state.current.adcode || ''
      };
    },
    locate: locate,
    ipLocate: ipLocate,
    suggest: suggest,
    setByTip: setByTip,
    setByDistrict: setByDistrict,
    permissionState: permissionState,
    diagnostics: diagnostics,
    watchPrecise: watchPrecise,
    recall: recall,
    forget: forget,
    restoreSaved: restoreSaved,
    remember: remember,
    gcj02ToWgs84: gcj02ToWgs84,
    setManual: setManual,
    current: function () { return state.current; },
    onChange: function (fn) {
      if (typeof fn === 'function') state.listeners.push(fn);
      return function () { state.listeners = state.listeners.filter(function (f) { return f !== fn; }); };
    },
    // 给需要算距离的同学用
    distanceKm: distanceKm,
    wgs84ToGcj02: wgs84ToGcj02,
    config: CONFIG
  };
})(window);
;
/* ==========================================================================
   assets/amap.js · 高德地图服务层（零第三方依赖，全组可复用）
   --------------------------------------------------------------------------
   引用：<script src="assets/location.js"></script>
         <script src="assets/amap.js"></script>
   对外：window.NavMap
   职责：静态地图图片 URL、路径规划（真实距离/时间）、周边医院 POI、
         交互式大地图（按需加载 JS API）
   合规：国内位置服务仅使用具备测绘资质的服务商；本文件不内置任何有效 Key。
   ========================================================================== */
(function (root) {
  'use strict';

  /* ------------------------------------------------------------------
     配置位：请在高德开放平台申请自己的 Key 后替换下面三个占位符
     申请入口 https://console.amap.com/dev/key/app →「添加 Key」
       · webKey  → 服务平台选「Web服务」：逆地理编码 / 路径规划 / 静态地图
       · jsKey   → 服务平台选「Web端(JS API)」：放大后的可缩放交互地图
       · jscode  → 与 jsKey 同一页面生成的「安全密钥 jscode」
     只填 webKey 也能完整使用（大地图自动用高清静态路线图，不会白屏）。
     注意：Key 明文放在前端仅适合作业演示；正式上线应由后端代理，
           并在控制台给 Key 配置 Referer 域名白名单。
     ------------------------------------------------------------------ */
  var CFG = {
    webKey: 'REPLACE_WITH_YOUR_AMAP_WEB_SERVICE_KEY',
    jsKey:  'REPLACE_WITH_YOUR_AMAP_JS_API_KEY',
    jscode: 'REPLACE_WITH_YOUR_AMAP_SECURITY_JSCODE',
    provider: 'auto',        // 'auto' | 'offline'（断网演示用，可用 ?offline=1 触发）
    apiTimeout: 7000,
    staticTimeout: 9000
  };

  /* 本机凭证文件 assets/key.local.js 若存在则覆盖占位符；主源码始终保持占位符 */
  if (root.NavKeys && typeof root.NavKeys === 'object') {
    ['webKey', 'jsKey', 'jscode'].forEach(function (k) {
      if (root.NavKeys[k]) CFG[k] = root.NavKeys[k];
    });
  }

  /* 高德 Key 是 32 位十六进制串；占位符一律视为「未配置」 */
  function isKey(v) { return /^[0-9a-f]{32}$/i.test(String(v || '').trim()); }
  function webKey() {
    if (CFG.provider === 'offline') return '';
    return isKey(CFG.webKey) ? String(CFG.webKey).trim() : '';
  }
  function jsKey() { return isKey(CFG.jsKey) ? String(CFG.jsKey).trim() : ''; }
  function jscode() {
    var s = String(CFG.jscode || '').trim();
    return (s && s !== 'REPLACE_WITH_YOUR_AMAP_SECURITY_JSCODE') ? s : '';
  }

  /* ------------------------------------------------------------------
     坐标：浏览器 GPS 是 WGS-84，高德底图是 GCJ-02，必须先转换
     复用 location.js 的公开转换函数，避免两份算法不一致
     ------------------------------------------------------------------ */
  function toGcj(lat, lng) {
    if (root.NavLocation && typeof root.NavLocation.wgs84ToGcj02 === 'function') {
      return root.NavLocation.wgs84ToGcj02(lat, lng);
    }
    return { lat: lat, lng: lng, converted: false };
  }
  function pair(lat, lng) {
    var g = toGcj(lat, lng);
    return g.lng.toFixed(6) + ',' + g.lat.toFixed(6);
  }
  /* 高德路径规划返回的 polyline / POI 坐标已经是 GCJ-02，不能再转一次 */
  function gcjPair(lat, lng) {
    return Number(lng).toFixed(6) + ',' + Number(lat).toFixed(6);
  }

  /* JSONP：file:// 双击打开也能跨域，不需要后端、不需要 CORS 配置 */
  var seq = 0;
  function jsonp(url, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var cb = '__navmap_' + (++seq) + '_' + Date.now();
      var s = document.createElement('script');
      var done = false;
      var timer = setTimeout(function () { finish(new Error('接口超时')); }, timeoutMs || CFG.apiTimeout);
      function finish(err, data) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { delete root[cb]; } catch (e) { root[cb] = undefined; }
        if (s.parentNode) s.parentNode.removeChild(s);
        if (err) reject(err); else resolve(data);
      }
      root[cb] = function (data) { finish(null, data); };
      s.src = url + (url.indexOf('?') >= 0 ? '&' : '?') + 'callback=' + cb + '&_=' + Date.now();
      s.onerror = function () { finish(new Error('网络不可达')); };
      document.head.appendChild(s);
    });
  }

  /* ------------------------------------------------------------------
     静态地图图片：可直接作为 <img src>，不受跨域限制
     markers 最多 10 个；label 只支持 0-9 / A-Z / 单个中文字，故用 S/A/B/C
     ------------------------------------------------------------------ */
  /* 按所有标注的经纬度跨度选 zoom：两点离得远就缩小，保证标记都在图内 */
  function autoZoom(points) {
    if (!points || points.length < 2) return 13;
    var lats = points.map(function (p) { return p.lat; });
    var lngs = points.map(function (p) { return p.lng; });
    var span = Math.max(
      Math.max.apply(null, lats) - Math.min.apply(null, lats),
      Math.max.apply(null, lngs) - Math.min.apply(null, lngs)
    );
    if (span > 2) return 6;
    if (span > .8) return 8;
    if (span > .3) return 10;
    if (span > .12) return 11;
    if (span > .05) return 12;
    return 13;
  }

  function staticUrl(o) {
    o = o || {};
    var key = webKey();
    if (!key) return '';
    var size = o.size || '900*340';
    var allPts = [o.origin].concat(o.destinations || []).filter(Boolean);
    var zoom = o.zoom || autoZoom(allPts);
    var center = o.center ? pair(o.center.lat, o.center.lng) : '';
    var params = [
      'size=' + size,
      'scale=2',
      'zoom=' + zoom,
      'key=' + encodeURIComponent(key)
    ];
    if (center) params.unshift('location=' + center);

    /* 官方格式：markers=样式1:点1|样式2:点2|...
       每个点必须单独成组（用 | 分隔），同组里不能再出现带字母标签的点，
       否则高德返回 UNKNOWN_ERROR(20003) 的 JSON，浏览器会用 ORB 挡掉。 */
    var mk = [];
    if (o.origin) mk.push('large,0xC47A48,S:' + pair(o.origin.lat, o.origin.lng));
    var letters = 'ABCDEFGHIJ';
    (o.destinations || []).slice(0, 8).forEach(function (d, i) {
      mk.push('mid,0x22845F,' + letters.charAt(i) + ':' + pair(d.lat, d.lng));
    });
    if (mk.length) params.push('markers=' + mk.join('|'));

    // 路径折线：路径规划返回的 polyline 点很多，URL 有长度上限，这里等距采样
    var pts = (o.path || []).slice();
    if (pts.length > 42) {
      var step = Math.ceil(pts.length / 42);
      var sampled = [];
      for (var i = 0; i < pts.length; i += step) sampled.push(pts[i]);
      if (sampled[sampled.length - 1] !== pts[pts.length - 1]) sampled.push(pts[pts.length - 1]);
      pts = sampled;
    }
    if (pts.length >= 2) {
      // o.path 来自高德路径规划，坐标已是 GCJ-02，直接用原值
      var line = pts.map(function (p) { return gcjPair(p.lat, p.lng); }).join(';');
      params.push('paths=6,0xC47A48,0.9,,:' + line);
    }
    return 'https://restapi.amap.com/v3/staticmap?' + params.join('&');
  }

  /* ------------------------------------------------------------------
     路径规划：真实距离与耗时，并把 polyline 交回给静态图画路线
     mode: car(驾车/救护车) | walk(步行/公交) | transit(公交)
     ------------------------------------------------------------------ */
  var ROUTE_API = {
    car:     'https://restapi.amap.com/v3/direction/driving',
    walk:    'https://restapi.amap.com/v3/direction/walking',
    transit: 'https://restapi.amap.com/v3/direction/transit/integrated'
  };
  function parsePolyline(str) {
    if (typeof str !== 'string' || !str) return [];
    return str.split(';').map(function (p) {
      var a = p.split(',');
      if (a.length < 2) return null;
      return { lat: parseFloat(a[1]), lng: parseFloat(a[0]) };
    }).filter(function (p) { return p && isFinite(p.lat) && isFinite(p.lng); });
  }
  function route(o) {
    var key = webKey();
    if (!key) return Promise.reject(new Error('未配置 Web服务 Key'));
    var mode = ROUTE_API[o.mode] ? o.mode : 'car';
    var from = pair(o.origin.lat, o.origin.lng);
    var to = pair(o.destination.lat, o.destination.lng);
    var url = ROUTE_API[mode] + '?origin=' + from + '&destination=' + to +
              '&output=JSON&extensions=base&key=' + encodeURIComponent(key);
    if (mode === 'transit') url += '&city=' + encodeURIComponent(o.city || '杭州') + '&strategy=0';
    return jsonp(url).then(function (data) {
      if (!data || String(data.status) !== '1') throw new Error((data && data.info) || '路径规划未返回结果');
      var p;
      if (mode === 'transit') {
        var tr = data.route && data.route.transits;
        p = tr && tr[0];
        if (!p) throw new Error('没有可用的公交方案');
      } else {
        var paths = data.route && data.route.paths;
        p = paths && paths[0];
        if (!p) throw new Error('没有可用的驾车/步行路线');
      }
      var steps = p.steps || [];
      var line = [];
      steps.forEach(function (s) { line = line.concat(parsePolyline(s.polyline)); });
      var instructions = steps.filter(function (s) { return s.instruction; })
                              .slice(0, 6).map(function (s) { return String(s.instruction).replace(/<[^>]+>/g, ''); });
      return {
        distance: Number(p.distance || 0),
        duration: Number(p.duration || 0),
        km: Math.round(Number(p.distance || 0) / 100) / 10,
        min: Math.max(1, Math.round(Number(p.duration || 0) / 60)),
        path: line,
        instructions: instructions,
        mode: mode,
        source: 'amap'
      };
    });
  }

  /* ------------------------------------------------------------------
     周边医院 POI（可选增强）：真实名称/地址/电话/距离
     注意：是否具备「胸痛中心 / 卒中中心」等救治能力不属于高德数据，
           需人工维护，因此本页面默认不自动替换演示名单。
     ------------------------------------------------------------------ */
  function nearby(o) {
    var key = webKey();
    if (!key) return Promise.reject(new Error('未配置 Web服务 Key'));
    var url = 'https://restapi.amap.com/v3/place/around' +
              '?location=' + pair(o.lat, o.lng) +
              '&keywords=' + encodeURIComponent('医院') +
              '&radius=8000&offset=20&page=1&extensions=base&output=JSON' +
              '&key=' + encodeURIComponent(key);
    return jsonp(url).then(function (data) {
      if (!data || String(data.status) !== '1') throw new Error((data && data.info) || '周边检索失败');
      return (data.pois || []).map(function (p) {
        var ll = String(p.location || '').split(',');
        return {
          id: p.id, name: p.name, address: p.address, tel: p.tel,
          distance: Number(p.distance || 0),
          lat: parseFloat(ll[1]), lng: parseFloat(ll[0]),
          type: p.type
        };
      });
    });
  }

  /* 真实行政区：IP 定位只到城市，用户选自己所在区后按区中心重新找医院。
     比把整个城市矩形中心（常落在别的区）当起点准得多。 */
  function districts(adcode) {
    var key = webKey();
    if (!key || !adcode) return Promise.reject(new Error('缺少城市编码'));
    var url = 'https://restapi.amap.com/v3/config/district' +
              '?keywords=' + encodeURIComponent(adcode) +
              '&subdistrict=1&extensions=base&output=JSON&key=' + encodeURIComponent(key);
    return jsonp(url).then(function (d) {
      if (!d || String(d.status) !== '1') throw new Error((d && d.info) || '行政区查询失败');
      var top = (d.districts || [])[0] || {};
      return (top.districts || []).filter(function (x) { return x.center && x.name; })
        .map(function (x) {
          return { name: x.name, adcode: x.adcode, center: x.center };
        });
    });
  }

  /* 关键词检索（认证中心 / 急救地图 POI），供 NavCapability 使用 */
  function placeText(keywords, city, offset) {
    var key = webKey();
    if (!key) return Promise.reject(new Error('未配置 Web服务 Key'));
    var url = 'https://restapi.amap.com/v3/place/text' +
              '?keywords=' + encodeURIComponent(keywords) +
              '&city=' + encodeURIComponent(city || '') +
              '&offset=' + (offset || 25) + '&page=1&extensions=base&output=JSON' +
              '&key=' + encodeURIComponent(key);
    return jsonp(url).then(function (d) {
      if (!d || String(d.status) !== '1') throw new Error((d && d.info) || '检索失败');
      return (d.pois || []).map(function (x) {
        return { name: x.name || '', type: x.type || '', address: x.address || '', id: x.id || '' };
      });
    });
  }

  /* ------------------------------------------------------------------
     POI 现场照片：place/text 带 extensions=all 会返回 photos[].url
     （高德自有图床 store.is.autonavi.com）。统一转成 https，避免混合内容。
     实测 25 家医院里 24 家有照片，单次请求约 260ms。
     ------------------------------------------------------------------ */
  function photos(name, adcode) {
    var key = webKey();
    if (!key || !name) return Promise.reject(new Error('缺少医院名称或 Key'));
    var url = 'https://restapi.amap.com/v3/place/text' +
              '?keywords=' + encodeURIComponent(name) +
              '&city=' + encodeURIComponent(adcode || '') +
              '&offset=3&page=1&extensions=all&output=JSON&key=' + encodeURIComponent(key);
    return jsonp(url).then(function (d) {
      if (!d || String(d.status) !== '1') throw new Error((d && d.info) || '照片检索失败');
      var out = [], q = String(name).replace(/\s+/g, '');
      (d.pois || []).forEach(function (p) {
        var pn = String(p.name || '').replace(/\s+/g, '');
        // 只取与查询医院同名的 POI，避免混进别的机构照片
        if (pn !== q && pn.indexOf(q) < 0 && q.indexOf(pn) < 0) return;
        (p.photos || []).forEach(function (ph) {
          var u = String(ph.url || '');
          if (u.indexOf('http://') === 0) u = 'https://' + u.slice(7);
          if (u && out.indexOf(u) < 0) out.push(u);
        });
      });
      return out.slice(0, 6);
    });
  }

  /* ------------------------------------------------------------------
     真实医院 POI：按当前坐标检索附近医院，替换演示名单
     能力标签不再靠名称推断：
       · 医院等级 / 类型 = 高德 POI 的 type 客观字段
       · 胸痛 / 卒中 / 急救中心 = NavCapability 的认证索引
         （高德认证中心 POI + 公开公布名单，均带来源）
     ------------------------------------------------------------------ */
  function toWgs(lng, lat) {
    if (root.NavLocation && typeof root.NavLocation.gcj02ToWgs84 === 'function') {
      return root.NavLocation.gcj02ToWgs84(lat, lng);
    }
    return { lat: lat, lng: lng };
  }
  function typeCaps(type) {
    if (root.NavCapability && root.NavCapability.typeCaps) return root.NavCapability.typeCaps(type);
    return ['医疗机构'];
  }
  function decorate(list, adcode) {
    if (!root.NavCapability || !adcode) return list;
    list.forEach(function (h) {
      var m = root.NavCapability.match(h.name, h.type, adcode);
      h.caps = m.caps;
      h.certs = m.certs;
      h.listed = m.listed;
    });
    return list;
  }
  /* place/around 会混进「-北座」「行政综合楼」「XX胸痛中心」这类附属 POI，
     它们不是可就诊的医院主体。过滤掉，让真正的医院排到前面；
     若过滤后数量太少则保留原列表，避免把小区域清空。 */
  function mainHospitals(list) {
    var ancillary = /[-－][东南西北中]座|行政?综合楼|门诊楼|住院楼|医技楼|停车场|宿舍|食堂|门卫|锅炉房|配电|洗衣房|太平间|(胸痛|卒中|创伤|急救)中心$/;
    var kept = list.filter(function (h) { return !ancillary.test(h.name); });
    return kept.length >= 5 ? kept : list;
  }
  function capLoad(adcode) {
    if (!root.NavCapability || !adcode) return Promise.resolve(null);
    return root.NavCapability.load(adcode).catch(function () { return null; });
  }
  function normalizePoi(p, i) {
    var ll = String(p.location || '').split(',');
    var lng = parseFloat(ll[0]), lat = parseFloat(ll[1]);
    if (!isFinite(lat) || !isFinite(lng)) return null;
    var w = toWgs(lng, lat);
    var name = typeof p.name === 'string' ? p.name : '未命名医疗机构';
    var type = typeof p.type === 'string' ? p.type : '';
    return {
      id: String(p.id || 'poi-' + i),
      name: name,
      address: typeof p.address === 'string' ? p.address : '',
      tel: typeof p.tel === 'string' ? p.tel : '',
      type: type,
      typeShort: type.split(';').pop() || '医疗机构',
      distanceM: Number(p.distance || 0),
      lat: w.lat, lng: w.lng,
      caps: typeCaps(type),
      certs: [], listed: [],
      photos: (p.photos || []).map(function (ph) {
        var u = String((ph && ph.url) || '');
        if (u.indexOf('http://') === 0) u = 'https://' + u.slice(7);
        return u;
      }).filter(Boolean).slice(0, 6),
      // 到院动线属于现场信息，高德不提供；真实模式下页面改显真实地址与电话
      gate: '', park: '', night: '', where: '',
      note: '名称、地址、电话、距离与医院类型来自高德地图；认证信息来自认证中心 POI 与公开名单。',
      real: true
    };
  }
  function hospitals(o) {
    var key = webKey();
    if (!key) return Promise.reject(new Error('未配置 Web服务 Key'));
    o = o || {};
    var loc = pair(o.lat, o.lng);
    /* 未定位（只有城市级 IP）时不能以城市中心做「周边检索」：深圳的框中心在福田，
       会把南山用户全指到福田。改为按整个城市检索，距离一律不显示。 */
    if (o.cityOnly) {
      var t0 = 'https://restapi.amap.com/v3/place/text' +
               '?keywords=' + encodeURIComponent('医院') +
               '&city=' + encodeURIComponent(o.adcode || '') +
               '&citylimit=true&offset=25&page=1&extensions=all&output=JSON' +
               '&key=' + encodeURIComponent(key);
      return jsonp(t0).then(function (d) {
        if (!d || String(d.status) !== '1') throw new Error((d && d.info) || '城市检索失败');
        var ls = (d.pois || []).map(normalizePoi).filter(Boolean);
        ls.forEach(function (h) { h.distanceM = null; });
        ls = mainHospitals(ls);
        decorate(ls, o.adcode);
        return ls;
      });
    }
    var url = 'https://restapi.amap.com/v3/place/around' +
              '?location=' + loc +
              '&keywords=' + encodeURIComponent('医院') +
              '&radius=10000&offset=25&page=1&extensions=all&output=JSON' +
              '&key=' + encodeURIComponent(key);
    var poisP = jsonp(url).then(function (data) {
      if (!data || String(data.status) !== '1') throw new Error((data && data.info) || '周边检索失败');
      var list = (data.pois || []).map(normalizePoi).filter(Boolean);
      if (list.length >= 6 || !o.adcode) return list;
      // 附近结果太少时，用城市检索补充（真实城市内的三甲 / 专科医院）
      var text = 'https://restapi.amap.com/v3/place/text' +
                 '?keywords=' + encodeURIComponent('医院') +
                 '&city=' + encodeURIComponent(o.adcode) +
                 '&offset=15&page=1&extensions=all&output=JSON' +
                 '&key=' + encodeURIComponent(key);
      return jsonp(text).then(function (d2) {
        var more = ((d2 && d2.pois) || []).map(normalizePoi).filter(Boolean);
        var seen = {};
        list.forEach(function (h) { seen[h.id] = true; });
        more.forEach(function (h) { if (!seen[h.id]) { h.distanceM = null; list.push(h); } });
        return list.slice(0, 20);
      }).catch(function () { return list; });
    });
    /* 医院列表先返回，认证索引在后台补；首屏不必等 4 个检索请求 */
    return poisP.then(function (list) {
      list = mainHospitals(list);
      decorate(list, o.adcode);   // 已缓存时立刻生效
      var st = root.NavCapability && root.NavCapability.status(o.adcode);
      if (st && !st.loaded) {
        capLoad(o.adcode).then(function () {
          decorate(list, o.adcode);
          if (root.NavModule && root.NavModule.refreshCaps) root.NavModule.refreshCaps();
        });
      }
      return list;
    });
  }

  /* ------------------------------------------------------------------
     交互式大地图：仅在配置了 jsKey + 且不是 file:// 时才加载
     file:// 下 JS API 的安全密钥校验不了域名，强行加载会白屏
     ------------------------------------------------------------------ */
  var jsLoading = null;
  function canInteractive() {
    return !!(jsKey() && jscode() && CFG.provider !== 'offline' &&
                root.location && root.location.protocol !== 'file:');
  }
  function loadJsApi() {
    if (jsLoading) return jsLoading;
    jsLoading = new Promise(function (resolve, reject) {
      if (!canInteractive()) { reject(new Error('未配置 JS API Key，或当前是 file:// 环境')); return; }
      root._AMapSecurityConfig = { securityJsCode: jscode() };
      var cb = '__navmap_ready_' + Date.now();
      root[cb] = function () {
        try { delete root[cb]; } catch (e) { root[cb] = undefined; }
        if (root.AMap) resolve(root.AMap); else reject(new Error('JS API 加载后未就绪'));
      };
      var s = document.createElement('script');
      s.src = 'https://webapi.amap.com/maps?v=2.0&key=' + encodeURIComponent(jsKey()) + '&callback=' + cb;
      s.onerror = function () { reject(new Error('JS API 网络不可达')); };
      document.head.appendChild(s);
      setTimeout(function () { if (!root.AMap) reject(new Error('JS API 加载超时')); }, CFG.staticTimeout);
    });
    return jsLoading;
  }
  function initInteractive(container, o) {
    o = o || {};
    return loadJsApi().then(function (AMap) {
      var center = o.origin ? toGcj(o.origin.lat, o.origin.lng) : null;
      var map = new AMap.Map(container, {
        zoom: 14,
        center: center ? [center.lng, center.lat] : [120.155, 30.274],
        resizeEnable: true,
        viewMode: '2D'
      });
      if (o.origin) {
        new AMap.Marker({
          position: [toGcj(o.origin.lat, o.origin.lng).lng, toGcj(o.origin.lat, o.origin.lng).lat],
          label: { content: '你在这里', direction: 'top' },
          title: '当前位置'
        }).setMap(map);
      }
      (o.destinations || []).forEach(function (d, i) {
        var g = toGcj(d.lat, d.lng);
        new AMap.Marker({
          position: [g.lng, g.lat],
          label: { content: String.fromCharCode(65 + i) + ' ' + (d.name || ''), direction: 'top' },
          title: d.name || ''
        }).setMap(map);
      });
      if (o.path && o.path.length >= 2) {
        var line = o.path.map(function (p) {
          var g = toGcj(p.lat, p.lng); return [g.lng, g.lat];
        });
        new AMap.Polyline({ path: line, strokeColor: '#C47A48', strokeWeight: 6, strokeOpacity: .85 }).setMap(map);
      }
      if (root.AMap.plugin) {
        AMap.plugin(['AMap.ToolBar', 'AMap.Scale'], function () {
          try { map.addControl(new AMap.ToolBar()); map.addControl(new AMap.Scale()); } catch (e) {}
        });
      }
      map.setFitView(null, false, [40, 40, 40, 40]);
      return map;
    });
  }

  /* ------------------------------------------------------------------ */
  root.NavMap = {
    version: '1.0.0',
    configure: function (o) {
      o = o || {};
      Object.keys(o).forEach(function (k) { if (k in CFG) CFG[k] = o[k]; });
      return this.status();
    },
    status: function () {
      return {
        hasWebKey: !!webKey(),
        provider: CFG.provider,
        hasInteractive: canInteractive(),
        jsKeyConfigured: !!jsKey(),
        jscodeConfigured: !!jscode(),
        secureContext: !!root.isSecureContext,
        protocol: root.location ? root.location.protocol : 'unknown'
      };
    },
    webKey: webKey,
    toGcj: toGcj,
    pair: pair,
    staticUrl: staticUrl,
    autoZoom: autoZoom,
    route: route,
    nearby: nearby,
    hospitals: hospitals,
    districts: districts,
    placeText: placeText,
    photos: photos,
    initInteractive: initInteractive,
    config: CFG
  };
})(window);
;
/* ==========================================================================
   assets/capabilities.js · 医院能力核对模块  window.NavCapability
   --------------------------------------------------------------------------
   解决「能力为推断，未核实」：不再靠名称猜，改用两类真实数据
     ① 高德 place/text 关键词检索出的认证中心 POI（名称里直接写「胸痛中心」等）
     ② 公开公布的国家级认证名单（带来源链接与核对日期）
   医院等级 / 类型标签则直接取自高德 POI 的 type 字段（客观字段，非推断）。

   零第三方依赖、JSONP 可跨域、file:// 可用；全组统一 Nav* 前缀。
   ========================================================================== */
(function (root) {
  'use strict';

  var CACHE = {};                 // 城市 adcode -> { at, entries, status }
  var TTL = 30 * 60 * 1000;      // 30 分钟内不重复请求

  /* 区级 adcode（440305 南山区）统一归一到城市级（440300 深圳市），
     否则选完区之后官方名单与缓存都会对不上。 */
  function cityCode(adcode) {
    var v = String(adcode || '');
    return /^\d{6}$/.test(v) ? v.slice(0, 4) + '00' : v;
  }

  /* ---------------------- 公开公布的国家级认证名单 ----------------------
     只录入能被公开来源直接支撑的条目；每条都带 source，页面可展示来源。
     核对日期：2026-11-08。其余城市可持续往这个表里补，或完全依赖动态 POI。 */
  var OFFICIAL = [
    {
      adcode: '440300',
      keys: ['南山区人民医院', '深圳市第六人民医院'],
      label: '国家胸痛中心（标准版）',
      source: '中国胸痛中心总部 chinacpc.org；医院公开信息（2017 通过、2022 再认证）',
      url: 'http://www.chinacpc.org/'
    },
    {
      adcode: '440300',
      keys: ['南山区人民医院', '深圳市第六人民医院'],
      label: '国家高级卒中中心',
      source: '人民日报客户端《广东省卒中急救地图发布》',
      url: 'https://www.peopleapp.com/rmharticle/30035116650'
    },
    {
      adcode: '440300',
      keys: ['深圳市第三人民医院'],
      label: '国家胸痛中心（标准版）',
      source: '南方+《国家胸痛中心、国家高级卒中中心，深圳这家医院获得认证》2023-12',
      url: 'https://static.nfapp.southcn.com/content/202312/04/c8365028.html'
    },
    {
      adcode: '440300',
      keys: ['深圳市第三人民医院'],
      label: '国家高级卒中中心',
      source: '南方+ 同上（深圳市第七家高级卒中中心）',
      url: 'https://static.nfapp.southcn.com/content/202312/04/c8365028.html'
    },
    {
      adcode: '440300',
      keys: ['北京大学深圳医院', '深圳市人民医院', '南方医科大学深圳医院'],
      label: '国家高级卒中中心',
      source: '人民日报客户端《广东省卒中急救地图发布》',
      url: 'https://www.peopleapp.com/rmharticle/30035116650'
    },
    {
      adcode: '440300',
      keys: ['深圳市龙华区中心医院'],
      label: '国家卒中防治中心',
      source: '人民日报客户端《广东省卒中急救地图发布》',
      url: 'https://www.peopleapp.com/rmharticle/30035116650'
    }
  ];

  /* 检索词：只取「名称里明确写了中心」的 POI 作为已核对依据；
     其余命中记为「高德检索收录」，明确标注来源类型，不冒充认证。 */
  var QUERIES = [
    { kw: '胸痛中心', label: '胸痛中心', strong: /胸痛中心/ },
    { kw: '卒中中心', label: '卒中急救地图收录', strong: /卒中中心/ },
    { kw: '急救中心', label: '急救中心', strong: /急救中心/ },
    { kw: '创伤救治中心', label: '创伤中心', strong: /创伤(救治)?中心/ }
  ];

  var CENTER_RE = /(?:国家|标准版|基层版)?(?:胸痛|卒中|创伤(?:救治)?|急救)中心.*$/;

  /* 「深圳市第三人民医院胸痛中心」→「深圳市第三人民医院」 */
  function baseName(name) {
    return String(name || '')
      .replace(CENTER_RE, '')
      .replace(/[-－]\s*[东南西北]座.*$/, '')
      .replace(/[（(].*?[)）]/g, '')
      .replace(/\s+/g, '')
      .trim();
  }
  function isHospitalType(type) {
    return /医院|医疗保健|卫生院|急救/.test(String(type || ''));
  }
  function related(a, b) {
    if (!a || !b) return false;
    a = a.replace(/\s+/g, ''); b = b.replace(/\s+/g, '');
    if (a.length < 4 || b.length < 4) return false;
    return a.indexOf(b) >= 0 || b.indexOf(a) >= 0;
  }

  /* ---------------------- 客观类型标签（取自高德 type 字段） ---------------------- */
  function typeCaps(type) {
    var t = String(type || ''), out = [];
    if (/三级甲等|三甲/.test(t)) out.push('三级甲等');
    if (/三级乙等|三乙/.test(t)) out.push('三级乙等');
    if (/二级甲等|二级/.test(t)) out.push('二级医院');
    if (/儿童医院|妇幼保健|妇幼|妇产/.test(t)) out.push('儿科 / 妇幼');
    if (/肿瘤医院/.test(t)) out.push('肿瘤专科');
    if (/眼科医院/.test(t)) out.push('眼科专科');
    if (/口腔医院/.test(t)) out.push('口腔专科');
    if (/中医医院/.test(t)) out.push('中医');
    if (/专科医院/.test(t) && !out.some(function (x) { return /专科/.test(x); })) out.push('专科医院');
    if (/综合医院/.test(t)) out.push('综合医院');
    if (/社区卫生|卫生服务站|卫生院|诊所/.test(t) && !/医院/.test(t)) out.push('基层医疗机构');
    if (!out.length) out.push('医疗机构');
    return out;
  }

  /* ---------------------- 拉取并构建索引 ---------------------- */
  function load(adcode) {
    adcode = cityCode(adcode);
    var now = Date.now();
    if (CACHE[adcode] && now - CACHE[adcode].at < TTL && CACHE[adcode].done) {
      return Promise.resolve(CACHE[adcode]);
    }
    if (CACHE[adcode] && CACHE[adcode].pending) return CACHE[adcode].pending;

    var box = CACHE[adcode] = CACHE[adcode] || { at: now, entries: [], done: false, error: '' };
    box.at = now;
    if (!root.NavMap || !root.NavMap.placeText || !root.NavMap.webKey()) {
      box.done = true; box.error = 'offline';
      return Promise.resolve(box);
    }

    var tasks = QUERIES.map(function (q) {
      return root.NavMap.placeText(q.kw, adcode, 25).then(function (pois) {
        var strong = [], listed = [];
        pois.forEach(function (p) {
          if (!p.name) return;
          var base = baseName(p.name);
          if (q.strong.test(p.name) && base.length >= 4) {
            strong.push({
              base: base, label: q.label, poi: p.name,
              source: '高德地图认证中心 POI 收录', level: 'verified'
            });
          } else if (isHospitalType(p.type) && base.length >= 4 &&
                     !/创新中心|文化中心|科技中心|服务中心|会展|写字楼/.test(p.name)) {
            listed.push({
              base: base, label: q.label, poi: p.name,
              source: '高德地图「' + q.kw + '」检索结果', level: 'listed'
            });
          }
        });
        return { strong: strong, listed: listed };
      }).catch(function () { return { strong: [], listed: [] }; });
    });

    box.pending = Promise.all(tasks).then(function (groups) {
      var entries = [];
      groups.forEach(function (g) {
        g.strong.concat(g.listed).forEach(function (e) { entries.push(e); });
      });
      // 官方名单（带来源）放在最前，优先级更高
      OFFICIAL.filter(function (o) { return o.adcode === adcode; }).forEach(function (o) {
        o.keys.forEach(function (k) {
          entries.unshift({
            base: k, label: o.label, poi: k,
            source: o.source, url: o.url, level: 'official'
          });
        });
      });
      box.entries = entries;
      box.done = true; box.error = ''; box.pending = null;
      return box;
    });
    return box.pending;
  }

  /* ---------------------- 匹配单家医院 ---------------------- */
  function match(name, type, adcode) {
    var box = CACHE[cityCode(adcode)] || { entries: [] };
    var certs = [], listed = [], seen = {};
    box.entries.forEach(function (e) {
      if (!related(name, e.base)) return;
      var k = e.label + '|' + e.level;
      if (seen[k]) return;
      seen[k] = true;
      var item = { label: e.label, source: e.source, url: e.url || '', level: e.level };
      if (e.level === 'listed') listed.push(item);
      else certs.push(item);
    });
    return { caps: typeCaps(type), certs: certs, listed: listed };
  }

  function status(adcode) {
    var b = CACHE[cityCode(adcode)];
    return {
      loaded: !!(b && b.done),
      entries: b ? b.entries.length : 0,
      official: OFFICIAL.filter(function (o) { return !adcode || o.adcode === cityCode(adcode); }).length,
      error: b ? b.error : ''
    };
  }

  root.NavCapability = {
    version: '1.0.0',
    load: load,
    match: match,
    typeCaps: typeCaps,
    cityCode: cityCode,
    status: status,
    official: OFFICIAL,
    queries: QUERIES,
    sources: function (adcode) {
      var out = OFFICIAL.filter(function (o) { return !adcode || o.adcode === cityCode(adcode); })
        .map(function (o) { return { label: o.label, source: o.source, url: o.url }; });
      out.push({ label: '认证中心 POI', source: '高德地图 place/text 关键词检索', url: 'https://lbs.amap.com/api/webservice/guide/api/search/text' });
      return out;
    }
  };
})(window);
;
/* ==========================================================================
   assets/nav-app.js · 智能定位与就医流程导航（navigation.html 专用逻辑）
   --------------------------------------------------------------------------
   依赖：assets/location.js（NavLocation）、assets/amap.js（NavMap）
   对外：window.NavModule —— 组员整合入口，签名与旧版兼容
   数据：NAV_* 全部为课程演示数据，组长可整体替换，逻辑不用动
   ========================================================================== */
(function () {
  'use strict';

  /* ==========================================================
     数据区
     ========================================================== */
  var NAV_CITY = {
    name: '演示城市 · 杭州市',
    origins: [
      { id: 'east',  name: '城东 · 居民区', lat: 30.290, lng: 120.230 },
      { id: 'west',  name: '城西 · 商圈',   lat: 30.270, lng: 120.130 },
      { id: 'south', name: '城南 · 车站',   lat: 30.230, lng: 120.200 },
      { id: 'north', name: '城北 · 学校',   lat: 30.330, lng: 120.170 }
    ]
  };

  var DEMO_HOSPITALS = [
    { id: 'h1', name: '城西社区卫生服务中心（示例）', lat: 30.272, lng: 120.132,
      caps: ['24h急诊'],
      gate: '正门进，进门左手是急诊', park: '门前临时车位约 6 个，傍晚常常停满',
      night: '正门 24 小时开放', where: '一层东侧', note: '适合常见小病与复诊，不设专科救治中心' },
    { id: 'h2', name: '市第一人民医院（示例）', lat: 30.281, lng: 120.168,
      caps: ['胸痛中心', '卒中中心', '创伤中心', '儿科急诊', '24h急诊'],
      gate: '急诊走北门 2 号岗，别绕去门诊南门', park: '地下 B1，急诊入口右侧，夜间通常有位',
      night: '北门 24 小时开放，有导医', where: '独立急诊楼，与门诊楼不相连', note: '综合三甲，夜间介入与卒中团队在岗' },
    { id: 'h3', name: '市中医院（示例）', lat: 30.262, lng: 120.182,
      caps: ['卒中中心', '血液净化', '24h急诊'],
      gate: '西门进，急诊有独立车道', park: '地面停车场西侧，靠近急诊',
      night: '西门夜间开放，东门关闭', where: '急诊在 1 号楼一层', note: '设有卒中绿道与血液净化室' },
    { id: 'h4', name: '市儿童医院（示例）', lat: 30.301, lng: 120.152,
      caps: ['儿科急诊', '24h急诊'],
      gate: '东门进，儿童急诊有单独入口', park: '地下车库 B1，乘 3 号梯到一层',
      night: '东门 24 小时开放', where: '2 号楼一层儿童急诊', note: '只接诊 18 岁以下，成人请另选医院' },
    { id: 'h5', name: '市第二人民医院（示例）', lat: 30.242, lng: 120.215,
      caps: ['创伤中心', '烧伤科', '24h急诊'],
      gate: '急诊走南门，救护车可直接到门口', park: '南门右侧地面停车场',
      night: '南门 24 小时开放', where: '急诊楼一层，创伤抢救室在内侧', note: '创伤与烧伤处理经验较多' },
    { id: 'h6', name: '城东专科门诊（示例 · 日间接诊）', lat: 30.288, lng: 120.226,
      caps: ['烧伤科'],
      gate: '仅工作日白天开放', park: '路边临停', night: '夜间不接诊', where: '一层门诊',
      note: '日间专科门诊，没有夜间急诊，突发情况不要直接过去' },
    { id: 'h7', name: '城南妇幼保健院（示例）', lat: 30.232, lng: 120.198,
      caps: ['儿科急诊', '24h急诊'],
      gate: '北门进，儿科急诊在右手边', park: '北门地下车库',
      night: '北门 24 小时开放', where: '门诊楼一层西侧', note: '以妇产与儿科为主' },
    { id: 'h8', name: '大学附属医院（示例）', lat: 30.318, lng: 120.188,
      caps: ['胸痛中心', '卒中中心', '烧伤科', '血液净化', '24h急诊'],
      gate: '急诊走西北门，院区较大容易走错', park: '西北门 P2 停车场，离急诊最近',
      night: '西北门 24 小时开放', where: '急诊医学中心独立楼', note: '专科最全，但院区大、院内步行时间要留出来' }
  ];

  var ICONS = {
    heart:  '<path d="M12 20s-7-4.4-7-9.2A4 4 0 0 1 12 8a4 4 0 0 1 7 2.8C19 15.6 12 20 12 20z"/>',
    brain:  '<path d="M12 5a3 3 0 0 0-5.6 1.5A3 3 0 0 0 5 12a3 3 0 0 0 2 4.8A3 3 0 0 0 12 19z"/><path d="M12 5a3 3 0 0 1 5.6 1.5A3 3 0 0 1 19 12a3 3 0 0 1-2 4.8A3 3 0 0 1 12 19z"/>',
    drop:   '<path d="M12 3s6 6.6 6 10.5A6 6 0 0 1 6 13.5C6 9.6 12 3 12 3z"/>',
    flame:  '<path d="M12 3c3 4 5 6 5 9a5 5 0 0 1-10 0c0-2 1-3.5 2-5 .5 2 1.5 3 2.5 3 .5-2 0-4.5.5-7z"/>',
    child:  '<circle cx="12" cy="8" r="3.2"/><path d="M6 21c0-3.6 2.7-6 6-6s6 2.4 6 6"/>',
    breath: '<path d="M4 8h9a3 3 0 0 1 0 6H8M4 12h11a3 3 0 0 1 0 6h-3M4 16h6"/>',
    flask:  '<path d="M9 3h6M10 3v6L5 19a1.5 1.5 0 0 0 1.3 2h11.4A1.5 1.5 0 0 0 19 19l-5-10V3M7.5 15h9"/>',
    care:   '<path d="M4 12h4l2-4 3 8 2-4h5"/><circle cx="12" cy="12" r="9.5"/>'
  };

  var NAV_SITUATIONS = [
    { id: 'chest',  label: '胸口痛 / 胸闷', sub: '压着疼、冒冷汗，痛到左臂或下巴', icon: 'heart',
      need: ['胸痛中心', '24h急诊'], flow: 'emergency',
      tip: '先让人坐下，别自己开车；顺手记一下不舒服是从几点开始的，医生会问。' },
    { id: 'stroke', label: '口角歪 / 说话不清', sub: '一边脸歪、手脚无力、说话含糊', icon: 'brain',
      need: ['卒中中心', '24h急诊'], flow: 'emergency',
      tip: '记住症状出现的时间很重要。别给喂水喂饭，也别自己开车颠簸。' },
    { id: 'choke',  label: '异物卡喉 / 窒息', sub: '突然说不出话、双手掐脖子', icon: 'breath',
      need: ['24h急诊'], flow: 'emergency',
      tip: '立刻做海姆立克急救，同时让人打 120；别用手盲目去抠。' },
    { id: 'faint',  label: '昏迷 / 叫不醒', sub: '叫不应、意识模糊、反应迟钝', icon: 'brain',
      need: ['24h急诊'], flow: 'emergency',
      tip: '别强行喂水喂药，把人侧躺防止呕吐呛到；记清楚什么时候开始叫不应。' },
    { id: 'breath', label: '呼吸费力', sub: '喘不上气、憋得慌、没法平躺', icon: 'breath',
      need: ['24h急诊'], flow: 'emergency',
      tip: '让人保持舒服的坐位，别平躺。松开领口，路上别说话太多。' },
    { id: 'bleed',  label: '外伤出血', sub: '割伤、撞伤后流血不止', icon: 'drop',
      need: ['创伤中心', '24h急诊'], flow: 'emergency',
      tip: '路上继续用干净布压住伤口，别反复掀开看。带上一份正在吃的药名。' },
    { id: 'fall',   label: '摔倒 / 骨折', sub: '摔伤后疼、肿、变形或不能动', icon: 'drop',
      need: ['创伤中心', '24h急诊'], flow: 'emergency',
      tip: '别随意搬动，尤其怀疑脊柱、髋部受伤；找硬板或原地等急救，别扶着走。' },
    { id: 'burn',   label: '烧烫伤', sub: '热水、蒸汽、明火、化学品灼伤', icon: 'flame',
      need: ['烧伤科', '24h急诊'], flow: 'emergency',
      tip: '先用流动凉水冲够时间，别抹牙膏酱油，也别自己挑破水泡。' },
    { id: 'child',  label: '孩子发热 / 抽搐', sub: '婴幼儿高烧、抽搐、精神差', icon: 'child',
      need: ['儿科急诊', '24h急诊'], flow: 'emergency',
      prefer: ['h4', 'h7'], preferNote: '儿童专科，看孩子更对口',
      tip: '带上疫苗本和近期用药记录。孩子的东西交给一个人专门拿，别全家都找。' },
    { id: 'poison', label: '误食 / 中毒', sub: '吃错药或食物、接触不明化学品', icon: 'flask',
      need: ['血液净化', '24h急诊'], flow: 'emergency',
      tip: '把包装、瓶子或剩余物一起带去医院，比口头描述有用得多。' },
    { id: 'abdomen', label: '剧烈腹痛', sub: '肚子剧痛、板硬、呕血或便血', icon: 'care',
      need: ['24h急诊'], flow: 'emergency',
      tip: '别自行吃止痛药或泻药，会掩盖病情；记清楚哪里最疼、从几点开始。' },
    { id: 'allergy', label: '过敏 / 起疹', sub: '皮疹、嘴唇肿、喉咙发紧', icon: 'flask',
      need: ['24h急诊'], flow: 'emergency',
      tip: '喉咙发紧或喘不上气可能是过敏性休克，直接打 120；带上可疑食物或药物。' },
    { id: 'fever',  label: '发烧 / 高热', sub: '体温高、寒战、浑身酸痛（成人）', icon: 'care',
      need: ['24h急诊'], flow: 'emergency',
      tip: '先量体温记下来，别捂厚被子；带上近期用药和出差旅行情况。' },
    { id: 'heat',   label: '中暑', sub: '高温后头晕、无汗、意识模糊', icon: 'flame',
      need: ['24h急诊'], flow: 'emergency',
      tip: '先移到阴凉处、解开衣物降温；别大量灌冰水，意识不清要防呛。' },
    { id: 'bite',   label: '动物 / 蛇虫咬伤', sub: '被咬后伤口肿、麻木、渗血', icon: 'drop',
      need: ['创伤中心', '24h急诊'], flow: 'emergency',
      tip: '把动物拍下来给医生看，伤口别切开、别吸吮；狂犬疫苗越早打越好。' },
    { id: 'usual',  label: '普通不适 / 复诊', sub: '不急，但要门诊看或复诊取药', icon: 'care',
      need: ['24h急诊'], flow: 'outpatient',
      tip: '不急的话，白天去门诊更从容。带上既往病历和检查单，能少做重复检查。' }
  ];

  /* 情况专属步骤：插到通用流程前面，让「就医流程」随情况变化，而不是固定三套 */
  var SITUATION_EXTRA = {
    chest: [
      { t: '出发前记下开始不舒服的时间', d: '医生判断能不能做介入，第一步就是问「从几点开始的」。', pit: '别只说「疼了好一会儿」，尽量说具体钟点。', bring: '手机备忘录、正在吃的心血管药盒' },
      { t: '到院直接说「胸痛，走胸痛中心」', d: '有胸痛中心的医院设绿色通道，通常先做心电图再办手续。', pit: '别先去普通挂号窗口排队，会绕过绿色通道。', bring: '身份证、医保卡' }
    ],
    stroke: [
      { t: '出发前记下症状出现的时间', d: '溶栓有时间窗，这个钟点会直接决定医生怎么治。', pit: '别给喂水喂饭，路上颠簸也尽量避免。', bring: '手机备忘录、既往病历' },
      { t: '到院直接说「怀疑卒中，走卒中绿道」', d: '卒中中心会先做头颅影像，家属提前把检查单收好。', pit: '别先带去做常规体检或排队挂号，时间最要紧。', bring: '身份证、医保卡、既往用药清单' }
    ],
    choke: [
      { t: '先做海姆立克，同时让人打 120', d: '异物卡喉的黄金时间只有几分钟，别等送到医院再处理。', pit: '别用手盲目抠，也别倒提拍背，可能把异物推得更深。', bring: '手机、可疑食物包装' },
      { t: '到院直接说「异物卡喉」', d: '急诊会按气道梗阻优先处理，说清楚卡了什么、卡了多久。', pit: '别因为咳出来一点就当作没事，仍可能有残留。', bring: '身份证、医保卡' }
    ],
    faint: [
      { t: '让人侧躺，别喂水喂药', d: '昏迷时喂东西容易呛进肺里，侧躺能防呕吐物堵住气道。', pit: '别掐人中、别摇晃，也别扶着硬走。', bring: '手机备忘录、正在吃的药盒' },
      { t: '记清什么时候叫不应', d: '昏迷多久、有没有抽搐，医生据此判断原因。', pit: '别只说「晕了一会儿」，尽量说具体钟点。', bring: '身份证、医保卡、既往病历' }
    ],
    bleed: [
      { t: '路上持续压迫伤口，别反复查看', d: '用干净布或毛巾压住，浸透了就在上面再加一层。', pit: '反复掀开看会让刚凝住的血又流起来。', bring: '干净毛巾、备用衣物' },
      { t: '到院说清受伤原因和时间', d: '是割伤、撞伤还是坠落，医生要据此判断有没有深部损伤。', pit: '若伤口里有异物，别自己拔，交给医生处理。', bring: '正在吃的抗凝药名、既往病历' }
    ],
    fall: [
      { t: '别随意搬动，先固定受伤部位', d: '怀疑脊柱、髋部骨折时乱搬可能造成二次伤害，先让伤者原地不动。', pit: '别扶着伤者走路，也别揉搓肿起来的地方。', bring: '硬板或木板（搬运用）、保暖衣物' },
      { t: '到院说清怎么摔的、哪里最疼', d: '摔的高度、着地部位、有没有撞到头，医生都要问。', pit: '头部着地的即使当时没事，也要让医生评估。', bring: '身份证、医保卡、正在吃的抗凝药名' }
    ],
    burn: [
      { t: '先用流动凉水冲够时间再出发', d: '冲够时间能明显减轻后续损伤，别急着往医院跑而跳过这一步。', pit: '别抹牙膏、酱油、香灰，也别自己挑破水泡。', bring: '干净纱布或保鲜膜（覆盖用，不包扎过紧）' },
      { t: '到院先说明烫伤部位与热源', d: '热水、蒸汽、明火或化学品，处理方式不一样。', pit: '别把衣服硬撕下来，粘住的部分留给医生。', bring: '致伤物包装（若是化学品）' }
    ],
    child: [
      { t: '出发前带上疫苗本和用药记录', d: '医生会问最近打了什么、吃过什么，翻本子比回忆准。', pit: '孩子的东西交给一个人专门拿，别全家都找。', bring: '疫苗本、近期用药盒、退烧药包装' },
      { t: '到儿童急诊先报年龄和体重', d: '儿童用药按体重算，这两个数字医生第一时间就要。', pit: '别先去成人急诊排队，儿童专科更对口。', bring: '医保卡或家长身份证、孩子户口本' }
    ],
    breath: [
      { t: '路上让人保持舒服的坐位', d: '别平躺，松开领口，减少说话，车上留一扇窗通风。', pit: '别为了「躺着休息」把人放平，可能更难受。', bring: '平时用的吸入药物（若有）' },
      { t: '到院直接说「呼吸费力」', d: '分诊台会按呼吸情况优先安排，不需要先排队挂号。', pit: '别自己走很远去做检查，先跟分诊护士说一声。', bring: '身份证、医保卡、既往肺病病历' }
    ],
    poison: [
      { t: '把包装、瓶子或剩余物一起带上', d: '成分和剂量比口头描述有用得多，医生据此决定要不要洗胃或血液净化。', pit: '别自行催吐，也别给喝牛奶、盐水「解毒」。', bring: '原包装 / 瓶子 / 剩余物、拍照备份' },
      { t: '到院直接说明接触了什么、多久了', d: '说清名称、大约量、发生时间，能省下大量判断时间。', pit: '不确定成分时把包装给医生看，别靠猜。', bring: '包装、医保卡、陪人家属联系方式' }
    ],
    abdomen: [
      { t: '先别吃止痛药、别喝水', d: '剧痛时进食或止痛可能掩盖病情，也可能影响急诊手术安排。', pit: '别因为「忍一忍就好」拖着，越早评估越安全。', bring: '既往腹部检查单、正在吃的药盒' },
      { t: '到院说清哪里最疼、从几点开始', d: '疼痛位置和开始时间是判断急腹症的关键线索。', pit: '别只说「肚子疼」，说清是上腹、下腹还是转移过来的。', bring: '身份证、医保卡' }
    ],
    allergy: [
      { t: '看有没有喉咙发紧、喘不上气', d: '这是过敏性休克的征兆，出现就直接打 120，别自己开车。', pit: '别等皮疹自己消退，气道问题进展很快。', bring: '可疑食物 / 药物包装、既往过敏记录' },
      { t: '到院说明接触了什么', d: '吃了什么、被什么叮咬、用过什么药，说清能省下判断时间。', pit: '不确定就带实物或拍照，别靠回忆猜名字。', bring: '包装、医保卡、正在吃的药盒' }
    ],
    fever: [
      { t: '先量体温记下来，别捂厚被子', d: '体温数值和变化比「感觉很烫」有用，捂汗反而降不下温。', pit: '别自己混着吃多种退烧药。', bring: '体温记录、近期用药盒' },
      { t: '到院说清烧了几天、有没有外地旅行史', d: '持续时间和外出史会影响医生要查的方向。', pit: '别只说「发烧」，把开始日期和最高体温记准。', bring: '身份证、医保卡、近期化验单' }
    ],
    heat: [
      { t: '先移到阴凉处降温再出发', d: '解开衣物、扇风补水，别到了医院才处理。', pit: '意识不清时别灌水，容易呛到；也别一次猛喝冰水。', bring: '药物清单、矿泉水' },
      { t: '到院说明在高温下待了多久', d: '暴晒时间和体温高度决定是中暑还是需要紧急降温的热射病。', pit: '别以为凉快了就没事，高热可能反复。', bring: '身份证、医保卡' }
    ],
    bite: [
      { t: '伤口先冲洗，把动物拍下来', d: '用流动清水和肥皂冲洗伤口，医生需要据此决定疫苗和被动免疫。', pit: '别用嘴吸吮、别切开伤口、别把止血带扎得过紧。', bring: '动物照片、伤口照片' },
      { t: '到院说清什么时候被咬的', d: '狂犬疫苗越早越好，时间记准能少走弯路。', pit: '别等伤口结痂才想起来打疫苗。', bring: '身份证、医保卡、既往疫苗记录' }
    ],
    usual: [
      { t: '先想清楚要挂哪个科', d: '不确定就在导诊台问一句，比自己猜要快。', pit: '挂错科往往要退号重排，一上午就过去了。', bring: '既往病历、检查单' },
      { t: '把想问的问题提前写下来', d: '记在手机备忘录里，进诊室不容易漏。', pit: '别等医生问才想，问诊时间通常很短。', bring: '手机备忘录、用药清单' }
    ]
  };

  var NAV_FLOWS = {
    emergency: {
      name: '急诊流程', desc: '突发情况到院后，通常按这个顺序走。',
      steps: [
        { t: '先到急诊分诊台', d: '说清楚哪里不舒服、从什么时候开始，护士会判断先后次序。', pit: '别先去普通挂号窗口排队，急诊是按轻重分级就诊的。', bring: '身份证、医保卡或医保电子凭证' },
        { t: '挂急诊号并做好医保登记', d: '建档、挂号、把医保信息关联上，之后缴费和报销都靠它。', pit: '医保登记要在就诊这次做，漏了后面补办会多跑一趟。', bring: '少量现金，夜里自助机有时不支持扫码' },
        { t: '按分诊等级候诊', d: '更危重的人会先被叫到，这是正常安排，不是插队。', pit: '等的时候如果更难受了，要主动回去跟分诊护士说，别硬扛。', bring: '手机电量、陪同一人' },
        { t: '检查与化验', d: '缴费前核对单据上的姓名；做完把每份结果收进同一个袋子。', pit: '不同楼之间常要走路，穿好外套、留一个人守着物品。', bring: '既往病历、正在吃的药盒或清单' },
        { t: '取药或处置', d: '问清用法、次数和什么时候回来复诊，不确定就当场再问一遍。', pit: '药房常在一层另一侧，别急着走，先确认药都拿齐了。', bring: '装单据的袋子或文件袋' },
        { t: '离院或转住院', d: '走之前收齐发票、费用清单、诊断证明和检查报告。', pit: '这些单据事后补打很麻烦，离院前一定清点一次。', bring: '所有单据、陪人家属的联系方式' }
      ]
    },
    outpatient: {
      name: '门诊流程', desc: '不急的情况，白天按这个顺序走更从容。',
      steps: [
        { t: '预约或现场挂号', d: '多数医院可以提前在公众号约号，能挑人少的时间段。', pit: '部分专家号只放固定时段，出发前看一眼放号规则。', bring: '手机、既往病历' },
        { t: '到科室签到候诊', d: '到了先在自助机或护士站签到，不签到可能不会被叫号。', pit: '过了号要重新签到，别离开候诊区太久。', bring: '检查单、用药清单' },
        { t: '看诊与缴费检查', d: '把想问的问题提前写在手机备忘录里，不容易漏。', pit: '缴费前核对项目，有疑问当场问清楚。', bring: '既往检查报告原件' },
        { t: '取药并约好复诊', d: '确认用法、复诊时间，把病历和发票收好。', pit: '病历本下次还要用，别随手丢在候诊椅上。', bring: '文件袋' }
      ]
    },
    inpatient: {
      name: '住院流程', desc: '医生说需要住院时，家属按这几步办就行。',
      steps: [
        { t: '拿住院通知单', d: '确认病区、床位是当天还是等床，问清去哪栋楼办。', pit: '住院处和急诊楼常常不在一处，先问路再走。', bring: '住院通知单、身份证、医保卡' },
        { t: '办入院登记与医保登记', d: '在住院处建档，医保信息必须这次核对准确。', pit: '异地就医一般要先备案，漏了会影响报销比例。', bring: '医保电子凭证、异地备案记录' },
        { t: '交押金', d: '押金可退，出院结算时多退少补。', pit: '保留好押金条，别和一堆单据混在一起。', bring: '支付方式、押金条' },
        { t: '到病区交给护士站', d: '把住院单、病历和正在吃的药交给护士，听一遍病区规则。', pit: '陪护证、探视时间、订餐这些都在护士站问，别到处找。', bring: '洗漱用品、吸管、拖鞋、陪护证件' },
        { t: '出院结算', d: '收好费用清单、发票、诊断证明、出院小结和带药单。', pit: '出院小结和诊断证明后续报销、复诊都要用，务必带走。', bring: '文件袋、所有押金条' }
      ]
    }
  };

  var TRAVELS = [
    { id: 'car',       name: '自己开车 / 打车', short: '开车',  factor: 1,    api: 'car'    },
    { id: 'ambulance', name: '救护车',          short: '救护车', factor: .85,  api: 'car'    },
    { id: 'walk',      name: '步行',            short: '步行',  factor: 2.6,  api: 'walk'    },
    { id: 'transit',   name: '公交 / 地铁',     short: '公交',  factor: 1.8,  api: 'transit' }
  ];

  /* 真实医院的能力依据：认证索引（NavCapability）+ POI 的客观类型字段。
     命中认证标签的医院排序优先，理由是「已核对」而不是关键词猜测。 */
  var MATCH_WORDS = {
    chest:   ['胸痛中心', '心血管', '心脏', '胸科', '胸痛', '三级甲等', '综合医院'],
    stroke:  ['高级卒中中心', '卒中', '脑科', '神经', '三级甲等', '综合医院'],
    choke:   ['急诊', '急救中心', '耳鼻喉', '三级甲等', '综合医院'],
    faint:   ['急诊', '急救中心', '神经', '三级甲等', '综合医院'],
    bleed:   ['创伤中心', '急救中心', '创伤', '外科', '三级甲等', '综合医院'],
    fall:    ['创伤中心', '骨科', '急救中心', '三级甲等', '综合医院'],
    burn:    ['烧伤', '三级甲等', '综合医院'],
    child:   ['儿童医院', '儿科 / 妇幼', '妇幼', '妇产', '儿科', '妇幼保健'],
    breath:  ['呼吸', '胸科', '心肺', '三级甲等', '综合医院'],
    poison:  ['中毒', '急救中心', '急诊', '三级甲等', '综合医院'],
    abdomen: ['急诊', '外科', '消化', '三级甲等', '综合医院'],
    allergy: ['急诊', '皮肤科', '过敏', '三级甲等', '综合医院'],
    fever:   ['急诊', '感染科', '发热门诊', '三级甲等', '综合医院'],
    heat:    ['急诊', '急救中心', '三级甲等', '综合医院'],
    bite:    ['急诊', '外科', '传染', '三级甲等', '综合医院'],
    usual:   ['三级甲等', '综合医院', '基层医疗机构']
  };

  /* ==========================================================
     状态与工具
     ========================================================== */
  var state = {
    origin: null, originLabel: '', locMode: 'demo', locInfo: null,
    travel: 'car', situation: null, hospital: null,
    flow: 'emergency', checked: {}, tab: 'guide',
    routeInfo: null, routeError: '', routeBusy: false,
    farNote: '',
    hospitals: DEMO_HOSPITALS,   // 当前名单：演示数据 或 地图服务真实 POI
    dataSource: 'demo',          // 'demo' | 'real'
    cityName: NAV_CITY.name,
    cityAdcode: '',
    districts: [],
    photos: {}, photoBusy: {}, locating: false,
    realError: ''
  };
  var routeSeq = 0, hospSeq = 0, photoSeq = 0;

  /* 是否真的拿到了用户的精确位置。
     IP 只能到城市，绝不能拿城市中心去算「附近医院」和「几分钟到」——那是骗人。 */
  /* Windows 位置服务常把 WiFi/IP 混合定位当成功返回，误差可达几公里到几十公里
     （用户实际在南山，设备给光明区）。误差超过 2km 的坐标不许当精确位置用。 */
  var GPS_MAX_ACCURACY_M = 2000;
  function accuracyUsable(i) {
    if (!i || i.accuracy == null) return true;   // 区/地址检索、手动输入没有误差字段
    return i.accuracy <= GPS_MAX_ACCURACY_M;
  }
  function coarseGps(i) {
    return !!(i && i.mode === 'gps' && i.accuracy != null && i.accuracy > GPS_MAX_ACCURACY_M);
  }
  function hasPrecise() {
    var i = state.locInfo;
    if (!i || i.mode === 'fail') return false;
    var real = i.locationLevel === 'address' || i.locationLevel === 'district' ||
               i.mode === 'gps' || i.mode === 'manual';
    return real && accuracyUsable(i);
  }

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function icon(n) { return '<svg viewBox="0 0 24 24" aria-hidden="true">' + (ICONS[n] || ICONS.care) + '</svg>'; }
  function byId(arr, id) { for (var i = 0; i < arr.length; i++) if (arr[i].id === id) return arr[i]; return null; }
  function chip(text, kind) { return '<span class="chip ' + (kind || '') + '">' + esc(text) + '</span>'; }
  function travel() { return byId(TRAVELS, state.travel) || TRAVELS[0]; }

  /* 手机端判定放在 JS 里，避免写私有媒体查询（组规）。
     手指缩放一律用 CSS transform，不重新请求静态图，所以没有等待图片的延迟。 */
  function isMobileView() {
    return !!(window.matchMedia && window.matchMedia('(max-width: 720px)').matches);
  }
  function clampNum(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function touchDist(t) {
    var dx = t[0].clientX - t[1].clientX, dy = t[0].clientY - t[1].clientY;
    return Math.sqrt(dx * dx + dy * dy) || 1;
  }
  function touchMid(t) {
    return { x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 };
  }
  var miniView = { scale: 1, panX: 0, panY: 0 };
  function miniImg() { var b = $('mapMini'); return b ? b.querySelector('img') : null; }
  function applyMiniTransform() {
    var img = miniImg();
    if (!img) return;
    img.style.transform = 'translate(' + miniView.panX + 'px,' + miniView.panY + 'px) scale(' + miniView.scale + ')';
  }
  function resetMiniView() {
    miniView.scale = 1; miniView.panX = 0; miniView.panY = 0;
    applyMiniTransform();
  }
  /* 小地图的 img 会被 renderMap 重建，所以手势监听绑在容器上（事件委托，只绑一次） */
  function bindMiniGestures() {
    var box = $('mapMini');
    if (!box) return;
    var g = null;
    box.addEventListener('touchstart', function (e) {
      if (e.touches.length === 2) {
        var m = touchMid(e.touches);
        g = { mode: 'pinch', d: touchDist(e.touches), scale: miniView.scale,
              mx: m.x, my: m.y, panX: miniView.panX, panY: miniView.panY };
        e.preventDefault();
      } else if (e.touches.length === 1 && miniView.scale > 1.02) {
        g = { mode: 'pan', x: e.touches[0].clientX, y: e.touches[0].clientY,
              panX: miniView.panX, panY: miniView.panY };
        e.preventDefault();
      }
    }, { passive: false });
    box.addEventListener('touchmove', function (e) {
      if (!g) return;
      e.preventDefault();
      if (g.mode === 'pinch' && e.touches.length === 2) {
        var m = touchMid(e.touches);
        miniView.scale = clampNum(g.scale * touchDist(e.touches) / g.d, 1, 3.5);
        miniView.panX = g.panX + (m.x - g.mx);
        miniView.panY = g.panY + (m.y - g.my);
      } else if (g.mode === 'pan' && e.touches.length === 1) {
        miniView.panX = g.panX + e.touches[0].clientX - g.x;
        miniView.panY = g.panY + e.touches[0].clientY - g.y;
      }
      applyMiniTransform();
    }, { passive: false });
    function end(e) { if (!e.touches.length) g = null; }
    box.addEventListener('touchend', end);
    box.addEventListener('touchcancel', end);
    box.addEventListener('dblclick', resetMiniView);
  }

  function haversine(a, b) {
    var R = 6371, rad = Math.PI / 180;
    var dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    var s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }
  function minutes(km, t) {
    var v = t || travel();
    var speed = { car: 26, ambulance: 32, walk: 5, transit: 18 }[v.id] || 26;
    var base = v.id === 'ambulance' ? 4 : (v.id === 'car' ? 6 : 2);
    return Math.max(3, Math.round(km / speed * 60 + base));
  }
  function hospitalKm(h) {
    if (h.real && h.distanceM != null && isFinite(h.distanceM)) return h.distanceM / 1000;
    return haversine(state.origin, h);
  }
  function measure(h) {
    var km = hospitalKm(h);
    // 路径规划只对「当前选中的那家、且按当前出行方式」生效，不能套到别家或用错方式
    var useRoute = !!(state.routeInfo && state.hospital === h.id &&
                      state.routeInfo.mode === travel().api);
    if (useRoute) {
      // 规划结果已经是「当前这种方式」的真实用时，直接返回，绝不再乘倍率
      return { km: state.routeInfo.km, min: state.routeInfo.min, real: true };
    }
    // 没有匹配的实时路线：按当前出行方式自己的速度估算（不叠加 factor）
    return {
      km: Math.round(km * 10) / 10,
      min: minutes(km, travel()),
      real: false
    };
  }

  var toastTimer;
  function toast(msg) {
    var el = $('navToast');
    el.textContent = msg;
    el.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('is-on'); }, 2600);
  }

  /* ==========================================================
     匹配：演示数据看能力标签；真实 POI 看名称 / 类型关键词
     ========================================================== */
  function evaluate(sit) {
    var real = state.dataSource === 'real';
    var words = MATCH_WORDS[sit.id] || [];
    return state.hospitals.map(function (h) {
      var km = hospitalKm(h);
      if (real) {
        var certs = h.certs || [];
        var certText = certs.map(function (c) { return c.label; }).join(' ');
        var text = h.name + ' ' + (h.type || '') + ' ' + (h.caps || []).join(' ') + ' ' + certText;
        var hits = words.filter(function (w) { return text.indexOf(w) >= 0; });
        var base = hits.length * 45;
        if (certs.length) base += 120;                       // 已核对认证，优先级最高
        if (/三级甲等/.test(text)) base += 25;
        if (/综合医院/.test(text)) base += 12;
        if (/基层医疗机构|诊所|卫生服务站/.test(text)) base -= 70;
        return {
          h: h, hits: hits, miss: [], km: km, min: minutes(km),
          full: false, boost: 0, score: base - km * 2.5,
          reason: certs.length
            ? '已核对：' + certs.map(function (c) { return c.label; }).join('、')
            : (hits.length
                ? '医院类型里有「' + hits.join('、') + '」，与' + sit.label + '相关'
                : '附近的' + (h.typeShort || '医疗机构'))
        };
      }
      var need = sit.need;
      var hits2 = need.filter(function (c) { return h.caps.indexOf(c) >= 0; });
      var miss2 = need.filter(function (c) { return h.caps.indexOf(c) < 0; });
      var boost = (sit.prefer && sit.prefer.indexOf(h.id) >= 0) ? 350 : 0;
      return {
        h: h, hits: hits2, miss: miss2, km: km, min: minutes(km),
        full: miss2.length === 0, boost: boost,
        score: hits2.length * 1000 - miss2.length * 400 - km * 6 +
               (h.caps.indexOf('24h急诊') >= 0 ? 30 : 0) + boost,
        reason: ''
      };
    }).sort(function (a, b) { return b.score - a.score || a.km - b.km; });
  }

  function rankGroups(list) {
    if (state.dataSource === 'real') {
      var top = list.slice(0, 2);
      var rest = list.slice(2).filter(function (r) { return r.score > -90; });
      var low = list.filter(function (r) { return r.score <= -90; });
      return [
        { key: 'first', title: '按情况更对口', sub: '名称或类型与当前情况相关', rows: top },
        { key: 'alt', title: '附近其它医院', sub: '也能去，路程与类型供参考', rows: rest },
        { key: 'no', title: '基层门诊 · 急症先别去', sub: '诊所 / 社区卫生站，突发情况请直接去有急诊的医院', rows: low }
      ].filter(function (g) { return g.rows.length > 0; });
    }
    var full = list.filter(function (r) { return r.full; });
    var partial = list.filter(function (r) { return !r.full && r.hits.length > 0; });
    var none = list.filter(function (r) { return r.hits.length === 0; });
    return [
      { key: 'first', title: '优先考虑', sub: '需要的救治能力都具备', rows: full.slice(0, 2) },
      { key: 'alt', title: '也可以考虑', sub: '稍远，或只具备部分能力', rows: full.slice(2).concat(partial) },
      { key: 'no', title: '这种情况先别去', sub: '缺关键能力，可能要再转一次院', rows: none }
    ].filter(function (g) { return g.rows.length > 0; });
  }

  function whyText(r, sit, key) {
    var m = measure(r.h);
    if (state.dataSource === 'real') {
      var bits = [r.reason];
      if (r.h.address) bits.push('地址：' + r.h.address);
      bits.push('约 ' + m.min + ' 分钟、' + m.km.toFixed(1) + ' km');
      if (key === 'first') bits.unshift('按你选的情况排在这一档');
      if (key === 'no') bits.push('请优先选择有急诊的综合医院');
      return bits.map(function (x) { return esc(x); }).join('　·　');
    }
    if (key === 'first') {
      return '具备 <b>' + esc(r.hits.join('、')) + '</b>，' + esc(sit.label) + '需要的能力这里都有，' +
             '约 ' + m.min + ' 分钟可到。' +
             (r.boost && sit.preferNote ? ' ' + esc(sit.preferNote) + '。' : '') +
             (r.h.note ? ' ' + esc(r.h.note) : '');
    }
    if (key === 'alt') {
      if (r.full) return '能力齐全，只是路程稍远（约 ' + m.min + ' 分钟）。若首选那家排队久，可以换这家。';
      return '有 <b>' + esc(r.hits.join('、')) + '</b>，但缺 ' + esc(r.miss.join('、')) +
             '，到了可能还要再转一次院。' + (r.h.note ? ' ' + esc(r.h.note) : '');
    }
    return '缺 ' + esc(r.miss.join('、')) + '，' + esc(r.h.note || '接不住这类情况，别把时间花在路上。');
  }

  /* ==========================================================
     地图辅助
     ========================================================== */
  function mapHospitals() {
    var sit = byId(NAV_SITUATIONS, state.situation);
    var out = [];
    if (state.hospital) {
      var picked = byId(state.hospitals, state.hospital);
      if (picked) out.push(picked);
    }
    if (sit) {
      rankGroups(evaluate(sit)).forEach(function (g) {
        if (g.key !== 'first') return;
        g.rows.forEach(function (r) {
          if (out.length < 3 && !out.some(function (x) { return x.id === r.h.id; })) out.push(r.h);
        });
      });
    }
    if (!out.length) out = state.hospitals.slice(0, 3);
    return out.slice(0, 3);
  }
  function midPoint(list) {
    var lat = 0, lng = 0;
    list.forEach(function (p) { lat += p.lat; lng += p.lng; });
    return { lat: lat / list.length, lng: lng / list.length };
  }
  function centerOfMap() { return midPoint([state.origin].concat(mapHospitals())); }

  /* 示意图不是地图底图：只表达相对方位，明确标注「非地图」 */
  function schematic(large) {
    var hs = mapHospitals();
    var all = [state.origin].concat(hs);
    var minLat = Math.min.apply(null, all.map(function (p) { return p.lat; }));
    var maxLat = Math.max.apply(null, all.map(function (p) { return p.lat; }));
    var minLng = Math.min.apply(null, all.map(function (p) { return p.lng; }));
    var maxLng = Math.max.apply(null, all.map(function (p) { return p.lng; }));
    var W = large ? 900 : 760, H = large ? 520 : 260, pad = 64;
    var spanLat = Math.max(maxLat - minLat, .02), spanLng = Math.max(maxLng - minLng, .02);
    function pos(p) {
      return {
        x: pad + (p.lng - minLng) / spanLng * (W - pad * 2),
        y: H - pad - (p.lat - minLat) / spanLat * (H - pad * 2)
      };
    }
    var o = pos(state.origin);
    var lines = hs.map(function (h) {
      var p = pos(h);
      return '<line x1="' + o.x.toFixed(1) + '" y1="' + o.y.toFixed(1) + '" x2="' + p.x.toFixed(1) +
             '" y2="' + p.y.toFixed(1) + '" stroke="#EFD6C2" stroke-width="2" stroke-dasharray="6 6"/>';
    }).join('');
    var dots = hs.map(function (h, i) {
      var p = pos(h);
      var d = hospitalKm(h).toFixed(1);
      return '<circle cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="13" fill="#22845F"/>' +
             '<text x="' + p.x.toFixed(1) + '" y="' + (p.y + 4).toFixed(1) + '" text-anchor="middle" fill="#fff" font-size="12" font-weight="700">' + String.fromCharCode(65 + i) + '</text>' +
             '<text x="' + (p.x + 20).toFixed(1) + '" y="' + (p.y + 4).toFixed(1) + '" fill="#5A483A" font-size="' + (large ? 15 : 13) + 'px">' + esc(h.name.slice(0, 16)) + (hasPrecise() ? (' · ' + d + ' km') : '') + '</text>';
    }).join('');
    return '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="位置关系示意图，非地图" style="width:100%;height:100%;display:block">' +
      '<rect x="0" y="0" width="' + W + '" height="' + H + '" rx="22" fill="#FCF6F0"/>' +
      '<path d="M0 ' + (H * .33) + ' Q' + (W / 2) + ' ' + (H * .12) + ' ' + W + ' ' + (H * .36) + '" stroke="#F3EAE1" stroke-width="2" fill="none"/>' +
      '<path d="M0 ' + (H * .7) + ' Q' + (W / 2) + ' ' + (H * .88) + ' ' + W + ' ' + (H * .66) + '" stroke="#F3EAE1" stroke-width="2" fill="none"/>' +
      lines +
      '<circle cx="' + o.x.toFixed(1) + '" cy="' + o.y.toFixed(1) + '" r="16" fill="#C47A48"/>' +
      '<text x="' + o.x.toFixed(1) + '" y="' + (o.y + 4).toFixed(1) + '" text-anchor="middle" fill="#fff" font-size="12" font-weight="700">S</text>' +
      '<text x="' + (o.x + 22).toFixed(1) + '" y="' + (o.y + 4).toFixed(1) + '" fill="#98562F" font-size="' + (large ? 15 : 13) + 'px" font-weight="600">' + (hasPrecise() ? '你在这里' : '城市中心（不是你的位置）') + '</text>' +
      dots +
      '<text x="' + (W - 16) + '" y="' + (H - 16) + '" text-anchor="end" fill="#5A483A" font-size="12px">位置关系示意图 · 非地图</text>' +
      '</svg>';
  }

  function mapStatusText() {
    var s = window.NavMap ? window.NavMap.status() : { hasWebKey: false };
    var base = s.hasWebKey
      ? '地图来自在线地图服务 · A / B / C 是医院' +
        (hasPrecise() ? '，S 是你的位置' : '；S 目前是城市中心，不是你的精确位置') +
        '。点「放大查看」后可拖动、缩放。'
      : '还没有配置地图 Key，当前是位置关系示意图。填入 Web服务 Key 后这里会变成真实地图与路线。';
    return state.farNote ? state.farNote + ' ' + base : base;
  }

  /* 静态图可用级别随「图片尺寸」变化：深圳大图 12–15 被拒、小图 12–14 被拒。
     失败记录按 size 分开，同时记住每个尺寸上次成功的级别，避免每次重新试错。 */
  var BIG_SIZE = '1024*768', BIG_W = 2048, BIG_H = 1536, BIG_DEFAULT_ZOOM = 16;
  var zoomMemo = {};
  function memo(size) {
    if (!zoomMemo[size]) zoomMemo[size] = { failed: {}, good: null };
    return zoomMemo[size];
  }
  function zoomFailed(size, z) { var f = memo(size).failed[z]; return f && Date.now() - f < 60000; }
  function markFailed(size, z) { memo(size).failed[z] = Date.now(); }
  function markGood(size, z) { memo(size).good = z; }
  function clampZoom(z) { return Math.max(4, Math.min(17, z)); }
  /* preferGood=true 只用于「首次打开 / 复位」，避免每次都试错；
     用户主动缩放时必须尊重目标级别，不能被上次成功级别拉回去。 */
  function zoomCandidates(size, z, preferGood) {
    var out = [], m = memo(size);
    var first = preferGood && m.good ? m.good : z;
    [first, z, z - 1, 11, 10, z + 1, 16, 15, 9, 8, 17, 7, 6].forEach(function (v) {
      v = clampZoom(v);
      if (out.indexOf(v) < 0 && !zoomFailed(size, v)) out.push(v);
    });
    return out;
  }
  function zoomInDirection(size, z, dir) {
    var v, list = [];
    if (dir >= 0) { for (v = z; v <= 17; v++) list.push(v); }
    else { for (v = z; v >= 4; v--) list.push(v); }
    for (var i = 0; i < list.length; i++) if (!zoomFailed(size, list[i])) return list[i];
    return null;
  }
  function mergeOpts(a, b) {
    var o = {};
    Object.keys(a || {}).forEach(function (k) { o[k] = a[k]; });
    Object.keys(b || {}).forEach(function (k) { o[k] = b[k]; });
    return o;
  }
  function mountStatic(box, opts, imgId, onFail) {
    var size = opts.size || '900*340';
    var base = opts.zoom || memo(size).good || 12;
    var first = memo(size).good || base;
    // 内容没变就不重建：避免每次 renderAll 都重新下载图片造成闪烁与卡顿
    var wanted = window.NavMap.staticUrl(mergeOpts(opts, { zoom: first }));
    var cur = box.querySelector('img');
    if (cur && cur.getAttribute('src') === wanted && cur.naturalWidth > 0) return;
    var list = zoomCandidates(size, base, true), i = 0;
    function attempt() {
      if (i >= list.length) { onFail(); return; }
      var z = list[i++];
      var url = window.NavMap.staticUrl(mergeOpts(opts, { zoom: z }));
      box.innerHTML = '<img id="' + imgId + '" alt="静态地图：当前位置与医院" src="' + esc(url) + '">';
      var el = $(imgId);
      if (el) {
        el.addEventListener('load', function () { markGood(size, z); });
        el.addEventListener('error', function () { markFailed(size, z); attempt(); });
      }
    }
    attempt();
  }

  function renderMap() {
    var box = $('mapMini');
    if (!box) return;
    var hs = mapHospitals();
    var shown = isMobileView() ? hs.slice(0, 2) : hs;
    $('mapLegend').innerHTML = '<span class="nav-map-lg is-me"><i>S</i>' + (hasPrecise() ? '你在这里' : '待定位') + '</span>' + shown.map(function (h, i) {
      return '<span class="nav-map-lg"><i>' + String.fromCharCode(65 + i) + '</i>' + esc(h.name.slice(0, 14)) + '</span>';
    }).join('') + (hs.length > shown.length
      ? '<span class="nav-map-lg">等 ' + hs.length + ' 家</span>' : '');
    $('mapStatus').textContent = mapStatusText();
    $('mapTitle').textContent = state.situation
      ? '你在哪 · 推荐医院在哪（' + esc(byId(NAV_SITUATIONS, state.situation).label) + '）'
      : '你在哪 · 附近医院在哪';
    if (window.NavMap && window.NavMap.webKey()) {
      mountStatic(box, {
        center: centerOfMap(), size: '900*340',
        origin: hasPrecise() ? state.origin : null, destinations: hs,
        path: state.routeInfo ? state.routeInfo.path : null
      }, 'mapMiniImg', function () {
        box.innerHTML = schematic(false);
        $('mapStatus').textContent = '地图图片没能加载，已切回示意图，功能不受影响。' + (state.farNote ? ' ' + state.farNote : '');
      });
    } else box.innerHTML = schematic(false);
    // 图片被重建后把手上的缩放倍数重新贴回去（不触发任何请求）
    applyMiniTransform();
  }

  /* ==========================================================
     医院现场照片：POI photos，选中医院后按需加载（不拖慢首屏）
     ========================================================== */
  function renderGuidePhotos() {
    var box = $('guidePhotos');
    if (!box) return;
    if (state.dataSource !== 'real') {
      box.innerHTML = '<div class="nav-photo-empty">离线演示模式下不显示现场照片，下面的路线地图与到院动线仍然可用。</div>';
      return;
    }
    var h = byId(state.hospitals, state.hospital);
    if (!h) { box.innerHTML = ''; return; }
    var list = state.photos[h.id];
    // 主列表已带回POI 照片时直接用，零额外请求
    if (list === undefined && h.photos && h.photos.length) {
      state.photos[h.id] = list = h.photos;
    }
    if (list === undefined) {
      if (!state.photoBusy[h.id]) { state.photoBusy[h.id] = true; loadGuidePhotos(h); }
      box.innerHTML = '<div class="nav-photo-empty">正在查找这家医院的现场照片…</div>';
      return;
    }
    if (!list.length) {
      box.innerHTML = '<div class="nav-photo-empty">这家医院暂时没有现场照片。下面的路线地图与到院动线仍然可用，到了现场请以指示牌为准。</div>';
      return;
    }
    box.innerHTML = '<div class="nav-photo-grid">' + list.map(function (u, i) {
      return '<button type="button" class="nav-photo-item" data-photo="' + i + '" aria-label="查看现场照片 ' + (i + 1) + '">' +
             '<img src="' + esc(u) + '" alt="' + esc(h.name) + ' 现场照片 ' + (i + 1) + '" loading="lazy"></button>';
    }).join('') + '</div>' +
    '<div class="nav-photo-note">照片来自地图 POI 收录，点开可看大图。建筑外观可能已变化，到了现场请以指示牌为准。</div>';
  }
  function loadGuidePhotos(h) {
    if (!h || !window.NavMap || !window.NavMap.photos || !window.NavMap.webKey()) {
      state.photos[h.id] = []; delete state.photoBusy[h.id]; renderGuidePhotos(); return;
    }
    var token = ++photoSeq;
    var adcode = state.cityAdcode || (state.locInfo && state.locInfo.adcode) || '';
    window.NavMap.photos(h.name, adcode).then(function (list) {
      if (token !== photoSeq) { delete state.photoBusy[h.id]; return; }
      state.photos[h.id] = list || [];
      delete state.photoBusy[h.id];
      if (state.hospital === h.id) renderGuidePhotos();
    }).catch(function () {
      if (token !== photoSeq) { delete state.photoBusy[h.id]; return; }
      state.photos[h.id] = [];
      delete state.photoBusy[h.id];
      if (state.hospital === h.id) renderGuidePhotos();
    });
  }
  function closePhoto() {
    $('photoBig').hidden = true;
    $('photoBigImg').removeAttribute('src');
    if ($('mapBig').hidden) document.body.style.overflow = '';
  }

  function renderGuideMap() {
    var box = $('guideMap');
    if (!box) return;
    var h = byId(state.hospitals, state.hospital);
    if (!h) {
      box.innerHTML = '<div class="nav-empty">先在上面点一家医院，这里会出现到这一家的路线地图。</div>';
      return;
    }
    if (window.NavMap && window.NavMap.webKey()) {
      mountStatic(box, {
        center: midPoint([state.origin, h]), size: '900*320', origin: state.origin,
        destinations: [h], path: state.routeInfo ? state.routeInfo.path : null
      }, 'guideImg', function () { box.innerHTML = schematic(false); });
    } else box.innerHTML = schematic(false);
  }

  /* ==========================================================
     可拖拽 / 可缩放的大地图
     预取一张 2048×1536 的地图大图，拖动时只做 CSS transform（零网络请求），
     只有主动缩放 / 复位才重新取图。这样拖动不会卡。
     ========================================================== */
  var bigView = { center: null, zoom: BIG_DEFAULT_ZOOM, panX: 0, panY: 0, scale: 1 };
  function bigMapOptions(z) {
    return {
      center: bigView.center, zoom: z, size: BIG_SIZE,
      origin: hasPrecise() ? state.origin : null, destinations: mapHospitals(),
      path: state.routeInfo ? state.routeInfo.path : null
    };
  }
  function bigTransform(img) {
    img.style.transform = 'translate(-50%,-50%) translate(' + bigView.panX + 'px,' + bigView.panY + 'px) scale(' + bigView.scale + ')';
  }
  function applyBigSrc(img, z, preferGood) {
    var list = zoomCandidates(BIG_SIZE, z, !!preferGood), i = 0;
    function attempt() {
      if (i >= list.length) {
        $('mapBigBody').innerHTML = schematic(true) +
          '<div class="nav-big-tip">这一区域的地图暂时不可用，已切回示意图。</div>';
        return;
      }
      var level = list[i++];
      bigView.zoom = level;
      img.onerror = function () { markFailed(BIG_SIZE, level); attempt(); };
      img.onload = function () {
        markGood(BIG_SIZE, level);
        $('mapBigTip').textContent = isMobileView()
          ? '双指缩放 · 单指拖动 · 当前级别 ' + level + ' · 右上角退出'
          : '按住拖动 · 滚轮或双击缩放 · 当前级别 ' + level + ' · 右上角退出';
      };
      img.src = window.NavMap.staticUrl(bigMapOptions(level));
    }
    attempt();
  }
  function panBigTo(x, y, stage, img) {
    var maxX = Math.max(0, (BIG_W - stage.clientWidth) / 2);
    var maxY = Math.max(0, (BIG_H - stage.clientHeight) / 2);
    bigView.panX = Math.max(-maxX, Math.min(maxX, x));
    bigView.panY = Math.max(-maxY, Math.min(maxY, y));
    bigTransform(img);   // 纯 CSS，不发任何请求
  }
  function paintBigMap() {
    var body = $('mapBigBody');
    var tip = isMobileView()
      ? '双指缩放 · 单指拖动 · 右上角退出大地图'
      : '按住拖动 · 滚轮或双击缩放 · 右上角退出大地图';
    body.innerHTML = '<div class="nav-big-stage" id="mapBigStage">' +
      '<img id="mapBigImg" alt="地图，可双指缩放、按住拖动"></div>' +
      '<div class="nav-big-tip">' + tip + '</div>';
    var img = $('mapBigImg'), stage = $('mapBigStage');
    if (!img || !stage) return;
    bigTransform(img);
    applyBigSrc(img, bigView.zoom, true);

    /* 鼠标 / 触控板：pointer 拖动 + 滚轮缩放，桌面行为保持不变 */
    var start = null, baseX = 0, baseY = 0;
    stage.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'touch') return;   // 触摸交给下面的手势
      if (e.button !== undefined && e.button !== 0) return;
      start = { x: e.clientX, y: e.clientY };
      baseX = bigView.panX; baseY = bigView.panY;
      stage.classList.add('is-dragging');
      try { stage.setPointerCapture(e.pointerId); } catch (err) {}
    });
    stage.addEventListener('pointermove', function (e) {
      if (e.pointerType === 'touch' || !start) return;
      panBigTo(baseX + e.clientX - start.x, baseY + e.clientY - start.y, stage, img);
    });
    function finish() {
      if (!start) return;
      start = null;
      stage.classList.remove('is-dragging');
      var maxX = Math.max(0, (BIG_W - stage.clientWidth) / 2);
      var maxY = Math.max(0, (BIG_H - stage.clientHeight) / 2);
      if (Math.abs(bigView.panX) >= maxX - 2 || Math.abs(bigView.panY) >= maxY - 2) {
        $('mapBigTip').textContent = '已到地图边缘 · 点「−」缩小可看更远，或「复位」回到起点';
      }
    }
    stage.addEventListener('pointerup', finish);
    stage.addEventListener('pointercancel', finish);
    stage.addEventListener('wheel', function (e) {
      e.preventDefault();
      var d = e.deltaY < 0 ? 1 : -1;
      setBigZoom(bigView.zoom + d, d);
    }, { passive: false });
    stage.addEventListener('dblclick', function () {
      if (!isMobileView()) setBigZoom(bigView.zoom + 1, 1);
    });

    /* 手机：单指拖动 + 双指缩放，全程只改 CSS transform，零请求、零延迟 */
    var tg = null;
    stage.addEventListener('touchstart', function (e) {
      if (e.touches.length === 2) {
        var m = touchMid(e.touches);
        tg = { mode: 'pinch', d: touchDist(e.touches), scale: bigView.scale,
               mx: m.x, my: m.y, panX: bigView.panX, panY: bigView.panY };
        e.preventDefault();
      } else if (e.touches.length === 1) {
        tg = { mode: 'pan', x: e.touches[0].clientX, y: e.touches[0].clientY,
               panX: bigView.panX, panY: bigView.panY };
      }
    }, { passive: false });
    stage.addEventListener('touchmove', function (e) {
      if (!tg) return;
      e.preventDefault();
      if (tg.mode === 'pinch' && e.touches.length === 2) {
        var m = touchMid(e.touches);
        bigView.scale = clampNum(tg.scale * touchDist(e.touches) / tg.d, 0.6, 3);
        panBigTo(tg.panX + (m.x - tg.mx), tg.panY + (m.y - tg.my), stage, img);
        $('mapBigTip').textContent = '当前放大 ' + Math.round(bigView.scale * 100) + '% · 双指缩放、单指拖动';
      } else if (tg.mode === 'pan' && e.touches.length === 1) {
        panBigTo(tg.panX + e.touches[0].clientX - tg.x,
                 tg.panY + e.touches[0].clientY - tg.y, stage, img);
      }
    }, { passive: false });
    function touchEnd(e) { if (!e.touches.length) tg = null; }
    stage.addEventListener('touchend', touchEnd);
    stage.addEventListener('touchcancel', touchEnd);
  }
  function setBigZoom(z, dir) {
    z = clampZoom(z);
    var target = zoomInDirection(BIG_SIZE, z, dir || 0);
    if (target == null) return;
    // 已在最高 / 最低级别时给明确反馈，不重复请求同一张图
    if (target === bigView.zoom && (target === 17 || target === 4)) {
      $('mapBigTip').textContent = target === 17
        ? '已是最详细级别 · 点「−」可看更远'
        : '已是最远级别 · 点「+」可看得更细';
      return;
    }
    bigView.panX = 0; bigView.panY = 0;
    var img = $('mapBigImg');
    if (img) { bigTransform(img); applyBigSrc(img, target, false); }
    else bigView.zoom = target;
  }
  /* 手机端点 +/− 与复位也只改 CSS 倍数，不重新取图，完全没有等图片的延迟；
     桌面端仍换不同级别的静态图，保持放大后的清晰度。 */
  function stepZoom(dir) {
    if (!isMobileView()) { setBigZoom(bigView.zoom + dir, dir); return; }
    var img = $('mapBigImg');
    if (!img) return;
    bigView.scale = clampNum(bigView.scale + dir * 0.35, 0.6, 3);
    bigTransform(img);
    $('mapBigTip').textContent = '当前放大 ' + Math.round(bigView.scale * 100) + '% · 双指缩放更方便';
  }
  function resetBigZoom() {
    var img = $('mapBigImg');
    bigView.center = centerOfMap();
    bigView.panX = 0; bigView.panY = 0; bigView.scale = 1;
    if (isMobileView()) {
      if (img) bigTransform(img);
      $('mapBigTip').textContent = '已复位 · 双指缩放、单指拖动';
      return;
    }
    bigView.zoom = 13;
    if (img) { bigTransform(img); applyBigSrc(img, memo(BIG_SIZE).good || BIG_DEFAULT_ZOOM, true); }
  }
  function openBigMap() {
    $('mapBig').hidden = false;
    document.body.style.overflow = 'hidden';
    var h = byId(state.hospitals, state.hospital);
    $('mapBigTitle').textContent = '完整地图 · ' + (h ? h.name : (state.cityName || '你在哪，医院在哪'));
    bigView.center = centerOfMap();
    bigView.zoom = memo(BIG_SIZE).good || BIG_DEFAULT_ZOOM;
    bigView.panX = 0; bigView.panY = 0; bigView.scale = 1;
    if (window.NavMap && window.NavMap.webKey()) {
      paintBigMap();
      $('mapBigTip').textContent = isMobileView()
        ? '地图加载中… 加载后双指缩放、单指拖动'
        : '地图加载中… 加载后可按住拖动、滚轮缩放';
    } else {
      $('mapBigBody').innerHTML = schematic(true) +
        '<div class="nav-big-tip">当前是位置关系示意图。配置地图 Key 后可显示并拖动真实地图。</div>';
      $('mapBigTip').textContent = '示意图 · 点右上角「退出大地图」回到页面';
    }
  }
  function closeBigMap() {
    $('mapBig').hidden = true;
    document.body.style.overflow = '';
    $('mapBigBody').innerHTML = '';
  }

  /* ==========================================================
     路径规划
     ========================================================== */
  function updateRoute() {
    var token = ++routeSeq;
    state.routeInfo = null;
    state.routeError = '';
    var h = byId(state.hospitals, state.hospital);
    if (!h || !hasPrecise() || !window.NavMap || !window.NavMap.webKey()) { renderAll(); return; }
    state.routeBusy = true;
    renderRouteOverview();
    window.NavMap.route({
      origin: state.origin, destination: { lat: h.lat, lng: h.lng },
      mode: travel().api, city: state.cityName
    }).then(function (r) {
      if (token !== routeSeq) return;
      state.routeInfo = r; state.routeBusy = false; renderAll();
    }).catch(function (e) {
      if (token !== routeSeq) return;
      state.routeError = e.message; state.routeBusy = false;
      renderRouteOverview(); renderMap(); renderGuideMap(); renderShare();
    });
  }
  function renderRouteOverview() {
    var box = $('routeOverview');
    if (!box) return;
    var h = byId(state.hospitals, state.hospital);
    if (!h) {
      box.innerHTML = '<div class="nav-empty">选好情况并点一家医院，这里会给出「怎么去、大概多久」。</div>';
      return;
    }
    if (!hasPrecise()) {
      /* 城市级 / 未定位：城市中心不是用户的位置，任何公里数和分钟数都是编的，一律不给 */
      box.innerHTML = '<div class="nav-route-head"><div><div class="nav-li-t">去 ' + esc(h.name) + '</div>' +
        '<div class="nav-li-d">先确认你在哪个区，才会算距离和用时</div></div>' +
        '<span class="chip">位置未确认</span></div>' +
        '<p class="nav-note mt-3">现在只知道你在' + esc(state.cityName || '这个城市') +
        '。城市中心不代表你的位置，所以这里先不给公里数和分钟数。选一下「所在区」或点「获取我的精确位置」，马上就有真实结果。</p>';
      return;
    }
    var km = hospitalKm(h);
    var src = state.routeInfo ? '在线路径规划' : (window.NavMap && window.NavMap.webKey() ? '正在算路线…' : '按内置距离估算');
    var rows = TRAVELS.map(function (t) {
      // 当前出行方式若有匹配真实路线就用它，否则按该方式自己的速度独立估算，不再叠加倍率
      var min = (state.routeInfo && t.api === state.routeInfo.mode)
        ? state.routeInfo.min : minutes(km, t);
      var on = t.id === state.travel;
      return '<button type="button" class="nav-travel' + (on ? ' is-on' : '') + '" data-travel="' + t.id + '">' +
        '<span class="nav-travel-n">' + esc(t.name) + '</span>' +
        '<span class="nav-travel-t">约 ' + min + ' 分钟</span>' +
        '<span class="nav-travel-s">' + (on && state.routeInfo ? '实时' : '估算') + '</span></button>';
    }).join('');
    var m = measure(h);
    var head = '<div class="nav-route-head"><div><div class="nav-li-t">去 ' + esc(h.name) + '</div>' +
      '<div class="nav-li-d">约 ' + m.km.toFixed(1) + ' km　·　' + esc(src) +
      (state.routeError ? '　·　接口没连上，已用估算' : '') + '</div></div>' +
      '<span class="chip">当前：' + esc(travel().name) + '</span></div>';
    box.innerHTML = head + '<div class="nav-travel-row">' + rows + '</div>' +
      '<p class="nav-note mt-3">点上面任一行可以换出行方式。步行、公交 / 地铁分别按各自速度估算；如已连上地图，当前方式会显示在线规划的真实用时。均不掌握实时路况与床位。</p>';
  }

  /* ==========================================================
     渲染：定位 / 情况 / 结果 / 指引 / 流程 / 分享
     ========================================================== */
  function accuracyText(info) {
    if (info && typeof info.accuracy === 'number') return '定位精度 ±' + info.accuracy + ' 米';
    return info && info.locationLevel === 'city' ? '精度：城市级（按网络位置估算）'
      : (info && info.locationLevel === 'address' ? '精度：地址级' : '精度未知（外部传入或手动选择）');
  }
  function sourceText(info) {
    // 链接带坐标进来的，明确写出来——用户能一眼确认「页面用的就是手机上那个点」
    if (hasUrlLoc && info && (info.mode === 'manual' || info.mode === 'gps' || info.mode === 'district')
        && !state.userLocated) return '链接带入的坐标';
    return {
      'amap-regeo': '逆地理编码', 'amap-ip': '网络位置 · 城市级',
      'amap-geocode': '地址检索', 'amap-district': '所在区 · 区级', 'saved': '上次记住的位置',
      'offline-fallback': '接口未连通 · 离线估算',
      'offline-region': '离线区域估算', 'browser': '浏览器定位',
      'external': '外部模块传入', 'fallback': '自动降级'
    }[info.source] || '位置信息';
  }
  function renderLoc() {
    var info = state.locInfo;
    $('locName').textContent = info && info.address ? info.address : (info ? info.shortLabel : state.originLabel);
    var bar = $('navLocBarName');
    if (bar) {
      var shortName = (info && (info.shortLabel || info.address)) || state.cityName || state.originLabel || '还没确定';
      bar.textContent = shortName;
      bar.title = info && info.address ? info.address : shortName;
    }
    $('locSub').textContent = !hasPrecise()
      ? (state.cityName || '当前城市') + '　·　还不知道你具体在哪'
      : (state.dataSource === 'real'
          ? (state.cityName || '当前城市') + '　·　附近 ' + state.hospitals.length + ' 家真实医院'
          : (state.cityName || NAV_CITY.name) + '　·　' + state.hospitals.length + ' 家演示医院');
    var modes = {
      demo: { text: '示例起点', warn: false }, manual: { text: '手动选择', warn: false },
      gps: { text: '已定位', warn: false }, ip: { text: '只知道城市', warn: true },
      district: { text: '已定位（区级）', warn: false },
      address: { text: '已定位（地址级）', warn: false },
      fail: { text: '已自动降级', warn: true }, far: { text: '超出演示范围', warn: true }
    };
    var m = modes[state.locMode] || modes.demo;
    if (info && info.degraded) m = { text: '部分降级', warn: true };
    if (coarseGps(info)) m = { text: '位置偏差较大', warn: true };
    $('locState').textContent = state.locating ? '正在确认位置…' : m.text;
    $('locDot').className = 'nav-loc-dot' + (m.warn ? ' is-warn' : '');
    var hint;
    var forgetBtn = $('btnForget');
    if (forgetBtn) forgetBtn.hidden = !(window.NavLocation && window.NavLocation.recall());
    if (state.dataSource !== 'real') {
      hint = '当前为离线演示数据。配置地图 Key 后会自动获取真实位置与附近医院。';
    } else if (info && (info.restored || info.source === 'saved')) {
      hint = '已恢复你上次的位置，附近医院按这里重算。想换位置就选区或输入地址。';
    } else if (coarseGps(info)) {
      hint = '设备给了一个误差约 ±' + (Math.round(info.accuracy / 100) / 10) +
             ' 公里的位置（显示「' + (info.shortLabel || info.address || '') +
             '」），这种 WiFi/IP 估算经常对不上。如果这不是你在的地方，点下面的「这不是我的位置」，再选区 / 输地址，或用手机打开本页定位。';
    } else if (!hasPrecise()) {
      hint = '现在只知道你在' + (state.cityName || '这个城市') +
             '，还不知道具体在哪。点「获取我的精确位置」允许浏览器定位，或选所在区 / 输入小区名——否则下面的距离和时间都不作数。';
    } else if (info && info.locationLevel === 'district') {
      hint = '已按你选的区匹配附近医院。想更准，可再输入街道或小区名。';
    } else {
      hint = '已按这个地点匹配附近医院、路线与地图。';
    }
    $('locHint').textContent = hint;
    var wrong = $('btnLocWrong');
    if (wrong) wrong.hidden = !(info && info.mode === 'gps');
    // 以下节点对用户隐藏，仅保留给程序 / 无障碍 / 回归测试读取
    $('locAddress').textContent = info ? (info.address || '尚未取得街道地址（离线模式）') : '';
    $('locMeta').textContent = info ? accuracyText(info) + '　·　完整地址可直接发给家人或告知 120' : '';
    $('locMsg').textContent = [info && info.message, state.farNote].filter(Boolean).join(' ');
    $('locSrc').innerHTML = info
      ? '<span class="nav-loc-tag">' + esc(sourceText(info)) + '</span>' +
        '<span>坐标系 ' + esc(info.coordSys || 'WGS-84') + '</span>' +
        '<span>' + (state.dataSource === 'real' ? '医院名单来自真实数据' : '医院名单为课程演示数据') + '</span>'
      : '';
    renderDiag();
    renderPhone();
  }
  /* ==========================================================
     手机精确定位闭环：手机 GPS 拿坐标 → 复制带坐标的链接 → 电脑打开即用
     零后端、零第三方库，复用已有的 ?lat=&lng=&label= 参数
     ========================================================== */
  /* 公网/线上打开时，手机访问网址就是当前这个在线地址本身；
     只有本机 localhost / 内网 IP 才用局域网网卡地址。 */
  function isOnlineHost() {
    if (!/^https?:$/.test(location.protocol)) return false;
    var h = location.hostname;
    return !(h === 'localhost' || h === '127.0.0.1' ||
      /^192\.168\./.test(h) || /^10\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h));
  }
  /* 在线分享链接必须保留 sharecode，否则服务器返回 403「链接不完整」。
     只清掉本页自定义的 lat/lng/label 等参数，不动分享码。 */
  function onlineUrl() {
    try {
      var u = new URL(location.href);
      var sc = u.searchParams.get('sharecode');
      u.search = ''; u.hash = '';
      if (sc) u.searchParams.set('sharecode', sc);
      return u.toString();
    } catch (e) { return location.href.split('?')[0]; }
  }
  function phoneBase() {
    if (isOnlineHost()) return onlineUrl();
    var n = window.NavNetwork;
    if (!n || !n.ip) return '';
    return 'http://' + n.ip + ':' + (n.port || 5199) + '/navigation.html';
  }
  function phoneUrlList() {
    if (isOnlineHost()) return [onlineUrl()];
    var n = window.NavNetwork || {};
    var ips = n.ips && n.ips.length ? n.ips : (n.ip ? [n.ip] : []);
    return ips.map(function (x) {
      return 'http://' + x + ':' + (n.port || 5199) + '/navigation.html';
    });
  }
  function copyText(text, okMsg) {
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.focus(); ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      toast(ok ? (okMsg || '已复制') : '复制没成功，请手动选中上面的网址');
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast(okMsg || '已复制'); }).catch(fallback);
    } else fallback();
  }
  function renderPhone() {
    var box = $('phoneUrl');
    if (!box) return;
    var urls = phoneUrlList();
    var online = isOnlineHost();
    if (!urls.length) {
      box.textContent = '还没启动局域网服务：在文件资源管理器里双击「启动手机访问.bat」（不要在对话里点开，那只会显示文件内容）。';
      $('btnCopyPhone').disabled = true;
      $('phoneHint').textContent = '也可以把本页发布成在线链接，手机用任意网络都能打开。';
    } else {
      box.innerHTML = urls.map(function (u, i) {
        return '<div' + (i ? ' class="nav-phone-alt"' : '') + '>' +
               (i ? '备用 ' + (i + 1) + '：' : '') + esc(u) + '</div>';
      }).join('');
      $('btnCopyPhone').disabled = false;
      $('phoneHint').textContent = online
        ? '这是在线地址，手机用 4G/5G 或任意 WiFi 都能直接打开，不需要和电脑连同一个网络。'
        : ((urls.length > 1 ? '有多个网卡地址，手机逐个试哪个能打开。' : '') +
           '手机需与电脑连同一个 WiFi；若打不开，多半是电脑防火墙或校园网隔离。');
      var preciseNow = hasPrecise() && state.locInfo &&
        (state.locInfo.locationLevel === 'address' || state.locInfo.mode === 'gps');
      var mobile = isMobileView();
      if (preciseNow) {
        $('phoneHint').textContent += mobile
          ? ' 已拿到这台手机的位置。点下面的按钮复制带坐标的链接，发到电脑打开，电脑端就用这个精确位置。'
          : ' 当前已是精确位置，点「复制带我位置的链接」可把坐标带到另一台设备。';
      } else if (hasPrecise()) {
        $('phoneHint').textContent += mobile
          ? ' 当前是区级位置。想要精确到街道，点上面的「获取我的精确位置」并允许授权。'
          : ' 当前是区级位置（落在区政府附近，可能差一两公里）。想更准，用手机定位后点「复制带我位置的链接」发回电脑。';
      } else {
        $('phoneHint').textContent += mobile
          ? ' 先点上面的「获取我的精确位置」并允许授权，拿到位置后这里就能复制带坐标的链接。'
          : ' 手机打开网址并允许定位后，点「复制带我位置的链接」发回电脑即可。';
      }
    }
  }

  /* 定位诊断：把真实环境与失败原因摊开给用户看，不再含糊 */
  function renderDiag() {
    var box = $('diagBody');
    if (!box || !window.NavLocation || !window.NavLocation.diagnostics) return;
    var d = window.NavLocation.diagnostics();
    var rows = [];
    var proto = d.protocol === 'file:' ? '双击 HTML（file://）'
      : (d.protocol === 'http:' || d.protocol === 'https:') ? '网址 / localhost' : (d.protocol || '未知');
    rows.push(['打开方式', proto]);
    rows.push(['浏览器定位权限', d.permission === 'granted' ? '已允许'
      : d.permission === 'prompt' ? '还没问过（点上面按钮会弹授权框）'
      : d.permission === 'denied' ? '已拒绝（地址栏小锁里改回允许）' : '尚未查询']);
    rows.push(['浏览器支持定位', d.geolocationSupported ? '支持' : '不支持']);
    rows.push(['安全上下文', d.secureContext ? '是（可以定位）' : '否（会被浏览器拦截）']);
    var g = d.lastGps;
    rows.push(['最近一次设备定位', !g ? '还没发起（点「获取我的精确位置」才会向设备要坐标）'
      : g.ok ? '成功，精度 ±' + Math.round(g.accuracy || 0) + ' 米，用时 ' + g.ms + 'ms'
      : '失败：' + (g.code === 3 ? '设备超时没给坐标' : g.code === 1 ? '权限被拒绝'
        : g.code === 2 ? '位置不可用' : '错误码 ' + g.code) + '，等了 ' + g.ms + 'ms']);
    rows.push(['设备报告的误差', state.locInfo && state.locInfo.accuracy != null
      ? '±' + state.locInfo.accuracy + ' 米' + (accuracyUsable(state.locInfo) ? '（可接受）' : '（超过 2km，不采用）')
      : '无（网络位置或手动指定）']);
    rows.push(['当前定位层级', hasPrecise() ? '精确位置（可算附近医院）'
      : coarseGps(state.locInfo) ? '设备定位但误差过大（不算精确）' : '仅城市级（不算附近）']);

    var tips = [];
    if (d.protocol === 'file:') {
      tips.push('双击 HTML 打开时，部分浏览器不给精确坐标。改成 localhost 更稳：在项目目录运行 <code>python -m http.server 5199</code>，再打开 <code>http://localhost:5199/navigation.html</code>。');
    }
    if (d.permission === 'denied') tips.push('地址栏左侧小锁 → 网站设置 → 位置 → 允许，然后刷新页面。');
    if (g && !g.ok && g.code === 3) {
      tips.push('设备迟迟没给出坐标：笔记本请确认 WiFi 开着、Windows「设置 → 隐私 → 位置」已打开；台式机没有 WiFi 模块时，浏览器通常只能给到城市级。');
    }
    tips.push('最可靠的两种：点「获取我的精确位置」并允许授权；或在下面输入小区 / 路口名，由地址检索定位。');
    box.innerHTML = '<dl class="nav-diag-list">' + rows.map(function (r) {
      return '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>';
    }).join('') + '</dl><div class="nav-diag-tips"><b>可以试试</b><ul>' +
      tips.map(function (t) { return '<li>' + t + '</li>'; }).join('') + '</ul></div>';
  }

  function renderChoices() {
    $('choiceGrid').innerHTML = NAV_SITUATIONS.map(function (s) {
      return '<button type="button" class="nav-choice' + (state.situation === s.id ? ' is-on' : '') +
             '" data-sit="' + s.id + '" aria-pressed="' + (state.situation === s.id) + '">' +
             icon(s.icon) + '<b>' + esc(s.label) + '</b><span>' + esc(s.sub) + '</span></button>';
    }).join('');
    var sit = byId(NAV_SITUATIONS, state.situation);
    $('sitTipText').textContent = sit ? sit.tip : '先选一个情况，我们再帮你找医院。';
  }
  function hospCard(r, sit, key) {
    var picked = state.hospital === r.h.id;
    var cls = 'nav-hosp' + (key === 'first' ? ' is-first' : '') + (key === 'no' ? ' is-no' : '');
    var certChips = (r.h.certs || []).slice(0, 3).map(function (c) {
      return chip(c.label, 'chip-verified');
    }).join('');
    var listChips = (r.h.listed || []).slice(0, 2).map(function (c) {
      return chip(c.label, 'chip-listed');
    }).join('');
    var typeChips = (r.h.caps || []).slice(0, 4).map(function (c) { return chip(c); }).join('');
    var tags = certChips + listChips + typeChips;
    var evidence = '';
    if (r.h.real) {
      if (r.h.certs && r.h.certs.length) {
        evidence = '<div class="nav-evidence">已核对 · ' + esc(r.h.certs[0].source) + '</div>';
      } else if (r.h.listed && r.h.listed.length) {
        evidence = '<div class="nav-evidence">地图检索收录 · ' + esc(r.h.listed[0].source) + '</div>';
      } else {
        evidence = '<div class="nav-evidence">医院类型依据地图分类字段</div>';
      }
    }
    var m = measure(r.h);
    var meta = r.h.real
      ? (r.h.address ? '<div class="nav-hosp-addr">地址：' + esc(r.h.address) + '</div>' : '') +
        (r.h.tel ? '<div class="nav-hosp-addr">电话：<a href="tel:' + esc(r.h.tel.replace(/[^0-9-]/g, '')) + '">' + esc(r.h.tel) + '</a></div>' : '')
      : '';
    return '<div class="' + cls + '">' +
      '<div class="nav-hosp-top"><div class="nav-hosp-name">' + esc(r.h.name) + '</div>' +
      '<div class="nav-hosp-dist">' + (hasPrecise()
        ? m.km.toFixed(1) + ' km · 约 ' + m.min + ' 分钟'
        : '距离未知 · 先定位') + '</div></div>' +
      (r.h.real ? '<div class="nav-hosp-addr">类型：' + esc(r.h.typeShort || '医疗机构') + '</div>' : '') + meta +
      '<div class="nav-tags">' + tags + '</div>' + evidence +
      '<div class="nav-why">' + (sit ? whyText(r, sit, key) : esc(r.reason || '附近医疗机构')) + '</div>' +
      '<div class="nav-hosp-act"><button type="button" class="btn ' +
        (picked ? 'btn-primary' : 'btn-soft') + ' btn-sm" data-pick="' + esc(r.h.id) + '">' +
        (picked ? '正在看这一家' : '看到院指引') + '</button></div></div>';
  }
  /* 未定位时先让用户选区：城市中心不能代表任何人，列一堆市中心医院等于误导 */
  function districtPickerHtml() {
    var cur = (state.locInfo && state.locInfo.district) || '';
    var btns = (state.districts || []).map(function (d) {
      var on = d.name === cur;
      return '<button type="button" class="chip' + (on ? ' is-on' : '') +
             '" data-district="' + esc(d.adcode) + '"' + (on ? ' aria-pressed="true"' : '') +
             '>' + esc(d.name) + '</button>';
    }).join('');
    return '<div class="nav-rank"><i class="nav-rank-bar"></i>你在哪个区？' +
      '<span class="nav-rank-n">选一个，立刻显示这个区的真实医院</span></div>' +
      '<div class="alert alert-warn mb-4">现在只知道你在' + esc(state.cityName || '这个城市') +
      '。网络位置只到城市一级，城市范围的中心点不代表你的位置，所以先不排医院、不算距离。</div>' +
      '<div class="nav-dist-pick">' + btns + '</div>' +
      '<p class="nav-note">点上面的区，或用「获取我的精确位置」、下面输入小区 / 路口名。' +
      '选过一次会记住，下次打开直接是这个区。</p>';
  }

  function renderHosp() {
    var sit = byId(NAV_SITUATIONS, state.situation);
    var real = state.dataSource === 'real';
    if (!hasPrecise() && state.districts && state.districts.length) {
      $('resSub').textContent = '还没有你的精确位置。先选你在哪个区，再按「' +
        (sit ? sit.label : '情况') + '」帮你排医院。';
      $('dataNote').textContent = '医院名称、地址、电话、距离与类型来自地图服务；急症请以 120 调度与医院急诊公告为准。';
      $('hospList').innerHTML = districtPickerHtml();
      return;
    }
    if (!hasPrecise()) {
      $('resSub').textContent = '还没有你的精确位置。下面是' + (state.cityName || '这个城市') +
        '的医院，不是按你的位置排的；距离、路程时间都先不算。';
    } else {
      $('resSub').textContent = sit
        ? (real ? '按「' + sit.label + '」的认证信息与医院类型匹配 ' : '按「' + sit.need.join(' + ') + '」匹配 ') +
          state.hospitals.length + ' 家' + (real ? '真实医院' : '演示医院') + '；' + travel().name + '时间为' +
          (state.routeInfo ? '在线路径规划' : '估算') + '。'
        : '先看看附近的医院；选好情况后，会按「能不能接得住」重排。';
    }
    $('dataNote').textContent = real
      ? '医院名称、地址、电话、距离与医院类型来自地图服务；胸痛 / 卒中 / 急救中心等认证信息来自地图服务认证中心 POI 与公开公布名单，每家医院卡片下标有来源。急症请以 120 调度与医院急诊公告为准。' +
        (state.realError ? '（部分接口未连通：' + state.realError + '）' : '')
      : '医院与能力标签为课程演示数据，请以当地卫健委公布名单和医院实际公告为准。不提供诊断建议，不掌握实时床位与排队情况。';
    if (!sit) {
      var byDist = state.hospitals.map(function (h) {
        var km = hospitalKm(h);
        return { h: h, hits: [], miss: [], km: km, full: false, boost: 0, score: -km,
                 reason: hasPrecise()
                   ? (real ? '附近的' + (h.typeShort || '医疗机构') : '演示医院，选好情况后重排')
                   : '还没定位，暂不按距离排' };
      });
      if (hasPrecise()) byDist.sort(function (a, b) { return a.km - b.km; });
      byDist = byDist.slice(0, 6);
      $('hospList').innerHTML =
        (hasPrecise() ? '' : '<div class="alert alert-warn mb-4">还没拿到你的精确位置，下面这些不是「附近的医院」。先点「获取我的精确位置」，或选所在区 / 输入地址。</div>') +
        '<div class="nav-rank"><i class="nav-rank-bar"></i>' + (hasPrecise() ? '附近的医院' : '这个城市的医院') +
        '<span class="nav-rank-n">' + (hasPrecise()
          ? '共 ' + state.hospitals.length + ' 家，先列最近的 6 家'
          : '共 ' + state.hospitals.length + ' 家，未定位，不按距离排') + '</span></div>' +
        byDist.map(function (r) { return hospCard(r, null, 'first'); }).join('');
      return;
    }
    $('hospList').innerHTML = rankGroups(evaluate(sit)).map(function (g) {
      var head = '<div class="nav-rank"><i class="nav-rank-bar"></i>' + g.title +
                 '<span class="nav-rank-n">' + g.sub + '</span></div>';
      return head + g.rows.slice(0, 8).map(function (r) { return hospCard(r, sit, g.key); }).join('');
    }).join('');
  }
  function renderRoute() {
    var h = byId(state.hospitals, state.hospital);
    if (!h) {
      $('routeSub').textContent = '在上面点一家医院，这里会出现到这一家的地图与具体动线。';
      $('routeList').innerHTML = '<div class="nav-empty">还没选医院。点一下上面任意一家的「看到院指引」就好。</div>';
      $('guideSteps').innerHTML = '';
      return;
    }
    $('routeSub').textContent = h.name + '　·　' +
      (h.real ? '以下为地图服务真实信息与通用到院提醒。' : '以下为演示信息，到院请以现场指引为准。');
    var items;
    if (h.real) {
      items = [
        { k: '址', t: '医院地址', d: h.address || '暂未收录详细地址，到院前可电话确认。' },
        { k: '话', t: '联系电话', d: h.tel || '暂未收录电话，建议提前在地图 App 查询。' },
        { k: '型', t: '医院类型', d: h.typeShort || '医疗机构' },
        { k: '门', t: '走哪个门 / 车停哪儿', d: '这类现场信息接口不提供。到院前可电话询问「急诊走哪个门、夜间入口在哪、停车场怎么走」，比到了再找省时间。' }
      ];
    } else {
      items = [
        { k: '门', t: '走哪个门', d: h.gate }, { k: '车', t: '车停哪儿', d: h.park },
        { k: '夜', t: '夜间怎么进', d: h.night }, { k: '楼', t: '急诊在哪栋', d: h.where }
      ];
    }
    $('routeList').innerHTML = items.map(function (it) {
      return '<div class="nav-route-item"><span class="nav-route-ic">' + it.k + '</span>' +
             '<div class="nav-flow-body"><b>' + esc(it.t) + '</b><p>' + esc(it.d) + '</p></div></div>';
    }).join('');
    if (state.travel === 'ambulance') {
      $('routeList').insertAdjacentHTML('beforeend',
        '<div class="alert alert-warn mt-3"><span><strong>坐救护车时：</strong>把医院全名和' +
        (h.real ? '详细地址' : '「' + esc(h.gate) + '」') + '直接告诉接线员和随车人员，比只说医院名字更省时间。</span></div>');
    }
    var steps = state.routeInfo && state.routeInfo.instructions.length
      ? state.routeInfo.instructions
      : ['从当前位置出发，按导航前往 ' + h.name,
         '快到时留意急诊入口标识，别绕去门诊楼'];
    $('guideSteps').innerHTML = '<div class="nav-guide-h">路上大致这么走</div>' +
      steps.map(function (s, i) {
        return '<div class="nav-guide-step"><span class="nav-guide-n">' + (i + 1) + '</span><span>' + esc(s) + '</span></div>';
      }).join('') +
      '<p class="nav-note mt-3">' + (state.routeInfo ? '路线文字来自在线路径规划，实际以导航与现场标志为准。' : '未配置 Key 时为大致方向提示，配置后显示逐段路线。') + '</p>';
  }

  function buildFlow() {
    var sit = byId(NAV_SITUATIONS, state.situation);
    var base = NAV_FLOWS[state.flow] || NAV_FLOWS.emergency;
    var extra = sit ? (SITUATION_EXTRA[sit.id] || []) : [];
    return { name: base.name, label: (sit ? sit.label + ' · ' : '') + base.name,
             desc: base.desc, steps: extra.concat(base.steps), custom: extra.length };
  }
  function renderFlow() {
    var flow = buildFlow();
    var sit = byId(NAV_SITUATIONS, state.situation);
    $('flowSub').textContent = flow.label + '　·　' + flow.custom + ' 步是照你选的「' +
      (sit ? sit.label : '情况') + '」加进来的，换情况会跟着变。';
    ['emergency', 'outpatient', 'inpatient'].forEach(function (k) {
      var btn = $('btnFlow' + k.charAt(0).toUpperCase() + k.slice(1));
      if (btn) btn.className = 'btn btn-sm ' + (state.flow === k ? 'btn-soft is-on' : 'btn-ghost');
    });
    var key = state.flow + ':' + (sit ? sit.id : 'none');
    $('flowList').innerHTML = flow.steps.map(function (s, i) {
      var done = !!state.checked[key + ':' + i];
      return '<button type="button" class="nav-flow-item' + (done ? ' is-done' : '') +
             (i < flow.custom ? ' is-custom' : '') + '" data-step="' + i + '" aria-pressed="' + done + '">' +
             '<span class="nav-flow-check"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-6"/></svg></span><span class="nav-flow-body">' +
             '<span class="nav-flow-t">' + (i + 1) + '. ' + esc(s.t) + (i < flow.custom ? '<em>按情况</em>' : '') + '</span>' +
             '<span class="nav-flow-d">' + esc(s.d) + '</span>' +
             '<span class="nav-flow-bring">要带：' + esc(s.bring) + '</span>' +
             '<span class="nav-flow-pit">别踩的坑：' + esc(s.pit) + '</span>' +
             '</span></button>';
    }).join('');
    var total = flow.steps.length, done = 0;
    for (var i = 0; i < total; i++) if (state.checked[key + ':' + i]) done++;
    var pct = Math.round(done / total * 100);
    $('flowPct').textContent = done + ' / ' + total + '　·　' + pct + '%';
    $('flowBar').style.width = pct + '%';
  }
  function flowKey() {
    var sit = byId(NAV_SITUATIONS, state.situation);
    return state.flow + ':' + (sit ? sit.id : 'none');
  }
  function renderTabs() {
    ['guide', 'flow'].forEach(function (k) {
      var btn = $('tabBtn-' + k), panel = $('tab-' + k), on = state.tab === k;
      if (btn) { btn.className = 'nav-tab' + (on ? ' is-on' : ''); btn.setAttribute('aria-selected', on ? 'true' : 'false'); }
      if (panel) panel.hidden = !on;
    });
  }
  /* 发给家人的文案：三种模式，尽量短；用户还能在文本框里自己改 */
  var shareMode = 'brief';
  var shareEdited = false;
  var SHARE_MODES = ['brief', 'addr', 'full'];
  function shareText(mode) {
    mode = SHARE_MODES.indexOf(mode) >= 0 ? mode : shareMode;
    var sit = byId(NAV_SITUATIONS, state.situation);
    var h = byId(state.hospitals, state.hospital);
    var where = state.originLabel || '当前位置';
    var addr = state.locInfo && state.locInfo.address ? state.locInfo.address : '';
    var sitLabel = sit ? sit.label : '身体不舒服';
    var dist = '';
    if (h) {
      var m = measure(h);
      dist = hasPrecise() ? ('约 ' + m.km.toFixed(1) + ' km · ' + travel().name + '约 ' + m.min + ' 分钟') : '';
    }
    var hospName = h ? h.name : '';
    /* 已经定了医院：发给家人是「来这家汇合」，不用再让家人打 120；
       只有还没选医院时，才保留 120 作为兜底。三个模式共用同一句结尾。 */
    var tail = hospName ? '直接来这家医院汇合。' : '情况紧急请打 120。';

    /* 一句话：微信里一眼能看完 */
    if (mode === 'brief') {
      var s = '我在' + where + '，' + sitLabel;
      if (hospName) s += '，准备去' + hospName + (dist ? '（' + dist + '）' : '');
      s += '。' + tail;
      return s;
    }
    /* 带地址：对方要来找你 */
    if (mode === 'addr') {
      var A = [];
      A.push('我在：' + where + (addr ? '（' + addr + '）' : ''));
      A.push('情况：' + sitLabel);
      if (hospName) A.push('去这家：' + hospName + (dist ? ' · ' + dist : ''));
      if (state.farNote) A.push('说明：' + state.farNote);
      A.push(tail);
      return A.join('\n');
    }
    /* 完整指引：到院动作 + 关键步骤 */
    var flow = buildFlow();
    var F = ['【就医信息 · 发给家人】'];
    F.push('位置：' + where + (addr ? '（' + addr + '）' : ''));
    F.push('情况：' + sitLabel);
    if (hospName) F.push('医院：' + hospName + (dist ? ' · ' + dist : ''));
    F.push('');
    F.push('到院后这样做：');
    flow.steps.slice(0, 4).forEach(function (st, i) { F.push((i + 1) + '. ' + st.t); });
    F.push('');
    F.push(tail);
    return F.join('\n');
  }
  function renderShare() {
    var ta = $('shareText');
    if (!ta) return;
    /* 用户手动改过文字后就不再自动覆盖；只有切模式 / 恢复默认 / 重选才会重新生成 */
    if (!shareEdited && document.activeElement !== ta) ta.value = shareText(shareMode);
    var modes = $('shareModes');
    if (modes) {
      var bs = modes.querySelectorAll('button');
      for (var i = 0; i < bs.length; i++) {
        bs[i].classList.toggle('is-on', bs[i].getAttribute('data-smode') === shareMode);
      }
    }
  }
  /* ==========================================================
     分步导航：桌面与手机都一次只看一步（nav-step-on）；
     手机再加一层精简样式（nav-steps-on）：底部步骤条、隐藏页脚与定位工具
     只切 class，不改 DOM，既有接口与断言都保持不变
     ========================================================== */
  var MOBILE_STEPS = [
    { n: 1, t: '位置', full: '现在在哪' },
    { n: 2, t: '情况', full: '现在什么情况' },
    { n: 3, t: '医院', full: '该去哪一家' },
    { n: 4, t: '到院', full: '到院与流程' },
    { n: 5, t: '家人', full: '发给家人' }
  ];
  var currentStep = 1, stepsBound = false, barMobile = null;
  function refreshMobileLayout() {
    document.body.classList.toggle('nav-m-precise', isMobileView() && hasPrecise());
  }

  /* 手机（≤900px，与地图栏 CSS 断点一致）：地图默认收起成一条横条，
     省下 ~170px 竖向空间；用户手动展开后，同一次浏览里尊重他的选择 */
  function initMapCollapse() {
    var side = document.querySelector('.nav-side');
    var btn = $('btnMapToggle');
    if (!side || !btn) return;
    var userTouched = false;
    function narrow() {
      return !!(window.matchMedia && window.matchMedia('(max-width: 900px)').matches);
    }
    function setCollapsed(on) {
      side.classList.toggle('is-collapsed', on);
      btn.textContent = on ? '展开地图' : '收起地图';
      btn.setAttribute('aria-expanded', on ? 'false' : 'true');
    }
    btn.addEventListener('click', function () {
      userTouched = true;
      setCollapsed(!side.classList.contains('is-collapsed'));
    });
    /* 整条标题也可点：手指点小按钮容易偏，扩大触摸热区 */
    var head = side.querySelector('.nav-map-head');
    if (head) {
      head.addEventListener('click', function (e) {
        if (e.target.closest && e.target.closest('button')) return;
        if (!narrow()) return;
        userTouched = true;
        setCollapsed(!side.classList.contains('is-collapsed'));
      });
    }
    function apply() {
      var n = narrow();
      btn.hidden = !n;
      if (n) setCollapsed(userTouched ? side.classList.contains('is-collapsed') : true);
      else side.classList.remove('is-collapsed');
    }
    apply();
    window.addEventListener('resize', apply);
  }
  function setStep(n, noScroll) {
    currentStep = clampNum(n, 1, MOBILE_STEPS.length);
    /* 地图栏是否显示由 CSS 读 body[data-step] 决定（手机只在第 1 步露出地图） */
    document.body.setAttribute('data-step', currentStep);
    var nodes = document.querySelectorAll('[data-nav-step]');
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].classList.toggle('is-current', +nodes[i].getAttribute('data-nav-step') === currentStep);
    }
    var bar = $('navStepBar');
    if (bar) {
      var btns = bar.querySelectorAll('button');
      for (var j = 0; j < btns.length; j++) {
        var on = +btns[j].getAttribute('data-step') === currentStep;
        btns[j].classList.toggle('is-on', on);
        btns[j].setAttribute('aria-current', on ? 'step' : 'false');
      }
    }
    $('stepNavText').textContent = '第 ' + currentStep + ' / ' + MOBILE_STEPS.length + ' 步 · ' + MOBILE_STEPS[currentStep - 1].full;
    $('btnStepPrev').disabled = currentStep === 1;
    $('btnStepNext').textContent = currentStep === MOBILE_STEPS.length ? '回到第 1 步' : '下一步';
    if (!noScroll) {
      /* 只滚到「步骤条刚好吸住」的位置：共享顶栏与步骤条都停在原处，
         不再整页跳回顶端（那会让顶部组件上下乱动） */
      var barEl = $('navStepBar');
      var stickTop = parseFloat(window.getComputedStyle(barEl).top) || 0;
      var curTop = window.pageYOffset || document.documentElement.scrollTop || 0;
      var target = barEl.getBoundingClientRect().top + curTop - stickTop;
      window.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
    }
    refreshMobileLayout();
    syncPickFromStep();
    /* 当前步骤写回地址栏：刷新或转发后仍落在同一步，其它参数（坐标 / tab / offline）原样保留 */
    try {
      if (window.history && history.replaceState && location.protocol !== 'file:') {
        var sp = new URLSearchParams(location.search);
        var wantStep = currentStep > 1 || sp.has('step');
        if (wantStep && +sp.get('step') !== currentStep) {
          sp.set('step', currentStep);
          history.replaceState(null, '', location.pathname + '?' + sp.toString() + location.hash);
        }
      }
    } catch (err) {}
  }
  function renderStepBar() {
    var bar = $('navStepBar'), mobile = isMobileView();
    barMobile = mobile;
    bar.innerHTML = MOBILE_STEPS.map(function (s) {
      return '<button type="button" data-step="' + s.n + '">' + s.n + ' ' +
        esc(mobile ? s.t : s.full) + '</button>';
    }).join('');
  }
  function initSteps() {
    var mobile = isMobileView();
    var bar = $('navStepBar'), nav = $('navStepNav');
    document.body.classList.add('nav-step-on');
    document.body.classList.toggle('nav-steps-on', mobile);
    bar.hidden = false;
    nav.hidden = !mobile;
    renderStepBar();
    if (!stepsBound) {
      stepsBound = true;
      bar.addEventListener('click', function (e) {
        var b = e.target.closest ? e.target.closest('[data-step]') : null;
        if (b) setStep(+b.getAttribute('data-step'));
      });
      $('btnStepPrev').addEventListener('click', function () { setStep(currentStep - 1); });
      $('btnStepNext').addEventListener('click', function () {
        setStep(currentStep === MOBILE_STEPS.length ? 1 : currentStep + 1);
      });
      $('btnLocTools').addEventListener('click', function () {
        var open = document.body.classList.toggle('nav-m-tools');
        this.textContent = open ? '收起改位置工具' : '位置不对？手动改位置';
        if (open && $('districtField').scrollIntoView) {
          $('districtField').scrollIntoView({ block: 'center', behavior: 'smooth' });
        }
      });
    }
    setStep(currentStep, true);
  }

  /* ==========================================================
     地图下方的「按顺序选」：一次只出现一个选择框，严格按
     所在区 → 情况 → 出行 → 医院 的顺序推进。
     只调用页面已有的 setter，不改推荐、路线、分享等任何业务逻辑。
     ========================================================== */
  var PICK_STEPS = [
    { key: 'locate',    label: '现在在哪？',     hint: '点上面的按钮获取当前位置' },
    { key: 'situation', label: '现在什么情况？', hint: '挑一个最接近的，后面随时能改' },
    { key: 'travel',    label: '打算怎么去？',   hint: '会影响路线和预计用时' },
    { key: 'hospital',  label: '去哪一家？',     hint: '按「能不能接得住」排序，不只看距离' }
  ];
  var pickStep = 0, pickChosen = ['', '', '', ''], pickSyncing = false;

  function pickOptions() {
    var i = pickStep, opts = [];
    if (i === 0) {
      opts.push({ v: '', t: '选择所在区…' });
      (state.districts || []).forEach(function (d) { opts.push({ v: d.adcode, t: d.name }); });
    } else if (i === 1) {
      opts.push({ v: '', t: '选择情况…' });
      NAV_SITUATIONS.forEach(function (s) { opts.push({ v: s.id, t: s.label + ' · ' + s.sub }); });
    } else if (i === 2) {
      opts.push({ v: '', t: '选择出行方式…' });
      TRAVELS.forEach(function (t) { opts.push({ v: t.id, t: t.name }); });
    } else {
      opts.push({ v: '', t: '选择医院…' });
      var sit = byId(NAV_SITUATIONS, state.situation);
      var ranked = sit ? evaluate(sit) : (state.hospitals || []).map(function (h) { return { h: h }; });
      ranked.forEach(function (r) {
        if (r.h) opts.push({ v: r.h.id, t: r.h.name + (r.full ? ' · 推荐' : '') });
      });
      if (!ranked.length) {
        (state.hospitals || []).forEach(function (h) { opts.push({ v: h.id, t: h.name }); });
      }
    }
    return opts;
  }

  function pickCurrent() {
    if (pickStep === 0) return (hasPrecise() || pickChosen[0]) ? 'located' : '';
    if (pickStep === 1) return state.situation || '';
    if (pickStep === 2) return state.travel || '';
    return state.hospital || '';
  }

  function pickApply(v) {
    if (!v) return;
    pickChosen[pickStep] = v;
    if (pickStep === 0) {
      pickChosen[0] = 'located';
      renderPick();
    } else if (pickStep === 1) setSituation(v);
    else if (pickStep === 2) setTravel(v);
    else setHospital(v);
    renderPickTrail();
  }

  function renderPickTrail() {
    var box = $('pickTrail');
    if (!box) return;
    var d = (state.districts || []).filter(function (x) { return x.adcode === pickChosen[0]; })[0];
    var sit = byId(NAV_SITUATIONS, pickChosen[1] || state.situation);
    var tr = byId(TRAVELS, pickChosen[2] || state.travel);
    var h = byId(state.hospitals, pickChosen[3] || state.hospital);
    var names = [d ? d.name : '', sit ? sit.label : '',
      (pickChosen[2] && tr) ? tr.short : '', (pickChosen[3] && h) ? h.name : ''];
    box.innerHTML = names.filter(Boolean).map(function (n) {
      return '<span class="nav-pick-chip">' + esc(n) + '</span>';
    }).join('<span class="nav-pick-arrow">›</span>') || '<span class="nav-pick-muted">还没有选择</span>';
  }

  /* 一家医院的紧凑提示：现场照片 + 名称 + 距离徽章 + 就诊优点 + 到院关键信息 + 地图联动。
     顶部已有地图，这里不再重复画方位图；所有距离只取 measure() 一个来源，避免两个数字打架。
     选择时（选到这家就显示，帮用户判断）与完成后共用同一份内容。 */
  var CHEV_SVG = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M9 6l6 6-6 6" ' +
    'stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function hospitalPhotoHtml(h) {
    var list = state.photos[h.id];
    if (list === undefined) list = h.photos;
    if (list && list.length) {
      return '<img class="nav-sum-photo" src="' + esc(list[0]) + '" alt="' + esc(h.name) +
             ' 现场照片" loading="lazy">';
    }
    /* 演示数据 / 暂无照片：用医院图标占位，保证卡片始终有一张"脸" */
    return '<div class="nav-sum-photo nav-sum-photo-ph" role="img" aria-label="医院图片占位">' +
      '<svg viewBox="0 0 48 48" aria-hidden="true"><rect x="6" y="6" width="36" height="36" rx="10" fill="#F3E2D3"/>' +
      '<path d="M24 12v24M12 24h24" stroke="#C47A48" stroke-width="5" stroke-linecap="round"/></svg></div>';
  }
  function hospitalInfoHtml(h) {
    if (!h) return '<div class="nav-sum-why">还没有选中医院。</div>';
    var sit = byId(NAV_SITUATIONS, state.situation);
    var m = measure(h);
    var distTxt = hasPrecise() ? ('约 ' + m.km.toFixed(1) + ' km · 约 ' + m.min + ' 分钟')
                               : '先确认位置，再算距离';
    /* 就诊优点：与详情面板共用同一份 whyText，前后说法一致 */
    var why = hospWhyText(h, sit);
    /* 到院关键信息：真实模式给地址 / 电话；演示模式给从哪个门进、停车、夜间入口 */
    var keyBits = [];
    if (h.real || state.dataSource === 'real') {
      if (h.address) keyBits.push('地址：' + h.address);
      if (h.tel) keyBits.push('电话：<a href="tel:' + esc(String(h.tel).replace(/[^0-9-]/g, '')) + '">' + esc(h.tel) + '</a>');
    } else {
      if (h.gate) keyBits.push('进门：' + h.gate);
      if (h.where) keyBits.push('位置：' + h.where);
      if (h.night) keyBits.push('夜间：' + h.night);
    }
    if (!keyBits.length) keyBits.push('到院后跟着急诊指示牌走，有疑问先电话确认。');
    return '<div class="nav-sum nav-sum-clickable" data-hosp="' + esc(h.id) + '" data-hosp-detail="' + esc(h.id) + '">' +
        '<div class="nav-sum-top">' +
          '<div class="nav-sum-media">' + hospitalPhotoHtml(h) + '</div>' +
          '<div class="nav-sum-intro">' +
            '<div class="nav-sum-hd">' +
              '<span class="nav-sum-name">' + esc(h.name) + '</span>' +
              '<span class="nav-sum-more">详情' + CHEV_SVG + '</span>' +
            '</div>' +
            '<div class="nav-sum-dist">' + distTxt + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="nav-sum-why">' + why + '</div>' +
        '<div class="nav-sum-keys">' + keyBits.map(function (b) {
          return '<div class="nav-sum-key">' + b + '</div>';
        }).join('') + '</div>' +
        '<div class="nav-sum-act">' +
          '<button type="button" class="btn btn-primary btn-sm" data-hosp-detail="' + esc(h.id) + '">看这家医院详情</button>' +
          '<button type="button" class="btn btn-soft btn-sm nav-sum-mapbtn" ' +
            'data-pick-map="' + esc(h.id) + '">地图看位置</button>' +
        '</div>' +
      '</div>';
  }

  /* 详情里共用的「这家医院为什么合适」——与卡片同一套 whyText，保证前后一致 */
  function hospWhyText(h, sit) {
    var why = '';
    if (sit) {
      rankGroups(evaluate(sit)).forEach(function (g) {
        g.rows.forEach(function (r) {
          if (r.h.id === h.id && !why) why = whyText(r, sit, g.key);
        });
      });
    }
    if (state.dataSource === 'real' && why) {
      why = why.replace(/约\s*[\d.]+\s*分钟[、　·\s]*约?\s*[\d.]+\s*km/g, '')
               .replace(/　·　(?=　·　|$)/g, '').replace(/^　·　/, '').replace(/　·　$/, '');
      /* 末尾的地址段在卡片和详情里都有独立一行，这里去掉避免同一屏说两遍 */
      why = why.replace(/[　\s]*·[　\s]*地址：[^·]*$/, '').replace(/[　\s]*·[　\s]*$/, '');
    }
    if (!why) why = esc(h.name) + (h.real ? '（地图检索收录的附近医院）' : '（演示医院）');
    return why;
  }

  /* 医院详情：沿用选院时那份数据（照片 / 距离 / 就诊优点 / 到院信息），再补出行对比与到院动作 */
  function hospDetailHtml(h) {
    if (!h) return '<div class="nav-dt-p">还没有选中医院。</div>';
    var sit = byId(NAV_SITUATIONS, state.situation);
    var flow = buildFlow();
    var m = measure(h);
    var km = hospitalKm(h);
    var distTxt = hasPrecise() ? ('约 ' + m.km.toFixed(1) + ' km · 约 ' + m.min + ' 分钟') : '位置未确认';

    /* 照片：真实模式有多张，可横滑；演示数据给一张占位 */
    var shots = state.photos[h.id];
    if (shots === undefined) shots = h.photos;
    var gallery;
    if (shots && shots.length) {
      gallery = shots.slice(0, 6).map(function (u) {
        return '<div class="nav-dt-shot"><img src="' + esc(u) + '" alt="' + esc(h.name) + ' 现场照片" loading="lazy"></div>';
      }).join('');
    } else {
      gallery = '<div class="nav-dt-shot nav-dt-shot-ph">' +
        '<svg viewBox="0 0 48 48" aria-hidden="true"><rect x="6" y="6" width="36" height="36" rx="10" fill="#F3E2D3"/>' +
        '<path d="M24 12v24M12 24h24" stroke="#C47A48" stroke-width="5" stroke-linecap="round"/></svg>' +
        '<span>暂无现场照片</span></div>';
    }

    /* 标签：距离 + 医院类型 / 能力 */
    var tags = ['<span class="nav-dt-tag">' + distTxt + '</span>'];
    if (h.real && h.typeShort) tags.push('<span class="nav-dt-tag nav-dt-tag-soft">' + esc(h.typeShort) + '</span>');
    (h.caps || []).slice(0, 4).forEach(function (c) {
      tags.push('<span class="nav-dt-tag nav-dt-tag-soft">' + esc(c) + '</span>');
    });

    /* 到院关键信息 */
    var rows = [];
    if (h.real) {
      if (h.address) rows.push(['地址', esc(h.address)]);
      if (h.tel) rows.push(['电话', '<a href="tel:' + esc(String(h.tel).replace(/[^0-9-]/g, '')) + '">' + esc(h.tel) + '</a>']);
      if (h.certs && h.certs.length) {
        rows.push(['认证', h.certs.map(function (c) { return esc(c.label); }).join('、')]);
      }
      if (h.type) rows.push(['类型', esc(String(h.type).split(';').slice(-2).join(' · '))]);
    } else {
      if (h.gate) rows.push(['进门', esc(h.gate)]);
      if (h.where) rows.push(['位置', esc(h.where)]);
      if (h.night) rows.push(['夜间', esc(h.night)]);
      if (h.park) rows.push(['停车', esc(h.park)]);
    }
    if (!rows.length) rows.push(['提示', '到院后跟着急诊指示牌走，有疑问先电话确认。']);

    /* 出行对比：当前方式有真实路线就用真实时间，其余按各自速度估算 */
    var travelRows = TRAVELS.map(function (t) {
      var min = (state.routeInfo && t.api === state.routeInfo.mode) ? state.routeInfo.min : minutes(km, t);
      var on = t.id === state.travel;
      return '<div class="nav-dt-tv' + (on ? ' is-on' : '') + '"><span class="t">' + esc(t.name) + '</span>' +
             '<span>约 ' + min + ' 分钟</span><span>' + (on && state.routeInfo ? '实时' : '估算') + '</span></div>';
    }).join('');

    var flowRows = flow.steps.slice(0, 4).map(function (st, i) {
      return '<div class="nav-dt-flow"><em>' + (i + 1) + '</em><span><b>' + esc(st.t) + '</b>　' + esc(st.d) + '</span></div>';
    }).join('');

    var tel = String(h.tel || '').replace(/[^0-9-]/g, '');
    return '<div class="nav-dt-gallery">' + gallery + '</div>' +
      '<div class="nav-dt-title" id="hospSheetTitle">' + esc(h.name) + '</div>' +
      '<div class="nav-dt-tags">' + tags.join('') + '</div>' +

      '<section class="nav-dt-sec"><div class="nav-dt-h"><i></i>为什么推荐这家</div>' +
        '<div class="nav-dt-p">' + hospWhyText(h, sit) + '</div></section>' +

      '<section class="nav-dt-sec"><div class="nav-dt-h"><i></i>到院关键信息</div>' +
        '<div class="nav-dt-rows">' + rows.map(function (r) {
          return '<div class="nav-dt-row"><k>' + r[0] + '</k><v>' + r[1] + '</v></div>';
        }).join('') + '</div></section>' +

      '<section class="nav-dt-sec"><div class="nav-dt-h"><i></i>怎么去 · 各方式用时</div>' +
        '<div class="nav-dt-travel">' + travelRows + '</div></section>' +

      '<section class="nav-dt-sec"><div class="nav-dt-h"><i></i>到院后做什么（' + esc(flow.name) + '）</div>' +
        '<div class="nav-dt-flows">' + flowRows + '</div></section>' +

      '<div class="nav-dt-note">' + esc(h.note || (h.real
        ? '医院名称、地址、电话、距离与照片来自在线地图服务；急诊开设情况请以医院公告为准。'
        : '医院名单与到院动线为演示数据，实际以当地公告为准。')) + '</div>' +

      /* 急救场景里「打电话」最常用，放主按钮；地图与复制地址为辅助 */
      '<div class="nav-dt-acts">' +
        '<button type="button" class="btn btn-soft btn-sm" data-detail-map="' + esc(h.id) + '">在地图上标出</button>' +
        (h.address ? '<button type="button" class="btn btn-soft btn-sm" data-detail-copy="' + esc(h.address) + '">复制地址</button>' : '') +
        (tel ? '<a class="btn btn-primary btn-sm" href="tel:' + esc(tel) + '">拨打电话</a>' : '') +
      '</div>';
  }
  /* 选中医院时，实时把这家的信息填到选择框下方，帮用户「看着提示做选择」 */
  function renderPickHospInfo() {
    var box = $('pickHospInfo');
    if (!box) return;
    if (pickStep !== 3) { box.hidden = true; box.innerHTML = ''; return; }
    var h = byId(state.hospitals, state.hospital);
    if (!h) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    box.innerHTML = hospitalInfoHtml(h);
    /* 真实模式且这家还没照片：按需加载，回来后只刷新这张卡（不打断选择） */
    loadHospPhotos(h, function () {
      if (state.hospital === h.id && pickStep === 3) renderPickHospInfo();
    });
  }

  /* 现场照片按需加载（卡片与详情共用），加载完成回调里各自重绘 */
  function loadHospPhotos(h, done) {
    if (!h || state.dataSource !== 'real') return;
    if (state.photos[h.id] !== undefined || (h.photos && h.photos.length)) return;
    if (state.photoBusy[h.id] || !window.NavMap || !window.NavMap.photos) return;
    state.photoBusy[h.id] = true;
    var adcode = state.cityAdcode || (state.locInfo && state.locInfo.adcode) || '';
    var token = ++photoSeq;
    window.NavMap.photos(h.name, adcode).then(function (list) {
      if (token !== photoSeq) { delete state.photoBusy[h.id]; return; }
      state.photos[h.id] = list || []; delete state.photoBusy[h.id];
      if (done) done();
    }).catch(function () {
      if (token !== photoSeq) { delete state.photoBusy[h.id]; return; }
      state.photos[h.id] = []; delete state.photoBusy[h.id];
      if (done) done();
    });
  }

  /* ---------- 医院详情面板 ---------- */
  var sheetOpenId = '';
  function paintHospSheet(h) {
    var body = $('hospSheetBody');
    if (body) body.innerHTML = hospDetailHtml(h);
  }
  function openHospSheet(id) {
    var box = $('hospSheet');
    if (!box) return;
    var h = byId(state.hospitals, id || state.hospital);
    if (!h) return;
    if (state.hospital !== h.id) setHospital(h.id);
    sheetOpenId = h.id;
    /* 先显示外壳：即便内容渲染出问题，也保证面板能打开、错误可见，不会「点了没反应」 */
    box.hidden = false;
    document.body.classList.add('nav-sheet-on');
    try {
      paintHospSheet(h);
    } catch (err) {
      var bodyEl0 = $('hospSheetBody');
      if (bodyEl0) bodyEl0.innerHTML = '<div class="nav-dt-p">详情暂时没渲染出来：' +
        esc((err && err.message) || err) + '</div>';
    }
    var bodyEl = $('hospSheetBody');
    if (bodyEl) bodyEl.scrollTop = 0;
    var close = box.querySelector('.nav-sheet-close');
    if (close) close.focus();
    loadHospPhotos(h, function () {
      if (sheetOpenId === h.id) paintHospSheet(h);
    });
  }
  function closeHospSheet() {
    var box = $('hospSheet');
    if (!box || box.hidden) return;
    box.hidden = true;
    sheetOpenId = '';
    document.body.classList.remove('nav-sheet-on');
  }
  /* 把某家医院标到顶部地图上（卡片按钮与详情按钮共用） */
  function focusMapOn(id) {
    var h = byId(state.hospitals, id || state.hospital);
    if (h && state.hospital !== h.id) setHospital(h.id);
    var side = document.querySelector('.nav-side');
    var toggle = $('btnMapToggle');
    if (side && side.classList.contains('is-collapsed') && toggle) toggle.click();
    var map = $('mapMini');
    if (map && map.scrollIntoView) map.scrollIntoView({ behavior: 'smooth', block: 'center' });
    toast('已在上方地图标出这家医院（A）');
  }
  function copyPlain(t) {
    function ok(flag) { toast(flag ? '已复制地址' : '复制失败，长按地址手动选择'); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(t).then(function () { ok(true); }).catch(function () { legacyCopy(t, ok); });
    } else legacyCopy(t, ok);
  }
  function legacyCopy(t, ok) {
    try {
      var ta = document.createElement('textarea');
      ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      var done = document.execCommand('copy');
      document.body.removeChild(ta);
      ok(done);
    } catch (err) { ok(false); }
  }

  function renderPick() {
    var sel = $('pickSel');
    if (!sel) return;
    var done = $('pickDone'), body = $('pickBody');
    if (pickStep >= PICK_STEPS.length) {
      body.hidden = true;
      done.hidden = false;
      $('pickTag').textContent = '已完成';
      renderPickTrail();
      renderShare();
      return;
    }
    body.hidden = false;
    done.hidden = true;
    var s = PICK_STEPS[pickStep];
    $('pickTag').textContent = '第 ' + (pickStep + 1) + ' / ' + PICK_STEPS.length + ' 步';
    $('pickLabel').textContent = s.label;
    $('pickHint').textContent = s.hint;
    var locateBtn = $('pickLocateBtn');
    if (pickStep === 0) {
      /* 第一步：不选区，只给「获取精准位置」按钮 */
      sel.hidden = true;
      locateBtn.hidden = false;
      locateBtn.textContent = (hasPrecise() || pickChosen[0]) ? '重新获取精准位置' : '获取精准位置';
    } else {
      sel.hidden = false;
      locateBtn.hidden = true;
      var opts = pickOptions(), cur = pickCurrent();
      sel.innerHTML = opts.map(function (o) {
        return '<option value="' + esc(o.v) + '"' + (o.v === cur ? ' selected' : '') + '>' + esc(o.t) + '</option>';
      }).join('');
    }
    var curVal = pickCurrent();
    $('pickPrev').disabled = pickStep === 0;
    $('pickNext').disabled = !curVal;
    $('pickNext').textContent = pickStep === PICK_STEPS.length - 1 ? '完成选择' : '下一步';
    renderPickTrail();
    renderPickHospInfo();
  }

  function setPickStep(n) {
    pickStep = Math.max(0, Math.min(PICK_STEPS.length - 1, n));
    renderPick();
    /* 顶部步骤条跟着选择框走：第 1 步定位、第 2 步情况、第 3 步出行、第 4 步医院 */
    var wizard = pickStep + 1;
    if (currentStep !== wizard) {
      pickSyncing = true;
      setStep(wizard, true);
      pickSyncing = false;
    }
  }

  function syncPickFromStep() {
    if (pickSyncing) return;
    /* 点顶部步骤条 / 带 step 参数打开时，选择框原地换成对应那一步 */
    if (currentStep === 1) pickStep = 0;
    else if (currentStep === 2) pickStep = 1;
    else if (currentStep === 3) pickStep = 2;
    else if (currentStep === 4) pickStep = 3;
    else pickStep = PICK_STEPS.length;
    renderPick();
  }

  function bindPick() {
    var sel = $('pickSel');
    if (!sel) return;
    /* 卡片：点「地图看位置」联动顶部地图；点卡片任意处 / 详情按钮进入医院详情 */
    var info = $('pickHospInfo');
    if (info) info.addEventListener('click', function (e) {
      if (!e.target.closest) return;
      var mapBtn = e.target.closest('[data-pick-map]');
      if (mapBtn) { focusMapOn(mapBtn.getAttribute('data-pick-map')); return; }
      var btn = e.target.closest('[data-hosp-detail]');
      if (!btn) return;
      openHospSheet(btn.getAttribute('data-hosp-detail'));
    });

    /* 详情面板：关闭、拨号跳转、复制地址、地图联动都在这一处委托 */
    if (!document.body.hasAttribute('data-sheet-bound')) {
      document.body.setAttribute('data-sheet-bound', '1');
      document.addEventListener('click', function (e) {
        if (!e.target.closest) return;
        /* 详情里的照片点一下看大图，复用页面已有的照片浮层 */
        var shot = e.target.closest('.nav-dt-shot img');
        if (shot) {
          var hNow = byId(state.hospitals, sheetOpenId);
          $('photoBigImg').src = shot.getAttribute('src');
          var capEl = $('photoCap');
          if (capEl) capEl.textContent = (hNow ? hNow.name : '医院') + ' · 照片来自地图服务 POI 收录';
          $('photoBig').hidden = false;
          return;
        }
        if (e.target.closest('[data-sheet-close]')) { closeHospSheet(); return; }
        var mapB = e.target.closest('[data-detail-map]');
        if (mapB) { var mid = mapB.getAttribute('data-detail-map'); closeHospSheet(); focusMapOn(mid); return; }
        var copyB = e.target.closest('[data-detail-copy]');
        if (copyB) { copyPlain(copyB.getAttribute('data-detail-copy')); }
      });
      document.addEventListener('keydown', function (e) {
        if ((e.key === 'Escape' || e.key === 'Esc') && sheetOpenId) closeHospSheet();
      });
    }
    $('pickLocateBtn').addEventListener('click', function () {
      /* 点了只做定位，不自动跳步：结果写在下方「现在在哪」条里，让用户确认后再点下一步 */
      pickChosen[0] = 'located';
      $('btnLocate').click();
      renderPick();
      toast('已获取当前位置，请在下方确认后点「下一步」');
    });
    sel.addEventListener('change', function () {
      var v = this.value;
      if (!v) return;
      pickApply(v);
      if (pickStep < PICK_STEPS.length - 1) setPickStep(pickStep + 1);
      else {
        /* 选医院后不急着跳走：先把这家的提示显示在选择框下方，
           让用户看着距离/优点/方位图对比、确认，再自己点「完成选择」。 */
        renderPickHospInfo();
        toast('下方已显示这家的距离和就诊优点，看看再决定');
      }
    });
    $('pickPrev').addEventListener('click', function () { setPickStep(pickStep - 1); });
    $('pickNext').addEventListener('click', function () {
      if (!pickCurrent()) { toast('先做一个选择'); return; }
      if (pickStep < PICK_STEPS.length - 1) setPickStep(pickStep + 1);
      else {
        /* 完成选择 → 进入第 5 步「发给家人」，分享卡就在同一张选择卡里原地出现 */
        pickStep = PICK_STEPS.length;
        renderPick();
        setStep(5, true);
      }
    });
    $('pickRestart').addEventListener('click', function () {
      pickChosen = ['', '', '', ''];
      shareEdited = false;
      setPickStep(0);
    });
    /* 发给家人：三种文案模式 */
    var taShare = $('shareText');
    if (taShare) taShare.addEventListener('input', function () { shareEdited = true; });
    var modes = $('shareModes');
    if (modes) modes.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-smode]') : null;
      if (!b) return;
      shareMode = b.getAttribute('data-smode');
      shareEdited = false;
      renderShare();
    });
    var btnReset = $('btnShareReset');
    if (btnReset) btnReset.addEventListener('click', function () {
      shareEdited = false;
      var ta = $('shareText');
      if (ta) ta.value = shareText(shareMode);
      toast('已恢复推荐文案');
    });
  }

  function bindResize() {
    window.addEventListener('resize', function () {
      var mobile = isMobileView();
      if (mobile !== barMobile) {
        /* 只是在「桌面 / 手机」之间换排布：步骤保持在原处，不清空用户已选状态 */
        document.body.classList.toggle('nav-steps-on', mobile);
        $('navStepNav').hidden = !mobile;
        if (!mobile) $('btnLocTools').textContent = '位置不对？手动改位置';
        renderStepBar();
        setStep(currentStep, true);
      }
      refreshMobileLayout();
    });
  }

  function renderAll() {
    renderLoc(); renderChoices(); renderHosp(); renderRouteOverview();
    renderMap(); renderGuidePhotos(); renderGuideMap(); renderRoute(); renderFlow(); renderTabs(); renderShare();
    renderPick();
    refreshMobileLayout();
  }

  /* ==========================================================
     真实医院加载
     ========================================================== */
  function loadRealHospitals() {
    if (!window.NavMap || !window.NavMap.webKey()) return;
    var token = ++hospSeq;
    var adcode = state.cityAdcode || (state.locInfo && state.locInfo.adcode) || '';
    window.NavMap.hospitals({ lat: state.origin.lat, lng: state.origin.lng, adcode: adcode,
                              cityOnly: !hasPrecise() })
      .then(function (list) {
        if (token !== hospSeq || !list || !list.length) return;
        state.hospitals = list;
        if (window.NavModule) window.NavModule.hospitals = list;  // 兼容旧约定：仍是数组
        state.dataSource = 'real';
        state.realError = '';
        state.hospital = null;
        var sit = byId(NAV_SITUATIONS, state.situation);
        var sorted = sit ? evaluate(sit) : list.map(function (h) { return { h: h }; });
        state.hospital = sorted.length ? sorted[0].h.id : list[0].id;
        renderAll();
        updateRoute();
      })
      .catch(function (e) {
        if (token !== hospSeq) return;
        state.realError = e.message;
        renderAll();
      });
  }

  /* ==========================================================
     交互
     ========================================================== */
  function setOrigin(o, mode, label, info) {
    state.origin = { lat: o.lat, lng: o.lng };
    state.originLabel = label || o.name;
    state.locMode = mode;
    if (info) state.locInfo = info;
    renderAll();
    updateRoute();
  }
  function setSituation(id) {
    if (!byId(NAV_SITUATIONS, id)) return;
    state.situation = id;
    var sit = byId(NAV_SITUATIONS, id);
    state.flow = sit.flow;
    var list = evaluate(sit);
    var first = state.dataSource === 'real' ? list.slice(0, 2) : list.filter(function (r) { return r.full; }).slice(0, 2);
    if (state.hospital && !first.some(function (r) { return r.h.id === state.hospital; })) state.hospital = null;
    if (!state.hospital && list.length) state.hospital = list[0].h.id;
    state.tab = 'guide';
    renderAll();
    updateRoute();
  }
  function setHospital(id) {
    state.hospital = id;
    state.tab = 'guide';
    renderAll();
    updateRoute();
  }
  function setTravel(v) {
    if (!byId(TRAVELS, v)) return;
    state.travel = v;
    $('travelSel').value = v;
    renderAll();
    updateRoute();
  }
  function setTab(k) { state.tab = k; renderTabs(); }

  /* 地址输入：精确到街道 / 小区 / 路口 */
  function searchAddress() {
    var q = $('addrInput').value.trim();
    var tips = $('addrTips');
    if (!q) { toast('先写个地址、小区或路口名'); return; }
    if (!window.NavLocation || !window.NavLocation.suggest || !window.NavMap.webKey()) {
      tips.hidden = false;
      tips.innerHTML = '<div class="nav-addr-tip is-msg">离线模式下不能检索地址；配置地图 Key 后可用。</div>';
      return;
    }
    tips.hidden = false;
    tips.innerHTML = '<div class="nav-addr-tip is-msg">正在查找…</div>';
    window.NavLocation.suggest(q, state.locInfo && state.locInfo.adcode || state.cityName)
      .then(function (list) {
        if (!list.length) {
          tips.innerHTML = '<div class="nav-addr-tip is-msg">没找到这个地点，换个说法试试，例如「市民中心」「XX 小区」。</div>';
          return;
        }
        tips.innerHTML = list.map(function (t, i) {
          return '<button type="button" class="nav-addr-tip" data-addr="' + i + '">' +
                 '<b>' + esc(t.name) + '</b><span>' + esc(t.district) + '</span></button>';
        }).join('');
        tips._list = list;
      }).catch(function (e) {
        tips.innerHTML = '<div class="nav-addr-tip is-msg">地址检索没连上（' + esc(e.message) + '），可以直接选上面的所在区。</div>';
      });
  }

  $('originSel').innerHTML = '<option value="">正在获取所在区…</option>';
  var districtSeq = 0;
  function loadDistricts(adcode, city) {
    if (!window.NavMap || !window.NavMap.districts || !adcode) return;
    var token = ++districtSeq;
    window.NavMap.districts(adcode).then(function (list) {
      if (token !== districtSeq || !list.length) return;
      state.districts = list;
      state.cityAdcode = adcode;
      var cur = state.locInfo && state.locInfo.district || '';
      $('originSel').innerHTML = '<option value="">选择所在区…</option>' + list.map(function (d) {
        return '<option value="' + esc(d.adcode) + '"' + (d.name === cur ? ' selected' : '') + '>' + esc(d.name) + '</option>';
      }).join('');
      renderPick();
    }).catch(function () {
      $('originSel').innerHTML = '<option value="">区列表暂不可用，请用下方地址输入</option>';
      renderPick();
    });
  }
  $('originSel').addEventListener('change', function () {
    var code = this.value;
    var d = state.districts.filter(function (x) { return x.adcode === code; })[0];
    if (d) window.NavLocation.setByDistrict(d, state.locInfo && state.locInfo.city || state.cityName);
  });
  $('travelSel').addEventListener('change', function () { setTravel(this.value); });
  $('choiceGrid').addEventListener('click', function (e) {
    var b = e.target.closest('[data-sit]'); if (b) setSituation(b.getAttribute('data-sit'));
  });
  $('hospList').addEventListener('click', function (e) {
    var d = e.target.closest ? e.target.closest('[data-district]') : null;
    if (d) {
      var code = d.getAttribute('data-district');
      var pick = (state.districts || []).filter(function (x) { return x.adcode === code; })[0];
      if (pick && window.NavLocation) {
        window.NavLocation.setByDistrict(pick, (state.locInfo && state.locInfo.city) || state.cityName);
        toast('已按「' + pick.name + '」显示附近医院');
      }
      return;
    }
    var b = e.target.closest('[data-pick]'); if (b) setHospital(b.getAttribute('data-pick'));
  });
  $('routeOverview').addEventListener('click', function (e) {
    var b = e.target.closest('[data-travel]'); if (b) setTravel(b.getAttribute('data-travel'));
  });
  $('flowList').addEventListener('click', function (e) {
    var b = e.target.closest('[data-step]'); if (!b) return;
    var k = flowKey() + ':' + b.getAttribute('data-step');
    state.checked[k] = !state.checked[k];
    renderFlow(); renderShare();
  });
  ['emergency', 'outpatient', 'inpatient'].forEach(function (k) {
    var btn = $('btnFlow' + k.charAt(0).toUpperCase() + k.slice(1));
    if (btn) btn.addEventListener('click', function () { state.flow = k; renderFlow(); renderShare(); });
  });
  $('navTabs').addEventListener('click', function (e) {
    var b = e.target.closest('[data-tab]'); if (b) setTab(b.getAttribute('data-tab'));
  });
  $('btnFlowJump').addEventListener('click', function () {
    setTab('flow');
    if (document.body.classList.contains('nav-steps-on')) setStep(4);
  });
  $('btnGuideExpand').addEventListener('click', openBigMap);
  $('guidePhotos').addEventListener('click', function (e) {
    var btn = e.target.closest ? e.target.closest('.nav-photo-item') : null;
    if (!btn) return;
    var h = byId(state.hospitals, state.hospital);
    if (!h) return;
    var list = state.photos[h.id] || [];
    var u = list[Number(btn.getAttribute('data-photo'))];
    if (!u) return;
    $('photoBigImg').src = u;
    $('photoCap').textContent = h.name + ' · 照片来自地图服务 POI 收录';
    $('photoBig').hidden = false;
    document.body.style.overflow = 'hidden';
  });
  $('btnPhotoClose').addEventListener('click', closePhoto);
  $('photoBig').addEventListener('click', function (e) { if (e.target === this) closePhoto(); });
  $('btnMapExpand').addEventListener('click', openBigMap);
  /* 手机端浮动「地图」按钮：任何一步都能打开完整地图 */
  var fab = $('btnMapFab');
  if (fab) fab.addEventListener('click', openBigMap);
  $('btnMapClose').addEventListener('click', closeBigMap);
  $('mapBig').addEventListener('click', function (e) { if (e.target === this) closeBigMap(); });
  $('btnZoomIn').addEventListener('click', function () { stepZoom(1); });
  $('btnZoomOut').addEventListener('click', function () { stepZoom(-1); });
  $('btnZoomReset').addEventListener('click', resetBigZoom);
  $('btnAddrSearch').addEventListener('click', searchAddress);
  $('addrInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); searchAddress(); } });
  $('addrTips').addEventListener('click', function (e) {
    var b = e.target.closest('[data-addr]'); if (!b) return;
    var tip = this._list && this._list[+b.getAttribute('data-addr')];
    if (!tip) return;
    window.NavLocation.setByTip(tip);
    this.hidden = true;
    toast('已按这个地址重新计算，附近医院也更新了');
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (!$('photoBig').hidden) closePhoto();
    else if (!$('mapBig').hidden) closeBigMap();
  });
  $('btnLocBarRefresh').addEventListener('click', function () { $('btnLocate').click(); });
  $('btnLocate').addEventListener('click', function () {
    state.userLocated = true;
    var btn = this, html = btn.innerHTML, settled = false;
    btn.disabled = true; btn.textContent = '定位中…';
    state.locating = true; renderLoc();

    // IP 结果一到（约 300ms）就恢复状态；600ms 兜底。不再让用户盯着等 6 秒
    function finishPrompt() {
      if (settled) return;
      settled = true;
      btn.disabled = false; btn.innerHTML = html;
      state.locating = false; renderLoc();
    }
    setTimeout(finishPrompt, 600);

    var cur = window.NavLocation.current();
    var hasPrecise = cur && cur.mode !== 'fail' && cur.locationLevel !== 'city';

    // ① 立即给可见结果：IP 城市级 <300ms；已有精确位置时不覆盖它
    if (!hasPrecise) {
      window.NavLocation.ipLocate().catch(function () {}).then(function () {
        renderLoc(); finishPrompt();
      });
    }

    // ② 后台尝试浏览器精确定位，成功自动升级到街道级；失败不再重复等一次 IP
    window.NavLocation.locate({ skipIpFallback: true }).then(function (loc) {
      if (loc && loc.locationLevel === 'address' && !loc.degraded) {
        toast('已定位到街道，附近医院与路线都更新好了');
      }
      renderLoc();
    }).catch(function () { renderLoc(); });

    // ③ 后台持续监听（用户手势下可触发授权；真机 WiFi 定位可能要几十秒）
    window.NavLocation.permissionState().then(function (perm) {
      if (perm !== 'denied') return window.NavLocation.watchPrecise();
    }).catch(function () {});
  });
  $('btnForget').addEventListener('click', function () {
    window.NavLocation.forget();
    this.hidden = true;
    toast('已清除本机记住的位置，下次打开会重新定位');
  });
  $('btnLocWrong').addEventListener('click', function () {
    // 设备给的 WiFi/IP 混合定位可能偏几公里，用户可以一键推翻
    window.NavLocation.forget();
    state.locInfo = null;
    window.NavLocation.ipLocate({ force: true }).catch(function () {});
    toast('已清除这个偏差位置。请选所在区、输入地址，或用手机定位');
    var a = $('addrInput'); if (a) a.focus();
  });
  $('btnCopyPhone').addEventListener('click', function () {
    var b = phoneBase();
    if (!b) { toast('先运行「启动手机访问.bat」再刷新本页'); return; }
    copyText(b, '已复制手机访问网址，发到手机打开即可');
  });
  $('btnCopyMyLoc').addEventListener('click', function () {
    // 用页面实际采用的位置（state.locInfo），而不是可能被迟到的 IP 结果覆盖的 current
    var c = state.locInfo && state.locInfo.lat != null
      ? state.locInfo : window.NavLocation.current();
    if (!c || !hasPrecise()) { toast('先拿到精确位置，再复制带坐标的链接'); return; }
    var base = phoneBase() || onlineUrl();
    var u;
    try { u = new URL(base); } catch (e) { u = new URL(location.href); u.search = ''; }
    u.searchParams.set('lat', c.lat.toFixed(6));
    u.searchParams.set('lng', c.lng.toFixed(6));
    u.searchParams.set('label', c.shortLabel || c.address || '我的位置');
    copyText(u.toString(), '已复制带位置的链接，在另一台设备打开即可');
  });
  $('btnCopy').addEventListener('click', function () {
    var ta = $('shareText');
    /* 复制文本框里现在的文字（可能是用户改过的），不再重新生成覆盖 */
    var text = ta && ta.value.trim() ? ta.value : shareText();
    function fallback() {
      ta.focus(); ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
      toast(ok ? '已复制，发给家人就行' : '已经选中文字，长按或按 Ctrl+C 就能复制');
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('已复制，发给家人就行'); }).catch(fallback);
    } else fallback();
  });

  /* ---------- URL 参数 ---------- */
  function readParams() {
    var raw = location.search.replace(/^\?/, '') || '';
    var out = {};
    raw.split('&').forEach(function (kv) {
      var p = kv.split('=');
      if (p[0]) out[decodeURIComponent(p[0])] = decodeURIComponent(p[1] || '');
    });
    return out;
  }
  var params = readParams();
  /* 链接里带了坐标（比如手机「复制带我位置的链接」发到电脑打开），这个位置的优先级最高：
     不能再被本机上次记住的位置覆盖，也不该再跑一遍 IP 定位——那正是「链接是南山、打开变福田」的原因。 */
  var hasUrlLoc = !!(params.lat && params.lng && !isNaN(+params.lat) && !isNaN(+params.lng));
  if (params.offline === '1') {
    if (window.NavMap) window.NavMap.configure({ provider: 'offline' });
    if (window.NavLocation) window.NavLocation.configure({ provider: 'offline' });
  }
  if (window.NavMap && window.NavMap.webKey() && window.NavLocation) {
    window.NavLocation.configure({ amapKey: window.NavMap.webKey() });
  }

  setOrigin(NAV_CITY.origins[0], 'demo');

  /* 医院名单现在按「当前真实坐标」从地图 place/around 实时拉取，全国通用。
     早期「演示数据只在杭州」的远距离回落会把用户的真实坐标偷偷换成杭州假起点，
     再算出看似合理的假距离 —— 必须去掉，否则就是在骗用户。 */
  /* 粗略定位吸附：设备给的是 WiFi/IP 混合定位（误差几公里）时，落到最近的行政区中心。
     这样「获取我的精确位置」在笔记本上也有可用结果，而不是把某栋楼当用户家。 */
  function nearestDistrict(lat, lng) {
    var best = null, bestKm = Infinity;
    (state.districts || []).forEach(function (d) {
      var ll = String(d.center || '').split(',');
      var dlng = parseFloat(ll[0]), dlat = parseFloat(ll[1]);
      if (!isFinite(dlat) || !isFinite(dlng)) return;
      var km = haversineKm(lat, lng, dlat, dlng);
      if (km < bestKm) { bestKm = km; best = d; }
    });
    return best;
  }
  function haversineKm(a1, o1, a2, o2) {
    var R = 6371, rad = Math.PI / 180;
    var dLat = (a2 - a1) * rad, dLng = (o2 - o1) * rad;
    var x = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(a1 * rad) * Math.cos(a2 * rad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.sqrt(x));
  }

  function applyLocation(loc) {
    // 已有精确位置时，不被随后返回的城市级 IP 结果覆盖
    if (state.locInfo && (state.locInfo.locationLevel === 'address' ||
        state.locInfo.locationLevel === 'district') && loc.locationLevel === 'city') return;
    var mode = loc.mode === 'fail' ? 'fail' : loc.mode;
    state.farNote = '';
    // 粗略 GPS（>2km）先吸附到最近的区，再算医院与距离
    if (loc.mode === 'gps' && loc.accuracy != null && loc.accuracy > GPS_MAX_ACCURACY_M &&
        state.districts && state.districts.length) {
      var near = nearestDistrict(loc.lat, loc.lng);
      if (near) {
        window.NavLocation.setByDistrict(near, loc.city || state.cityName,
          '设备只给到约 ±' + (Math.round(loc.accuracy / 100) / 10) + ' 公里的粗略位置，已按最近的「' +
          near.name + '」匹配医院。不对的话，直接在上面换一个区或输入小区名。');
        return;
      }
    }
    var compute = { lat: loc.lat, lng: loc.lng };
    var label = loc.shortLabel;
    if (loc.city) state.cityName = [loc.province, loc.city].filter(Boolean).join(' · ') || state.cityName;
    setOrigin(compute, mode, label, loc);
    if (loc.adcode && loc.adcode !== state.cityAdcode &&
        (loc.locationLevel === 'city' || loc.source === 'amap-ip' || !state.cityAdcode)) {
      state.cityAdcode = loc.adcode;
      loadDistricts(loc.adcode, loc.city);
    }
    loadRealHospitals();
  }
  window.NavLocation.onChange(applyLocation);

  if (hasUrlLoc) {
    window.NavLocation.setManual(+params.lat, +params.lng, params.label || '链接带入的位置');
  }
  if (params.situation) setSituation(params.situation);
  if (params.hospital) { state.hospital = params.hospital; }
  if (params.tab) setTab(params.tab);
  renderAll();

  /* 手势、分步导航、尺寸变化监听 */
  bindMiniGestures();
  initSteps();
  bindPick();
  initMapCollapse();
  bindResize();
  if (params.tab === 'flow') setStep(4, true);
  /* 支持 ?step=3 直达某一步：家里人转发链接时可以直接落在「该去哪一家」 */
  if (params.step) setStep(+params.step, true);
  /* 支持 ?sheet=<医院id> 或 ?sheet=cur 直接展开某家医院的详情（转发「就是这家」用得上） */
  if (params.sheet) {
    setTimeout(function () {
      var want = params.sheet === 'cur' ? state.hospital : params.sheet;
      if (byId(state.hospitals, want)) { openHospSheet(want); setStep(4, true); }
    }, 500);
  }

  // 打开页面就自动做 IP 定位（不弹权限框、国内可靠），拿到真实城市后拉真实医院。
  // GPS 只在用户点「重新定位」时才请求。
  if (window.NavMap && window.NavMap.webKey() && window.NavLocation && params.offline !== '1') {
    var saved = hasUrlLoc ? null : window.NavLocation.recall();
    if (hasUrlLoc) {
      // 以链接里的坐标为准，不做 IP 定位；等 regeo 回来后会自动补地址与区列表
    } else if (saved) {
      // 第二次打开：0 秒恢复到上次选的区 / 街道，不再等任何定位
      window.NavLocation.restoreSaved();
      if (saved.adcode && saved.adcode !== state.cityAdcode) {
        state.cityAdcode = saved.adcode;
        loadDistricts(saved.adcode, saved.city);
      }
    } else {
      // 第一次打开：不到 1 秒给出真实城市，不弹权限框、不等待 GPS
      window.NavLocation.ipLocate().catch(function () { /* 断网时保持演示数据 */ });
    }
    // 后台静默持续监听精确坐标，拿到就自动升级到街道级；失败完全不打扰
    // 但链接已经带了坐标时不再监听：笔记本的 WiFi 定位会把它又盖回去（这正是「链接南山、打开福田」的第二个原因）
    if (!hasUrlLoc) {
      window.NavLocation.permissionState().then(function (perm) {
        if (perm === 'granted') return window.NavLocation.watchPrecise();
      }).catch(function () {});
    }
  }

  /* ---------- 对外接口 ---------- */
  window.NavModule = {
    location: window.NavLocation,
    map: window.NavMap,
    locate: function () { return window.NavLocation.locate(); },
    hospitals: state.hospitals,
    getHospitals: function () { return state.hospitals; },
    getDataSource: function () { return state.dataSource; },
    loadHospitals: loadRealHospitals,
    situations: NAV_SITUATIONS,
    flows: NAV_FLOWS,
    setLocation: function (lat, lng, label) { return window.NavLocation.setManual(lat, lng, label); },
    setSituation: setSituation,
    setHospital: setHospital,
    setTravel: setTravel,
    setTab: setTab,
    openMap: openBigMap,
    setStep: setStep,
    getStep: function () { return currentStep; },
    isMobileView: isMobileView,
    receive: function (o) {
      o = o || {};
      if (o.lat != null && o.lng != null) window.NavLocation.setManual(o.lat, o.lng, o.label || '当前位置');
      if (o.originId) { var orig = byId(NAV_CITY.origins, o.originId); if (orig) setOrigin(orig, 'manual'); }
      if (o.travel) { state.travel = o.travel; $('travelSel').value = o.travel; }
      if (o.situation) setSituation(o.situation);
      if (o.hospital) state.hospital = o.hospital;
      if (o.tab) state.tab = o.tab;
      renderAll(); updateRoute();
    },
    getShareText: shareText,
    refresh: renderAll,
    getFarNote: function () { return state.farNote; },
    hasPrecise: hasPrecise,
    accuracyUsable: accuracyUsable,
    capabilities: window.NavCapability,
    refreshCaps: function () { renderHosp(); },
    forgetLocation: function () { return window.NavLocation.forget(); },
    getDistricts: function () { return state.districts; },
    setDistrict: function (adcode) {
      var d = state.districts.filter(function (x) { return x.adcode === adcode; })[0];
      if (d) return window.NavLocation.setByDistrict(d, state.cityName);
      return Promise.resolve(null);
    }
  };
})();
