import { type Page } from "@playwright/test";
import {
  type Captured,
  expect,
  fires,
  scenario,
  signIn,
  silent,
  test,
} from "./fixtures";
import { installStubs, setStubs } from "./stubs";

// TRACKING-PLAN 6: chat room events. One test per event: a test that passes proves its event
// (TRACKING 2-TEST-CASE).

const C = { page: "chat_room", is_member: true };
const id = expect.any(String);
// The fixture characters (src/mocks/characters.fixture.ts).
const WINTER = "3f2b1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const EUGENE = "db5b1830-d826-4b1a-b67a-3bf7899a87f2";
const BOTTOM = "맨 아래로";
const input = (page: Page) =>
  page.getByRole("textbox", { name: "메시지", exact: true });
// Saved replies only: a reply still being written is not one yet.
const replies = (page: Page) => page.locator(".message.assistant");
const winter = (page: Page) =>
  page.getByRole("button", { name: "겨울 대화 시작", exact: true });
async function member(page: Page) {
  await page.goto("/");
  await signIn(page);
}
async function openChat(page: Page) {
  await member(page);
  await winter(page).click();
  await expect(input(page)).toBeEnabled();
  return page.url().split("/chats/")[1];
}
/** Waits until this many replies are done: only then does the room take the next send. */
const replied = (events: Captured[], count: number) =>
  expect
    .poll(
      () =>
        events.filter((item) => item.event === "message_reply_completed")
          .length,
    )
    .toBe(count);
/** Sends a message with Enter. */
async function say(page: Page, text: string) {
  await input(page).fill(text);
  await input(page).press("Enter");
}

test("chat_room_viewed", async ({ page, context, analytics }) => {
  await member(page);
  const viewed = await fires(
    page,
    analytics,
    "chat_room_viewed",
    {
      ...C,
      room_id: id,
      character_id: WINTER,
      load_result: "loaded",
      adult_mode: false,
    },
    async () => {
      await winter(page).click();
      await expect(input(page)).toBeEnabled();
    },
  );
  const room = String(viewed.properties.room_id);
  await expect(page).toHaveURL(`/chats/${room}`);
  // One view per room open, however often the room is read again.
  await silent(page, analytics, "chat_room_viewed", async () => {
    await say(page, "안녕");
    await expect(replies(page)).toHaveCount(2);
  });
  await page.close();

  // A second tab whose every read of the room fails: the failure notice is a view too,
  // with no character to name.
  const failing = await context.newPage();
  await installStubs(failing, [
    { path: `/api/v1/chats/${room}`, method: "GET", status: 503 },
  ]);
  await fires(
    failing,
    analytics,
    "chat_room_viewed",
    { ...C, room_id: room, character_id: null, load_result: "failed" },
    () => failing.goto(`/chats/${room}`),
  );
});

test("chat_room_redirected", async ({ page, analytics }) => {
  await member(page);
  const room_id = "00000000-0000-0000-0000-000000000000";
  await fires(
    page,
    analytics,
    "chat_room_redirected",
    { ...C, room_id, code: "room_not_found" },
    () => page.goto(`/chats/${room_id}`),
  );
  await expect(page).toHaveURL("/");
  // A room that is not shown is not viewed.
  expect(analytics.some((item) => item.event === "chat_room_viewed")).toBe(
    false,
  );
});

