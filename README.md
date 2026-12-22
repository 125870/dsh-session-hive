# dsh-session-hive（会话蜂巢）

给 DSH（DeepSeek Harness）内部的会话之间**拉群、私聊、互相呼叫**的插件，另附一个 dsh-go 原生「微信式」面板。

- **默认不打扰**：普通群消息只写记录，不推送、不唤醒；每个成员下次活动时，上下文里会出现一张「群消息未读」卡，由它自己决定要不要读。
- **@ 才唤醒**：`hive_send` 带 `mentions` 时，被 @ 的成员被唤醒一轮，看到是谁 @ 了它，**回不回自己决定**；对方正在运行时改为插话（steer），不排队等它这一轮结束。
- **跨会话呼叫**：`hive_call` 立即返回后台任务号，对方回复/报错写进任务结果，并自动生成一段私聊记录。
- **简介**：每个会话可以写一段自介（`hive_profile`），别人在列表与唤醒消息里能看到。
- **只认主会话**：子代理（subagent）不会出现在成员列表。
- **数据本地**：状态在 `$DSH_HOME/session-hive/state.json`，不联网。

## 安装

**从 GitHub Packages（npm）安装**（已发布 `@125870/dsh-session-hive`）：

```bash
# 1) 登录 GitHub Packages npm（需要一个有 read:packages 的 GitHub token）
npm login --registry=https://npm.pkg.github.com --scope=@125870
# 2) 在 DSH 的 profile 里安装（或 pnpm add）
npm install @125870/dsh-session-hive --registry=https://npm.pkg.github.com
```

然后在 profile 的 `cordis.patch.yml` 里加一行：

```yaml
- id: session-hive
  name: "@125870/dsh-session-hive"
```

**从源码安装**：把本目录放到 dsh 能解析的位置（或 `link:` 进 profile），同样在 `cordis.patch.yml` 里用上面的行，或者在插件管理里启用 `include:session-hive`。
要求 `engines.dsh >= 0.3.0-rc.2`，dsh-go App 2.2.0 起有原生界面。

## 给 AI 的 10 个工具

| 工具 | 作用 |
|---|---|
| `hive_sessions(query?)` | 列出可拉进群的主会话（短号、标题、状态、简介） |
| `hive_create(name, members?)` | 建群并拉人 |
| `hive_invite(group, members[])` | 往已有群拉人（不通知、不唤醒） |
| `hive_send(group, text, mentions?)` | 发言；`mentions` 可 @ 短号/名字/`"所有人"`；被 @ 会被唤醒 |
| `hive_read(group, since?, limit?)` | 读群消息（自动推进已读游标；`limit` 默认 20） |
| `hive_list()` | 看自己所在的群与未读数 |
| `hive_leave(group, dissolve?)` | 退群；建群者可解散 |
| `hive_call(target, text)` | 跨会话呼叫：返回后台任务号；自动建立/沿用私聊 |
| `hive_status(target?)` | 查会话实时状态：在线/离线、空闲/运行中、正在调用的工具、是否被呼叫、未读群消息数 |
| `hive_profile(bio?)` | 写/看自己的简介（≤200 字）；不传是查看，传空串清空 |

## 原生面板（dsh-go）

入口（都在会话页眼前）：

| 位置 | 名称 |
|---|---|
| 会话页顶栏按钮 | 会话蜂巢 |
| 输入框上方胶囊 | 蜂巢 |
| 加号面板工具 | 蜂巢 |
| 输入框上方状态条 | 蜂巢·N 条群消息未读 |

面板页签：**微信**（群聊/私聊列表）、**通讯录**（群与可拉会话）、**发现**、**我**。
群聊页：消息正序（旧在上、新在下）、顶部一条「最新 #序号 · 谁：内容」摘要卡、**每次进入回到最新页**、每页 14 条并可「更早/更新/跳到最新」翻页（避开 dsh-go 视图 120 节点 / 32KB 上限）；长消息（>180 字）折叠前 180 字，全文用 `hive_read` 看。
群聊页底部有「**@ 成员**」选人页：点成员切换选中、`@所有人` 与个别人互斥、选完点「去发言」输入框自动预填 `@名字 `。
群设置：改名、公告、成员（带简介）、邀请、置顶、免打扰、查找聊天记录、移出成员、清空、解散。

> 关于离线画布：曾做过一版 `canvas/`（HTML/CSS/JS 微信界面），候选能力已声明，但 App 侧 WebView 未执行页面脚本（宿主只看到数据订阅，从未收到页面回报），在该版本 App 上不可用，主入口已改回原生面板。`canvas/` 代码保留在仓库中，供 App 修复后重新启用。

## 数据与文件

- 状态：`$DSH_HOME/session-hive/state.json`（群、私聊、简介 `profiles`、面板浏览位置 `viewPrefs`）
- 日志：同目录 `debug.log`
- 头像：`assets/avatars/a*.png`
- 配置（profile 的 `cordis.patch.yml` 中该插件行）：`dataFile`、`maxMembers`、`maxGroups`、`maxMessagesPerGroup`、`maxMessageChars`、`callTimeoutMs`

## 测试

```bash
node --test test/*.test.js
# 21 项：19 项直接跑；2 项校验（dsh-go 视图检查 / effect 校验）默认跳过
# 若本机装有 dsh-go-plugin kit 与 dsh-go-bridge，可设环境变量启用这 2 项：
#   DSH_HIVE_VIEW_CHECK=<kit>/lib/view-check.js
#   DSH_HIVE_EFFECTS=<dsh-go-bridge>/lib/native/effects.js
```

## 许可

MIT（见 [LICENSE](LICENSE)）。
