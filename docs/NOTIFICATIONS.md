# 群机器人通知与交互说明

设置页底部的「群机器人通知」支持企业微信、飞书、钉钉，各平台独立开关，可以同时启用。

1. 在目标群创建自定义机器人，复制平台生成的 Webhook 地址。
2. 填入对应平台配置；飞书、钉钉开启加签时填写签名密钥。
3. 如设置关键词校验，关键词可设为 `todo2`，测试通知和任务提醒均包含该词。
4. 点击「发送测试消息」会使用当前表单内容向该群发送一条测试通知，不会自动落盘保存。
5. 点击「保存通知配置」后，到期提醒和启动时扫描到的错过提醒都会发送到所有已启用的平台。

应用运行期间实时扫描到期提醒；关闭期间错过的提醒会在下次启动时汇总补发。本地提醒弹窗保留，网络推送在独立后台线程运行，单次超时 10 秒，失败不阻塞界面。当前只发送任务标题，不发送备注；超长批次会自动截断并提示在 `todo2` 内查看。

Webhook 地址与密钥保存在 `%APPDATA%\com.todo2.app\settings.json`，界面使用密码框遮挡且不在错误信息中回显令牌。导出的任务备份 JSON 不包含通知密钥配置。

协议参考：[飞书自定义机器人](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot)、[钉钉安全设置](https://open.dingtalk.com/document/robots/customize-robot-security-settings)、[企业微信群机器人](https://developer.work.weixin.qq.com/document/path/91770)。

## 面板自动收展体验

`todo2` 使用原生窗口尺寸切换与 TSX 响应式信号驱动界面：
- 折叠态悬停胶囊自动展开面板；鼠标离开窗口后（含历史报表与设置页，除非正在聚焦输入框编辑、打开任务编辑浮层或系统文件对话框）自动收缩回胶囊。
- 按住滑块拖拽越出窗口边界时保持展开，松手后若指针仍在窗外则自动收缩。

## 验证命令

- 在 `todo2/` 目录设置隔离环境变量 `TODO2_DB` 后执行 `nsh check`、`nsh test` 与 `nsh test --target windows`。
- 执行 `nsh package --target windows` 与 `makensis /INPUTCHARSET UTF8 installer.nsi` 生成便携目录与 Windows 安装包。
