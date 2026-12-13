import { expect, sent, signIn, test } from "./fixtures";

test("the menu shows the credits left, and a member with none cannot send", async ({
  page,
}) => {
  await page.goto("/");
  await signIn(page);
  await page.locator(".card_link").filter({ hasText: "겨울" }).click();
  await expect(page).toHaveURL(/\/chats\//);
  // The name modal is answered once the input is enabled; anything earlier races it.
  const input = page.getByLabel("메시지", { exact: true });
  await expect(input).toBeEnabled();
  const profile = page.getByRole("button", { name: "내 프로필", exact: true });
  const menu = page.locator("#profile_menu");
  await profile.click();
  await expect(menu).toContainText("크레딧 1,000");
  await page.keyboard.press("Escape");

  await input.fill("안녕");
  await page.getByRole("button", { name: "메시지 보내기" }).click();
  await expect(page.locator(".message_wrap.assistant")).toHaveCount(2);
  await profile.click();
  await expect(menu).toContainText("크레딧 980");
  await page.keyboard.press("Escape");

  // The preview keeps its state in the browser: spend everything there.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("dopia-preview-v1");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const store = open.result
            .transaction("state", "readwrite")
            .objectStore("state");
          const read = store.get("current");
          read.onsuccess = () => {
            const state = read.result;
            for (const id of Object.keys(state.credits)) state.credits[id] = 0;
            store.put(state, "current").onsuccess = () => resolve();
          };
        };
      }),
  );
  await input.fill("하나 더");
  await page.getByRole("button", { name: "메시지 보내기" }).click();
  await expect(page.locator(".inline_error")).toHaveText("크레딧이 부족해요.");
  await expect(input).toHaveValue("하나 더");
  await expect(page.locator(".message_wrap.user")).toHaveCount(1);
  await page.getByRole("button", { name: "답변 다시 생성" }).click();
  await expect(page.locator(".inline_error")).toHaveText("크레딧이 부족해요.");
});

test("the top-up window opens on the free tab, where attendance gives credits once", async ({
  page,
  analytics,
}) => {
  await page.goto("/");
  await signIn(page);
  await page.getByRole("button", { name: "내 프로필", exact: true }).click();
  await page.getByRole("button", { name: "충전", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "크레딧 충전" });
  await expect(dialog.getByRole("tab", { name: "무료 충전" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await sent(analytics, "charge_modal_viewed", { trigger: "profile_menu" });
  await dialog.getByRole("button", { name: "출석 체크 +100" }).click();
  await sent(analytics, "attendance_clicked");
  await sent(analytics, "attendance_succeeded", { credits: 100 });
  await expect(
    dialog.getByRole("button", { name: "출석 완료" }),
  ).toBeDisabled();
  await dialog.getByRole("tab", { name: "유료 충전" }).click();
  await sent(analytics, "charge_tab_clicked", { tab: "paid" });
  // The tab already on screen is not a change.
  await dialog.getByRole("tab", { name: "유료 충전" }).click();
  await expect(dialog).toContainText("결제 기능은 준비중입니다.");
  await page.keyboard.press("Escape");
  await sent(analytics, "charge_modal_closed", {
    tab: "paid",
    method: "escape",
  });
  expect(
    analytics.filter((item) => item.event === "charge_tab_clicked"),
  ).toHaveLength(1);
  await page.getByRole("button", { name: "내 프로필", exact: true }).click();
  await expect(page.locator("#profile_menu")).toContainText("크레딧 1,100");
});
