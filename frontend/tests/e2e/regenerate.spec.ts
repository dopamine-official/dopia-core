import { expect, sent, signIn, test } from "./fixtures";

test("a member asks for the last reply again and it is replaced", async ({
  page,
  analytics,
}) => {
  await page.goto("/");
  await signIn(page);
  await page.locator(".card_link").filter({ hasText: "겨울" }).click();
  await expect(page).toHaveURL(/\/chats\//);

  const again = page.getByRole("button", { name: "답변 다시 생성" });
  // The room's first message is not a reply.
  await expect(again).toBeHidden();
  await page.getByLabel("메시지", { exact: true }).fill("안녕");
  await page.getByRole("button", { name: "메시지 보내기" }).click();
  const replies = page.locator(".message_wrap.assistant");
  await expect(again).toBeVisible();
  await expect(replies).toHaveCount(2);
  const first = await replies.last().innerText();

  await again.click();
  // TRACKING-PLAN 6-8.
  const clicked = await sent(analytics, "reply_regenerate_clicked");
  expect(clicked.properties.page).toBe("chat_room");
  expect(page.url()).toContain(String(clicked.properties.room_id));
  expect(clicked.properties.character_id).toBeTruthy();
  await expect(again).toBeHidden();
  await expect(again).toBeVisible();
  await expect(replies).toHaveCount(2);
  expect(await replies.last().innerText()).not.toBe(first);
  await expect(page.locator(".message_wrap.user")).toHaveCount(1);
});

test("a member marks the last reply good or bad", async ({ page }) => {
  await page.goto("/");
  await signIn(page);
  await page.locator(".card_link").filter({ hasText: "겨울" }).click();
  await expect(page).toHaveURL(/\/chats\//);
  const up = page.getByRole("button", { name: "좋아요", exact: true });
  const down = page.getByRole("button", { name: "싫어요", exact: true });
  // The room's first message is not a reply.
  await expect(up).toBeHidden();
  await page.getByLabel("메시지", { exact: true }).fill("안녕");
  await page.getByRole("button", { name: "메시지 보내기" }).click();

  // The mock answers inside the page: a reload before the answer would drop the request.
  const saved = () =>
    page.waitForResponse((response) => response.url().endsWith("/rating"));
  let answer = saved();
  await up.click();
  await expect(up).toHaveAttribute("aria-pressed", "true");
  await answer;
  // The other mark replaces it, and the mark is still there after a reload.
  answer = saved();
  await down.click();
  await expect(up).toHaveAttribute("aria-pressed", "false");
  await expect(down).toHaveAttribute("aria-pressed", "true");
  await answer;
  await page.reload();
  await expect(down).toHaveAttribute("aria-pressed", "true");
  // The same mark again takes it back.
  await down.click();
  await expect(down).toHaveAttribute("aria-pressed", "false");

  // A regenerated reply starts unrated.
  await up.click();
  await page.getByRole("button", { name: "답변 다시 생성" }).click();
  await expect(up).toBeHidden();
  await expect(up).toHaveAttribute("aria-pressed", "false");
});
