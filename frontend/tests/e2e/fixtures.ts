import { test as base, expect, type Page } from "@playwright/test";
import { gunzipSync } from "node:zlib";

export type Captured = { event: string; properties: Record<string, unknown> };

// Every test runs with analytics on (playwright.config.ts). PostHog requests are answered
// here so nothing leaves the browser, and the events are kept for tests that check them.
export const test = base.extend<{
  analytics: Captured[];
  autoConsent: boolean;
  consent: void;
  autoUserName: boolean;
  userName: void;
}>({
  autoConsent: [true, { option: true }],
  autoUserName: [true, { option: true }],
  // A new room asks what the character should call the user (CHAT web 2-2-2). Tests about
  // other things answer whenever it is in the way; tests/e2e/user-name.spec.ts covers it.
  userName: [
    async ({ context, autoUserName }, use) => {
      if (!autoUserName) return use();
      const answer = (page: Page) =>
        page.addLocatorHandler(
          page.locator("dialog.user_name_modal"),
          async (dialog) => {
            await dialog.getByRole("textbox").fill("하늘");
            await dialog.getByRole("button", { name: "시작" }).click();
            await dialog.waitFor({ state: "detached" });
          },
        );
      await Promise.all(context.pages().map(answer));
      context.on("page", (page) => void answer(page));
      await use();
    },
    { auto: true },
  ],
  // The terms modal opens over every first visit (ACCOUNT web 2-2-6). Tests about other
  // screens agree through it whenever it is in the way; tests/e2e/compliance.spec.ts covers it.
  consent: [
    async ({ context, autoConsent }, use) => {
      if (!autoConsent) return use();
      const agree = (page: Page) =>
        page.addLocatorHandler(
          page.locator("dialog.consent_modal"),
          async (dialog) => {
            await dialog.getByRole("checkbox", { name: "전체 동의" }).check();
            await dialog
              .getByRole("button", { name: "동의하고 시작하기" })
              .click();
          },
        );
      await Promise.all(context.pages().map(agree));
      context.on("page", (page) => void agree(page));
      await use();
    },
    { auto: true },
  ],
  analytics: [
    async ({ context }, use) => {
      const events: Captured[] = [];
      await context.route("**/ingest/**", async (route) => {
        const body = route.request().postDataBuffer();
        if (body) {
          let text: string;
          try {
            text = gunzipSync(body).toString();
          } catch {
            text = body.toString();
          }
          try {
            const data = JSON.parse(text) as { batch?: Captured[] } | Captured;
            events.push(
              ...("batch" in data && data.batch
                ? data.batch
                : [data as Captured]),
            );
          } catch {
            // Not an event payload.
          }
        }
        await route.fulfill({ status: 200, body: "{}" });
      });
      await use(events);
    },
    { auto: true },
  ],
});
export { expect };

/**
 * Waits past a few PostHog batches (sent every 250 ms in e2e, playwright.config.ts), so a
 * late duplicate is counted before a test checks how many were sent.
 */
export const settle = (page: Page) => page.waitForTimeout(1_000);
/**
 * Waits past one batch, so an event the page sent just before is already in the list and
 * is not taken for one the next action sent.
 */
const flushed = (page: Page) => page.waitForTimeout(500);

/** Waits until an event with these properties was sent, and returns it. */
export async function sent(
  events: Captured[],
  event: string,
  properties: Record<string, unknown> = {},
) {
  const match = () =>
    events.find(
      (item) =>
        item.event === event &&
        Object.entries(properties).every(
          ([key, value]) => item.properties[key] === value,
        ),
    );
  await expect.poll(() => match(), { timeout: 15_000 }).toBeTruthy();
  return match()!;
}

/** The properties the app put on an event: PostHog's own (`$...`, token, IDs) left out. */
export const own = (item: Captured) =>
  Object.fromEntries(
    Object.entries(item.properties).filter(
      ([key]) => !key.startsWith("$") && !POSTHOG_KEYS.includes(key),
    ),
  );
const POSTHOG_KEYS = ["token", "distinct_id"];
/** The web common properties (TRACKING-PLAN 2). A test names one to check its value. */
export const COMMON = {
  app_release: expect.any(String),
  locale: "ko-KR",
  is_member: expect.any(Boolean),
  adult_mode: expect.any(Boolean),
};

/**
 * Proves one event: runs `action`, then checks that it sent `event` exactly once and that the
 * event carries exactly `expected` and the common properties, nothing more and nothing less.
 * Events sent before `action` do not count. `beforeSession`: the session failure screen
 * knows no account, so its events carry no `is_member` and `adult_mode`.
 */
export async function fires(
  page: Page,
  events: Captured[],
  event: string,
  expected: Record<string, unknown>,
  action: () => Promise<unknown>,
  { beforeSession = false } = {},
) {
  await flushed(page);
  const from = events.length;
  const got = () => events.slice(from).filter((item) => item.event === event);
  await action();
  await expect
    .poll(() => got().length, {
      timeout: 15_000,
      message: `${event} was not sent`,
    })
    .toBeGreaterThan(0);
  await settle(page);
  expect(got(), `${event} was sent more than once`).toHaveLength(1);
  const { is_member, adult_mode, ...anonymous } = COMMON;
  expect(own(got()[0])).toEqual({
    ...(beforeSession ? anonymous : { ...anonymous, is_member, adult_mode }),
    ...expected,
  });
  return got()[0];
}

/** Proves that `action` does not send `event`. */
export async function silent(
  page: Page,
  events: Captured[],
  event: string,
  action: () => Promise<unknown>,
) {
  await flushed(page);
  const from = events.length;
  await action();
  await settle(page);
  expect(
    events.slice(from).filter((item) => item.event === event),
    `${event} was sent`,
  ).toHaveLength(0);
}

/**
 * Logs the visitor in through the header login button and the mock Google login, and waits
 * for the member's profile button. Chat is for members only (CHAT 4-1-1).
 */
export async function signIn(page: Page) {
  await page
    .locator("header")
    .getByRole("button", { name: "로그인", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "로그인", exact: true })
    .getByRole("button", { name: "Google로 로그인", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "내 프로필", exact: true }),
  ).toBeVisible();
}

/**
 * Sets what the mock server does next (a failed reply, an empty home). The mock runs inside
 * the page, so a page must be loaded first.
 */
export async function scenario(
  page: Page,
  next: { response?: string; home?: string },
) {
  // The mock answers from a service worker: wait until it has taken the page over.
  await page.waitForFunction(() => !!navigator.serviceWorker?.controller);
  const status = await page.evaluate(
    async (body) =>
      (
        await fetch("/api/v1/mock/scenario", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })
      ).status,
    { response: "normal", home: "normal", ...next },
  );
  expect(status).toBe(200);
}
