import { expect, fires, silent, test } from "./fixtures";
import { installStubs } from "./stubs";

// TRACKING-PLAN 8: the 404 screen and the two failure screens. One test per event: a test
// that passes proves its event (TRACKING 2-TEST-CASE).

const retry = { name: "다시 불러오기", exact: true } as const;

test("not_found_viewed", async ({ page, analytics }) => {
  // Once, though React's dev mode mounts the screen twice.
  await fires(page, analytics, "not_found_viewed", { page: "not_found" }, () =>
    page.goto("/no-such-page"),
  );
  await expect(page.getByRole("heading", { name: "404" })).toBeVisible();
  // A screen that exists is not a 404.
  await silent(page, analytics, "not_found_viewed", async () => {
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "오리지널", exact: true }),
    ).toBeVisible();
  });
});

test("home_button_clicked", async ({ page, analytics }) => {
  await page.goto("/no-such-page");
  await fires(
    page,
    analytics,
    "home_button_clicked",
    { page: "not_found" },
    () => page.getByRole("link", { name: "홈으로", exact: true }).click(),
  );
  await expect(page).toHaveURL("/");
});

test("error_screen_viewed: app", async ({ page, analytics }) => {
  await page.addInitScript(() => {
    (window as unknown as { e2eCrash: boolean }).e2eCrash = true;
  });
  await fires(
    page,
    analytics,
    "error_screen_viewed",
    { target: "app", code: "unknown", page: "error" },
    () => page.goto("/e2e/crash"),
  );
  // A retry that fails shows the notice again: one more view.
  await fires(
    page,
    analytics,
    "error_screen_viewed",
    { target: "app", code: "unknown", page: "error" },
    () => page.getByRole("button", retry).click(),
  );
});

test("error_screen_viewed: session", async ({ page, analytics }) => {
  await installStubs(page, [{ path: "/api/v1/account/me", status: 503 }]);
  await fires(
    page,
    analytics,
    "error_screen_viewed",
    { target: "session", code: "e2e_down", page: "error" },
    () => page.goto("/"),
    { beforeSession: true },
  );
  await expect(page.getByRole("button", retry)).toBeVisible();
});
