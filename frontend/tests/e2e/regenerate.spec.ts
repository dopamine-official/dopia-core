import { expect, signIn, test } from "./fixtures";

test("a member asks for the last reply again and it is replaced", async ({
  page,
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
  await expect(again).toBeHidden();
  await expect(again).toBeVisible();
  await expect(replies).toHaveCount(2);
  expect(await replies.last().innerText()).not.toBe(first);
  await expect(page.locator(".message_wrap.user")).toHaveCount(1);
});
