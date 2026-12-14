import { type Page } from "@playwright/test";
import { expect, fires, signIn, silent, test } from "./fixtures";
import { installStubs, setStubs } from "./stubs";

// TRACKING-PLAN 7: My Page events. One test per event: a test that passes proves its event
// (TRACKING 2-TEST-CASE). Logout and withdrawal success are server events.

const dialog = (page: Page) => page.getByRole("dialog");
const editButton = (page: Page) =>
  page.getByRole("button", { name: "프로필 수정", exact: true });
const save = (page: Page) =>
  dialog(page).getByRole("button", { name: "저장", exact: true });
const photo = (page: Page) => page.getByLabel("프로필 사진", { exact: true });
// A 1×1 PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const me = { page: "me", is_member: true };
const nickname = (page: Page) => page.getByLabel("닉네임", { exact: true });
const file = (name: string, mimeType: string, buffer: Buffer) => ({
  name,
  mimeType,
  buffer,
});
const withdrawButton = (page: Page) =>
  page.getByRole("button", { name: "회원 탈퇴", exact: true });

/** Logs in on home and opens My Page. */
async function profile(page: Page) {
  await page.goto("/");
  await signIn(page);
  await page.goto("/me");
  await expect(editButton(page)).toBeVisible();
}

test("me_viewed", async ({ page, analytics }) => {
  // A guest goes on to the login modal: not a view.
  await silent(page, analytics, "me_viewed", async () => {
    await page.goto("/me");
    await expect(dialog(page)).toBeVisible();
  });
  await page.goto("/");
  await signIn(page);
  await fires(page, analytics, "me_viewed", me, async () => {
    await page.getByRole("button", { name: "내 프로필", exact: true }).click();
    await page
      .getByRole("navigation", { name: "내 메뉴", exact: true })
      .getByRole("link")
      .first()
      .click();
    await expect(editButton(page)).toBeVisible();
  });
});

test("profile_edit_clicked", async ({ page, analytics }) => {
  await profile(page);
  await fires(page, analytics, "profile_edit_clicked", me, () =>
    editButton(page).click(),
  );
  await expect(dialog(page)).toBeVisible();
});

test("profile_photo_selected", async ({ page, analytics }) => {
  await profile(page);
  await editButton(page).click();
  const cases = [
    ["invalid_type", file("note.txt", "text/plain", Buffer.from("no image"))],
    [
      "too_large",
      file("big.png", "image/png", Buffer.alloc(4 * 1024 * 1024 + 1)),
    ],
    ["accepted", file("face.png", "image/png", PNG)],
  ] as const;
  for (const [result, picked] of cases)
    await fires(
      page,
      analytics,
      "profile_photo_selected",
      { ...me, result },
      () => photo(page).setInputFiles(picked),
    );
});

test("profile_save_clicked", async ({ page, analytics }) => {
  await installStubs(page);
  await profile(page);
  await editButton(page).click();
  await nickname(page).fill("저장 누름");
  // Sent before the request, whatever its outcome: once failing, once going through.
  for (const stubs of [
    [{ path: "/api/v1/account/me", method: "PATCH", status: 503 }],
    [],
  ]) {
    await setStubs(page, stubs);
    await fires(page, analytics, "profile_save_clicked", me, () =>
      save(page).click(),
    );
  }
  await expect(dialog(page)).toHaveCount(0);
});

test("profile_updated", async ({ page, analytics }) => {
  test.setTimeout(90_000);
  await profile(page);
  const changes = {
    both: async () => {
      await photo(page).setInputFiles(file("face.png", "image/png", PNG));
      await nickname(page).fill("기록 확인");
    },
    nickname: () => nickname(page).fill("기록 확인 둘"),
    photo: () => photo(page).setInputFiles(file("face.png", "image/png", PNG)),
  };
  for (const [changed, change] of Object.entries(changes)) {
    await editButton(page).click();
    await change();
    await fires(page, analytics, "profile_updated", { ...me, changed }, () =>
      save(page).click(),
    );
    await expect(dialog(page)).toHaveCount(0);
  }
});

test("profile_update_failed", async ({ page, analytics }) => {
  await profile(page);
  await editButton(page).click();
  // A photo the check refuses is recorded as profile_photo_selected only.
  await silent(page, analytics, "profile_update_failed", () =>
    photo(page).setInputFiles(
      file("note.txt", "text/plain", Buffer.from("no image")),
    ),
  );
  // Nothing changed: the server refuses it.
  await fires(
    page,
    analytics,
    "profile_update_failed",
    { ...me, code: "invalid_input" },
    () => save(page).click(),
  );
  await expect(dialog(page)).toBeVisible();
});

