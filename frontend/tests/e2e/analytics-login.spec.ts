import { type Page } from "@playwright/test";
import { expect, fires, sent, silent, test } from "./fixtures";
import { installStubs } from "./stubs";

// TRACKING-PLAN 5: login modal events, one test per event: a test that passes proves its
// event (TRACKING 2-TEST-CASE). e2e logs in through the mock API, which answers at
// once; the provider round trip is played by the note the modal leaves before leaving
// (src/lib/login.ts) and the URL the server returns to.

async function home(page: Page) {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "오리지널", exact: true }),
  ).toBeVisible();
}
const dialog = (page: Page) => page.getByRole("dialog");
const headerLogin = (page: Page) =>
  page
    .locator(".site_header")
    .getByRole("button", { name: "로그인", exact: true });
const google = (page: Page) =>
  dialog(page).getByRole("button", { name: "Google로 로그인", exact: true });
/** Leaves the note the modal writes before going to the provider. */
const leaveNote = (
  page: Page,
  note: { provider: string; trigger: string; page?: string; at?: number },
) =>
  page.evaluate((value) => {
    sessionStorage.setItem(
      "dopia:login",
      JSON.stringify({ at: Date.now(), ...value }),
    );
  }, note);

const H = { page: "home" };
const profileButton = (page: Page) =>
  page.getByRole("button", { name: "내 프로필", exact: true });

test("login_modal_viewed", async ({ page, analytics }) => {
  test.setTimeout(120_000);
  const viewed = (trigger: string, action: () => Promise<unknown>) =>
    fires(
      page,
      analytics,
      "login_modal_viewed",
      { ...H, trigger, is_member: false },
      async () => {
        await action();
        await expect(google(page)).toBeVisible();
      },
    );
  await home(page);
  await viewed("login_button", () => headerLogin(page).click());
  await page.keyboard.press("Escape");
  await viewed("safe_toggle", () =>
    page.getByRole("switch", { name: "세이프 모드", exact: true }).click(),
  );
  await page.keyboard.press("Escape");
  await viewed("chat_open", () =>
    page.getByRole("button", { name: "겨울 대화 시작", exact: true }).click(),
  );
  await expect(page).toHaveURL("/");
  // A members-only screen sends a guest home with the modal open.
  await viewed("members_only", () => page.goto("/me"));

  // Back from the provider with a failure.
  await leaveNote(page, { provider: "google", trigger: "safe_toggle" });
  await viewed("login_failed", () => page.goto("/?login=1&error=login_failed"));
  await expect(dialog(page).getByRole("alert")).toBeVisible();
  // Cancelled from My Page: the server returns there, which sends a guest on to home.
  await leaveNote(page, { provider: "google", trigger: "members_only" });
  await viewed("login_cancelled", () => page.goto("/me?login=1"));
  await expect(page).toHaveURL(/\/$/);
  // A note from long ago is not a round trip that just ended.
  await leaveNote(page, {
    provider: "google",
    trigger: "login_button",
    at: Date.now() - 60 * 60_000,
  });
  await viewed("members_only", () => page.goto("/?login=1"));
});

test("login_provider_clicked", async ({ page, analytics }) => {
  await home(page);
  await page.getByRole("switch", { name: "세이프 모드", exact: true }).click();
  await fires(
    page,
    analytics,
    "login_provider_clicked",
    { ...H, provider: "google", trigger: "safe_toggle", is_member: false },
    () => google(page).click(),
  );
});

