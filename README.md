# 无障碍朗读稿（dsh-aily-narrator）

> **状态：实验性。** 主要适配 DSH `0.3.0-rc.4` 及其附近版本，其他 DSH 版本尚未验证。
>
> **隐私：** 插件会把完整的助手回复写入本机 DSH 数据目录，不会上传到网络。默认 7 天归档为压缩包、180 天后删除压缩包，可在配置中调整或关闭。请自行评估敏感信息，不要提交或分享本地日志。

这是一个 DSH 插件：保存已提交的助手回复，生成分类清单和朗读稿，并在 DSH 会话页输入框下方提供一个“朗读稿”面板。面向屏幕阅读器用户，支持中文结构提示，也可以在用户主动切换后使用浏览器本地语音。

## 安装与启用

前置条件：可运行 DSH `0.3.0-rc.4` 附近版本，Node.js 20 或更高，并且有安装本地第三方插件的权限。

- **从 npm 安装**：发布到 npm 后，在 DSH 插件管理器或 bundle 安装入口使用包名 `dsh-aily-narrator`。如果你的 DSH 插件管理器只支持本地目录，先下载 npm 包再选择解压后的目录。
- **从 GitHub 安装**：仓库地址是 `https://github.com/main-cn/dsh-aily-narrator`。获取源码后，在 DSH 插件管理器（`Plugins` → `Add plugin`）选择包目录；也可以在 DSH 的 bundle 安装入口使用目录或 Git 安装源。
- 启用插件并刷新 DSH 页面后，当前会话输入框下方会出现“朗读稿”按钮。

DSH 的插件安装界面和可用安装源随版本略有差异；本仓库在 DSH `0.3.0-rc.4` 上通过本地 bundle 安装并验证。

## 它做什么

- 只记录已提交的 `assistant/message`。
- 文本块保留原文；工具调用只保留工具 id 和名称，不保存参数。
- 跳过思考内容（`reasoning`）。
- 被放弃或最终失败的尝试不写入。
- 被中止但已有内容的正式消息照常写入，并在记录里标出 `"interrupted": true`。
- 不修改回复内容，不接入 AI 摘要，也不调用云端语音服务。
- 另外为每条记录生成一份 `reading-plan.jsonl`，把内容分成 `read`（要读）、`special`（特殊处理）、`silent`（不读）、`notice`（提醒）。
- 再生成一份 `speech.jsonl`，里面只有清理后的朗读文字和代码/表格提示。
- 超过保留期限的旧记录会移入 `archive/` 并压缩为 `.jsonl.gz`，更久的压缩包会被自动删除。

朗读分类规则：

- 普通段落、标题、列表、引用：`read`。
- 围栏代码块、缩进代码块、表格：`special`。代码块带 `language`、`closed`、源码 `code`；表格带 `rows`、`columns`；原文不丢。
- 工具调用：`silent`，只含名称与 id。
- 分隔线、HTML 块：`silent`。
- 中断或可能不完整的记录、未闭合围栏：`notice`。
- 分类器使用 `markdown-it` 解析 CommonMark 和 GFM 表格，并递归遍历引用、列表和列表项：嵌套在引用或列表里的代码块、表格会单独识别，不会被当成普通正文。
- 列表会按条目拆开标记；代码块里的源码不进入朗读稿。

朗读稿规则：

- 解析前先用 `claude-a11y` 的 `sanitize()` 去掉 ANSI 和控制符。
- 段落、标题、列表、引用交给 `claude-a11y` 的 `formatForSpeech()`：中文内容使用 `[标题]`、`[小标题]`、`[引用]`、`项目：` 等中文提示；英文内容沿用它的英文默认提示。链接会带上地址提示，并去掉 Markdown 符号。
- `claude-a11y` 调用失败时回退到插件内置的保守文本清理。
- 代码块不读源码，只提示语言和行数；表格只提示行列数。
- 工具调用等 `silent` 内容不进入朗读稿。
- 中断等情况会在朗读稿里显示为单独的提醒。

插件启用前已经开始的回答不会被记录。请在新回答中测试。

## 记录在哪里

默认写入：

```text
%USERPROFILE%\.dsh\storages\a11y-narrator\narration.jsonl
```

如果设置了 `DSH_HOME`，则位于 `DSH_HOME\storages\a11y-narrator\narration.jsonl`。

