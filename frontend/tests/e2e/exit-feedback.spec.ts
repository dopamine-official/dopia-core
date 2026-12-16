import { type Page } from "@playwright/test";
import { type Captured, expect, fires, signIn, test } from "./fixtures";

// CHAT web 2-2-2 나가기 전 피드백, CHAT-WEB-59~61, 63.

// Ten turns take longer than one default test. Phones are out of scope.
test.describe.configure({ timeout: 150_000 });
test.skip(({ isMobile }) => isMobile);

const C = { page: "chat_room" };
const id = expect.any(String);
const input = (page: Page) =>
  page.getByRole("textbox", { name: "메시지", exact: true });
const dialog = (page: Page) => page.locator("dialog.exit_feedback_modal");

/** PostHog answers the flag on: the person has not seen the modal yet. */
async function flagOn(page: Page, minTurns?: number) {
  // The context, not the page: PostHog's requests pass through the mock service worker.
  await page.context().route(
    (url) => url.pathname.startsWith("/ingest/flags"),
    (route) => {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          featureFlags: { exit_feedback: true },
          featureFlagPayloads: minTurns
            ? { exit_feedback: JSON.stringify({ min_turns: minTurns }) }
            : {},
        }),
      });
    },
  );
}

let sessionLength = 0;
/** A new room with `turns` finished turns. */
async function chatFor(page: Page, events: Captured[], turns: number) {
  await page.goto("/");
  await signIn(page);
  await page
    .getByRole("button", { name: "겨울 대화 시작", exact: true })
    .click();
  await expect(input(page)).toBeVisible();
  sessionLength = await page.evaluate(() => history.length);
  for (let i = 1; i <= turns; i++) {
    await expect(input(page)).toBeEnabled();
    await input(page).fill(`안녕 ${i}`);
    await input(page).press("Enter");
    await expect
      .poll(
        () =>
          events.filter((e) => e.event === "message_reply_completed").length,
      )
      .toBe(i);
  }
  return page.url().split("/chats/")[1];
}

test("after 10 turns the logo asks first, sends the feedback, then goes home", async ({
  page,
  analytics,
}) => {
  await flagOn(page);
  const room = await chatFor(page, analytics, 10);
  await fires(
    page,
    analytics,
    "exit_feedback_viewed",
    { ...C, room_id: room, character_id: id, turns: 10, trigger: "logo" },
    () =>
      page
        .getByRole("link", { name: "dopia" })
        .filter({ visible: true })
        .first()
        .click(),
  );
  await expect(dialog(page)).toBeVisible();
  expect(page.url()).toContain(`/chats/${room}`);
  const send = dialog(page).getByRole("button", { name: "보내기" });
  await expect(send).toBeDisabled();
  await dialog(page).getByRole("radio", { name: "4점" }).click();
  await dialog(page).getByRole("textbox").fill("  답장이 느려요  ");
  await fires(
    page,
    analytics,
    "exit_feedback_submitted",
    {
      ...C,
      room_id: room,
      character_id: id,
      character_name: id,
      turns: 10,
      score: 4,
      comment: "답장이 느려요",
    },
    () => send.click(),
  );
  await expect(page).toHaveURL(/\/$/);
  // Shown once per account: back in the room, leaving asks nothing.
  await page.goBack();
  await expect(input(page)).toBeVisible();
  await page
    .getByRole("link", { name: "dopia" })
    .filter({ visible: true })
    .first()
    .click();
  await expect(page).toHaveURL(/\/$/);
  await expect(dialog(page)).toHaveCount(0);
});

test("the browser's back asks first; 안할래요 goes on back", async ({
  page,
  analytics,
}) => {
  await flagOn(page);
  const room = await chatFor(page, analytics, 10);
  // At the 10th reply the room is guarded; then the room holds one more history entry.
  await expect
    .poll(() => page.evaluate(() => history.length))
    .toBe(sessionLength + 1);
  await page.goBack();
  await expect(dialog(page)).toBeVisible();
  expect(page.url()).toContain(`/chats/${room}`);
  await fires(
    page,
    analytics,
    "exit_feedback_skipped",
    { ...C, room_id: room, character_id: id, turns: 10, method: "button" },
    () => dialog(page).getByRole("button", { name: "안할래요" }).click(),
  );
  await expect(page).toHaveURL(/\/$/);
});

test("9 turns leave without asking", async ({ page, analytics }) => {
  await flagOn(page);
  await chatFor(page, analytics, 9);
  await page
    .getByRole("link", { name: "dopia" })
    .filter({ visible: true })
    .first()
    .click();
  await expect(page).toHaveURL(/\/$/);
  await expect(dialog(page)).toHaveCount(0);
});

// CHAT-WEB-63
for (const [turns, asks] of [
  [3, true],
  [2, false],
] as const)
  test(`with the flag's least turns at 3, ${turns} turns ${asks ? "ask" : "leave"}`, async ({
    page,
    analytics,
  }) => {
    await flagOn(page, 3);
    await chatFor(page, analytics, turns);
    await page
      .getByRole("link", { name: "dopia" })
      .filter({ visible: true })
      .first()
      .click();
    if (asks) return expect(dialog(page)).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
    await expect(dialog(page)).toHaveCount(0);
  });
