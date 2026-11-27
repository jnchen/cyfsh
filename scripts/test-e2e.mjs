#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BuiltinFallbackDiscovery } from "../packages/cli/dist/index.js";
import { startCyfGatewayServer } from "../packages/gateway/dist/index.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function loadPlaywrightChromium() {
  const candidateAnchors = [
    path.join(rootDir, "package.json"),
    path.resolve(rootDir, "../code-everywhere/packages/clients/webui/package.json"),
  ];
  for (const anchor of candidateAnchors) {
    if (!fs.existsSync(anchor)) continue;
    try {
      const req = createRequire(anchor);
      const pw = req("@playwright/test");
      if (pw?.chromium) return pw.chromium;
    } catch {
      // Try next anchor
    }
  }
  throw new Error(
    "Playwright (@playwright/test) is required to run browser E2E tests. Install with: pnpm add -Dw @playwright/test",
  );
}

const chromium = loadPlaywrightChromium();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cyf-browser-e2e-"));

const server = await startCyfGatewayServer({
  port: 0,
  hostname: "0.0.0.0",
  dbPath: path.join(tmpDir, "e2e.sqlite"),
  discovery: new BuiltinFallbackDiscovery(),
  adapterOptions: { executionMode: "sandbox" },
  staticWebDir: path.join(rootDir, "apps", "web", "dist"),
});

const localStudioUrl = `http://127.0.0.1:${server.port}`;

