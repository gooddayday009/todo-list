import { expect, open, test, type App } from "nsh/test";

// 真窗口上指针移入可能已触发悬停展开，先按状态判断再点击展开按钮。
async function expand(app: App) {
  if (!app.texts().includes("今日概览")) await app.press("label:展开面板");
  if (!app.texts().includes("今日概览")) await app.press("label:展开面板");
}

test("显示待办胶囊", async () => {
  const app = await open("./App.tsx");
  expect(app.texts()).toContain("待办");
});

test("胶囊正文右键可打开控制菜单并停靠顶部", async () => {
  const app = await open("./App.tsx", { platform: "windows" });
  await app.rightClick("id:pill-body");
  const labels = app.menu()?.map((item) => item.label);
  expect(labels).toContain("停靠到左缘");
  expect(labels).toContain("停靠到右缘");
  expect(labels).toContain("停靠到上方");
  expect(labels).toContain("设置");
  expect(labels).toContain("隐藏（Alt+Q 恢复）");
  await app.chooseMenuItem("停靠到上方");
  await app.waitFor("label:取消停靠");
  expect(app.texts()).toContain("todo");
  await app.press("label:取消停靠");
  await app.waitFor("id:pill-body");
});

test("正文悬停展开后可用箭头收起", async () => {
  const app = await open("./App.tsx", { platform: "windows" });
  await app.hover("id:pill-body");
  await app.waitFor("label:收起面板");
  expect(app.texts()).toContain("今日概览");
  await app.press("label:收起面板");
  await app.waitFor("label:展开面板");
  expect(app.texts()).not.toContain("今日概览");
});

test("打开历史报表不崩溃", async () => {
  const app = await open("./App.tsx");
  await expand(app);
  await app.press("label:历史报表");
  expect(app.texts()).toContain("历史报表");
});

test("界面不再使用会显示成方块的字体符号", async () => {
  const app = await open("./App.tsx");
  await expand(app);
  const glyphs = /[⚙⏰⋯↵⌃⌄✓‹›]/;
  for (const text of app.texts()) expect(glyphs.test(text)).toBe(false);
  await app.press("label:设置");
  for (const text of app.texts()) expect(glyphs.test(text)).toBe(false);
});

test("添加任务后清单、概览和胶囊立即刷新", async () => {
  const app = await open("./App.tsx");
  await expand(app);
  await app.setViewport(420, 580);
  await app.type("id:quick-input", "刷新验证任务");
  await app.press("label:添加待办");
  const texts = app.texts();
  expect(texts).toContain("刷新验证任务");
  expect(texts.some((text) => text.startsWith("今日") && text.includes("下一项:刷新验证任务"))).toBe(true);
});

// 用户反馈“滑动就会崩溃”：覆盖今日清单滚动、设置页滚动和透明度滑条拖动。
// 运行前需设置 TODO2_DB 指向临时数据库，本测试会写入任务。
test("滚动清单、设置页和拖动透明度滑条不崩溃", async () => {
  const app = await open("./App.tsx");
  await expand(app);
  // 无头运行没有真实窗口，setBounds 不改变视口，需手动给出展开尺寸。
  await app.setViewport(420, 580);
  for (let i = 1; i <= 15; i++) {
    await app.type("id:quick-input", `滚动测试任务 ${i}`);
    await app.press("label:添加待办");
  }
  expect(app.texts()).toContain("滚动测试任务 15");
  await app.scroll("id:today-scroll", 300);
  await app.scroll("id:today-scroll", -300);
  await app.press("label:设置");
  expect(app.texts()).toContain("100%");
  await app.drag("label:透明度滑块", { x: -120, y: 0 });
  expect(app.texts().some((text) => /^(7\d|8\d|9\d)%$/.test(text))).toBe(true);
  await app.drag("label:透明度滑块", { x: 120, y: 0 });
  expect(app.texts()).toContain("100%");
  await app.press("id:topdock-switch");
  expect(app.storage()["top-dock"]).toBe("false");
  await app.press("id:topdock-switch");
  expect(app.storage()["top-dock"]).toBe("true");
  await app.scroll("id:settings-scroll", 400);
  await app.scroll("id:settings-scroll", -400);
  expect(app.texts()).toContain("设置");
});

test("行内编辑槽与群机器人三平台选项卡可正常切换", async () => {
  const app = await open("./App.tsx", { platform: "windows" });
  await expand(app);
  await app.setViewport(420, 580);
  await app.hover("text:刷新验证任务");
  await app.press("label:设提醒");
  expect(app.texts()).toContain("富文本备注");
  await app.press("text:取消");

  await app.press("label:设置");
  expect(app.texts()).toContain("启用企业微信推送");
  await app.press("text:飞书");
  expect(app.texts()).toContain("启用飞书推送");
  expect(app.texts()).toContain("签名密钥（开启加签时填写）");
  await app.press("text:钉钉");
  expect(app.texts()).toContain("启用钉钉推送");
  await app.press("label:返回今日");
  expect(app.texts()).toContain("今日概览");
});
