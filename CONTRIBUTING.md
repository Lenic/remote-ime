# 协作约定

2026-12-16 Lenic 定。

## 分支

- 每个功能一个分支开发，不在同一分支堆所有功能。
- 分支名：`feat/<功能>`、`fix/<问题>`、`docs/<文档>`。
- main 只合已确认的 PR，不直接推功能代码。

## Pull Request 与 Review

- 开发完成后在 GitHub 创建 PR，最终由 Lenic 确定合并。
- 互相 Review：Lenic 的 PR 由 Muse 看并给意见；Muse 的 PR 由 Lenic 审。

## 文档标准

2026-12-16 Lenic 定，适用于所有项目，不只本仓库。

- 开头用状态表 + 修订记录表，不写一长句堆砌的修订流水账。
- 背景与原则分段，要点用列表。
- 长段落拆分，枚举改列表，密集信息改表格。
- 标题层级一致，术语统一；长文档加目录。
- 开放问题 / 待拍板逐条列，推荐默认单独一行。
- 整理排版不改语义；原始想法原文保留，只调排版。

## 依赖管理

2026-12-16 Lenic 定。

- Node 版本由 fnm 管理，固化在仓库根目录 `.node-version`；进入仓库先 `fnm use`。
- pnpm 由 corepack 管理，版本固化在根目录 `package.json` 的 `packageManager` 字段；首次 `corepack enable` 后直接用 `pnpm`。
- 依赖用 pnpm workspace 管理（根目录 + `server/`），锁文件 `pnpm-lock.yaml` 进仓库；不要用 npm/yarn，不要提交 `package-lock.json`。
- 升级 Node/pnpm 时同步改 `.node-version`、`packageManager` 与 `engines`，并重新 `pnpm install` 更新锁文件。

## 测试

2026-12-17 Lenic 定，适用于所有项目，不只本仓库。

- 每个新功能 / 改动都要补上对应的测试用例，防止后续改动影响已有功能时能及时发现并修正。
- 改完跑全量测试（不只跑新增的），并报告结果。
- 跑不了的（如本机无 Emacs 跑不了 ERT）要明确说明，不能默认通过。
