/* 办公室聊天 – 连接页：告诉 Trello 这个插件有哪些按钮 */
(function () {
  'use strict';

  if (!window.TrelloPowerUp || window.self === window.top) return;

  var OC = window.OC;
  var CFG = window.OC_CONFIG || {};

  function asset(path) { return new URL(path, window.location.href).href; }
  var ICON_FOR_DARK_BG = asset('./img/chat-white.svg');
  var ICON_FOR_LIGHT_BG = asset('./img/chat-dark.svg');
  var ICON_GRAY = asset('./img/chat-gray.svg');

  var barOpen = false;
  var latestT = null;
  var lastCheck = 0;
  var checking = false;
  var cachedCard = null;
  var cachedCardAt = 0;

  function noop() {}

  function quick(promise, ms, fallback) {
    return new Promise(function (resolve) {
      var done = false;
      var timer = setTimeout(function () { if (!done) { done = true; resolve(fallback); } }, ms);
      Promise.resolve(promise).then(function (v) {
        if (!done) { done = true; clearTimeout(timer); resolve(v); }
      }, function () {
        if (!done) { done = true; clearTimeout(timer); resolve(fallback); }
      });
    });
  }

  // 聊天窗口开着时，每 2 秒在浏览器里记一次时间；读不到时退回用按钮自己的记号。
  function chatIsOpen() {
    try {
      var v = Number(window.localStorage.getItem('ocOpenAt')) || 0;
      return Date.now() - v < 6000;
    } catch (e) { return barOpen; }
  }
  function clearBeat() { try { window.localStorage.removeItem('ocOpenAt'); } catch (e) { /* ignore */ } }

  function openChat(t) {
    if (chatIsOpen()) {
      barOpen = false;
      clearBeat();
      return t.closeBoardBar();
    }
    barOpen = true;
    return t.boardBar({
      url: './chat.html',
      height: 440,
      resizable: true,
      title: CFG.appName || '办公室聊天',
      accentColor: '#1f845a',
      callback: function () { barOpen = false; clearBeat(); }
    });
  }

  // 算一下有几条没读的（别人发的），数字变了才写回去。失败就算了，不影响按钮。
  function refreshUnread(t) {
    var now = Date.now();
    if (chatIsOpen() || checking || now - lastCheck < 30000) return;
    checking = true;
    lastCheck = now;
    var meId = null;
    try { meId = t.getContext().member; } catch (e) { meId = null; }

    Promise.all([
      OC.getAppKey(t),
      OC.getToken(t),
      Promise.resolve(t.get('member', 'private', 'ocLastRead', null)),
      Promise.resolve(t.get('member', 'private', 'ocUnread', 0))
    ]).then(function (r) {
      var key = r[0], token = r[1], lastRead = r[2], prev = Number(r[3]) || 0;
      if (!key || !token || !lastRead || !meId) return null;
      var cred = { key: key, token: token };
      var since = Date.parse(lastRead);
      if (!since) return null;
      var cardP = (cachedCard && now - cachedCardAt < 10 * 60 * 1000)
        ? Promise.resolve(cachedCard)
        : OC.api.chatCard(cred, CFG.chatListId);
      return cardP.then(function (card) {
        if (!card) return null;
        cachedCard = card; cachedCardAt = cachedCardAt || now;
        return OC.api.comments(cred, card.id, {
          limit: 30, since: lastRead, fields: 'date,idMemberCreator,type', slim: true
        });
      }).then(function (actions) {
        if (!actions) return null;
        var n = actions.filter(function (a) {
          return a && a.idMemberCreator !== meId && Date.parse(a.date) > since;
        }).length;
        if (n !== prev) return t.set('member', 'private', 'ocUnread', n);
        return null;
      });
    }).catch(noop).then(function () { checking = false; });
  }

  window.TrelloPowerUp.initialize({
    'board-buttons': function (t) {
      latestT = t;
      var base = CFG.appName ? '聊天' : 'Chat';
      return quick(t.get('member', 'private', 'ocUnread', 0), 700, 0).then(function (n) {
        n = Number(n) || 0;
        try { refreshUnread(t); } catch (e) { /* ignore */ }
        return [{
          icon: { dark: ICON_FOR_DARK_BG, light: ICON_FOR_LIGHT_BG },
          text: n > 0 ? base + '（' + (n >= 30 ? '30+' : n) + ' 条新）' : base,
          condition: 'edit',
          callback: openChat
        }];
      });
    },

    'card-buttons': function (t) {
      var board = null;
      try { board = t.getContext().board; } catch (e) { board = null; }
      if (board === CFG.chatBoardId) return [];
      return [{
        icon: ICON_GRAY,
        text: '发到群聊',
        condition: 'edit',
        callback: function (t2) {
          return t2.popup({ title: '发到群聊', url: './send.html', height: 200 });
        }
      }];
    }
  });

  // 看板一直开着时，每分钟看一次未读数
  setInterval(function () {
    if (!latestT || document.hidden) return;
    try { refreshUnread(latestT); } catch (e) { /* ignore */ }
  }, 60000);
})();
