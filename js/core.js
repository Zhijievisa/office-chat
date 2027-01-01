/* 办公室聊天 – 公用部分：授权、读写 Trello、文字处理 */
(function (global) {
  'use strict';

  var CFG = global.OC_CONFIG || {};
  var API = 'https://api.trello.com/1';
  var AUTH_URL = 'https://trello.com/1/authorize';
  var TRELLO_ORIGIN = 'https://trello.com';
  var KEY_RE = /^[0-9a-f]{32}$/;
  var TOKEN_RE = /^[A-Za-z0-9_\-]{32,300}$/;

  // 先用请求头带凭证；浏览器不放行时，退回 Trello 文档里的网址参数方式。
  var authMode = 'header';
  var headerProven = false;

  function ApiError(status, message) {
    this.name = 'ApiError';
    this.status = status;
    this.message = message || '';
  }
  ApiError.prototype = Object.create(Error.prototype);

  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  /* ---------- 存在 Trello 里的小数据 ---------- */

  function safeGet(t, scope, vis, key) {
    try {
      return Promise.resolve(t.get(scope, vis, key, null)).catch(function () { return null; });
    } catch (e) {
      return Promise.resolve(null);
    }
  }

  function getAppKey(t) {
    if (KEY_RE.test(CFG.appKey || '')) return Promise.resolve(CFG.appKey);
    return safeGet(t, 'organization', 'shared', 'ocAppKey').then(function (k) {
      if (KEY_RE.test(k || '')) return k;
      return safeGet(t, 'board', 'shared', 'ocAppKey').then(function (k2) {
        return KEY_RE.test(k2 || '') ? k2 : null;
      });
    });
  }

  function saveAppKey(t, key) {
    return Promise.resolve()
      .then(function () { return t.set('organization', 'shared', 'ocAppKey', key); })
      .catch(function () { return t.set('board', 'shared', 'ocAppKey', key); });
  }

  function getToken(t) {
    return safeGet(t, 'member', 'private', 'ocCred').then(function (v) {
      return (typeof v === 'string' && TOKEN_RE.test(v)) ? v : null;
    });
  }

  function saveToken(t, token) { return Promise.resolve(t.set('member', 'private', 'ocCred', token)); }

  function clearToken(t) {
    return Promise.resolve()
      .then(function () { return t.remove('member', 'private', 'ocCred'); })
      .catch(function () {});
  }

  /* ---------- 授权 ---------- */

  function authorizeUrl(key, withReturn) {
    var q = new URLSearchParams();
    q.set('expiration', 'never');
    q.set('name', CFG.appName || 'Office Chat');
    q.set('scope', 'read,write');
    q.set('response_type', 'token');
    q.set('key', key);
    if (withReturn) {
      q.set('callback_method', 'postMessage');
      q.set('return_url', global.location.origin);
    }
    return AUTH_URL + '?' + q.toString();
  }

  // 必须在点击事件里直接调用，否则浏览器会拦截弹窗。
  function startAuth(key) {
    var w = null;
    try {
      w = global.open(authorizeUrl(key, true), 'oc_auth', 'width=560,height=720');
    } catch (e) { w = null; }
    if (!w) return Promise.reject(new ApiError(0, 'popup-blocked'));

    return new Promise(function (resolve, reject) {
      var done = false;
      var timer = null;

      function cleanup() {
        done = true;
        global.removeEventListener('message', onMsg);
        if (timer) global.clearInterval(timer);
      }

      function onMsg(ev) {
        if (done) return;
        if (ev.origin !== TRELLO_ORIGIN) return;
        if (ev.source !== w) return;
        cleanup();
        var d = ev.data;
        var token = null;
        if (typeof d === 'string') token = d;
        else if (d && typeof d.token === 'string') token = d.token;
        try { w.close(); } catch (e) { /* ignore */ }
        if (token && TOKEN_RE.test(token)) resolve(token);
        else reject(new ApiError(0, 'denied'));
      }

      global.addEventListener('message', onMsg);
      timer = global.setInterval(function () {
        var closed = false;
        try { closed = w.closed; } catch (e) { closed = true; }
        if (closed && !done) {
          // 给最后一条消息留一点到达的时间
          global.setTimeout(function () {
            if (!done) { cleanup(); reject(new ApiError(0, 'closed')); }
          }, 400);
        }
      }, 700);
    });
  }

  /* ---------- 读写 Trello ---------- */

  function request(method, path, params, cred) {
    var useHeader = authMode === 'header';
    var url = new URL(API + path);
    var init = {
      method: method,
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer'
    };
    if (useHeader) {
      init.headers.Authorization =
        'OAuth oauth_consumer_key="' + cred.key + '", oauth_token="' + cred.token + '"';
    } else {
      url.searchParams.set('key', cred.key);
      url.searchParams.set('token', cred.token);
    }
    var k;
    params = params || {};
    if (method === 'GET') {
      for (k in params) {
        if (has(params, k) && params[k] != null) url.searchParams.set(k, String(params[k]));
      }
    } else {
      // 消息正文放在请求体里，不放进网址
      var body = new URLSearchParams();
      for (k in params) {
        if (has(params, k) && params[k] != null) body.set(k, String(params[k]));
      }
      init.body = body;
    }

    return global.fetch(url.toString(), init).then(function (res) {
      if (res.ok) {
        if (useHeader) headerProven = true;
        return res.json();
      }
      return res.text().then(function (txt) {
        if (useHeader && !headerProven && method === 'GET' &&
            (res.status === 400 || res.status === 401)) {
          authMode = 'query';
          return request(method, path, params, cred);
        }
        throw new ApiError(res.status, String(txt || '').slice(0, 200));
      });
    }, function () {
      // 只有“读”会自动改用另一种方式重试；“发”不自动重试，免得发两遍。
      if (useHeader && !headerProven && method === 'GET') {
        authMode = 'query';
        return request(method, path, params, cred);
      }
      if (useHeader && method !== 'GET') authMode = 'query'; // 下一次（用户点“重发”时）换一种方式
      throw new ApiError(0, 'network');
    });
  }

  var MEMBER_FIELDS = 'fullName,username,initials,avatarUrl';

  var api = {
    me: function (cred) {
      return request('GET', '/members/me', { fields: MEMBER_FIELDS }, cred);
    },
    // “群聊”列里最上面的一张没归档的卡片
    chatCard: function (cred, listId) {
      return request('GET', '/lists/' + listId + '/cards', { fields: 'name,shortUrl,pos,closed' }, cred)
        .then(function (cards) {
          var open = (cards || []).filter(function (c) { return !c.closed; });
          open.sort(function (a, b) { return (a.pos || 0) - (b.pos || 0); });
          return open[0] || null;
        });
    },
    comments: function (cred, cardId, opts) {
      opts = opts || {};
      var p = {
        filter: 'commentCard',
        limit: opts.limit || 50,
        fields: opts.fields || 'data,date,idMemberCreator,type',
        memberCreator_fields: MEMBER_FIELDS
      };
      if (opts.slim) { p.memberCreator = 'false'; delete p.memberCreator_fields; }
      if (opts.before) p.before = opts.before;
      if (opts.since) p.since = opts.since;
      return request('GET', '/cards/' + cardId + '/actions', p, cred);
    },
    postComment: function (cred, cardId, text) {
      return request('POST', '/cards/' + cardId + '/actions/comments', { text: text }, cred);
    },
    boardMembers: function (cred, boardId) {
      return request('GET', '/boards/' + boardId + '/members', { fields: 'fullName,username,initials' }, cred);
    },
    myBoards: function (cred) {
      return request('GET', '/members/me/boards', { filter: 'open', fields: 'name,idOrganization' }, cred);
    },
    // 一次最多拿 1000 张；卡片更多的看板接着往前翻，最多翻 5 次
    boardCards: function (cred, boardId) {
      var all = [];
      var seen = {};
      var rounds = 0;
      function page(before) {
        var p = { fields: 'name,shortUrl', limit: 1000 };
        if (before) p.before = before;
        return request('GET', '/boards/' + boardId + '/cards', p, cred).then(function (cards) {
          cards = cards || [];
          var fresh = 0;
          var minId = null;
          cards.forEach(function (c) {
            if (!c || !c.id) return;
            if (!seen[c.id]) { seen[c.id] = true; all.push(c); fresh++; }
            if (minId === null || c.id < minId) minId = c.id;
          });
          rounds++;
          if (cards.length >= 1000 && fresh > 0 && rounds < 5 && minId) return page(minId);
          return all;
        });
      }
      return page(null);
    },
    // 把图片传到群聊卡片上。key 和授权放在表单正文里：不进网址，也不需要额外的请求头。
    attach: function (cred, cardId, file, name) {
      var fd = new FormData();
      fd.append('key', cred.key);
      fd.append('token', cred.token);
      fd.append('name', name);
      fd.append('mimeType', file.type || 'application/octet-stream');
      fd.append('file', file, name);
      return global.fetch(API + '/cards/' + cardId + '/attachments', {
        method: 'POST',
        body: fd,
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer'
      }).then(function (res) {
        if (res.ok) return res.json();
        return res.text().then(function (txt) {
          throw new ApiError(res.status, String(txt || '').slice(0, 200));
        });
      }, function () { throw new ApiError(0, 'network'); });
    },
    // 取回一张附件图片。只会发给 Trello 的附件地址，而且只用请求头带授权。
    fetchImage: function (cred, url) {
      if (!ATT_URL_RE.test(url)) return Promise.reject(new ApiError(0, 'not-attachment'));
      if (authMode !== 'header') return Promise.reject(new ApiError(0, 'no-header'));
      var u = url.replace(/^https:\/\/trello\.com\/1\//, 'https://api.trello.com/1/');
      return global.fetch(u, {
        headers: {
          Authorization: 'OAuth oauth_consumer_key="' + cred.key + '", oauth_token="' + cred.token + '"'
        },
        credentials: 'omit',
        referrerPolicy: 'no-referrer'
      }).then(function (res) {
        if (!res.ok) throw new ApiError(res.status, '');
        return res.blob();
      }, function () { throw new ApiError(0, 'network'); });
    }
  };

  /* ---------- 文字处理 ---------- */

  function escLabel(s) { return String(s).replace(/([\\\[\]])/g, '\\$1'); }
  function unescLabel(s) { return String(s).replace(/\\([\\\[\]])/g, '$1'); }

  var CARD_URL_RE = /^https:\/\/trello\.com\/c\/[A-Za-z0-9]+/;
  // 只认 Trello 自己的附件地址。别处的图片一律当普通链接，不自动加载。
  var ATT_URL_RE = /^https:\/\/(?:api\.)?trello\.com\/1\/cards\/[0-9a-f]{24}\/attachments\/[0-9a-f]{24}\/download\/[^\s()<>"'?#]+$/;
  var SEG_RE = /!\[((?:\\.|[^\]\\\n]){0,300})\]\((https:\/\/[^\s()<>"']{1,800})\)|\[((?:\\.|[^\]\\\n]){1,300})\]\((https:\/\/[^\s()<>"']{1,500})\)|(https?:\/\/[^\s<>"'，。；！？、（）【】《》]+)|@([A-Za-z0-9_]{2,40})/g;

  // 把一条消息拆成几段：普通文字、客户卡片、图片、链接、@某人。只产出数据，不产出 HTML。
  function parse(text) {
    text = String(text == null ? '' : text);
    var out = [];
    var last = 0;
    var m;
    SEG_RE.lastIndex = 0;

    function pushText(s) { if (s) out.push({ type: 'text', text: s }); }

    while ((m = SEG_RE.exec(text)) !== null) {
      var start = m.index;
      var end = SEG_RE.lastIndex;
      var seg = null;
      var label;

      if (m[2] !== undefined) {
        label = unescLabel(m[1] || '');
        seg = ATT_URL_RE.test(m[2])
          ? { type: 'image', label: label || '图片', url: m[2] }
          : { type: 'link', label: label || m[2], url: m[2] };
      } else if (m[4] !== undefined) {
        label = unescLabel(m[3]);
        seg = CARD_URL_RE.test(m[4])
          ? { type: 'card', label: label, url: m[4] }
          : { type: 'link', label: label, url: m[4] };
      } else if (m[5] !== undefined) {
        var url = m[5];
        var trimmed = url.replace(/[.,;:!?)\]]+$/, '');
        end -= (url.length - trimmed.length);
        SEG_RE.lastIndex = end;
        seg = CARD_URL_RE.test(trimmed)
          ? { type: 'card', label: trimmed.replace(/^https:\/\//, ''), url: trimmed }
          : { type: 'link', label: trimmed, url: trimmed };
      } else if (m[6] !== undefined) {
        var prev = start > 0 ? text.charAt(start - 1) : '';
        if (prev && /[A-Za-z0-9_.@]/.test(prev)) continue; // 邮箱地址里的 @ 不算
        seg = { type: 'mention', username: m[6] };
      }

      if (seg) {
        pushText(text.slice(last, start));
        out.push(seg);
        last = end;
      }
    }
    pushText(text.slice(last));
    return out;
  }

  function imageMd(name, url) {
    var u = String(url).replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\s/g, '%20');
    return '![' + escLabel(name) + '](' + u + ')';
  }

  var IMG_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

  // 给要上传的图片起一个干净的文件名。截图没有名字时用“chat-日期-时间”。
  function cleanFileName(name, type, now) {
    var ext = IMG_TYPES[type] || 'png';
    var base = String(name || '').replace(/\.[A-Za-z0-9]{1,5}$/, '');
    if (!base || /^image$/i.test(base)) {
      var d = now || new Date();
      base = 'chat-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) +
        '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
    } else {
      base = base.replace(/[^A-Za-z0-9\u4e00-\u9fff._-]+/g, '_').replace(/^[._]+|[._]+$/g, '').slice(0, 60) || 'image';
    }
    return base + '.' + ext;
  }

  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function hm(ms) { var d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function dayKey(ms) { var d = new Date(ms); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function dayLabel(ms, nowMs) {
    var now = new Date(nowMs || Date.now());
    var d = new Date(ms);
    var k = dayKey(ms);
    if (k === dayKey(now.getTime())) return '今天';
    var y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (k === dayKey(y.getTime())) return '昨天';
    var wk = '日一二三四五六'.charAt(d.getDay());
    var s = (d.getMonth() + 1) + '月' + d.getDate() + '日 周' + wk;
    return d.getFullYear() === now.getFullYear() ? s : d.getFullYear() + '年' + s;
  }

  var COLORS = ['#5b7fdb', '#d9822b', '#2f9e77', '#b25fc0', '#c9543f', '#3a97b8', '#8a7a2e', '#6d6fc9'];
  function colorFor(id) {
    var h = 0;
    id = String(id || '');
    for (var i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
    return COLORS[h % COLORS.length];
  }
  function initialsOf(member) {
    if (!member) return '?';
    if (member.initials) return String(member.initials).slice(0, 2);
    var n = String(member.fullName || member.username || '?').trim();
    return n ? n.charAt(0).toUpperCase() : '?';
  }
  function avatarSrc(member) {
    return member && member.avatarUrl ? member.avatarUrl + '/50.png' : null;
  }

  global.OC = {
    ApiError: ApiError,
    KEY_RE: KEY_RE,
    TOKEN_RE: TOKEN_RE,
    getAppKey: getAppKey,
    saveAppKey: saveAppKey,
    getToken: getToken,
    saveToken: saveToken,
    clearToken: clearToken,
    authorizeUrl: authorizeUrl,
    startAuth: startAuth,
    api: api,
    escLabel: escLabel,
    imageMd: imageMd,
    cleanFileName: cleanFileName,
    IMG_TYPES: IMG_TYPES,
    parse: parse,
    hm: hm,
    dayKey: dayKey,
    dayLabel: dayLabel,
    colorFor: colorFor,
    initialsOf: initialsOf,
    avatarSrc: avatarSrc,
    _authMode: function () { return authMode; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