try {
  const browser = await chromium.launch({ headless: true });

  const ownerCtx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
  });
  const page = await ownerCtx.newPage();
  await page.goto(localStudioUrl, { waitUntil: "networkidle" });

  // 1. Initial state: 0 shares -> Topbar Watchtower button must NOT be rendered
  assert.equal(
    await page.locator("#topbar-watchtower-btn").count(),
    0,
    "Topbar watchtower button should be hidden when 0 shares exist",
  );

  // 2. Create Share #1 (Colleague Share, passwordless) -> verify auto LAN IP & activeShareCount = 1
  await page.getByRole("button", { name: "分享给同事" }).click();
  await page.locator("#mint-public-origin").waitFor({ state: "visible" });
  assert.equal(
    await page.getByText("你的名字").count(),
    0,
    "Share modal must not ask for host/guest display name",
  );
  // Point share origin to localStudioUrl for deterministic headless routing
  await page.locator("#mint-public-origin").fill(localStudioUrl);
  await page.getByRole("button", { name: /生成分享链接/ }).click();
  await page.locator("[role='dialog']").getByText(/\/s\/shr_/).waitFor({ state: "visible" });

  assert.equal(
    (await page.locator("#topbar-watchtower-btn").innerText()).trim(),
    "正在分享 (1)",
    "Topbar must show '正在分享 (1)' when 1 active share is running",
  );

  // 3. Open Split Preview -> colleague chats & triggers grey-zone `pnpm test` approval
  await page
    .locator("[role='dialog']")
    .getByRole("button", { name: "预览同事视角" })
    .click();
  await page.locator("#guest-message-box").waitFor({ state: "visible" });
  await page.locator("#guest-message-box").fill("重复提交返回 409 还是 200？");
  await page.locator("#guest-message-box").press("Enter");
  await page.waitForFunction(() => document.querySelectorAll("main article").length >= 2);

  await page.locator("#guest-message-box").fill("帮我跑一下 pnpm test 验证幂等锁");
  await page.locator("#guest-message-box").press("Enter");
  await page.getByText(/需要发起人.*确认/).waitFor({ state: "visible" });

  // 4. Open Watchtower -> approve `pnpm test` -> verify localized Chinese audit event (zero raw English!)
  await page.locator("#topbar-watchtower-btn").click();
  await page.getByRole("button", { name: "允许执行一次" }).click();
  await page.getByText("已同意单次执行：pnpm test").waitFor({ state: "visible" });

  // 5. End Share #1 -> MUST flip Topbar from '正在分享 (1)' to '历史记录 (1)', close Split View, show '删除此记录', and have ZERO fake '仅归档' button!
  await page.locator("#watchtower-end-share-btn").click();
  await page.locator("#watchtower-delete-share-btn").waitFor({ state: "visible" });

  assert.equal(
    (await page.locator("#topbar-watchtower-btn").innerText()).trim(),
    "历史记录 (1)",
    "Closed shares MUST NOT count as '正在分享'! Must display '历史记录 (1)'",
  );
  assert.equal(
    await page.getByRole("button", { name: /分屏看同事端|收起分屏/ }).count(),
    0,
    "Split preview toggle must disappear once the session's share is ended",
  );
  assert.equal(
    await page.getByRole("button", { name: /仅归档|标记为已采纳/ }).count(),
    0,
    "Confusing no-op '仅归档 / 标记为已采纳' buttons must not exist",
  );
  await page.getByRole("region", { name: "讨论总结" }).waitFor({ state: "visible" });
  console.log("✓ Verified: Ending a share flips Topbar to '历史记录 (1)', closes Split View, and shows clean Handoff Summary");

  // 6. Create Share #2 (Self-Remote w/ passcode 8848) -> Topbar must show '正在分享 (1)' (1 active, NOT 2 total!)
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "发给自己" }).click();
  await page.locator("#mint-passcode-main").fill("8848");
  await page.locator("#mint-public-origin").fill(localStudioUrl);
  await page.getByRole("button", { name: /生成我的远程操控链接/ }).click();
  await page.locator("[role='dialog']").getByText(/\/s\/shr_/).waitFor({ state: "visible" });
  const selfDialogTxt = await page.locator("[role='dialog']").innerText();
  const selfUrlMatch = selfDialogTxt.match(/(http:\/\/127\.0\.0\.1:\d+\/s\/shr_[a-zA-Z0-9_]+#[a-zA-Z0-9_-]+)/);
  assert.ok(selfUrlMatch?.[1], "Expected minted self-remote URL");

  assert.equal(
    (await page.locator("#topbar-watchtower-btn").innerText()).trim(),
    "正在分享 (1)",
    "With 1 ended share + 1 active share, Topbar MUST show '正在分享 (1)', never '(2)'!",
  );

  // Verify mobile passcode unlock & remote guard
  const mobileCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: "zh-CN",
    extraHTTPHeaders: { "X-Forwarded-For": "8.8.8.8" },
  });
  const mobilePage = await mobileCtx.newPage();
  await mobilePage.goto(localStudioUrl, { waitUntil: "networkidle" });
  await mobilePage.getByText("主控台已受本机隔离保护").waitFor({ state: "visible" });

  await mobilePage.goto(selfUrlMatch[1], { waitUntil: "networkidle" });
  await mobilePage.locator("#guest-passcode-input").fill("0000");
  await mobilePage.locator("button[type='submit']").click();
  await mobilePage.getByRole("alert").waitFor({ state: "visible" });

  await mobilePage.locator("#guest-passcode-input").fill("8848");
  await mobilePage.locator("button[type='submit']").click();
  await mobilePage.locator("#guest-message-box").waitFor({ state: "visible" });
  await mobileCtx.close();
  console.log("✓ Verified: Remote isolation guard + Passcode-only unlock + activeShareCount accuracy");

  // 7. Create Share #3 (0-turn share) -> close immediately -> verify 0-turn closed banner (no fake summary), custom ShareHistorySelector (0 <select>), and '清空已结束 (2)'!
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "分享给同事" }).click();
  await page.locator("#mint-public-origin").fill(localStudioUrl);
  await page.getByRole("button", { name: /生成分享链接/ }).click();
  await page
    .locator("[role='dialog']")
    .getByRole("button", { name: "查看实时记录" })
    .click();

  await page.locator("#watchtower-end-share-btn").waitFor({ state: "visible" });
  await page.locator("#watchtower-end-share-btn").click();
  await page.getByText("本次分享已结束，外部链接已失效").waitFor({ state: "visible" });
  assert.equal(
    await page.getByRole("region", { name: "讨论总结" }).count(),
    0,
    "0-turn ended share must not render a fake 0-turn Handoff Summary card",
  );

  // Open custom ShareHistorySelector -> confirm 0 native <select> and test '清空已结束 (2)'!
  assert.equal(await page.locator("select").count(), 0, "Must have 0 native <select> elements");
  await page.locator("#watchtower-share-picker-trigger").click();
  await page.getByRole("button", { name: "全部 (3)", exact: true }).waitFor({ state: "visible" });
  await page.getByRole("button", { name: "进行中 (1)", exact: true }).waitFor({ state: "visible" });
  await page.getByRole("button", { name: "已结束 (2)", exact: true }).waitFor({ state: "visible" });

  await page.locator("#watchtower-clear-ended-btn").click();
  await page.locator("[role='listbox']").waitFor({ state: "hidden" });

  // Now ONLY Share #2 (active) remains! Switch picker shouldn't even be needed since shares.length === 1
  assert.equal(
    (await page.locator("#topbar-watchtower-btn").innerText()).trim(),
    "正在分享 (1)",
  );
  assert.equal(await page.locator("#watchtower-share-picker-trigger").count(), 0);

  // 8. End the final share & click '删除此记录' -> Watchtower shows empty state & Topbar button disappears!
  await page.locator("#watchtower-end-share-btn").click();
  await page.locator("#watchtower-delete-share-btn").waitFor({ state: "visible" });
  assert.equal(
    (await page.locator("#topbar-watchtower-btn").innerText()).trim(),
    "历史记录 (1)",
  );
  await page.locator("#watchtower-delete-share-btn").click();
  await page.getByText("还没有正在进行的分享").waitFor({ state: "visible" });
  assert.equal(
    await page.locator("#topbar-watchtower-btn").count(),
    0,
    "After deleting the last historical record, Topbar share button must disappear cleanly",
  );
  console.log("✓ Verified: Bulk '清空已结束' & single '删除此记录' cleanly purge records and reset Topbar & Watchtower");

  await browser.close();
  console.log("\nALL BROWSER E2E LIFECYCLE ASSERTIONS PASSED!");
} finally {
  await server.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
