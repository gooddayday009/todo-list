# todo2 · Windows 灵动岛待办

面向 Windows 10/11 的桌面透明置顶“灵动岛”待办应用，基于 **NSH 0.6.1 + TSX + Rust (SQLite)** 构建，将今日任务、定时提醒、群机器人通知与历史报表收纳在屏幕顶部的轻量胶囊中。当前版本：**0.1.2**。

## 界面预览

<img width="680" height="770" alt="image" src="https://github.com/user-attachments/assets/82fcdd48-b873-47c8-b6a4-495326ef6586" />
<img width="706" height="699" alt="image" src="https://github.com/user-attachments/assets/ef54d925-531a-4597-bf6e-182a7875a6e9" />

## 核心功能

- **桌面灵动岛**：透明、无边框、始终置顶且不占任务栏；折叠态显示今日待办数与下一项任务，悬停自动展开，鼠标移出自动收缩。
- **今日清单与富文本备注**：支持快速语法（如输入 `14:30`、`明天 09:00` 自动识别提醒时间）、标题重命名、富文本备注与任务完成状态切换；跨天未完成任务自动顺延到今日。
- **桌面弹窗与群机器人提醒**：任务到期弹出桌面置顶提醒卡片，并支持同步推送到**企业微信、飞书、钉钉**自定义群机器人（含错过的过期提醒补发）。
- **月历历史报表**：按月查看每日完成率与任务明细，快速回顾历史记录。
- **贴边停靠与快捷键**：拖动胶囊靠近屏幕左/右/上边缘自动吸附为迷你停靠把手；支持全局快捷键 `Alt + Q`（显示/隐藏岛）与 `Alt + N`（快速添加任务）。
- **本地存储与备份**：数据保存在本机 SQLite 数据库，支持界面透明度调节、开机自启与 JSON 备份导入/导出。

## 下载与安装

前往 [GitHub Releases](https://github.com/gooddayday009/todo-list/releases) 下载最新版本的 Windows x64 安装包（`todo2_<版本>_x64-setup.exe`）或免安装便携包（`todo2_<版本>_x64-portable.zip`）。

最新开发构建也可在 [Windows 自动构建与发布](https://github.com/gooddayday009/todo-list/actions/workflows/build-windows.yml) 的成功运行页面下载 **Artifacts**。

## 自动构建与发布流程

仓库内置完整的 GitHub Actions CI/CD 流程：

1. **日常构建验证**（[build-windows.yml](.github/workflows/build-windows.yml)）：推送 `main` 分支或提交 PR 时自动校验多处版本号一致性、执行 `nsh check` 与隔离数据库的 `nsh test`，构建 NSIS 安装包及便携压缩包并生成 `SHA256SUMS.txt` 上传至 Artifacts。
2. **自动发版**：
   - 推送版本标签（如 `git tag v0.1.1 && git push origin v0.1.1`），或在 Actions 页面手动运行 **Windows 自动构建与发布** 并勾选 `publish_release`，即可在构建验证通过后自动创建/更新 GitHub Release。
   - 也可使用 [发布已有安装包](.github/workflows/publish-release.yml) 工作流，指定已通过的 Actions `run_id` 直接将构建产物发布为正式版本。

## 本地开发与构建

环境要求：Windows 10/11 x64、Rust stable (`x86_64-pc-windows-msvc`)、[NSH 0.6.1](https://nsh.dev) 及 NSIS 3（用于生成 `setup.exe` 安装包）。

```powershell
# 安装 NSH 0.6.1（若尚未安装）
$env:NSH_VERSION = 'v0.6.1'
irm https://nsh.dev/install.ps1 | iex

cd todo2
nsh check
$env:TODO2_DB = "$env:TEMP\todo2-dev.db"
nsh test
nsh run --target windows
```

打包发布产物与安装包：

```powershell
cd todo2
nsh package --target windows
makensis /INPUTCHARSET UTF8 installer.nsi
```

构建产物位于 `todo2/.nsh/out/todo2/`、`todo2/.nsh/out/todo2.zip` 与 `todo2/.nsh/out/todo2-setup.exe`。

## 项目结构

- `todo2/App.tsx`：灵动岛胶囊、今日清单、月历历史报表、设置面板与交互逻辑。
- `todo2/src/`：Rust 原生模块（`lib.rs` SQLite 存储与备份、`webhook.rs` 群机器人通知、`island_input.rs` 原生窗口拖动与指针检测）。
- `todo2/installer.nsi`：Windows NSIS 安装与卸载脚本。
- `.github/workflows/`：Windows 自动构建测试与 GitHub Release 发布工作流。
- [群机器人通知说明](docs/NOTIFICATIONS.md)、[开发约定](AGENTS.md)。

本地数据默认位于 `%APPDATA%\com.todo2.app\todo2.db`，机器人与轻量配置位于同目录 `settings.json`。
