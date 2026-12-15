import { expect, sent, signIn, test } from "./fixtures";

// CHAT-WEB-49, 51, 53, 54.
test("a member picks the room's model, and an admin turns one off", async ({
  page,
  analytics,
}) => {
  // Without the admin login, /admin asks for it (CHAT web 2-2-8).
  await page.goto("/admin");
  await expect(
    page.getByRole("heading", { name: "관리자 로그인" }),
  ).toBeVisible();
  // Apart from the service: its terms are not asked here.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.goto("/admin?denied=1");
  await expect(page.locator("main").getByRole("alert")).toHaveText(
    "잘못된 접근입니다.",
  );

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

  // The admin signs in and gives it a price and turns it off.
  await page.goto("/admin");
  await page.getByRole("button", { name: "구글로 로그인" }).click();
  // The dashboard opens first; the models are a section of the menu.
  await page
    .getByRole("navigation")
    .getByRole("button", { name: "모델 관리" })
    .click();
  await expect(page.getByRole("row")).toHaveCount(4);
  // The default stays on; a model that is off cannot become the default.
  await expect(page.getByLabel("deepseek_low 켜짐")).toBeDisabled();
  const credits = page.getByLabel("opus_low 턴당 크레딧");
  await credits.fill("50");
  await credits.press("Enter");
  await expect(page.getByLabel("opus_low 턴당 크레딧")).toHaveValue("50");
  await page.getByLabel("opus_low 켜짐").click();
  await expect(page.getByLabel("opus_low 켜짐")).not.toBeChecked();
  await expect(page.getByLabel("opus_low 기본 모델")).toBeDisabled();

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

// CHAT web 2-2-8: the admin screen is Korean whatever the site language.
test("the admin screen stays Korean on another site language", async ({
  page,
}) => {
  await page.goto("/");
  await signIn(page);
  await page.evaluate(() => localStorage.setItem("dopia:locale", "en-US"));
  await page.goto("/admin");
  await page.getByRole("button", { name: "구글로 로그인" }).click();
  await expect(page.getByRole("heading", { name: "성과 지표" })).toBeVisible();
  // Logging out goes back to the login screen.
  await page.getByRole("button", { name: "로그아웃" }).click();
  await expect(
    page.getByRole("heading", { name: "관리자 로그인" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "구글로 로그인" }).click();
  await expect(page.getByRole("heading", { name: "성과 지표" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "ko-KR");
  // The saved choice is untouched, so other pages are still English.
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("lang", "en-US");
});
