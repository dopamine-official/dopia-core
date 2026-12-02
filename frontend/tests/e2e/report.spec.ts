import { expect, signIn, test } from "./fixtures";

test("a member reports the character of a chat room, more than once", async ({
  page,
}) => {
  await page.goto("/");
  await signIn(page);
  await page.locator(".card_link").filter({ hasText: "겨울" }).click();
  await expect(page).toHaveURL(/\/chats\//);

  const open = page.getByRole("button", { name: "신고", exact: true });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "캐릭터 신고" });
  const submit = dialog.getByRole("button", { name: "신고", exact: true });
  // A reason is required; the details are not.
  await expect(submit).toBeDisabled();
  await dialog.getByRole("radio", { name: "기타" }).check();
  await dialog.getByLabel("내용 (선택)").fill("확인 부탁드려요");
  await submit.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("신고가 접수됐어요.")).toBeVisible();

  // The same character can be reported again.
  await open.click();
  await dialog.getByRole("radio", { name: "기타" }).check();
  await submit.click();
  await expect(dialog).toBeHidden();
});
