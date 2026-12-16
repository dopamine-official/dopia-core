import { expect, sent, signIn, test } from "./fixtures";

// CHAT-WEB-49, 51.
test("a member picks the room's model, and an admin turns one off", async ({
  page,
  analytics,
}) => {
  await page.goto("/");
  await signIn(page);
  await page.locator(".card_link").filter({ hasText: "겨울" }).click();
  await expect(page).toHaveURL(/\/chats\//);
  const room = page.url();

  // The default model, left of the send button, with its maker's mark.
  const picker = page.getByRole("button", { name: /^모델 선택/ });
  await expect(picker).toHaveAccessibleName("모델 선택, DeepSeek V4.1 Flash");
  await expect(picker.locator("img")).toHaveAttribute(
    "src",
    "/images/providers/deepseek.svg",
  );
  await picker.click();
  const options = page.getByRole("menuitemradio");
  await expect(options).toHaveCount(3);
  await expect(options.first()).toHaveAttribute("aria-checked", "true");
  await expect(options.nth(1)).toHaveAccessibleName(
    "Claude Opus 5.5, 20 크레딧",
  );
  await options.nth(1).click();
  await expect(picker).toHaveAccessibleName("모델 선택, Claude Opus 5.5");
  // TRACKING-PLAN 6-14.
  const changed = await sent(analytics, "chat_model_changed");
  expect(changed.properties.from_model_id).toBe("deepseek_low");
  expect(changed.properties.to_model_id).toBe("opus_low");
  expect(room).toContain(String(changed.properties.room_id));

  // The operator turns it off, as the admin app does through the model API.
  const status = await page.evaluate(async () => {
    const response = await fetch("/api/v1/admin/chat-models/opus_low", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    return response.status;
  });
  expect(status).toBe(204);

  // The room cannot send with a model that is off until another is picked.
  await page.goto(room);
  const off = page.getByText(
    "이 모델은 비활성화되었어요. 다른 모델로 교체하고 다시 시도해주세요.",
  );
  await expect(off).toBeVisible();
  const input = page.getByLabel("메시지", { exact: true });
  await input.fill("안녕");
  const send = page.getByRole("button", { name: "메시지 보내기" });
  await expect(send).toBeDisabled();
  await input.press("Enter");
  await expect(page.locator(".message_wrap.user")).toHaveCount(0);
  await expect(input).toHaveValue("안녕");
  await picker.click();
  await expect(options).toHaveCount(2);
  await options.filter({ hasText: "GPT-6 Luna" }).click();
  await expect(off).toBeHidden();
  await expect(send).toBeEnabled();
  await send.click();
  await expect(page.locator(".message_wrap.assistant")).toHaveCount(2);
});