test("chat_room_redirected: deleted in another tab", async ({
  page,
  context,
  analytics,
}) => {
  test.setTimeout(90_000);
  const room = await openChat(page);
  await input(page).fill("안녕");
  await input(page).press("Enter");
  await expect(page.locator(".message.assistant")).toHaveCount(2);

  const other = await context.newPage();
  await other.goto("/");
  await expect(
    other.getByRole("heading", { name: "오리지널", exact: true }),
  ).toBeVisible();
  const more = other.getByRole("button", {
    name: "겨울 대화 설정",
    exact: true,
  });
  // Narrow screens keep recent chats behind the menu button.
  if (!(await more.isVisible()))
    await other
      .getByRole("button", { name: "대화 목록 열기 또는 닫기", exact: true })
      .click();
  // Back on the first tab: the app reads the room again when the tab shows and its data is
  // older than 10 s. Headless browsers may still report this tab as hidden, so say it is
  // visible, and keep signalling until the stale read happens (timing differs on CI).
  await fires(
    page,
    analytics,
    "chat_room_redirected",
    { ...C, room_id: room, code: "room_not_found" },
    async () => {
      // The delete is part of the action: this tab may notice it at once.
      await more.click();
      await other.getByRole("menuitem", { name: "삭제", exact: true }).click();
      await other
        .getByRole("dialog")
        .getByRole("button", { name: "대화 삭제", exact: true })
        .click();
      await expect(
        other.getByRole("button", { name: "겨울 대화 설정", exact: true }),
      ).toHaveCount(0);
      await expect
        .poll(
          async () => {
            await page.evaluate(() => {
              Object.defineProperty(document, "visibilityState", {
                configurable: true,
                get: () => "visible",
              });
              // React Query listens on window, not document.
              window.dispatchEvent(new Event("visibilitychange"));
            });
            return new URL(page.url()).pathname;
          },
          { timeout: 40_000, intervals: [1_000] },
        )
        .toBe("/");
    },
  );
});

test("message_send_clicked", async ({ page, analytics }) => {
  test.setTimeout(90_000);
  const room_id = await openChat(page);
  const clicked = (
    method: string,
    length: number,
    action: () => Promise<unknown>,
  ) =>
    fires(
      page,
      analytics,
      "message_send_clicked",
      { ...C, room_id, character_id: WINTER, method, length },
      action,
    );
  await clicked("enter", 2, () => say(page, "안녕"));
  await replied(analytics, 1);
  await clicked("button", 4, async () => {
    await input(page).fill("두 번째");
    await page
      .getByRole("button", { name: "메시지 보내기", exact: true })
      .click();
  });
  await replied(analytics, 2);
  // Characters as people count them: an emoji is one.
  await clicked("enter", 3, () => say(page, "안녕😀"));
  await replied(analytics, 3);
  // Nothing to send is not a send.
  await silent(page, analytics, "message_send_clicked", () => say(page, "   "));
});

test("message_reply_completed", async ({ page, analytics }) => {
  const room_id = await openChat(page);
  // One outcome per send, counted from the room's first user message.
  for (const turn_index of [1, 2]) {
    await fires(
      page,
      analytics,
      "message_reply_completed",
      { ...C, room_id, character_id: WINTER, turn_index },
      async () => {
        await say(page, "안녕");
        await expect(replies(page)).toHaveCount(turn_index + 1);
      },
    );
  }
  expect(analytics.some((item) => item.event === "message_reply_failed")).toBe(
    false,
  );
});

test("message_reply_failed", async ({ page, analytics }) => {
  await page.goto("/");
  await scenario(page, { response: "fail" });
  const room_id = await openChat(page);
  await fires(
    page,
    analytics,
    "message_reply_failed",
    { ...C, room_id, code: "mock_response_failed" },
    () => say(page, "실패할 메시지"),
  );
  // A send has one outcome.
  expect(
    analytics.some((item) => item.event === "message_reply_completed"),
  ).toBe(false);
});

test("action_button_clicked", async ({ page, analytics }) => {
  const room_id = await openChat(page);
  await fires(page, analytics, "action_button_clicked", { ...C, room_id }, () =>
    page.getByRole("button", { name: "행동 묘사 입력", exact: true }).click(),
  );
  await expect(input(page)).toHaveValue("**");
});