test("profile_edit_closed", async ({ page, analytics }) => {
  test.setTimeout(90_000);
  await installStubs(page);
  await profile(page);
  const closes = {
    cancel: () =>
      dialog(page).getByRole("button", { name: "취소", exact: true }).click(),
    close: () =>
      dialog(page).getByRole("button", { name: "닫기", exact: true }).click(),
    escape: () => page.keyboard.press("Escape"),
    outside: () => page.mouse.click(4, 4),
  };
  for (const [method, close] of Object.entries(closes)) {
    await editButton(page).click();
    await fires(
      page,
      analytics,
      "profile_edit_closed",
      { ...me, method },
      close,
    );
    await expect(dialog(page)).toHaveCount(0);
  }
  // A save closes the modal without counting as closed, and so does Esc while it saves.
  await setStubs(page, [
    { path: "/api/v1/account/me", method: "PATCH", delay: 1500 },
  ]);
  await editButton(page).click();
  await nickname(page).fill("저장 중 닫기");
  await silent(page, analytics, "profile_edit_closed", async () => {
    await save(page).click();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
  });
});

test("logout_clicked", async ({ page, analytics }) => {
  await profile(page);
  // Sent as the member, though PostHog starts over right after a logout that succeeds.
  await fires(page, analytics, "logout_clicked", me, () =>
    page.getByRole("button", { name: "로그아웃", exact: true }).click(),
  );
  await expect(page).toHaveURL("/");

  // From the profile menu, on the screen under it.
  await signIn(page);
  await page.getByRole("button", { name: "내 프로필", exact: true }).click();
  await fires(
    page,
    analytics,
    "logout_clicked",
    { page: "home", is_member: true },
    () =>
      page
        .getByRole("navigation", { name: "내 메뉴", exact: true })
        .getByRole("button", { name: "로그아웃", exact: true })
        .click(),
  );
});

test("logout_failed", async ({ page, analytics }) => {
  await installStubs(page);
  await profile(page);
  await setStubs(page, [{ path: "/api/v1/account/logout", status: 503 }]);
  await fires(
    page,
    analytics,
    "logout_failed",
    { ...me, code: "e2e_down" },
    () => page.getByRole("button", { name: "로그아웃", exact: true }).click(),
  );
  await expect(page).toHaveURL("/me");
});

test("withdraw_clicked", async ({ page, analytics }) => {
  await profile(page);
  await fires(page, analytics, "withdraw_clicked", me, () =>
    withdrawButton(page).click(),
  );
  await expect(dialog(page)).toBeVisible();
});

test("withdraw_cancelled", async ({ page, analytics }) => {
  test.setTimeout(90_000);
  await profile(page);
  const closes = {
    cancel: () =>
      dialog(page).getByRole("button", { name: "취소", exact: true }).click(),
    escape: () => page.keyboard.press("Escape"),
    outside: () => page.mouse.click(4, 4),
  };
  for (const [method, close] of Object.entries(closes)) {
    await withdrawButton(page).click();
    await fires(
      page,
      analytics,
      "withdraw_cancelled",
      { ...me, method },
      close,
    );
    await expect(dialog(page)).toHaveCount(0);
  }
  // The close button counts as cancel.
  await withdrawButton(page).click();
  await fires(
    page,
    analytics,
    "withdraw_cancelled",
    { ...me, method: "cancel" },
    () =>
      dialog(page).getByRole("button", { name: "닫기", exact: true }).click(),
  );
});

/** Opens the withdrawal modal and ticks the confirmation the button waits for. */
async function readyToWithdraw(page: Page) {
  await withdrawButton(page).click();
  const confirm = dialog(page).getByRole("button", {
    name: "회원 탈퇴",
    exact: true,
  });
  await expect(confirm).toBeDisabled();
  await dialog(page)
    .getByLabel("크레딧이 소멸되고 환불되지 않는 것을 확인했습니다")
    .check();
  return confirm;
}

test("withdraw_confirmed", async ({ page, analytics }) => {
  await profile(page);
  const confirm = await readyToWithdraw(page);
  // Sent as the member, before the request that ends the membership.
  await fires(page, analytics, "withdraw_confirmed", me, () => confirm.click());
  await expect(page).toHaveURL("/");
});

test("withdraw_failed", async ({ page, analytics }) => {
  await installStubs(page);
  await profile(page);
  await setStubs(page, [{ path: "/api/v1/account/withdraw", status: 503 }]);
  const confirm = await readyToWithdraw(page);
  await fires(
    page,
    analytics,
    "withdraw_failed",
    { ...me, code: "e2e_down" },
    () => confirm.click(),
  );
  await expect(page).toHaveURL("/me");
});

test("the profile menu logs out from any screen, in red", async ({ page }) => {
  await page.goto("/");
  await signIn(page);
  await page.getByRole("button", { name: "내 프로필", exact: true }).click();
  const logout = page
    .getByRole("navigation", { name: "내 메뉴", exact: true })
    .getByRole("button", { name: "로그아웃", exact: true });
  await expect(logout).toHaveCSS("color", "rgb(224, 114, 114)");
  await logout.click();
  await expect(logout).toBeHidden();
  await expect(
    page
      .locator(".site_header")
      .getByRole("button", { name: "로그인", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL("/");
});