每行是一条 JSON，主要字段：

- `id`：会话与消息序号的组合
- `interrupted`：是否因中止而只生成了一部分
- `warnings`：例如帧缺口、缺失块、未闭合代码围栏
- `blocks`：保留下来的文本块和工具调用元数据

朗读清单默认位于同目录的 `reading-plan.jsonl`。每条记录对应一行：

```json
{
  "version": 5,
  "sourceId": "会话编号:消息序号",
  "sessionId": "会话编号",
  "seq": 16,
  "createdAt": "2026-12-18T12:00:00.000Z",
  "items": [
    { "action": "read", "kind": "paragraph", "text": "普通正文" },
    { "action": "special", "kind": "code", "language": "js", "closed": true, "text": "```js\n...\n```", "code": "...\n" },
    { "action": "silent", "kind": "tool-call", "name": "read_file", "toolCallId": "call-1" }
  ]
}
```

插件激活时会自动补上此前还没有的分类清单和朗读稿，并为之后的新记录实时生成。分类器或数据格式升级后，会从原始 `narration.jsonl` 重建分类清单和朗读稿：当前 `version: 5` 为表格加入了表头 `headers`，朗读稿会提示表头。`scripts/backfill-reading-plans.mjs` 是手动补跑分类清单的等价工具，可重复执行，不会重复添加。

## 实时采集与持久事件兜底

- 正常情况下从 `agent/assistant-stream` 的 `block-end` 采集完整内容。
- 同时监听持久化的 `session/event`（`assistant/message`）：如果插件重载或错过了流的 `start`，对应的持久消息事件会在下一个微任务中补生成同一条记录。
- 两条路径共用 `sessionId:seq` 记录编号去重；启动时还会载入已有 `narration.jsonl` 的编号，避免重复。
- 去重集合只保留最近 5000 个编号，避免无限增长。
- 插件启动时会读取当前存活的 Session 的持久事件，从 `recovery-state.json` 记录的高水位序号之后，以每批 500 条补回 `assistant/message`。因此插件重载或短暂停用期间，当前会话里漏掉的回答也能补上。
- 对不在内存、但持久存储里可读的“已跟踪会话”，还会通过 `sessionPersistence.list()` 和只读 `open` 从高水位之后回填。从未被本插件记录过的历史会话不会扫描，避免首次安装就导入整份历史。
- `recovery-state.json` 保存每个会话已处理的最高 `seq`，不会随旧日志归档而丢失，避免已归档的旧消息被重复写回活动文件。

`speech.jsonl` 的结构：

```json
{
  "version": 1,
  "sourceId": "会话编号:消息序号",
  "sessionId": "会话编号",
  "seq": 16,
  "createdAt": "2026-12-18T12:00:00.000Z",
  "segments": [
    { "type": "speech", "kind": "paragraph", "text": "可以直接听的文字。" },
    { "type": "cue", "kind": "code", "text": "代码块，js，共 2 行，原文已保留。" },
    { "type": "notice", "kind": "interrupted", "text": "回答已中断。" }
  ],
  "text": "可以直接听的文字。\n\n代码块，js，共 2 行，原文已保留。\n\n回答已中断。",
  "silentCount": 1
}
```

## 在 DSH 里使用

启用并刷新 DSH 页面后，会话输入框下方会出现“朗读稿”按钮：

1. 点开按钮查看最新回答的分类和朗读稿；可以点“刷新”。焦点不在面板内时每 4 秒自动更新，焦点进入面板后会暂停轮询，避免打断阅读。
2. 面板有“播报方式”选择，默认是 **屏幕阅读器**：不会调用浏览器语音，直接用读屏软件浏览下面的朗读稿，避免双重播报。切换到“浏览器语音”后，才会出现“朗读”按钮，用本地 `speechSynthesis` 逐段播放；再点“停止朗读”或收起面板会停止。
3. 面板最多显示当前会话最近的 5 条可朗读记录，更早的收在“更早的朗读稿”里。
4. 面板只通过同源接口 `/a11y-narrator/feed` 读取当前会话的朗读稿，不发送其他会话的内容。

运行时有一个有上限的会话朗读稿缓存：每个会话最多保留最近 50 条、最多跟踪 100 个会话。接口不再在每次轮询时读取整份 `speech.jsonl`；缓存会在启动、新记录生成和归档清理后同步更新。插件重启后会从活动 `speech.jsonl` 重新载入缓存。

