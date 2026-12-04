# AGENTS.md — todo2 项目约定

todo2 是 Windows 10/11 透明置顶灵动岛待办应用。**当前只维护 `todo2/`**：界面用 TSX（`App.tsx`），后端是 Rust（`src/lib.rs` 提供 SQLite 原生模块，`src/webhook.rs` 负责群机器人通知，`src/island_input.rs` 负责原生拖动与指针检测），框架为 NSH，版本固定 0.6.1。与用户交流、代码注释、文档一律使用简体中文。

## 范围

- 专注计时、倒计时、专注记录按用户要求永久跳过。胶囊显示“今日 N 项 · 下一项:xxx”，面板顶部是今日概览卡。数据库中的 `focus_sessions` / `focus_minutes` 字段仅作旧版兼容保留。
- 深浅色跟随、云同步、全屏让位仍是 v2 候选。

## 构建与运行

在 `todo2/` 下使用 NSH 命令行：

```powershell
cd todo2
nsh check
nsh test
nsh run --target windows
nsh package --target windows
```

- 本仓库本地开发可使用 `.tools\nsh\bin\nsh.exe`（NSH 0.6.1），使用前把 `.tools\nsh\bin` 加入 `PATH`；CI 环境从 `longbridge/nsh` 的 `v0.6.1` 正式发布包安装。
- 本地开发时 crates.io 沿用已配置的镜像，不要改镜像配置。
- 构建产物在 `todo2/.nsh/out/`，`.nsh/`、`target/`、`dist/` 不入库。安装脚本为 `todo2/installer.nsi`，行为与 `nsh package` 生成的 `todo2.iss` 对齐。
- 测试前设置 `TODO2_DB` 指向临时数据库，以免改动真实任务；不设置时使用 `%APPDATA%\com.todo2.app\todo2.db`（首次启动若不存在会自动复制迁移旧版数据库与设置）。机器人与轻量配置存放在同目录的 `settings.json`，其中含 webhook 密钥，贴日志或配置前先脱敏。
- 修改版本号时同步 `todo2/Cargo.toml`、`todo2/nsh.json`、`todo2/installer.nsi` 及 `todo2/App.tsx` 关于文案，打包只在用户明确要求或问题修复完成后进行，不要顺手打包。

## 验证

- `nsh check` 与 `nsh test` 必须零错误；涉及窗口或输入的改动再跑一遍 `nsh test --target windows`（真窗口）。
- 首启窗口逻辑尺寸 380×64，主显示器工作区顶部居中、留白 8px；展开 420×580，左右停靠把手 16×100，顶部把手 100×16。贴边阈值 36 逻辑 px。`todo2/geometry-test.ps1` 用于核对几何。
- 合成鼠标不能验证拖动循环。透明合成、拖动、展开、停靠、提醒到达、备份文件对话框由用户现场实测反馈。

## 实现约束

- 隐藏岛只能隐藏窗口，不得销毁主窗口，以便托盘与 `Alt+Q` 随时恢复。
- 窗口移动与缩放异步；锚点应使用目标几何缓存，避免写后立刻回读。
- 只有真实拖动后的停稳才参与贴边吸附和位置保存，程序性移动不得误判为拖动。
- 数据改动后刷新今日任务；提醒扫描必须在事务中标记已触发，避免重复通知。
- 界面图标不得使用 ⚙ ⏰ ⋯ ↵ ⌃ ⌄ 等字体符号：界面字体缺这些字形会显示成方块，用 `assets/icons/*.svg` 配合 `Icon` 组件（`tintColor` 着色）。
- NSH 按 Solid 语义运行：组件函数只执行一次，函数体里读取的信号不会触发更新。派生值要写成访问器并在 JSX 里调用；不含输入框的视图可整体包进 `<>{xxxView()}</>`，含输入框的视图不要整体重建，否则会丢焦点。
- 注释只解释约束和原因，不复述代码。
