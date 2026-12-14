# dsh-good-enough（我觉得够好了）

同一任务修太久时，提醒先做一次独立审阅，别盲目继续改。

## 它解决什么

同一件事改到第四十步以后，容易过拟合：越改效果越差，但流程还在往前推。
这个插件在流程里加一条 user 提醒，要求模型：

1. 准备好基线（`git diff` 或上一版文件）和用户最初的任务描述；
2. 派一个全新的、无特化、只读的独立子代理对比基线；
3. 给出「变好 / 变差 / 没变化」的具体依据（文件:行号或可复现现象）；
4. 变差或说不出具体修改点 → 回到基线，并回应：
   > 我觉得已经够好了，除非你能直接讲出哪里需要改而不是笼统的概念

## 装

前置：DSH 0.2.1 及以上（需要 `agent/pre-step` 事件）。装完**重启 DSH**（新 host 插件需要重启才能加载）。

```powershell
# 先把仓库克隆到任意目录，然后在 DSH 里用 plugin_manager 安装该目录
git clone https://github.com/shiliman/dsh-good-enough.git
```

然后让 DSH 的 `plugin_manager` 执行 `install_bundle`，target 指向克隆下来的目录绝对路径。

## 用

- `设置 → 我觉得够好了`：总开关、步数阈值、冷却、模式、自定义文案。
- 工具 `good_enough_config`：不传 patch 读配置，传 patch 改配置（比如「把它关掉」「阈值改成 60」）。
- 也可以直接改配置文件 `$DSH_HOME/good-enough/config.json`，下一轮 pre-step 生效。

## 默认值

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | true | 总开关 |
| `stepThreshold` | 40 | 同一 turn 内第几步开始提醒（限制在 5–500） |
| `cooldownMs` | 1800000（30 分钟） | 两次提醒最小间隔（0–24 小时） |
| `mode` | advise | advise 只提醒 / enforce 提醒里明确要求先审阅 |
| `prompt` | 空 | 空 = 内置模板（可用 `{step}` 占位） |

**默认值里没有作者个人化的东西**：没有预设推荐账号、订阅池、外部服务地址，也不需要 API Key。所有默认都是通用值，不需要改就能用。

## 它做不到什么（装之前先看）

- **不是物理闸门**：只发一条提醒（user 消息），模型可以无视；`enforce` 也只是把提醒文案写得更强硬，不会拦工具调用、不会自动改文件、不会自动回退版本。
- **只按同一 turn 内的 step 数计数**：跨 turn、跨会话不累计；`cooldownMs` 的计时状态在进程内存里，重启 DSH 会重置；同一个 turn 只提醒一次。
- **依赖宿主接口**：需要宿主提供 `agent/pre-step`。若宿主没有 `tools` 服务，`good_enough_config` 工具会静默不注册；没有 `webServer` 服务，设置页拿不到配置（提醒本身不受影响）。未来 DSH 改掉事件名，插件会静默失效——检查方式：把阈值调到 5，在同一个 turn 里连续操作 5 步以上，看下一轮有没有出现【审阅提醒】；没有就是没生效。
- **审阅者要模型自己派**：插件只提醒，真正的「全新、只读、无特化」子代理由主力模型用 `subagent` 工具发起。仓库不附带审阅预设（可自行建在 `$DSH_HOME/.agent-presets/plain-reviewer/`，v1 的 subagent 工具不能指定预设，v2 才由插件直连子代理服务）。
- **不做自动判断**：「够没好」由独立审阅者给具体依据，插件不评价结论。
- 只适用于「单轮里折腾很多步」的场景；一轮就结束的大任务不会触发。

## 回滚

`plugin_manager remove_bundle`（target: `dsh-good-enough`），或从 profile 的 `dsh.profile.bundles` 里删掉这一行。
插件的数据只有配置文件 `$DSH_HOME/good-enough/config.json`，删掉即净。

## 许可

MIT
