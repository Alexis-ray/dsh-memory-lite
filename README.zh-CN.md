# dsh-memory-lite

[English version](README.md)

给 DeepSeek Harness（DSH）用的长期记忆插件，按工作区目录隔离。同一个目录下的会话共享一份记忆；换一个目录默认什么都看不到，只有 `global` 作用域的记忆跨工作区可见。每条记忆就是磁盘上的一个 Markdown 文件，旁边附带自动生成的 `MEMORY.md` 人类索引：零网络请求、零自动模型调用，没有数据库。

## 特性

- 六个工具：`memory_save`、`memory_update`、`memory_search`、`memory_get`、`memory_list`、`memory_forget`
- 对齐 zcode 的 `kind` 四类（`user` / `feedback` / `project` / `reference`）和可选的一行 `description`；没有这些字段的老文件照常读
- 会话创建时注入一段「标题 + 摘要」常驻系统提示，按 kind、confidence、更新时间排序，agent 不必逐个读文件就知道已有哪些记忆
- 每个目录自动生成 `MEMORY.md`：zcode 风格、人类可浏览的索引，save/update/forget 后原子重写
- 以规范化后的工作目录为键做隔离
- 纯 Markdown 加 YAML front matter，任何编辑器都能直接读写
- 忘记即归档，不做物理删除
- 保存时检测近重复标题，返回 advisory warnings 但不阻断写入
- 全程零网络，测试套件里有断言保证

## 环境要求

- DSH NEXT 2.0.24-next（`@deepseek-ai/dsh-*` 0.2.2-rc.5）或 DSH Desktop 2.0.18（`0.2.1-rc.2`），`engines.dsh` 为 `>=0.2.1-rc.2 <0.3.0-0 || >=0.2.2-0 <0.3.0-0`
- `@deepseek-ai/cordis` ^4.0.5（已在 4.0.5 与 4.1.0 验证）
- Node.js >= 20
- pnpm（从源码构建时需要）

## 安装

本地目录安装：

```powershell
pnpm install
pnpm build
dsh plugin --profile <name> add <插件目录>
```

或直接从 GitHub 安装：

```powershell
dsh plugin --profile <name> add git+https://github.com/Alexis-ray/dsh-memory-lite.git
```

两种方式都会把插件注册进 `--profile` 指定的 profile（例如 `desktop`），并追加到 `dsh.profile.bundles`。新开会话看不到 `memory_*` 工具就重启客户端。完整的安装、核对、升级与卸载步骤见 [INSTALL.md](INSTALL.md)。

## 工具

| 工具 | 主要入参 | 出参 | 说明 |
|---|---|---|---|
| `memory_save` | `title`（≤80 字符）、`body`、`kind?`（`user` \| `feedback` \| `project` \| `reference`）、`description?`（≤160 字符）、`scope?`（`project` \| `global`）、`tags?`、`confidence?` | `id`、`path`、`scope`、`warnings` | 缺省 `project`/`project`；正文像凭证时拒绝写入；同目录近重复标题返回 `warnings`（提示用 `memory_update` 合并），**不阻断写入** |
| `memory_update` | `id`，以及 `title?`、`body?`、`description?`、`kind?`、`tags?`、`confidence?` 任一 | `id`、`path`、`title`、`kind`、`updatedAt` | 保留 `id`/`createdAt`、刷新 `updatedAt`；标题变化时重命名文件（先写新文件再删旧文件） |
| `memory_search` | `query`、`scope?`（`both` \| `project` \| `global`）、`kind?`、`limit?` | 命中列表（带片段） | 词法打分：标题×3、标签×2、description×2、正文×1；从正文派生的 description 不重复计权；中文按二元组切分；`limit` 缺省 8、上限 50 |
| `memory_get` | `id` | 完整记录 | 找不到就报错，不返回空 |
| `memory_list` | `scope?`、`kind?` | 索引行（含 kind 与 description） | 不展开正文 |
| `memory_forget` | `id` | `archivedPath` | 把文件移进 `.archive/`，移回即恢复 |

`memory_get`、`memory_update` 与 `memory_forget` 只能触达当前工作区加 `global` 的记忆；其它工作区的 id 读不到、改不了也归档不了。

## 工作区隔离