启动时三份活动日志各自只读取和解析一次，分类重建、朗读稿补录和去重编号载入复用同一批内存数据，避免同一大文件被反复读取。

键盘和读屏交互：

- “朗读稿”开关使用 `aria-expanded` 和 `aria-controls`。打开后焦点移到面板标题；关闭、按 Escape 或收起后会回到开关按钮。
- 面板是带名称的 `section`，有可聚焦的 `h2` 标题，朗读片段用列表和原生按钮。
- 多个“朗读”按钮有区分上下文的 `aria-label`；焦点环使用主题品牌色。
- 加载、失败和提示使用 `role="status"`，不会把整份长朗读稿放进 live region。
- 若在“浏览器语音”播放期间切换到“屏幕阅读器”，会立即停止浏览器语音。

浏览器本地语音是否可用、使用哪种音色和是否联网，取决于浏览器与操作系统。Host 插件本身不向外网发送数据。

记录会持续追加，请按需自行清理。记录可能包含回答里的敏感内容。

## 旧记录压缩与清理

默认策略：

- 超过 **7 天**的旧记录，从 `narration.jsonl`、`reading-plan.jsonl`、`speech.jsonl` 移入 `archive/` 下的 gzip 压缩文件（例如 `narration-20261218T205500123Z-…jsonl.gz`）。
- 压缩包超过 **180 天**后自动删除。
- 插件启动时和之后每 **24 小时**检查一次；旧记录会从近期面板中消失，但原始内容仍可从压缩包恢复。
- 无法解析的日志行不会被丢掉，会继续留在活动文件里。

可在 `cordis.patch.yml` 的插件配置里调整：

```yaml
config:
  archiveAfterDays: 7
  deleteArchiveAfterDays: 180
  maintenanceIntervalHours: 24
```

把 `archiveAfterDays` 设为 `0`（或设置 `retention: false`）可以关闭自动压缩和清理。压缩只会减少磁盘占用；旧记录本来就不会常驻内存，所以对运行时内存影响很小。

## 当前限制

- 不会自动朗读；“浏览器语音”模式下需要在“朗读稿”面板里手动点“朗读”。
- 朗读稿已在 `read` 片段上接入 `claude-a11y`；代码和表格仍保留精简提示；如果外部格式化器抛错，会回退到内置规则。
- 只启用 `markdown-it` 的默认 CommonMark 和 GFM 表格；脚注、数学公式、容器等扩展语法没有启用，会按普通文字处理。
- 浏览器不支持 `speechSynthesis` 时只能看文字，不能播放。
- 旧记录被归档后不再出现在“朗读稿”面板；归档是压缩备份，目前没有在面板里浏览历史压缩包的入口。
- 历史回填只处理已跟踪的会话（高水位记录或当前存活会话里已有的会话）；首次安装前从未被记录的旧历史会话不会自动导入。
- 代码围栏和未闭合检测现在由同一个解析器完成，也覆盖引用和列表中的围栏。
- 已按键盘和语义要求实现交互，但还没有用 NVDA、JAWS 或 VoiceOver 做真人听读验收。

## 修改输出目录

可在这个包的 `cordis.patch.yml` 的插件条目下设置 `config.outputDir`。改完后需要在 DSH 中重新启用插件以重载配置。

## 开发与测试

```sh
pnpm install
pnpm test
```

测试覆盖采集、分类、朗读稿、持久事件兜底、会话回填、缓存、归档清理和 HTTP 接口。需要 Node.js 20 或更高；本次发布验证使用 Node.js 24.22.3。

项目结构：

- `index.js`：Host 插件入口
- `client.js`：DSH Web 客户端面板
- `lib/`：采集、分类、朗读稿、回填、保留和缓存
- `test/`：Node 内置测试
- `locale/`、`icon.svg`：DSH 插件展示信息

## 许可证与第三方依赖

本项目采用 MIT License，见 [LICENSE](LICENSE)。

主要运行依赖：

- [`markdown-it`](https://www.npmjs.com/package/markdown-it)（MIT）
- [`claude-a11y`](https://www.npmjs.com/package/claude-a11y)（MIT）

浏览器语音使用系统或浏览器提供的 `speechSynthesis`，不调用 DeepSeek 云端语音服务。
