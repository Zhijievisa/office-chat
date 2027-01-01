# 办公室聊天（Trello 插件）

律所内部用的聊天窗口，嵌在 Trello 看板下方。每条消息都以发送人自己的名字，存成 Trello 卡片上的评论，所以能连接 Trello 的工具（例如 Claude）读得到聊天内容，可以把案件进展整理到对应的客户卡片。

只在电脑浏览器里用。Trello 手机 App 不显示第三方插件。

## 能做什么

- 看板顶部的“聊天”按钮：打开或关上聊天窗口。有别人发的新消息时，按钮上会显示条数。
- 收发消息：Enter 发送，Shift+Enter 换行。用中文输入法选字时按的 Enter 不会误发。
- “＋客户卡片”：输入客户姓名，选中他的 Trello 卡片，消息会带上卡片链接。
- “@”：提醒某位同事，对方会收到 Trello 通知。
- 客户卡片上的“发到群聊”按钮：直接从这张卡片发一句话到群聊，自动带上这张卡片的链接。
- 在 Trello 里改过或删掉的评论，聊天窗口里会跟着变。

## 做不到的

- 聊天窗口关着时不会弹窗。想收到提醒：在“全所群聊”卡片上点“关注”（Watch）；急事 @ 对方。
- 不是秒到：窗口开着时每 4 秒看一次有没有新消息。
- 没有私聊：能进“办公室聊天”看板的人都看得到全部内容。
- 没有图片、文件、语音。要发文件，请放到客户卡片上，再在聊天里选中这张卡片。
- 换到另一个看板后，要重新点一次“聊天”。

## 数据放在哪里

| 内容 | 位置 |
|---|---|
| 聊天内容 | “办公室聊天”看板 ›“群聊”列最上面一张卡片的评论 |
| API key（全所共用一个） | Trello 里这个插件的工作区数据 |
| 每个人的授权、读到哪一条 | Trello 里这个插件的个人私有数据，只有本人读得到 |
| 这份代码 | 只有程序，没有客户资料、没有密码 |

插件没有自己的服务器。浏览器直接和 Trello 通信。

发请求时，授权放在请求头里。浏览器不放行这种方式时，会改用 Trello 文档里的另一种方式：把 key 和授权放在发给 api.trello.com 的网址参数里。消息正文始终放在请求体里，不进网址。

注意：关注了卡片的人，可能会收到 Trello 发的通知邮件，邮件里有评论内容。这是 Trello 自己的功能，可以在各自的 Trello 通知设置里关掉。

## 安装（管理员做一次）

### 一、把代码放上网

1. 代码放在 GitHub 仓库 `office-chat`。
2. 打开仓库的 `Settings` › `Pages`，`Source` 选 `Deploy from a branch`，`Branch` 选 `main` 和 `/ (root)`，点 `Save`。
3. 一两分钟后打开 `https://zhijievisa.github.io/office-chat/chat.html`，看到带“演示模式”黄条的聊天窗口，就说明放好了。

### 二、在 Trello 登记插件

1. 打开 https://trello.com/power-ups/admin ，点右上角 `New`。
2. 填写：
   - 选 “My app will use Power-Up capabilities”
   - Name：`办公室聊天`
   - Workspace：`zhijievisa SA`
   - Iframe Connector URL：`https://zhijievisa.github.io/office-chat/index.html`
   - Email、Support Email、Author：填你自己的
   - 点 `Create`
3. 打开 `Capabilities` 一页，只开两项：`Board buttons` 和 `Card buttons`。
4. 打开 `Trello Auth` 一页：
   - 点 `Generate a new API Key`。
   - 在 Allowed origins 里加上 `https://zhijievisa.github.io`。
   - 复制 API key（32 位）。旁边的 Secret 不要复制，也不要给任何人。

### 三、在看板上启用

1. 打开要用聊天的看板（例如“志杰移民SA”）› `Power-Ups` › `Custom` › 找到“办公室聊天” › `Add`。每个要用的看板都加一次。
2. 点看板顶部的 `Power-Ups` 按钮，把“办公室聊天”的按钮设成显示在顶部。
3. 点“聊天”。第一次会让你粘贴 API key（全所只需一次），然后点“授权”（每人一次）。

### 四、加同事

1. 把同事加为“办公室聊天”看板的成员。
2. 同事在任何一个启用了插件的看板上点“聊天”，点一次“授权”。

## 日常

- 评论多了以后想换一张新卡片：在“群聊”列最上面新建一张卡片。聊天窗口 5 分钟内自动换到新卡片，旧卡片留着当记录。
- 同事离职：把他从 Trello 工作区和“办公室聊天”看板移除，他的授权就读不到内容了。
- 想让某台电脑退出：聊天窗口右下角“退出授权”。

## 出问题时

| 看到什么 | 怎么办 |
|---|---|
| 授权弹窗里提示 return_url 不对 | 管理员到 `Trello Auth` 一页，把 `https://zhijievisa.github.io` 加进 Allowed origins |
| 点“授权”没反应，或弹窗被拦 | 允许这个页面弹窗后再点；或用授权页下方的“手动方式” |
| “你还没有被加进‘办公室聊天’看板” | 管理员把你加为这个看板的成员，然后点重试 |
| “连接中断，正在重试…” | 网络问题，恢复后会自动继续 |
| 消息旁边出现“没发出去” | 点“重发”。重发前会先核对上一次是否其实已经发到，不会发两遍 |

## 文件

- `index.html`、`js/connector.js`：连接页，登记“聊天”和“发到群聊”两个按钮
- `chat.html`、`js/chat.js`、`css/chat.css`：聊天窗口
- `send.html`、`js/send.js`：卡片上的“发到群聊”小窗口
- `js/core.js`：授权、读写 Trello、文字处理
- `js/config.js`：看板和列的编号
- `img/`：按钮图标
