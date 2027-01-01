/* 办公室聊天 – 聊天窗口 */
(function () {
  'use strict';

  var OC = window.OC;
  var CFG = window.OC_CONFIG || {};
  var POLL = Math.max(2000, CFG.pollMs || 4000);
  var PAGE = 50;
  var MAX_ATTACH = 5;
  var MAX_FILES = 4;
  var MAX_BYTES = 10 * 1024 * 1024;

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function noop() {}

  var demo = (window.self === window.top) || !window.TrelloPowerUp || /[?&]demo=1\b/.test(location.search);
  var t = null;

  var S = {
    key: null, cred: null, me: null, card: null,
    msgs: [], byId: {}, pending: [], seq: 0,
    lastRead: null, firstUnreadId: null, savedRead: null, savedAt: 0,
    members: [], byUser: {}, people: {},
    cards: null, cardsAt: 0, cardsLoading: null,
    attached: [], files: [],
    pollTimer: null, fails: 0, ticks: 0, stopped: true,
    oldestReached: true, loadingMore: false,
    unseen: 0, sound: true, status: '',
    pickerMode: null, pickerItems: [], pickerIdx: 0,
    signoutArmed: false
  };
  var avatarOk = {};
  var imgCache = {};

  /* ---------- 画面切换 ---------- */

  var SCREENS = ['loading', 'setup', 'auth', 'error', 'chat'];
  function show(name) {
    SCREENS.forEach(function (n) { $('screen-' + n).hidden = (n !== name); });
  }

  function showError(title, text, opts) {
    opts = opts || {};
    stopPolling();
    $('error-title').textContent = title;
    $('error-text').textContent = text;
    $('error-reauth').hidden = !opts.reauth;
    show('error');
  }

  function showAuth(note) {
    stopPolling();
    var n = $('auth-note');
    n.hidden = !note;
    n.textContent = note || '';
    $('auth-manual-link').href = OC.authorizeUrl(S.key, false);
    $('auth-origin-hint').textContent =
      '给管理员：如果授权弹窗里提示网址（return_url）不被允许，请到 Power-Up 管理页的 Trello Auth 一页，把 ' +
      location.origin + ' 加进 Allowed origins。';
    show('auth');
  }

  function describe(err) {
    if (!err) return '未知错误。';
    if (err.status === 0) return '连不上 Trello，请检查网络。';
    if (err.status === 401) return 'Trello 不接受这次授权（401）。';
    if (err.status === 404) return 'Trello 说找不到（404）。';
    if (err.status === 429) return '请求太频繁，Trello 要求稍后再试（429）。';
    if (err.status === 413) return '图片太大，Trello 不收。';
    return 'Trello 返回了错误 ' + err.status + '。';
  }

  /* ---------- 启动 ---------- */

  function boot() {
    if (demo) { startDemo(); return; }
    if (!t) {
      try { t = window.TrelloPowerUp.iframe(); } catch (e) {
        showError('没能连上 Trello', '插件初始化失败。请刷新 Trello 页面后再点“聊天”。');
        $('error-retry').hidden = true;
        return;
      }
    }
    show('loading');
    OC.getAppKey(t).then(function (key) {
      if (!key) { show('setup'); $('setup-key').focus(); return null; }
      S.key = key;
      return OC.getToken(t).then(function (token) {
        if (!token) { showAuth(''); return null; }
        return connect({ key: key, token: token });
      });
    }).catch(function () {
      showError('出了点问题', '读取设置失败。请点重试。');
    });
  }

  function tget(key) {
    try {
      return Promise.resolve(t.get('member', 'private', key, null)).catch(function () { return null; });
    } catch (e) { return Promise.resolve(null); }
  }

  function connect(cred) {
    S.cred = cred;
    show('loading');
    var stage = 'me';
    return OC.api.me(cred).then(function (me) {
      S.me = me;
      S.people[me.id] = me;
      stage = 'card';
      return OC.api.chatCard(cred, CFG.chatListId);
    }).then(function (card) {
      if (!card) throw new OC.ApiError(-1, 'nocard');
      S.card = card;
      stage = 'msgs';
      return Promise.all([tget('ocLastRead'), OC.api.comments(cred, card.id, { limit: PAGE })]);
    }).then(function (r) {
      S.lastRead = r[0] ? (Date.parse(r[0]) || null) : null;
      resetMsgs();
      reconcile(r[1] || []);
      S.oldestReached = (r[1] || []).length < PAGE;
      computeFirstUnread();
      enterChat();
    }).catch(function (err) { connectFailed(err, stage); });
  }

  function connectFailed(err, stage) {
    var st = err && err.status;
    if (stage === 'me' && st === 401) {
      OC.clearToken(t).then(function () { showAuth('授权已失效，请重新授权一次。'); });
      return;
    }
    if (stage === 'card' && st === -1) {
      showError('“群聊”列里没有卡片',
        '请管理员在“办公室聊天”看板的“群聊”列新建一张卡片，然后点重试。');
      return;
    }
    if (stage !== 'me' && (st === 401 || st === 403 || st === 404)) {
      showError('你还没有被加进“办公室聊天”看板',
        '请管理员在 Trello 打开“办公室聊天”看板，把你加为成员，然后点重试。', { reauth: true });
      return;
    }
    showError('没连上', describe(err) + ' 请点重试。', { reauth: st !== 0 });
  }

  function enterChat() {
    show('chat');
    $('open-card').href = S.card.shortUrl || '#';
    render({ bottom: true });
    startPolling();
    loadMembers();
    setStatus('');
    $('input').focus();
    markRead();
  }

  /* ---------- 消息数据 ---------- */

  function resetMsgs() {
    S.msgs = []; S.byId = {}; S.pending = []; S.firstUnreadId = null; S.unseen = 0;
  }

  function toMsg(a) {
    var mc = a.memberCreator || null;
    var authorId = a.idMemberCreator || (mc && mc.id) || '';
    if (mc && authorId) S.people[authorId] = mc;
    if (!mc) mc = S.people[authorId] || null;
    var d = a.data || {};
    return {
      id: a.id,
      text: String(d.text == null ? '' : d.text),
      date: Date.parse(a.date) || Date.now(),
      iso: a.date,
      authorId: authorId,
      author: mc || { fullName: '（未知成员）' },
      edited: !!d.dateLastEdited
    };
  }

  function sortMsgs() {
    S.msgs.sort(function (a, b) { return a.date - b.date || (a.id < b.id ? -1 : 1); });
  }

  // 用最新的一页评论更新本地：新增、被改过的、在 Trello 里被删掉的。
  function reconcile(actions) {
    var fresh = [];
    var seen = {};
    var oldest = Infinity;
    var changed = false;
    var now = Date.now();

    actions.forEach(function (a) {
      if (!a || !a.id || (a.type && a.type !== 'commentCard')) return;
      var m = toMsg(a);
      seen[m.id] = true;
      if (m.date < oldest) oldest = m.date;
      var ex = S.byId[m.id];
      if (!ex) {
        S.byId[m.id] = m; S.msgs.push(m); fresh.push(m); changed = true;
      } else if (ex.text !== m.text || ex.edited !== m.edited) {
        ex.text = m.text; ex.edited = m.edited; changed = true;
      }
    });

    var before = S.msgs.length;
    S.msgs = S.msgs.filter(function (m) {
      if (seen[m.id]) return true;
      if (m.localAt && now - m.localAt < 15000) return true; // 刚发出的，Trello 可能还没列出来
      var inWindow = actions.length === 0 || m.date >= oldest;
      if (inWindow) { delete S.byId[m.id]; return false; }
      return true;
    });
    if (S.msgs.length !== before) changed = true;
    sortMsgs();
    return { changed: changed, fresh: fresh };
  }

  function computeFirstUnread() {
    S.firstUnreadId = null;
    if (!S.lastRead || !S.me) return;
    for (var i = 0; i < S.msgs.length; i++) {
      var m = S.msgs[i];
      if (m.date > S.lastRead && m.authorId !== S.me.id) { S.firstUnreadId = m.id; return; }
    }
  }

  function isMine(m) { return !!S.me && m.authorId === S.me.id; }

  /* ---------- 显示 ---------- */

  function nearBottom() {
    var b = $('msgs');
    return b.scrollHeight - b.scrollTop - b.clientHeight < 70;
  }

  function avatarEl(member, id) {
    var a = el('div', 'avatar', OC.initialsOf(member));
    a.style.background = OC.colorFor(id);
    var src = OC.avatarSrc(member);
    if (src) {
      var img = new Image();
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      if (avatarOk[src]) { a.textContent = ''; a.appendChild(img); }
      else img.onload = function () { avatarOk[src] = true; a.textContent = ''; a.appendChild(img); };
      img.src = src;
    }
    return a;
  }

  // 取回并缓存一张 Trello 附件图片。取不到时记为失败，改成显示一个可以点开的链接。
  function loadImage(url) {
    var c = imgCache[url];
    if (c) return c.promise || Promise.resolve(c);
    c = imgCache[url] = { state: 'loading', src: null, promise: null };
    c.promise = OC.api.fetchImage(S.cred, url).then(function (blob) {
      if (!blob || !/^image\//.test(blob.type) || blob.size > 2 * MAX_BYTES) throw new Error('bad');
      c.src = URL.createObjectURL(blob);
      c.state = 'ok';
      return c;
    }).catch(function () { c.state = 'failed'; return c; });
    return c.promise;
  }

  function picEl(src, label) {
    var img = new Image();
    img.className = 'pic';
    img.alt = label || '';
    var stick = nearBottom();
    img.onload = function () {
      if (stick) { var b = $('msgs'); b.scrollTop = b.scrollHeight; }
    };
    img.src = src;
    return img;
  }

  function imageEl(seg) {
    var a = el('a', 'imgwrap');
    a.href = seg.url.replace(/^https:\/\/api\.trello\.com\/1\//, 'https://trello.com/1/');
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.title = seg.label + '（点开看原图）';

    function asImg(src) { a.textContent = ''; a.className = 'imgwrap'; a.appendChild(picEl(src, seg.label)); }
    function asLink() { a.textContent = '🖼 ' + seg.label + '（点开看）'; a.className = 'chip piclink'; }

    var c = imgCache[seg.url];
    if (c && c.state === 'ok') asImg(c.src);
    else if (demo || (c && c.state === 'failed')) asLink();
    else {
      a.appendChild(el('span', 'picwait', '🖼 ' + seg.label + ' …'));
      loadImage(seg.url).then(function (r) {
        if (!a.isConnected) return;
        if (r.state === 'ok') asImg(r.src); else asLink();
      });
    }
    return a;
  }

  function fillBubble(b, text) {
    var segs = OC.parse(text);
    // 图片单独占一行，前后多余的换行去掉
    segs.forEach(function (s, i) {
      if (s.type !== 'image') return;
      var p = segs[i - 1], n = segs[i + 1];
      if (p && p.type === 'text') p.text = p.text.replace(/\s+$/, '');
      if (n && n.type === 'text') n.text = n.text.replace(/^\s+/, '');
    });
    segs.forEach(function (s) {
      var a;
      if (s.type === 'text') {
        if (s.text) b.appendChild(document.createTextNode(s.text));
      } else if (s.type === 'image') {
        b.appendChild(imageEl(s));
      } else if (s.type === 'card' || s.type === 'link') {
        a = el('a', s.type === 'card' ? 'chip' : null, s.label);
        a.href = s.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        if (s.type === 'card') a.title = s.label + '（点开卡片）';
        b.appendChild(a);
      } else if (s.type === 'mention') {
        var mm = S.byUser[s.username.toLowerCase()];
        b.appendChild(el('span', 'mention', '@' + (mm ? mm.fullName : s.username)));
      }
    });
  }

  function buildRow(m, cont) {
    var mine = isMine(m) || !!m.pending;
    var row = el('div', 'msg' + (mine ? ' mine' : '') + (cont ? ' cont' : '') +
      (m.pending ? ' pending' : '') + (m.failed ? ' failed' : ''));
    row.appendChild(avatarEl(m.author, m.authorId));
    var body = el('div', 'body');
    if (!cont) {
      var name = mine ? '' : ((m.author && m.author.fullName) || '');
      body.appendChild(el('div', 'meta', (name ? name + '  ' : '') + OC.hm(m.date)));
    }
    var bubble = el('div', 'bubble');
    bubble.title = OC.hm(m.date);
    fillBubble(bubble, m.text);
    // 还在上传的图片（或演示模式里的图片）直接用本机的预览
    (m.localImages || []).forEach(function (li) {
      var w = el('span', 'imgwrap');
      w.appendChild(picEl(li.src, li.name));
      bubble.appendChild(w);
    });
    if (m.pending && !m.failed && m.files && m.files.length) {
      bubble.appendChild(el('span', 'edited', '正在上传…'));
    }
    if (m.edited) bubble.appendChild(el('span', 'edited', '已编辑'));
    body.appendChild(bubble);
    if (m.failed) {
      var f = el('div', 'fail', '没发出去：' + (m.err || ''));
      var again = el('button', null, '重发');
      again.addEventListener('click', function () { deliver(m); });
      var drop = el('button', null, '不发了');
      drop.addEventListener('click', function () {
        S.pending = S.pending.filter(function (x) { return x !== m; });
        render({});
      });
      f.appendChild(again); f.appendChild(drop);
      body.appendChild(f);
    }
    row.appendChild(body);
    return row;
  }

  function render(opts) {
    opts = opts || {};
    var box = $('msgs');
    var stick = opts.bottom || nearBottom();
    var prevH = box.scrollHeight;
    var prevTop = box.scrollTop;
    var frag = document.createDocumentFragment();

    if (!S.oldestReached && S.msgs.length) {
      var more = el('button', 'more', S.loadingMore ? '正在加载…' : '加载更早的消息');
      more.disabled = S.loadingMore;
      more.addEventListener('click', loadMore);
      frag.appendChild(more);
    }

    var all = S.msgs.concat(S.pending);
    if (!all.length) frag.appendChild(el('div', 'empty', '还没有消息，发第一条吧。'));

    var lastDay = null, prev = null;
    all.forEach(function (m) {
      var broke = false;
      var day = OC.dayKey(m.date);
      if (day !== lastDay) {
        frag.appendChild(el('div', 'sep', OC.dayLabel(m.date)));
        lastDay = day; broke = true;
      }
      if (m.id === S.firstUnreadId) {
        frag.appendChild(el('div', 'sep unread', '以下是新消息'));
        broke = true;
      }
      var cont = !broke && prev && prev.authorId === m.authorId &&
        !prev.failed && (m.date - prev.date) < 3 * 60 * 1000;
      frag.appendChild(buildRow(m, cont));
      prev = m;
    });

    box.textContent = '';
    box.appendChild(frag);

    if (stick) box.scrollTop = box.scrollHeight;
    else if (opts.keepFromTop) box.scrollTop = box.scrollHeight - prevH + prevTop;
    else box.scrollTop = prevTop;

    updatePill();
  }

  function updatePill() {
    var p = $('newpill');
    if (S.unseen > 0 && !nearBottom()) {
      p.textContent = S.unseen + ' 条新消息 ↓';
      p.hidden = false;
    } else {
      p.hidden = true;
      if (nearBottom()) S.unseen = 0;
    }
  }

  function setStatus(text) {
    S.status = text || '';
    var idle = S.members.length ? ('群里 ' + S.members.length + ' 人') : '';
    $('status').textContent = S.status || idle;
  }

  /* ---------- 已读 ---------- */

  function markRead() {
    if (demo || !t || document.hidden || !S.msgs.length) return;
    if (!nearBottom()) return;
    var newest = S.msgs[S.msgs.length - 1];
    var now = Date.now();
    if (S.savedRead === newest.iso || now - S.savedAt < 8000) return;
    S.savedRead = newest.iso;
    S.savedAt = now;
    try {
      Promise.resolve(t.set('member', 'private', { ocLastRead: newest.iso, ocUnread: 0 })).catch(noop);
    } catch (e) { /* ignore */ }
  }

  /* ---------- 轮询 ---------- */

  function startPolling() { S.stopped = false; S.fails = 0; schedule(POLL); }
  function stopPolling() {
    S.stopped = true;
    if (S.pollTimer) clearTimeout(S.pollTimer);
    S.pollTimer = null;
  }
  function schedule(ms) {
    if (S.stopped || demo) return;
    if (S.pollTimer) clearTimeout(S.pollTimer);
    S.pollTimer = setTimeout(poll, ms);
  }

  function checkCard() {
    return OC.api.chatCard(S.cred, CFG.chatListId).then(function (card) {
      if (!card || card.id === S.card.id) return false;
      S.card = card;
      $('open-card').href = card.shortUrl || '#';
      return OC.api.comments(S.cred, card.id, { limit: PAGE }).then(function (actions) {
        resetMsgs();
        reconcile(actions || []);
        S.oldestReached = (actions || []).length < PAGE;
        render({ bottom: true });
        return true;
      });
    });
  }

  function poll() {
    if (S.stopped || demo) return;
    S.ticks++;
    var pre = (S.ticks % 75 === 0) ? checkCard() : Promise.resolve(false);
    pre.then(function (switched) {
      if (switched) return null;
      return OC.api.comments(S.cred, S.card.id, { limit: PAGE });
    }).then(function (actions) {
      S.fails = 0;
      if (S.status) setStatus('');
      if (!actions) return;
      var r = reconcile(actions);
      if (r.changed) {
        var others = r.fresh.filter(function (m) { return !isMine(m); });
        if (others.length) {
          if (!nearBottom() || document.hidden) S.unseen += others.length;
          if (S.sound) ding();
        }
        render({});
      }
      markRead();
    }).catch(function (err) {
      var st = err && err.status;
      if (st === 401) {
        stopPolling();
        OC.clearToken(t).then(function () { showAuth('授权已失效，请重新授权一次。'); });
        return;
      }
      if (st === 404) S.ticks = 74; // 卡片可能换了，下一次先重新找卡片
      S.fails++;
      setStatus(st === 429 ? 'Trello 要求稍等，马上继续…' : '连接中断，正在重试…');
    }).then(function () {
      var base = document.hidden ? Math.max(POLL, 15000) : POLL;
      var delay = S.fails ? Math.min(60000, base * Math.pow(2, Math.min(S.fails, 4))) : base;
      schedule(delay);
    });
  }

  function loadMore() {
    if (S.loadingMore || !S.msgs.length || demo) return;
    S.loadingMore = true;
    render({});
    var oldest = S.msgs[0];
    OC.api.comments(S.cred, S.card.id, { limit: PAGE, before: oldest.iso }).then(function (actions) {
      actions = actions || [];
      actions.forEach(function (a) {
        if (!a || !a.id || S.byId[a.id]) return;
        var m = toMsg(a);
        S.byId[m.id] = m; S.msgs.push(m);
      });
      sortMsgs();
      S.oldestReached = actions.length < PAGE;
      S.loadingMore = false;
      render({ keepFromTop: true });
    }).catch(function () {
      S.loadingMore = false;
      render({});
      setStatus('更早的消息没加载出来，请再点一次。');
    });
  }

  function loadMembers() {
    if (demo) return;
    OC.api.boardMembers(S.cred, CFG.chatBoardId).then(function (list) {
      S.members = list || [];
      S.byUser = {};
      S.members.forEach(function (m) {
        if (m.username) S.byUser[m.username.toLowerCase()] = m;
        if (!S.people[m.id]) S.people[m.id] = m;
      });
      setStatus(S.status);
      render({});
    }).catch(noop);
  }

  /* ---------- 发送 ---------- */

  function send() {
    var input = $('input');
    var raw = input.value.replace(/\s+$/, '');
    if (!raw.trim() && !S.attached.length && !S.files.length) return;
    var links = S.attached.map(function (c) {
      return '[' + OC.escLabel(c.name) + '](' + c.shortUrl + ')';
    }).join(' ');
    var text = links ? (raw.trim() ? links + (raw.indexOf('\n') !== -1 ? '\n' : ' ') + raw : links) : raw;
    var known = {};
    Object.keys(S.byId).forEach(function (id) { known[id] = true; });
    var files = S.files.slice();
    var p = {
      id: 'p' + (++S.seq), text: text, date: Date.now(),
      authorId: S.me.id, author: S.me, pending: true, failed: false,
      known: known, tried: false, files: files, finalText: files.length ? null : text,
      localImages: files.map(function (f) { return { name: f.name, src: f.thumb }; })
    };
    S.pending.push(p);
    input.value = '';
    S.attached = [];
    S.files = [];
    renderChips();
    autosize();
    render({ bottom: true });
    deliver(p);
  }

  // 先把图片一张张传上去（传过的不再传），再发这条消息。
  function uploadAll(p) {
    var chain = Promise.resolve();
    (p.files || []).forEach(function (f) {
      chain = chain.then(function () {
        if (f.md) return null;
        return OC.api.attach(S.cred, S.card.id, f.file, f.name).then(function (att) {
          if (!att || !att.url) throw new OC.ApiError(0, 'no-url');
          f.md = OC.imageMd(f.name, att.url);
          var seg = OC.parse(f.md)[0];
          if (seg && seg.type === 'image') imgCache[seg.url] = { state: 'ok', src: f.thumb, promise: null };
        });
      });
    });
    return chain.then(function () {
      if (p.files && p.files.length) {
        var imgs = p.files.map(function (f) { return f.md; }).join('\n');
        p.finalText = p.text ? p.text + '\n' + imgs : imgs;
      }
    });
  }

  function deliver(p) {
    p.failed = false; p.err = '';
    render({});
    if (demo) {
      setTimeout(function () {
        S.pending = S.pending.filter(function (x) { return x !== p; });
        var m = { id: 'd' + p.id, text: p.text, date: p.date, iso: new Date(p.date).toISOString(),
          authorId: S.me.id, author: S.me, edited: false, localImages: p.localImages };
        S.byId[m.id] = m; S.msgs.push(m);
        render({ bottom: true });
      }, 250);
      return;
    }
    // 重发之前先核对上一次是否其实已经发到；图片还没传完的那种情况不可能已经发到
    var pre = (p.tried && p.finalText != null) ? alreadyPosted(p) : Promise.resolve(false);
    p.tried = true;
    pre.then(function (found) {
      if (found) return null;
      return uploadAll(p).then(function () {
        return OC.api.postComment(S.cred, S.card.id, p.finalText);
      });
    }).then(function (action) {
      S.pending = S.pending.filter(function (x) { return x !== p; });
      if (action && action.id) {
        var m = S.byId[action.id];
        if (!m) {
          m = toMsg(action);
          if (!m.authorId) { m.authorId = S.me.id; m.author = S.me; }
          S.byId[m.id] = m; S.msgs.push(m); sortMsgs();
        }
        m.localAt = Date.now();
        m.viaPost = true;
      }
      render({ bottom: true });
      markRead();
    }).catch(function (err) {
      p.failed = true;
      p.err = (err && err.message === 'no-url') ? 'Trello 没有返回图片地址。' : describe(err);
      render({});
      if (err && err.status === 401) {
        stopPolling();
        OC.clearToken(t).then(function () { showAuth('授权已失效，请重新授权一次。刚才那条消息没有发出。'); });
      }
    });
  }

  // 重发之前先看一眼：上一次其实已经发到了吗？（网络在回信途中断掉时会这样）
  function alreadyPosted(p) {
    return OC.api.comments(S.cred, S.card.id, { limit: PAGE }).then(function (actions) {
      reconcile(actions || []);
      return S.msgs.some(function (m) {
        return isMine(m) && m.text === p.finalText && !m.viaPost && !(p.known && p.known[m.id]);
      });
    }).catch(function () { return false; });
  }

  function addImages(list) {
    var msg = '';
    [].forEach.call(list || [], function (file) {
      if (!OC.IMG_TYPES[file.type]) { msg = '只能发 PNG、JPG、GIF、WebP 图片。'; return; }
      if (file.size > MAX_BYTES) { msg = '图片超过 10 MB，发不了。'; return; }
      if (S.files.length >= MAX_FILES) { msg = '一条消息最多 ' + MAX_FILES + ' 张图片。'; return; }
      var name = OC.cleanFileName(file.name, file.type, new Date());
      var n = 2;
      var base = name.replace(/\.[a-z]+$/, ''), ext = name.slice(base.length);
      while (S.files.some(function (f) { return f.name === name; })) { name = base + '-' + (n++) + ext; }
      S.files.push({ file: file, name: name, thumb: URL.createObjectURL(file), md: null });
    });
    renderChips();
    setStatus(msg);
    $('input').focus();
  }

  function autosize() {
    var i = $('input');
    i.style.height = 'auto';
    i.style.height = Math.min(i.scrollHeight + 2, 110) + 'px';
  }

  function insertAtCursor(text) {
    var i = $('input');
    var s = i.selectionStart == null ? i.value.length : i.selectionStart;
    var e = i.selectionEnd == null ? i.value.length : i.selectionEnd;
    var before = i.value.slice(0, s);
    if (before && !/\s$/.test(before)) text = ' ' + text;
    i.value = before + text + i.value.slice(e);
    var pos = (before + text).length;
    i.focus();
    try { i.setSelectionRange(pos, pos); } catch (err) { /* ignore */ }
    autosize();
  }

  function renderChips() {
    var box = $('chips');
    box.textContent = '';
    S.attached.forEach(function (c) {
      var a = el('span', 'att');
      a.appendChild(el('span', null, c.name));
      var x = el('button', null, '✕');
      x.title = '去掉这张卡片';
      x.addEventListener('click', function () {
        S.attached = S.attached.filter(function (y) { return y !== c; });
        renderChips();
      });
      a.appendChild(x);
      box.appendChild(a);
    });
    S.files.forEach(function (f) {
      var a = el('span', 'att pic');
      var im = new Image();
      im.alt = '';
      im.src = f.thumb;
      a.appendChild(im);
      a.appendChild(el('span', null, f.name));
      var x = el('button', null, '✕');
      x.title = '去掉这张图片';
      x.addEventListener('click', function () {
        S.files = S.files.filter(function (y) { return y !== f; });
        try { URL.revokeObjectURL(f.thumb); } catch (e) { /* ignore */ }
        renderChips();
      });
      a.appendChild(x);
      box.appendChild(a);
    });
  }

  /* ---------- 选客户卡片、选同事 ---------- */

  function ensureCards() {
    if (S.cards && Date.now() - S.cardsAt < 5 * 60 * 1000) return Promise.resolve(S.cards);
    if (S.cardsLoading) return S.cardsLoading;
    var current = null;
    try { current = t.getContext().board || null; } catch (e) { current = null; }
    S.cardsLoading = OC.api.myBoards(S.cred).then(function (boards) {
      boards = boards || [];
      var home = null;
      boards.forEach(function (b) { if (b.id === CFG.chatBoardId) home = b; });
      var org = home ? home.idOrganization : null;
      var use = boards.filter(function (b) {
        return b.id !== CFG.chatBoardId && (!org || b.idOrganization === org);
      });
      return Promise.all(use.map(function (b) {
        return OC.api.boardCards(S.cred, b.id).then(function (cards) {
          return (cards || []).map(function (c) {
            return { id: c.id, name: String(c.name || ''), lower: String(c.name || '').toLowerCase(),
              shortUrl: c.shortUrl, board: b.name, here: b.id === current };
          });
        }).catch(function () { return []; });
      }));
    }).then(function (lists) {
      var flat = [];
      lists.forEach(function (l) { flat = flat.concat(l); });
      flat = flat.filter(function (c) { return c.shortUrl && c.name; });
      flat.sort(function (a, b) {
        if (a.here !== b.here) return a.here ? -1 : 1;
        return a.lower < b.lower ? -1 : (a.lower > b.lower ? 1 : 0);
      });
      S.cards = flat; S.cardsAt = Date.now(); S.cardsLoading = null;
      return flat;
    }).catch(function (err) { S.cardsLoading = null; throw err; });
    return S.cardsLoading;
  }

  function pickerHint(text) {
    var l = $('picker-list');
    l.textContent = '';
    l.appendChild(el('div', 'hint', text));
    S.pickerItems = [];
  }

  function openPicker(mode) {
    S.pickerMode = mode;
    $('picker').hidden = false;
    var inp = $('picker-input');
    inp.value = '';
    inp.placeholder = mode === 'card' ? '输入客户姓名（卡片上的拼音或中文）' : '输入同事姓名';
    inp.focus();
    if (mode === 'card') {
      if (S.attached.length >= MAX_ATTACH) { pickerHint('一条消息最多带 ' + MAX_ATTACH + ' 张卡片。'); return; }
      pickerHint('正在读取卡片列表…');
      ensureCards().then(function () {
        if (S.pickerMode === 'card') filterPicker();
      }).catch(function () {
        if (S.pickerMode === 'card') pickerHint('卡片列表没读出来，请关掉再试一次。');
      });
    } else {
      filterPicker();
    }
  }

  function closePicker() {
    S.pickerMode = null;
    $('picker').hidden = true;
    $('input').focus();
  }

  function filterPicker() {
    var q = $('picker-input').value.trim().toLowerCase();
    var items = [];
    if (S.pickerMode === 'card') {
      if (!S.cards) return;
      if (!q) { pickerHint('共 ' + S.cards.length + ' 张卡片。输入姓名的一部分来查找。'); return; }
      var parts = q.split(/\s+/);
      for (var i = 0; i < S.cards.length && items.length < 40; i++) {
        var c = S.cards[i];
        var ok = true;
        for (var j = 0; j < parts.length; j++) {
          if (c.lower.indexOf(parts[j]) === -1) { ok = false; break; }
        }
        if (ok) items.push(c);
      }
    } else if (S.pickerMode === 'at') {
      items = S.members.filter(function (m) {
        if (S.me && m.id === S.me.id) return false;
        return !q || ((m.fullName || '') + ' ' + (m.username || '')).toLowerCase().indexOf(q) !== -1;
      });
    }
    S.pickerItems = items;
    S.pickerIdx = 0;
    renderPickerList();
  }

  function renderPickerList() {
    var l = $('picker-list');
    l.textContent = '';
    if (!S.pickerItems.length) {
      l.appendChild(el('div', 'hint', S.pickerMode === 'at' && !S.members.length
        ? '还没读到同事名单。' : '没有找到。'));
      return;
    }
    S.pickerItems.forEach(function (it, idx) {
      var o = el('div', 'opt' + (idx === S.pickerIdx ? ' active' : ''));
      o.setAttribute('role', 'option');
      if (S.pickerMode === 'card') {
        o.appendChild(el('span', 'name', it.name));
        o.appendChild(el('span', 'sub', it.board));
      } else {
        o.appendChild(el('span', 'name', it.fullName || it.username));
        o.appendChild(el('span', 'sub', '@' + it.username));
      }
      o.addEventListener('mousedown', function (ev) { ev.preventDefault(); choose(it); });
      l.appendChild(o);
    });
    var act = l.querySelector('.opt.active');
    if (act && act.scrollIntoView) act.scrollIntoView({ block: 'nearest' });
  }

  function choose(it) {
    if (S.pickerMode === 'card') {
      var dup = S.attached.some(function (c) { return c.id === it.id; });
      if (!dup && S.attached.length < MAX_ATTACH) S.attached.push(it);
      renderChips();
      closePicker();
    } else if (S.pickerMode === 'at') {
      closePicker();
      insertAtCursor('@' + it.username + ' ');
    }
  }

  /* ---------- 提示音 ---------- */

  var actx = null;
  function ding() {
    try {
      var C = window.AudioContext || window.webkitAudioContext;
      if (!C) return;
      actx = actx || new C();
      if (actx.state === 'suspended') return; // 还没点过窗口，浏览器不让出声
      var now = actx.currentTime;
      var o = actx.createOscillator();
      var g = actx.createGain();
      o.type = 'sine';
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(0.12, now + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);
      o.connect(g); g.connect(actx.destination);
      o.start(now); o.stop(now + 0.4);
    } catch (e) { /* ignore */ }
  }
  function loadSound() {
    try { S.sound = window.localStorage.getItem('ocSound') !== 'off'; } catch (e) { S.sound = true; }
    $('btn-sound').textContent = '提示音：' + (S.sound ? '开' : '关');
  }
  function toggleSound() {
    S.sound = !S.sound;
    try { window.localStorage.setItem('ocSound', S.sound ? 'on' : 'off'); } catch (e) { /* ignore */ }
    $('btn-sound').textContent = '提示音：' + (S.sound ? '开' : '关');
    if (S.sound) {
      try {
        var C = window.AudioContext || window.webkitAudioContext;
        if (C) { actx = actx || new C(); if (actx.resume) actx.resume(); }
      } catch (e) { /* ignore */ }
      ding();
    }
  }

  /* ---------- 授权和设置的按钮 ---------- */

  function verifyAndSave(token, msgEl) {
    var cred = { key: S.key, token: token };
    return OC.api.me(cred).then(function () {
      return OC.saveToken(t, token);
    }).then(function () {
      return connect(cred);
    }).catch(function (err) {
      msgEl.hidden = false;
      msgEl.textContent = (err && err.status === 401)
        ? 'Trello 不认这次授权，请再试一次。'
        : '授权没保存成功：' + describe(err);
      $('auth-manual').hidden = false;
    });
  }

  function onAuthClick() {
    var note = $('auth-note');
    note.hidden = true;
    var btn = $('auth-go');
    btn.disabled = true;
    OC.startAuth(S.key).then(function (token) {
      btn.disabled = false;
      return verifyAndSave(token, note);
    }, function (err) {
      btn.disabled = false;
      var why = err && err.message;
      note.hidden = false;
      note.textContent = why === 'popup-blocked'
        ? '浏览器拦住了弹窗。请允许弹窗后再点一次，或用下面的手动方式。'
        : (why === 'denied'
          ? '没有拿到授权（可能点了拒绝）。可以再点一次，或用下面的手动方式。'
          : '授权窗口关掉了，没有收到结果。可以再点一次，或用下面的手动方式。');
      $('auth-manual').hidden = false;
    });
  }

  function onManualSave() {
    var inp = $('auth-manual-input');
    var v = inp.value.trim();
    var note = $('auth-note');
    if (!OC.TOKEN_RE.test(v)) {
      note.hidden = false;
      note.textContent = '这串字符不完整，请到授权页重新全部复制。';
      return;
    }
    inp.value = '';
    note.hidden = true;
    verifyAndSave(v, note);
  }

  function onSetupSave() {
    var v = $('setup-key').value.trim().toLowerCase();
    var msg = $('setup-msg');
    if (!OC.KEY_RE.test(v)) {
      msg.hidden = false;
      msg.textContent = 'API key 应该是 32 位的字母和数字。请检查有没有复制完整，或是不是复制成了 Secret。';
      return;
    }
    msg.hidden = true;
    $('setup-save').disabled = true;
    OC.saveAppKey(t, v).then(function () {
      $('setup-save').disabled = false;
      $('setup-key').value = '';
      boot();
    }).catch(function () {
      $('setup-save').disabled = false;
      msg.hidden = false;
      msg.textContent = '保存失败。请确认你在这个看板有编辑权限，然后再试。';
    });
  }

  function onSignout() {
    var b = $('btn-signout');
    if (!S.signoutArmed) {
      S.signoutArmed = true;
      b.textContent = '再点一次确认退出';
      setTimeout(function () { S.signoutArmed = false; b.textContent = '退出授权'; }, 4000);
      return;
    }
    S.signoutArmed = false;
    b.textContent = '退出授权';
    if (demo) return;
    stopPolling();
    OC.clearToken(t).then(function () { showAuth('已退出。要继续聊天，请重新授权。'); });
  }

  /* ---------- 演示模式（不在 Trello 里打开时） ---------- */

  function startDemo() {
    var now = Date.now();
    var min = 60 * 1000;
    S.me = { id: 'me', fullName: '我', username: 'me', initials: '我' };
    var zhou = { id: 'u-zhou', fullName: '助理小周', username: 'xiaozhou', initials: '周' };
    var chen = { id: 'u-chen', fullName: '助理小陈', username: 'xiaochen', initials: '陈' };
    S.members = [S.me, zhou, chen];
    S.byUser = { me: S.me, xiaozhou: zhou, xiaochen: chen };
    S.card = { id: 'demo', shortUrl: '#' };
    S.cards = [
      { id: 'c1', name: '示例客户 ZHANG San 820', lower: '示例客户 zhang san 820', shortUrl: 'https://trello.com/c/demo0001', board: '示例看板' },
      { id: 'c2', name: '示例客户 LI Si 482', lower: '示例客户 li si 482', shortUrl: 'https://trello.com/c/demo0002', board: '示例看板' }
    ];
    S.cardsAt = now + 1e12;
    var rows = [
      [zhou, -95, '早，今天有三份材料要交。'],
      [zhou, -94, '[示例客户 ZHANG San 820](https://trello.com/c/demo0001) 体检做完了，结果已经上传。'],
      [S.me, -80, '好，下午我看表格。@xiaochen 无犯罪证明到了吗？'],
      [chen, -78, '还没到，客户说下周一寄出。'],
      [chen, -12, '[示例客户 LI Si 482](https://trello.com/c/demo0002) 雇主把合同发来了，我放进文件夹了。'],
      [S.me, -5, '收到，谢谢。']
    ];
    rows.forEach(function (r, i) {
      var m = { id: 'demo' + i, text: r[2], date: now + r[1] * min, iso: new Date(now + r[1] * min).toISOString(),
        authorId: r[0].id, author: r[0], edited: false };
      S.byId[m.id] = m; S.msgs.push(m);
    });
    S.oldestReached = true;
    $('demo-banner').hidden = false;
    $('btn-signout').hidden = true;
    $('open-card').hidden = true;
    show('chat');
    setStatus('');
    render({ bottom: true });
  }

  /* ---------- 绑定事件 ---------- */

  function bind() {
    $('setup-save').addEventListener('click', onSetupSave);
    $('setup-key').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.isComposing) onSetupSave();
    });
    $('auth-go').addEventListener('click', onAuthClick);
    $('auth-manual-save').addEventListener('click', onManualSave);
    $('error-retry').addEventListener('click', boot);
    $('error-reauth').addEventListener('click', function () {
      if (!t || !S.key) { boot(); return; }
      OC.clearToken(t).then(function () { showAuth(''); });
    });

    var input = $('input');
    input.addEventListener('keydown', function (e) {
      // 用中文输入法选字时按的 Enter 不算发送
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        send();
      }
    });
    input.addEventListener('input', autosize);
    // Ctrl+V 贴截图；贴的是文字时不拦
    input.addEventListener('paste', function (e) {
      var fs = e.clipboardData && e.clipboardData.files;
      if (!fs || !fs.length) return;
      var imgs = [].filter.call(fs, function (f) { return /^image\//.test(f.type); });
      if (!imgs.length) return;
      e.preventDefault();
      addImages(imgs);
    });
    $('btn-img').addEventListener('click', function () { $('file-img').click(); });
    $('file-img').addEventListener('change', function () { addImages(this.files); this.value = ''; });
    var chat = $('screen-chat');
    chat.addEventListener('dragover', function (e) {
      var ts = (e.dataTransfer && e.dataTransfer.types) || [];
      if ([].indexOf.call(ts, 'Files') !== -1) e.preventDefault();
    });
    chat.addEventListener('drop', function (e) {
      var fs = e.dataTransfer && e.dataTransfer.files;
      if (fs && fs.length) { e.preventDefault(); addImages(fs); }
    });
    $('btn-send').addEventListener('click', function () { send(); $('input').focus(); });
    $('btn-card').addEventListener('click', function () {
      if (S.pickerMode === 'card') closePicker(); else openPicker('card');
    });
    $('btn-at').addEventListener('click', function () {
      if (S.pickerMode === 'at') closePicker(); else openPicker('at');
    });
    $('picker-close').addEventListener('click', closePicker);
    $('picker-input').addEventListener('input', filterPicker);
    $('picker-input').addEventListener('keydown', function (e) {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') { e.preventDefault(); closePicker(); return; }
      if (!S.pickerItems.length) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); S.pickerIdx = (S.pickerIdx + 1) % S.pickerItems.length; renderPickerList(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); S.pickerIdx = (S.pickerIdx - 1 + S.pickerItems.length) % S.pickerItems.length; renderPickerList(); }
      else if (e.key === 'Enter') { e.preventDefault(); choose(S.pickerItems[S.pickerIdx]); }
    });

    $('msgs').addEventListener('scroll', function () { updatePill(); markRead(); });
    $('newpill').addEventListener('click', function () {
      var b = $('msgs');
      b.scrollTop = b.scrollHeight;
      S.unseen = 0;
      updatePill();
      markRead();
    });
    $('btn-sound').addEventListener('click', toggleSound);
    $('btn-signout').addEventListener('click', onSignout);

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && !S.stopped) { schedule(300); }
    });
    // 点过窗口之后，浏览器才允许出提示音
    document.addEventListener('pointerdown', function () {
      try { if (actx && actx.state === 'suspended' && actx.resume) actx.resume(); } catch (e) { /* ignore */ }
    });
  }

  function beat() { try { window.localStorage.setItem('ocOpenAt', String(Date.now())); } catch (e) { /* ignore */ } }
  if (!demo) {
    beat();
    setInterval(beat, 2000);
    window.addEventListener('pagehide', function () {
      try { window.localStorage.removeItem('ocOpenAt'); } catch (e) { /* ignore */ }
    });
  }

  bind();
  loadSound();
  boot();

  // 测试用：让下一次检查先重新找“群聊”列最上面的卡片
  window.__oc = { recheckCard: function () { S.ticks = 74; } };
})();
