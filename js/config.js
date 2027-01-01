/* 办公室聊天 – 配置。这里没有密码，也没有客户资料。 */
window.OC_CONFIG = {
  version: '1.1.0',
  appName: '办公室聊天',

  // 留空即可：API key 第一次使用时在聊天窗口里粘贴，存在 Trello 里，全所共用。
  appKey: '',

  // “办公室聊天”看板，和里面的“群聊”列。聊天内容存成这一列最上面那张卡片的评论。
  chatBoardId: '6b3787a6eeba612237f48620',
  chatListId: '6b3787b27cfc2efdf8d0a41d',

  // 聊天窗口开着时，每隔多少毫秒看一次有没有新消息。
  pollMs: 4000
};
