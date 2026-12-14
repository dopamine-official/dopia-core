import { type Page } from "@playwright/test";
import { test, expect, sent, signIn } from "./fixtures";

// The other specs answer the name modal on sight; here it is the subject.
test.use({ autoUserName: false });

async function openNewRoom(page: Page) {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "오리지널", exact: true }),
  ).toBeVisible();
  await signIn(page);
  await page
    .getByRole("button", { name: "겨울 대화 시작", exact: true })
    .click();
  return page.getByRole("dialog", { name: "어떤 이름으로 불러드릴까요?" });
}
const message = (page: Page) =>
  page.getByRole("textbox", { name: "메시지", exact: true });
const log = (page: Page) => page.getByRole("log", { name: "대화 메시지" });

test("a new room asks for a name before its first message and keeps it", async ({
  page,
  analytics,
}) => {
  const dialog = await openNewRoom(page);
  const name = dialog.getByRole("textbox");
  const start = dialog.getByRole("button", { name: "시작", exact: true });
  await expect(name).toBeFocused();
  await expect(name).toHaveAttribute("maxlength", "20");
  await expect(start).toBeDisabled();
  await expect(log(page)).toBeEmpty();
  await sent(analytics, "user_name_modal_viewed");
  await name.fill("   ");
  await expect(start).toBeDisabled();
  await name.fill("  하늘 ");
  await name.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(log(page)).not.toBeEmpty();
  await expect(message(page)).toBeFocused();
  await sent(analytics, "user_name_submit_clicked", { name_length: 2 });
  await sent(analytics, "user_name_saved", { used_nickname: false });
  // The room has its name: coming back does not ask again.
  await page.reload();
  await expect(log(page)).not.toBeEmpty();
  await expect(page.locator("dialog.user_name_modal")).toHaveCount(0);
});

test("closing the name modal starts the room with the nickname", async ({
  page,
  analytics,
}) => {
  const dialog = await openNewRoom(page);
  await dialog.getByRole("button", { name: "닫기", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(log(page)).not.toBeEmpty();
  await expect(message(page)).toBeEnabled();
  await sent(analytics, "user_name_modal_closed", { method: "button" });
  await sent(analytics, "user_name_saved", { used_nickname: true });
});