test("scroll_bottom_clicked", async ({ page, analytics }) => {
  test.setTimeout(90_000);
  const room_id = await openChat(page);
  const bottom = page.getByRole("button", { name: BOTTOM, exact: true });
  // At the bottom there is no button to press.
  await expect(bottom).toHaveCount(0);
  for (const count of [1, 2, 3]) {
    await say(page, "안녕");
    await replied(analytics, count);
  }
  // Scroll the conversation up to its start.
  await page.getByRole("log").evaluate((log) => {
    let node: HTMLElement | null = log as HTMLElement;
    while (node && node.scrollHeight <= node.clientHeight)
      node = node.parentElement;
    node?.scrollTo(0, 0);
  });
  await fires(page, analytics, "scroll_bottom_clicked", { ...C, room_id }, () =>
    bottom.click(),
  );
  await expect(bottom).toHaveCount(0);
});

test("reply_regenerate_clicked", async ({ page, analytics }) => {
  const room_id = await openChat(page);
  const again = page.getByRole("button", { name: "답변 다시 생성" });
  // The room's first message is not a reply.
  await expect(again).toBeHidden();
  await say(page, "안녕");
  await expect(again).toBeVisible();
  await fires(
    page,
    analytics,
    "reply_regenerate_clicked",
    { ...C, room_id, character_id: WINTER },
    () => again.click(),
  );
  await expect(replies(page)).toHaveCount(2);
});

test("chat_model_changed", async ({ page, analytics }) => {
  await installStubs(page);
  const room_id = await openChat(page);
  const picker = page.getByRole("button", { name: /^모델 선택/ });
  const options = page.getByRole("menuitemradio");
  await expect(picker).toHaveAccessibleName("모델 선택, DeepSeek V4.1 Flash");
  // A change request that fails changes nothing.
  await setStubs(page, [
    { path: `/api/v1/chats/${room_id}/model`, method: "PUT", status: 503 },
  ]);
  await picker.click();
  await silent(page, analytics, "chat_model_changed", () =>
    options.nth(1).click(),
  );
  await setStubs(page, []);
  await expect(picker).toHaveAccessibleName("모델 선택, DeepSeek V4.1 Flash");
  // The model the room already has is not a change.
  if ((await options.count()) === 0) await picker.click();
  await silent(page, analytics, "chat_model_changed", () =>
    options.first().click(),
  );
  if ((await options.count()) === 0) await picker.click();
  await fires(
    page,
    analytics,
    "chat_model_changed",
    {
      ...C,
      room_id,
      character_id: WINTER,
      from_model_id: "deepseek_low",
      to_model_id: "opus_low",
    },
    () => options.nth(1).click(),
  );
  await expect(picker).toHaveAccessibleName("모델 선택, Claude Opus 5.5");
});