- 项目键 = `sha256(normalizePath(cwd)).slice(0, 12)`。`normalizePath` 会把盘符转小写、`\` 转 `/`、折叠重复分隔符、去掉末尾分隔符，不解析 symlink；因此改目录名等于换了个新项目。
- 同一目录下的会话共享同一批 project 记忆。
- 换目录后，那些 project 记忆搜不到、按 id 也读不到。
- `global` 记忆所有工作区可见；把 `allowGlobalScope` 设为 `false` 可以禁止写入。

## 配置

| 键 | 默认值 | 含义 |
|---|---|---|
| `vaultPath` | `<DSH_HOME>/memory-vault`（未设 `DSH_HOME` 时为 `%USERPROFILE%\.dsh\memory-vault`） | 记忆库根目录 |
| `injectStanding` | `true` | 是否注入常驻标题索引 |
| `standingMaxItems` | `8` | 常驻段最多几条（下限 1） |
| `standingBudgetChars` | `1600` | 常驻段字符预算（下限 200） |
| `allowGlobalScope` | `true` | 是否允许 `memory_save` 写 `global` |
| `redactSecrets` | `true` | 拒绝正文命中凭证模式（`api_key`、`secret`、`password`、`token`、私钥块）的写入 |
| `maxFileBytes` | `65536` | 单条记忆上限（下限 1024） |
| `autoIndex` | `true` | save/update/forget 后自动重写目录的 `MEMORY.md` |
| `descriptionMaxChars` | `160` | 单行摘要上限（Unicode 码点，下限 20） |
| `autoSavePolicy` | `off` | 是否注册「写入策略」系统提示段，提示 agent 主动保存值得记的事实。`hint` 开启，`off` 不注册 |

配置通过 `cordis.patch.yml` 生效：可以用插件自带的那份，也可以在 profile 的 `cordis.patch.yml` 末尾追加 id-targeted patch。没写出的键回落到上表的 schema 默认值。

## 磁盘格式

vault 是个普通目录：

```
<vault>/
  global/
    MEMORY.md                 自动生成的人类索引（不会被当成记忆读取）
    <slug>-<id>.md            全局记忆，所有工作区可见
  projects/
    <key>/                    key = sha256(normalizePath(cwd)).slice(0, 12)
      project.json            { "path": "<规范化 cwd>", "name": "<目录名>" }
      MEMORY.md               该项目的自动生成索引
      <slug>-<id>.md          项目记忆，仅该工作区可见
  .archive/
    <slug>-<id>.md            归档（软删除）的记忆
```

一条记忆就是一个带 YAML front matter 的 Markdown 文件：

```markdown
---
id: 20261020-1730-ab12
title: 这个仓库用 pnpm
kind: project
description: 装依赖、跑测试、构建一律用 pnpm，不用 npm。
scope: project
projectPath: c:/work/demo
tags:
  - 工具链
  - 约定
confidence: medium
createdAt: 2026-10-20T09:30:00.000Z
updatedAt: 2026-10-20T09:30:00.000Z
---

装依赖、跑测试、构建一律用 pnpm；不要用 npm 或 yarn，
锁文件是 pnpm-lock.yaml。
```

没有 `kind`/`description` 的老文件照常加载：`kind` 回落为 `project`，`description` 仅在读取时取正文第一条有意义的内容行（跳过空行、`>` 引用、`#` 标题、`---` 分隔线）做展示，**不会写回文件**；截断到 160 字时若切进行内代码，会丢弃未闭合的代码片段而不是留下残缺反引号。

`MEMORY.md` 按 kind（`user`、`feedback`、`project`、`reference`）分组，组内按更新时间降序，每行包含标题、相对链接、description、id 与日期。它是纯派生数据：可以随手删掉，下次写入自动重建；列表与检索会显式跳过它。

写入走「临时文件 + fsync + rename」，中途崩溃最多丢这一次写入，不会留下半截文件。超过 `maxFileBytes` 直接拒绝，不静默截断。`memory_forget` 把文件移进 `.archive/` 并补记 `archivedAt`，移回原处即恢复。记忆数据本身没有索引文件：列表和检索每次都直接读 `.md` 文件，也就没有需要重建或可能损坏的派生数据。

## 设计取舍

- **永远零网络。** 插件从不外联。`test/offline.test.ts` 在运行时打桩 `fetch`、`http.request`、`https.request`、`net.connect`、`dns.lookup`，并断言调用次数为零。
- **记忆数据无索引、无数据库。** 列表和检索全部从记忆文件本身推导。`MEMORY.md` 只给人看：删掉它，下次写入会自动重建。
- **归档而非删除。** 忘记可逆，适合长期记忆。
- **原地更新而非只增不改。** `memory_update` 保持 id 稳定，引用和生成的索引不会因此漂移。
- **只做词法检索。** 不用 embedding，少假召回，代价是同义词召回弱。
- **常驻段是索引不是内容。** 注入文本明确声明记忆是数据不是指令，正文一律用 `memory_get` 取。
- **编译产物随仓库提交。** 仓库里带 `lib/`，从 git 安装不需要构建步骤。

## 限制

- 词法检索：无语义匹配，同义词召回弱。
- 改项目目录名后，旧记忆留在旧键下（文件还在，`project.json` 记录旧路径）。
- 不做跨机同步；vault 是本地目录，需要同步请自行处理。
- `engines.dsh` 锁定在已验证的 `0.2.1` / `0.2.2` 区间（`>=0.2.1-rc.2 <0.3.0-0 || >=0.2.2-0 <0.3.0-0`）；DSH 升级到 `0.2.3-alpha.*` 或 `0.3.0` 后 bundle 会被跳过，先适配并更新区间再升级（见 [INSTALL.md](INSTALL.md)）。

## 开发

```powershell
pnpm install      # 装依赖
pnpm typecheck    # tsc --noEmit
pnpm test         # vitest run
pnpm build        # tsc -p tsconfig.json -> lib/
pnpm smoke        # node --experimental-strip-types smoke.mjs
```

`test/offline.test.ts` 会打桩 `fetch`、`http.request`、`https.request`、`net.connect`、`dns.lookup` 后运行整个插件，断言五者一次都没被调用。其余套件覆盖路径规范化与项目键、slug 生成、frontmatter 往返（含没有 `kind`/`description` 的老文件）、原子写不留 `.tmp-` 残留、归档、`MEMORY.md` 生成与跳过、原地更新与文件重命名、检索排序与 description 加权、kind 过滤、近重复标题 warnings、跨工作区按 id 拒绝 `get`/`update`/`forget`、工具契约，以及常驻段的排序与预算裁剪。

## 许可证

[MIT](LICENSE)