test("login_succeeded", async ({ page, analytics }) => {
  test.setTimeout(90_000);
  await home(page);
  await headerLogin(page).click();
  // Recorded as the member the guest just became.
  await fires(
    page,
    analytics,
    "login_succeeded",
    { ...H, provider: "google", trigger: "login_button", is_member: true },
    () => google(page).click(),
  );
  await expect(profileButton(page)).toBeVisible();

  // Back from the provider as a member: on the screen the modal was opened from, with the
  // trigger noted before leaving.
  await leaveNote(page, {
    provider: "google",
    trigger: "chat_open",
    page: "chat_room",
  });
  await fires(
    page,
    analytics,
    "login_succeeded",
    {
      page: "chat_room",
      provider: "google",
      trigger: "chat_open",
      is_member: true,
    },
    () => page.goto("/"),
  );

  // Opened on home for My Page, and the provider returns to My Page: recorded before that
  // screen's view.
  await leaveNote(page, {
    provider: "google",
    trigger: "members_only",
    page: "home",
  });
  await fires(
    page,
    analytics,
    "login_succeeded",
    { ...H, provider: "google", trigger: "members_only", is_member: true },
    () => page.goto("/me"),
  );
  await sent(analytics, "me_viewed");
  const order = analytics.map((item) => item.event);
  expect(order.lastIndexOf("login_succeeded")).toBeLessThan(
    order.lastIndexOf("me_viewed"),
  );
  // A note that names no screen: the screen the member came back to.
  await leaveNote(page, { provider: "google", trigger: "login_button" });
  await fires(
    page,
    analytics,
    "login_succeeded",
    { ...H, provider: "google", trigger: "login_button", is_member: true },
    () => page.goto("/"),
  );
  // A member's ordinary visit is not a login.
  await silent(page, analytics, "login_succeeded", async () => {
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "오리지널", exact: true }),
    ).toBeVisible();
  });
});

test("login_failed", async ({ page, analytics }) => {
  await home(page);
  await leaveNote(page, {
    provider: "google",
    trigger: "safe_toggle",
    page: "chat_room",
  });
  // On the screen the modal was opened from, not the one it reopened on.
  await fires(
    page,
    analytics,
    "login_failed",
    {
      page: "chat_room",
      provider: "google",
      trigger: "safe_toggle",
      is_member: false,
    },
    () => page.goto("/?login=1&error=login_failed"),
  );
  await expect(dialog(page).getByRole("alert")).toBeVisible();
  // A note that names no screen: the screen the modal reopened on.
  await leaveNote(page, { provider: "google", trigger: "chat_open" });
  await fires(
    page,
    analytics,
    "login_failed",
    { ...H, provider: "google", trigger: "chat_open", is_member: false },
    () => page.goto("/?login=1&error=login_failed"),
  );
  // A cancelled login is not a failure.
  await leaveNote(page, { provider: "google", trigger: "login_button" });
  await silent(page, analytics, "login_failed", async () => {
    await page.goto("/?login=1");
    await expect(google(page)).toBeVisible();
  });
});

test("login_modal_closed", async ({ page, analytics }) => {
  test.setTimeout(90_000);
  await home(page);
  const closes = {
    escape: () => page.keyboard.press("Escape"),
    button: () => dialog(page).getByRole("button", { name: "닫기" }).click(),
    outside: () => page.mouse.click(4, 4),
  };
  for (const [method, close] of Object.entries(closes)) {
    await headerLogin(page).click();
    await fires(
      page,
      analytics,
      "login_modal_closed",
      { ...H, trigger: "login_button", method, is_member: false },
      close,
    );
    await expect(dialog(page)).toHaveCount(0);
  }
  // The trigger is the one the modal was opened with.
  await page.getByRole("switch", { name: "세이프 모드", exact: true }).click();
  await fires(
    page,
    analytics,
    "login_modal_closed",
    { ...H, trigger: "safe_toggle", method: "escape", is_member: false },
    () => page.keyboard.press("Escape"),
  );
  // A login closes the modal without counting as closed.
  await headerLogin(page).click();
  await silent(page, analytics, "login_modal_closed", async () => {
    await google(page).click();
    await expect(profileButton(page)).toBeVisible();
  });
});

test("back from the provider page without finishing", async ({ page }) => {
  await home(page);
  await page
    .locator(".site_header")
    .getByRole("button", { name: "로그인", exact: true })
    .click();
  await expect(google(page)).toBeEnabled();
  await leaveNote(page, { provider: "google", trigger: "login_button" });
  // The browser restoring this page from its back-forward cache.
  await page.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    ),
  );
  expect(
    await page.evaluate(() => sessionStorage.getItem("dopia:login")),
  ).toBeNull();
  await expect(google(page)).toBeEnabled();
});

test("login_failed: the login request itself fails", async ({
  page,
  analytics,
}) => {
  await installStubs(page, [{ path: "/api/v1/mock/login", status: 503 }]);
  await home(page);
  await headerLogin(page).click();
  await fires(
    page,
    analytics,
    "login_failed",
    { ...H, provider: "google", trigger: "login_button", is_member: false },
    () => google(page).click(),
  );
  await expect(dialog(page).getByRole("alert")).toBeVisible();
  expect(analytics.some((item) => item.event === "login_succeeded")).toBe(
    false,
  );
});