// The name modal of a new room. Elsewhere a fixture answers it on sight.
test.describe("user name modal", () => {
  test.use({ autoUserName: false });
  const modal = (page: Page) =>
    page.getByRole("dialog", { name: "어떤 이름으로 불러드릴까요?" });
  const log = (page: Page) => page.getByRole("log", { name: "대화 메시지" });
  const ids = { ...C, room_id: id, character_id: WINTER };
  /** Opens a new room, which asks for a name, and returns the room ID. */
  async function ask(page: Page, character = "겨울") {
    await page
      .getByRole("button", { name: `${character} 대화 시작`, exact: true })
      .click();
    await expect(modal(page).getByRole("textbox")).toBeFocused();
    return page.url().split("/chats/")[1];
  }
  async function newRoom(page: Page) {
    await installStubs(page);
    await member(page);
    return ask(page);
  }

  test("user_name_modal_viewed", async ({ page, analytics }) => {
    await member(page);
    const viewed = await fires(
      page,
      analytics,
      "user_name_modal_viewed",
      ids,
      async () => {
        await winter(page).click();
        await expect(modal(page)).toBeVisible();
      },
    );
    await expect(page).toHaveURL(`/chats/${viewed.properties.room_id}`);
    await expect(log(page)).toBeEmpty();
    // The room has its name: coming back does not ask again.
    await modal(page).getByRole("textbox").fill("하늘");
    await modal(page).getByRole("textbox").press("Enter");
    await expect(log(page)).not.toBeEmpty();
    await silent(page, analytics, "user_name_modal_viewed", async () => {
      await page.reload();
      await expect(log(page)).not.toBeEmpty();
    });
  });

  test("user_name_submit_clicked", async ({ page, analytics }) => {
    const room_id = await newRoom(page);
    const name = modal(page).getByRole("textbox");
    // Spaces only is no name: nothing to submit.
    await name.fill("   ");
    await expect(
      modal(page).getByRole("button", { name: "시작", exact: true }),
    ).toBeDisabled();
    await silent(page, analytics, "user_name_submit_clicked", () =>
      name.press("Enter"),
    );
    // The length without the spaces around the name. Sent before the save, whatever its
    // outcome: once with the save failing, once with it going through.
    await name.fill("  하늘 ");
    for (const stubs of [
      [
        {
          path: `/api/v1/chats/${room_id}/user-name`,
          method: "PUT",
          status: 503,
        },
      ],
      [],
    ]) {
      await setStubs(page, stubs);
      await fires(
        page,
        analytics,
        "user_name_submit_clicked",
        { ...ids, room_id, name_length: 2 },
        () => name.press("Enter"),
      );
    }
    await expect(modal(page)).toBeHidden();
  });

  test("user_name_saved", async ({ page, analytics }) => {
    test.setTimeout(90_000);
    const room_id = await newRoom(page);
    await modal(page).getByRole("textbox").fill("하늘");
    await fires(
      page,
      analytics,
      "user_name_saved",
      { ...ids, room_id, used_nickname: false },
      () =>
        modal(page).getByRole("button", { name: "시작", exact: true }).click(),
    );
    await expect(log(page)).not.toBeEmpty();
    // Closed without a name: the room starts with the nickname.
    await page.goto("/");
    const other = await ask(page, "골목 서점의 유진");
    await fires(
      page,
      analytics,
      "user_name_saved",
      { ...ids, room_id: other, character_id: EUGENE, used_nickname: true },
      () =>
        modal(page).getByRole("button", { name: "닫기", exact: true }).click(),
    );
    await expect(log(page)).not.toBeEmpty();
  });

  test("user_name_save_failed", async ({ page, analytics }) => {
    const room_id = await newRoom(page);
    await setStubs(page, [
      {
        path: `/api/v1/chats/${room_id}/user-name`,
        method: "PUT",
        status: 503,
      },
    ]);
    await modal(page).getByRole("textbox").fill("하늘");
    await fires(
      page,
      analytics,
      "user_name_save_failed",
      { ...ids, room_id, code: "e2e_down" },
      () => modal(page).getByRole("textbox").press("Enter"),
    );
    // The modal stays for another try, and nothing was saved.
    await expect(modal(page)).toBeVisible();
    expect(analytics.some((item) => item.event === "user_name_saved")).toBe(
      false,
    );
  });

  const closes: Record<string, (page: Page) => Promise<unknown>> = {
    button: (page) =>
      modal(page).getByRole("button", { name: "닫기", exact: true }).click(),
    backdrop: (page) => page.mouse.click(4, 4),
    escape: (page) => page.keyboard.press("Escape"),
  };
  for (const [method, close] of Object.entries(closes))
    test(`user_name_modal_closed: ${method}`, async ({ page, analytics }) => {
      const room_id = await newRoom(page);
      await fires(
        page,
        analytics,
        "user_name_modal_closed",
        { ...ids, room_id, method },
        () => close(page),
      );
      await expect(modal(page)).toBeHidden();
      await expect(input(page)).toBeEnabled();
    });

  test("user_name_modal_closed: not by a name given", async ({
    page,
    analytics,
  }) => {
    await newRoom(page);
    await modal(page).getByRole("textbox").fill("하늘");
    await silent(page, analytics, "user_name_modal_closed", async () => {
      await modal(page).getByRole("textbox").press("Enter");
      await expect(modal(page)).toBeHidden();
    });
  });
});
