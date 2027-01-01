/* 办公室聊天 – 客户卡片上的“发到群聊”小窗口 */
(function () {
  'use strict';

  var OC = window.OC;
  var CFG = window.OC_CONFIG || {};
  function $(id) { return document.getElementById(id); }

  if (!window.TrelloPowerUp || window.self === window.top) {
    $('s-card').textContent = '（请在 Trello 的卡片里使用这个按钮）';
    return;
  }

  var t = window.TrelloPowerUp.iframe();
  var cred = null;
  var card = null;
  var busy = false;

  function say(text) {
    var m = $('s-msg');
    m.hidden = !text;
    m.textContent = text || '';
    resize();
  }
  function resize() { try { t.sizeTo('#wrap'); } catch (e) { /* ignore */ } }

  Promise.all([
    OC.getAppKey(t),
    OC.getToken(t),
    Promise.resolve(t.card('name', 'shortLink'))
  ]).then(function (r) {
    card = r[2] || {};
    $('s-card').textContent = card.name || '（没读到卡片名）';
    if (!r[0] || !r[1]) {
      say('请先点看板上方的“聊天”按钮，完成一次授权，再回来用这个按钮。');
      return;
    }
    if (!card.shortLink) { say('没读到这张卡片的链接，请关掉重试。'); return; }
    cred = { key: r[0], token: r[1] };
    $('s-send').disabled = false;
    $('s-text').focus();
    resize();
  }).catch(function () {
    say('没连上 Trello，请关掉重试。');
  });

  function send() {
    if (busy || !cred || !card) return;
    var text = $('s-text').value.trim();
    if (!text) { say('请先写一句话。'); return; }
    busy = true;
    $('s-send').disabled = true;
    say('');
    var link = '[' + OC.escLabel(card.name) + '](https://trello.com/c/' + card.shortLink + ')';
    var body = link + (text.indexOf('\n') !== -1 ? '\n' : ' ') + text;

    OC.api.chatCard(cred, CFG.chatListId).then(function (chat) {
      if (!chat) throw new OC.ApiError(-1, 'nocard');
      return OC.api.postComment(cred, chat.id, body);
    }).then(function () {
      try { t.alert({ message: '已发到群聊', duration: 4, display: 'success' }); } catch (e) { /* ignore */ }
      return t.closePopup();
    }).catch(function (err) {
      busy = false;
      $('s-send').disabled = false;
      var st = err && err.status;
      if (st === 401 && err.message && /token/i.test(err.message)) {
        say('授权已失效。请点看板上方的“聊天”按钮重新授权。');
      } else if (st === 401 || st === 403 || st === 404) {
        say('发不出去：你可能还没有被加进“办公室聊天”看板，或授权已失效。');
      } else if (st === -1) {
        say('“群聊”列里没有卡片，请告诉管理员。');
      } else if (st === 0) {
        say('连不上 Trello。消息可能没有发出，请先到聊天窗口看一眼，再决定要不要重发。');
      } else {
        say('发不出去（错误 ' + st + '），请稍后再试。');
      }
    });
  }

  $('s-send').addEventListener('click', send);
  $('s-text').addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      send();
    }
  });
})();
