import { type BrowserContext, type Locator, type Page } from "@playwright/test";
import {
  COMMON,
  expect,
  fires,
  own,
  scenario,
  sent,
  settle,
  silent,
  test,
} from "./fixtures";
import { installStubs, setStubs } from "./stubs";

// TRACKING-PLAN 4: home screen events and the shared header, sidebar and footer. One test
// per event: a test that passes proves its event (TRACKING 2-TEST-CASE).

async function home(page: Page) {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "오리지널", exact: true }),
  ).toBeVisible();
}
const card = (page: Page, name: string) =>
  page.getByRole("button", { name: `${name} 대화 시작`, exact: true });
const more = (page: Page, name = "겨울") =>
  page.getByRole("button", { name: `${name} 대화 설정`, exact: true });
const menuButton = (page: Page) =>
  page.getByRole("button", { name: "대화 목록 열기 또는 닫기", exact: true });
const dialog = (page: Page) => page.getByRole("dialog");
/** Shows the recent list: narrow screens keep it behind the menu button. */
async function showRecent(page: Page) {
  if (!(await more(page).isVisible())) await menuButton(page).click();
  await expect(more(page)).toBeVisible();
}
async function startChat(page: Page, name = "겨울") {
  await home(page);
  // Chat is for members: log in once, the session stays for the next chat.
  if (
    (await page
      .getByRole("button", { name: "내 프로필", exact: true })
      .count()) === 0
  )
    await login(page);
  await card(page, name).click();
  await expect(page).toHaveURL(/\/chats\//);
  // A room is listed once it has its user name, which the name modal asks for first.
  await expect(
    page.getByRole("textbox", { name: "메시지", exact: true }),
  ).toBeEnabled();
  return page.url().split("/chats/")[1];
}
async function login(page: Page) {
  await page
    .locator(".site_header")
    .getByRole("button", { name: "로그인", exact: true })
    .click();
  await dialog(page)
    .getByRole("button", { name: "Google로 로그인", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "내 프로필", exact: true }),
  ).toBeVisible();
}
/** Clicks the backdrop of the open modal, outside its box. */
const clickOutside = (page: Page) => page.mouse.click(4, 4);

const H = { page: "home" };
const id = expect.any(String);
// The fixture characters (src/mocks/characters.fixture.ts).
const WINTER = "3f2b1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const EUGENE = "db5b1830-d826-4b1a-b67a-3bf7899a87f2";
const retryName = { name: "다시 불러오기", exact: true } as const;
const safe = (page: Page) =>
  page.getByRole("switch", { name: "세이프 모드", exact: true });
const profileButton = (page: Page) =>
  page.getByRole("button", { name: "내 프로필", exact: true });
const menu = (page: Page) =>
  page.getByRole("navigation", { name: "내 메뉴", exact: true });
/** The recent list's own region: the sidebar on a wide screen, the drawer on a narrow one. */
const recent = (page: Page, isMobile: boolean) =>
  isMobile ? dialog(page) : page.getByRole("complementary");
/** The mock has no adult verification: these mark the member verified on the way in. */
const VERIFIED = [
  { path: "/api/v1/mock/login", merge: { adult_verified: true } },
  { path: "/api/v1/account/me", merge: { adult_verified: true } },
];

test("home_viewed", async ({ page, context, analytics }) => {
  await fires(
    page,
    analytics,
    "home_viewed",
    { ...H, load_result: "loaded" },
    () => home(page),
  );
  await scenario(page, { home: "empty" });
  await fires(
    page,
    analytics,
    "home_viewed",
    { ...H, load_result: "empty" },
    () => page.reload(),
  );
  await page.close();
  // The app retries a failed read once by itself, so this fails every read.
  const failing = await context.newPage();
  await installStubs(failing, [{ path: "/api/v1/home", status: 503 }]);
  await fires(
    failing,
    analytics,
    "home_viewed",
    { ...H, load_result: "failed" },
    () => failing.goto("/"),
  );
  // Reading the list again, even with success, is the same showing of the screen.
  await setStubs(failing, []);
  const retry = failing.getByRole("main").getByRole("button", retryName);
  await silent(failing, analytics, "home_viewed", async () => {
    await retry.click();
    await expect(retry).toBeHidden();
  });
});

test("character_card_viewed", async ({ page, analytics }) => {
  const viewed = () =>
    analytics.filter((item) => item.event === "character_card_viewed");
  /** How many cards are at least half inside the screen right now, measured by the browser. */
  const onScreen = () =>
    page.evaluate(
      () =>
        new Promise<{ shown: number; all: number }>((resolve) => {
          const cards = [...document.querySelectorAll(".card_link")];
          const observer = new IntersectionObserver((entries) => {
            observer.disconnect();
            resolve({
              shown: entries.filter((entry) => entry.intersectionRatio >= 0.5)
                .length,
              all: cards.length,
            });
          });
          for (const card of cards) observer.observe(card);
        }),
    );
  // A short screen, so that some cards are below it.
  await page.setViewportSize({
    width: page.viewportSize()!.width,
    height: 480,
  });
  await home(page);
  await settle(page);
  const first = await onScreen();
  expect(first.shown).toBeLessThan(first.all);
  // Only the cards the visitor has seen, not the ones still below the screen.
  expect(viewed()).toHaveLength(first.shown);
  for (const item of viewed())
    expect(own(item)).toEqual({
      ...COMMON,
      ...H,
      character_id: id,
      section_id: id,
      position: expect.any(Number),
    });

  // Scrolling shows more cards, each counted when it comes into view.
  const bottom = () =>
    page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await bottom();
  await expect.poll(() => viewed().length).toBeGreaterThan(first.shown);
  await settle(page);
  // A card is counted once per home view, also when it comes into view again.
  const keys = viewed().map(
    (item) => `${item.properties.section_id}:${item.properties.character_id}`,
  );
  expect(new Set(keys).size).toBe(keys.length);
  await silent(page, analytics, "character_card_viewed", async () => {
    await page.evaluate(() => window.scrollTo(0, 0));
    await bottom();
  });
});

test("character_card_clicked", async ({ page, analytics }) => {
  await home(page);
  const place = {
    character_id: WINTER,
    section_id: id,
    position: expect.any(Number),
  };
  // A guest's click is a click too; the login modal follows.
  await fires(
    page,
    analytics,
    "character_card_clicked",
    { ...H, ...place, is_member: false },
    () => card(page, "겨울").click(),
  );
  await page.keyboard.press("Escape");
  await login(page);
  const clicked = await fires(
    page,
    analytics,
    "character_card_clicked",
    { ...H, ...place, is_member: true },
    () => card(page, "겨울").click(),
  );
  // The card's view carries the same place, and the room is this character's.
  const viewed = await sent(analytics, "character_card_viewed", {
    character_id: clicked.properties.character_id,
    section_id: clicked.properties.section_id,
  });
  expect(viewed.properties.position).toBe(clicked.properties.position);
  await expect(page).toHaveURL(/\/chats\//);
  await sent(analytics, "chat_room_viewed", {
    character_id: clicked.properties.character_id,
  });
});

test("banner_clicked", async ({ page, context, analytics }) => {
  // A banner without a link is a picture only.
  await home(page);
  await login(page);
  await expect(page.locator(".hero")).toBeVisible();
  await expect(page.locator("a.hero, button.hero")).toHaveCount(0);
  await silent(page, analytics, "banner_clicked", () =>
    page.locator(".hero").click(),
  );
  await expect(page).toHaveURL("/");
  await page.close();

  const linked = await context.newPage();
  const banner_id = "9c1e4b7a-2d3f-4a5b-8c6d-0e1f2a3b4c5d";
  await installStubs(linked, [
    {
      path: "/api/v1/home",
      method: "GET",
      merge: {
        banner: {
          id: banner_id,
          image_url: "/images/mock_gray.svg",
          link_url: "/me",
        },
      },
    },
  ]);
  await home(linked);
  const banner = linked.locator("a.hero");
  await expect(banner).toHaveAttribute("href", "/me");
  await expect(banner).not.toHaveAttribute("target", "_blank");
  await fires(linked, analytics, "banner_clicked", { ...H, banner_id }, () =>
    banner.click(),
  );
  // It goes to its link and never opens a chat.
  await expect(linked).toHaveURL(/\/me/);
});

test("chat_open_failed", async ({ page, analytics }) => {
  await installStubs(page, [
    { path: "/api/v1/chats/open", method: "POST", status: 503 },
  ]);
  await home(page);
  await login(page);
  const failed = await fires(
    page,
    analytics,
    "chat_open_failed",
    { ...H, source: "card", character_id: WINTER, code: "e2e_down" },
    () => card(page, "겨울").click(),
  );
  const clicked = await sent(analytics, "character_card_clicked");
  expect(failed.properties.character_id).toBe(clicked.properties.character_id);
  await expect(page).toHaveURL("/");
});

test("sidebar_toggled", async ({ page, analytics, isMobile }) => {
  test.setTimeout(90_000);
  await home(page);
  // A narrow screen starts with the drawer closed, a wide one with the sidebar open.
  let open = !isMobile;
  const toggled = (screen: string, action: () => Promise<unknown>) => {
    open = !open;
    return fires(
      page,
      analytics,
      "sidebar_toggled",
      { page: screen, open },
      action,
    );
  };
  await toggled("home", () => menuButton(page).click());
  await toggled("home", () => page.keyboard.press("ControlOrMeta+b"));
  // A held key toggles once.
  await toggled("home", async () => {
    await page.keyboard.down("ControlOrMeta");
    await page.keyboard.down("b");
    await page.keyboard.down("b");
    await page.keyboard.down("b");
    await page.keyboard.up("b");
    await page.keyboard.up("ControlOrMeta");
  });
  // A Korean layout reports the key as ㅠ; its position is still B.
  await toggled("home", () =>
    page.evaluate(() =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ㅠ",
          code: "KeyB",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    ),
  );

  await login(page);
  await card(page, "겨울").click();
  await expect(page).toHaveURL(/\/chats\//);
  // The name modal would take the shortcut: wait until the room has its first message.
  await expect(page.getByRole("log").locator("p").first()).toBeVisible();
  await toggled("chat_room", () => page.keyboard.press("ControlOrMeta+b"));
});

test("a folded sidebar stays folded on other screens and after a reload", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "a narrow screen has a drawer, closed on every screen");
  await startChat(page);
  const sidebar = page.getByRole("complementary");
  await expect(sidebar).toBeInViewport();
  await page.keyboard.press("ControlOrMeta+b");
  await expect(sidebar).not.toBeInViewport();
  await page.reload();
  await expect(sidebar).not.toBeInViewport();
  for (const path of ["/", "/me"]) {
    await page.goto(path);
    await expect(page.getByRole("complementary")).not.toBeInViewport();
  }
  await menuButton(page).click();
  await expect(page.getByRole("complementary")).toBeInViewport();
  await page.goto("/");
  await expect(page.getByRole("complementary")).toBeInViewport();
});

test("recent_chats_load_failed", async ({ page, analytics, isMobile }) => {
  test.setTimeout(90_000);
  const EVENT = "recent_chats_load_failed";
  await installStubs(page, [{ path: "/api/v1/chats/recent", status: 503 }]);
  if (isMobile) {
    // The list sits in the closed drawer: nothing is on screen yet.
    await silent(page, analytics, EVENT, () => home(page));
    await fires(page, analytics, EVENT, H, () => menuButton(page).click());
  } else await fires(page, analytics, EVENT, H, () => home(page));
  const retry = recent(page, isMobile).getByRole("button", retryName);
  // A retry that fails again leaves the same notice up: no second failure.
  await silent(page, analytics, EVENT, () => retry.click());
  if (isMobile) {
    // Opening the drawer again shows the same failure: still one.
    await silent(page, analytics, EVENT, async () => {
      await dialog(page).getByRole("button", { name: "닫기" }).click();
      await menuButton(page).click();
      await expect(retry).toBeVisible();
    });
    await dialog(page).getByRole("button", { name: "닫기" }).click();
    await login(page);
  } else {
    // The list read again as the member who logged in fails on screen again.
    await fires(page, analytics, EVENT, { ...H, is_member: true }, () =>
      login(page),
    );
  }
  // Another screen showing the failure records it with its own page.
  await fires(page, analytics, EVENT, { page: "chat_room" }, async () => {
    await card(page, "겨울").click();
    await expect(page).toHaveURL(/\/chats\//);
    // Naming the room reads the list again: answer the name modal while the read still fails.
    await expect(
      page.getByRole("textbox", { name: "메시지", exact: true }),
    ).toBeEnabled();
    if (isMobile) await menuButton(page).click();
  });
  // My Page shows the list in its own section.
  await fires(page, analytics, EVENT, { page: "me" }, () => page.goto("/me"));
});

test("recent_chat_clicked", async ({ page, analytics }) => {
  test.setTimeout(90_000);
  const first = await startChat(page, "겨울");
  const second = await startChat(page, "골목 서점의 유진");
  await showRecent(page);
  // The second room joins the list at its next read, once it has its first message.
  await expect(
    page.getByRole("button", { name: "골목 서점의 유진 대화 설정" }),
  ).toBeVisible();
  const winter = () =>
    page.getByRole("link", { name: "겨울", exact: true }).click();
  await fires(
    page,
    analytics,
    "recent_chat_clicked",
    { page: "chat_room", room_id: first, character_id: WINTER, position: 2 },
    winter,
  );
  await expect(page).toHaveURL(`/chats/${first}`);

  await page.goto("/me");
  await fires(
    page,
    analytics,
    "recent_chat_clicked",
    {
      page: "me",
      room_id: second,
      character_id: EUGENE,
      position: 1,
    },
    () =>
      page
        .locator(".profile_recent")
        .getByRole("link", { name: "골목 서점의 유진", exact: true })
        .click(),
  );

  await home(page);
  await showRecent(page);
  await fires(
    page,
    analytics,
    "recent_chat_clicked",
    { ...H, room_id: first, character_id: WINTER, position: 2 },
    winter,
  );
});

test("safe_toggle_clicked", async ({ page, analytics }) => {
  await installStubs(page, [
    ...VERIFIED,
    {
      path: "/api/v1/account/me/adult_mode",
      method: "PATCH",
      account: { adult_verified: true, adult_mode: true },
    },
  ]);
  await home(page);
  await fires(
    page,
    analytics,
    "safe_toggle_clicked",
    { ...H, to: "safe_off", is_member: false, adult_mode: false },
    () => safe(page).click(),
  );
  await page.keyboard.press("Escape");
  await login(page);
  await fires(
    page,
    analytics,
    "safe_toggle_clicked",
    { ...H, to: "safe_off", is_member: true, adult_mode: false },
    () => safe(page).click(),
  );
  await expect(safe(page)).not.toBeChecked();
  await fires(
    page,
    analytics,
    "safe_toggle_clicked",
    { ...H, to: "safe_on", is_member: true, adult_mode: true },
    () => safe(page).click(),
  );
});

test("safe_toggle_finished: login and verification", async ({
  page,
  analytics,
}) => {
  test.setTimeout(90_000);
  const finished = (result: string, member: boolean) =>
    fires(
      page,
      analytics,
      "safe_toggle_finished",
      { ...H, to: "safe_off", result, is_member: member, adult_mode: false },
      () => safe(page).click(),
    );
  await home(page);
  await finished("login_required", false);
  await page.keyboard.press("Escape");
  await login(page);
  await finished("verification_required", true);

  // An underage birth date is refused; after that the toggle says so without the modal.
  const modal = page.getByRole("dialog", { name: "성인 인증" });
  await modal.getByRole("radio", { name: "여성" }).check();
  const young = new Date();
  young.setUTCFullYear(young.getUTCFullYear() - 10);
  const parts = {
    연: young.getUTCFullYear(),
    월: young.getUTCMonth() + 1,
    일: young.getUTCDate(),
  };
  for (const [label, value] of Object.entries(parts))
    await modal.getByLabel(label, { exact: true }).fill(String(value));
  await modal.getByRole("button", { name: "확인" }).click();
  await expect(
    modal.getByText("만 20세 미만은 성인 콘텐츠를 이용할 수 없어요."),
  ).toBeVisible();
  await modal.getByRole("button", { name: "취소" }).click();
  await finished("verification_rejected", true);
  await expect(modal).toBeHidden();
});

test("safe_toggle_finished: applied and failed", async ({
  page,
  analytics,
}) => {
  await installStubs(page, [
    ...VERIFIED,
    {
      path: "/api/v1/account/me/adult_mode",
      method: "PATCH",
      account: { adult_verified: true, adult_mode: true },
    },
  ]);
  await home(page);
  await login(page);
  // Sent before the account changes: it still carries the mode it was sent from.
  await fires(
    page,
    analytics,
    "safe_toggle_finished",
    {
      ...H,
      to: "safe_off",
      result: "applied",
      is_member: true,
      adult_mode: false,
    },
    () => safe(page).click(),
  );
  await expect(safe(page)).not.toBeChecked();
  await setStubs(page, [
    { path: "/api/v1/account/me/adult_mode", method: "PATCH", status: 503 },
  ]);
  await fires(
    page,
    analytics,
    "safe_toggle_finished",
    {
      ...H,
      to: "safe_on",
      result: "failed",
      is_member: true,
      adult_mode: true,
    },
    () => safe(page).click(),
  );
  await expect(safe(page)).not.toBeChecked();
});

test("login_link_clicked", async ({ page, analytics }) => {
  const click = () =>
    page
      .locator(".site_header")
      .getByRole("button", { name: "로그인", exact: true })
      .click();
  await home(page);
  await fires(
    page,
    analytics,
    "login_link_clicked",
    { ...H, is_member: false },
    click,
  );
  await expect(dialog(page)).toBeVisible();
  await page.goto("/no-such-page");
  await fires(
    page,
    analytics,
    "login_link_clicked",
    { page: "not_found", is_member: false },
    click,
  );
});

test("profile_button_clicked", async ({ page, analytics }) => {
  await home(page);
  await login(page);
  for (const open of [true, false]) {
    await fires(page, analytics, "profile_button_clicked", { ...H, open }, () =>
      profileButton(page).click(),
    );
    await expect(menu(page)).toHaveCount(open ? 1 : 0);
  }
});

test("logo_clicked", async ({ page, analytics, isMobile }) => {
  test.setTimeout(90_000);
  const logo = page.getByRole("link", { name: "dopia", exact: true });
  const clicked = (screen: string) =>
    fires(page, analytics, "logo_clicked", { page: screen }, () =>
      logo.click(),
    );
  await home(page);
  await login(page);
  await clicked("home");
  await page.goto("/me");
  await clicked("me");
  await expect(page).toHaveURL("/");
  await page.goto("/no-such-page");
  await clicked("not_found");
  await card(page, "겨울").click();
  await expect(page).toHaveURL(/\/chats\//);
  await expect(page.getByRole("log").locator("p").first()).toBeVisible();
  // The chat room keeps its logo in the sidebar, behind the menu button on a narrow screen.
  if (isMobile) await menuButton(page).click();
  await clicked("chat_room");
});

/**
 * Each retry button: a screen showing its failure notice, the button, and a way to let the
 * next read succeed.
 */
type Retry = {
  page: Page;
  button: Locator;
  recover: () => Promise<unknown>;
  screen: string;
  beforeSession?: boolean;
};
const RETRIES: Record<
  string,
  (page: Page, context: BrowserContext, isMobile: boolean) => Promise<Retry>
> = {
  home_list: async (page) => {
    await installStubs(page, [{ path: "/api/v1/home", status: 503 }]);
    await page.goto("/");
    return {
      page,
      button: page.getByRole("main").getByRole("button", retryName),
      recover: () => setStubs(page, []),
      screen: "home",
    };
  },
  recent_chats: async (page, _context, isMobile) => {
    await installStubs(page, [{ path: "/api/v1/chats/recent", status: 503 }]);
    await home(page);
    if (isMobile) await menuButton(page).click();
    return {
      page,
      button: recent(page, isMobile).getByRole("button", retryName),
      recover: () => setStubs(page, []),
      screen: "home",
    };
  },
  chat_room: async (page, context) => {
    const room = await startChat(page);
    await page.close();
    // A second tab on the same room, whose every read of the room fails.
    const failing = await context.newPage();
    await installStubs(failing, [
      { path: `/api/v1/chats/${room}`, method: "GET", status: 503 },
    ]);
    await failing.goto(`/chats/${room}`);
    return {
      page: failing,
      button: failing.getByRole("main").getByRole("button", retryName),
      recover: () => setStubs(failing, []),
      screen: "chat_room",
    };
  },
  "recent_chats, in the chat room": async (page, context, isMobile) => {
    const room = await startChat(page);
    await page.close();
    const failing = await context.newPage();
    await installStubs(failing, [
      { path: "/api/v1/chats/recent", status: 503 },
    ]);
    await failing.goto(`/chats/${room}`);
    await expect(
      failing.getByRole("textbox", { name: "메시지", exact: true }),
    ).toBeEnabled();
    if (isMobile) await menuButton(failing).click();
    return {
      page: failing,
      button: recent(failing, isMobile).getByRole("button", retryName),
      recover: () => setStubs(failing, []),
      screen: "chat_room",
    };
  },
  session: async (page) => {
    await installStubs(page, [{ path: "/api/v1/account/me", status: 503 }]);
    await page.goto("/");
    return {
      page,
      button: page.getByRole("button", retryName),
      recover: () => setStubs(page, []),
      screen: "error",
      beforeSession: true,
    };
  },
  app: async (page) => {
    await page.addInitScript(() => {
      (window as unknown as { e2eCrash: boolean }).e2eCrash = true;
    });
    await page.goto("/e2e/crash");
    return {
      page,
      button: page.getByRole("button", retryName),
      recover: () =>
        page.evaluate(() => {
          (window as unknown as { e2eCrash: boolean }).e2eCrash = false;
        }),
      screen: "error",
    };
  },
};
for (const [name, prepare] of Object.entries(RETRIES)) {
  const target = name.split(",")[0];
  test(`retry_clicked: ${name}`, async ({
    page,
    context,
    analytics,
    isMobile,
  }) => {
    const retry = await prepare(page, context, isMobile);
    await expect(retry.button).toBeVisible();
    await fires(
      retry.page,
      analytics,
      "retry_clicked",
      { page: retry.screen, target },
      () => retry.button.click(),
      retry,
    );
  });

  test(`retry_finished: ${name}`, async ({
    page,
    context,
    analytics,
    isMobile,
  }) => {
    const retry = await prepare(page, context, isMobile);
    await expect(retry.button).toBeVisible();
    // The read fails again: the notice stays, and its button still works.
    await fires(
      retry.page,
      analytics,
      "retry_finished",
      { page: retry.screen, target, result: "failed" },
      () => retry.button.click(),
      retry,
    );
    await expect(retry.button).toBeVisible();
    await retry.recover();
    await fires(
      retry.page,
      analytics,
      "retry_finished",
      { page: retry.screen, target, result: "loaded" },
      () => retry.button.click(),
      retry,
    );
    await expect(retry.button).toHaveCount(0);
  });
}

test("retry_finished: app, the same error thrown again", async ({
  page,
  analytics,
}) => {
  await page.addInitScript(() => {
    (window as unknown as { e2eCrash: string }).e2eCrash = "same";
  });
  await page.goto("/e2e/crash");
  const button = page.getByRole("button", retryName);
  await fires(
    page,
    analytics,
    "retry_finished",
    { page: "error", target: "app", result: "failed" },
    () => button.click(),
  );
  await page.evaluate(() => {
    (window as unknown as { e2eCrash: boolean }).e2eCrash = false;
  });
  await fires(
    page,
    analytics,
    "retry_finished",
    { page: "error", target: "app", result: "loaded" },
    () => button.click(),
  );
  await expect(page.locator("main#main")).toHaveText("recovered");
});

const POLICIES = {
  terms_of_service: "이용약관",
  privacy_policy: "개인정보처리방침",
  youth_protection_policy: "청소년 보호정책",
  character_creation_policy: "캐릭터 생성 정책",
};
const policy = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

test("footer_link_clicked", async ({ page, analytics }) => {
  test.setTimeout(90_000);
  await home(page);
  for (const [item, name] of Object.entries(POLICIES)) {
    await fires(page, analytics, "footer_link_clicked", { ...H, item }, () =>
      policy(page, name).click(),
    );
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press("Escape");
  }
  await login(page);
  await page.goto("/me");
  await fires(
    page,
    analytics,
    "footer_link_clicked",
    { page: "me", item: "terms_of_service" },
    () => policy(page, POLICIES.terms_of_service).click(),
  );
});

test("footer_modal_closed", async ({ page, analytics }) => {
  await home(page);
  const closes = [
    () => page.keyboard.press("Escape"),
    () => dialog(page).getByRole("button", { name: "정책 닫기" }).click(),
    () => clickOutside(page),
  ];
  for (const close of closes) {
    await policy(page, POLICIES.privacy_policy).click();
    await fires(
      page,
      analytics,
      "footer_modal_closed",
      { ...H, item: "privacy_policy" },
      close,
    );
    await expect(dialog(page)).toHaveCount(0);
  }
});

test("profile_menu_item_clicked", async ({ page, analytics }) => {
  test.setTimeout(90_000);
  await home(page);
  await login(page);
  const items: Record<string, () => Locator> = {
    charge: () => menu(page).getByRole("button", { name: "충전", exact: true }),
    profile: () => page.locator(".menu_profile"),
    my_characters: () => menu(page).locator('a[href="/characters/mine"]'),
    create_character: () => menu(page).locator('a[href="/characters/new"]'),
    logout: () =>
      menu(page).getByRole("button", { name: "로그아웃", exact: true }),
  };
  for (const [item, target] of Object.entries(items)) {
    await home(page);
    await profileButton(page).click();
    await fires(
      page,
      analytics,
      "profile_menu_item_clicked",
      { ...H, item, is_member: true },
      () => target().click(),
    );
    await expect(menu(page)).toHaveCount(0);
  }
});

test("profile_menu_closed", async ({ page, analytics }) => {
  await home(page);
  await login(page);
  const closes = {
    escape: () => page.keyboard.press("Escape"),
    outside: () => page.locator("h1").first().click({ force: true }),
  };
  for (const [method, close] of Object.entries(closes)) {
    await profileButton(page).click();
    await fires(
      page,
      analytics,
      "profile_menu_closed",
      { ...H, method },
      close,
    );
    await expect(menu(page)).toHaveCount(0);
  }
  // Closing with the profile button or by choosing an item is not this event.
  await silent(page, analytics, "profile_menu_closed", async () => {
    await profileButton(page).click();
    await profileButton(page).click();
    await profileButton(page).click();
    await page.locator(".menu_profile").click();
    await expect(page).toHaveURL("/me");
  });
});

test("locale_changed", async ({ page, analytics }) => {
  await home(page);
  await fires(
    page,
    analytics,
    "locale_changed",
    { ...H, from: "ko-KR", to: "en-US" },
    () =>
      page
        .getByRole("combobox", { name: "언어", exact: true })
        .selectOption("en-US"),
  );
  await fires(
    page,
    analytics,
    "locale_changed",
    // The language every event carries follows the change.
    { ...H, from: "en-US", to: "ko-KR", locale: "en-US" },
    () =>
      page
        .getByRole("combobox", { name: "Language", exact: true })
        .selectOption("ko-KR"),
  );
});

/** A member with one chat (겨울), on home with the recent list on screen. */
async function withChat(page: Page) {
  await installStubs(page);
  const room = await startChat(page);
  await home(page);
  await showRecent(page);
  return room;
}
/** Opens the delete confirmation of the 겨울 chat. */
async function askDelete(page: Page) {
  await showRecent(page);
  await more(page).click();
  await page.getByRole("menuitem", { name: "삭제", exact: true }).click();
  await expect(dialog(page).last()).toBeVisible();
}
const confirmDelete = (page: Page) =>
  page.getByRole("button", { name: "대화 삭제", exact: true });

test("recent_chat_more_clicked", async ({ page, analytics }) => {
  const room_id = await withChat(page);
  for (const open of [true, false]) {
    await fires(
      page,
      analytics,
      "recent_chat_more_clicked",
      { ...H, room_id, character_id: WINTER, open },
      () => more(page).click(),
    );
    await expect(page.getByRole("menu")).toHaveCount(open ? 1 : 0);
  }
});

test("recent_chat_menu_closed", async ({ page, analytics, isMobile }) => {
  const room_id = await withChat(page);
  const closed = (method: string, close: () => Promise<unknown>) =>
    fires(
      page,
      analytics,
      "recent_chat_menu_closed",
      { ...H, room_id, method },
      close,
    );
  await more(page).click();
  await closed("escape", () => page.keyboard.press("Escape"));
  // Esc still closes the menu after focus has left it, and only the menu.
  await more(page).click();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await closed("escape", () => page.keyboard.press("Escape"));
  await expect(page.getByRole("menu")).toHaveCount(0);
  if (isMobile) await expect(dialog(page)).toBeVisible();
  // The list's own heading: outside the menu, inside the sidebar or drawer.
  await more(page).click();
  await closed("outside", () => recent(page, isMobile).locator("h2").click());
  // Closing with the more button is recent_chat_more_clicked only.
  await more(page).click();
  await silent(page, analytics, "recent_chat_menu_closed", () =>
    more(page).click(),
  );
});

test("chat_delete_clicked", async ({ page, analytics }) => {
  const room_id = await withChat(page);
  await more(page).click();
  await fires(
    page,
    analytics,
    "chat_delete_clicked",
    { ...H, room_id, character_id: WINTER },
    () => page.getByRole("menuitem", { name: "삭제", exact: true }).click(),
  );
  await expect(confirmDelete(page)).toBeVisible();
});

test("chat_delete_confirmed", async ({ page, analytics }) => {
  const room_id = await withChat(page);
  // Sent before the request, whatever its outcome: once failing, once going through.
  for (const stubs of [
    [{ path: `/api/v1/chats/${room_id}`, method: "DELETE", status: 503 }],
    [],
  ]) {
    await setStubs(page, stubs);
    if (!(await confirmDelete(page).isVisible())) await askDelete(page);
    await fires(
      page,
      analytics,
      "chat_delete_confirmed",
      { ...H, room_id, character_id: WINTER },
      () => confirmDelete(page).click(),
    );
  }
  await expect(more(page)).toHaveCount(0);
});

test("chat_delete_cancelled", async ({ page, analytics }) => {
  test.setTimeout(90_000);
  const room_id = await withChat(page);
  const closes = {
    cancel: () =>
      page.getByRole("button", { name: "취소", exact: true }).click(),
    escape: () => page.keyboard.press("Escape"),
    outside: () => clickOutside(page),
  };
  for (const [method, close] of Object.entries(closes)) {
    await askDelete(page);
    await fires(
      page,
      analytics,
      "chat_delete_cancelled",
      { ...H, room_id, method },
      close,
    );
  }
  // Esc while the delete is on its way does not count as a cancel.
  await setStubs(page, [
    { path: `/api/v1/chats/${room_id}`, method: "DELETE", delay: 1_500 },
  ]);
  await askDelete(page);
  await silent(page, analytics, "chat_delete_cancelled", async () => {
    await confirmDelete(page).click();
    await page.keyboard.press("Escape");
    await expect(more(page)).toHaveCount(0);
  });
});

test("chat_deleted", async ({ page, analytics, isMobile }) => {
  test.setTimeout(90_000);
  const room_id = await withChat(page);
  await askDelete(page);
  await fires(
    page,
    analytics,
    "chat_deleted",
    { ...H, room_id, character_id: WINTER, is_current_room: false },
    () => confirmDelete(page).click(),
  );
  await expect(more(page)).toHaveCount(0);

  // Deleting the room on screen, from the chat room's own list, leaves for home.
  const current = await startChat(page);
  await expect(page.getByRole("log").locator("p").first()).toBeVisible();
  if (isMobile) await menuButton(page).click();
  await expect(more(page)).toBeVisible();
  await more(page).click();
  await page.getByRole("menuitem", { name: "삭제", exact: true }).click();
  await fires(
    page,
    analytics,
    "chat_deleted",
    {
      page: "chat_room",
      room_id: current,
      character_id: WINTER,
      is_current_room: true,
    },
    () => confirmDelete(page).click(),
  );
  await expect(page).toHaveURL("/");
});

test("chat_delete_failed", async ({ page, analytics }) => {
  const room_id = await withChat(page);
  await setStubs(page, [
    { path: `/api/v1/chats/${room_id}`, method: "DELETE", status: 503 },
  ]);
  await askDelete(page);
  const from = analytics.length;
  await fires(
    page,
    analytics,
    "chat_delete_failed",
    { ...H, room_id, code: "e2e_down" },
    () => confirmDelete(page).click(),
  );
  // A failed delete is not a delete, and the chat is still there.
  expect(
    analytics.slice(from).filter((item) => item.event === "chat_deleted"),
  ).toHaveLength(0);
  await showRecent(page);
});

const chargeModal = (page: Page) =>
  page.getByRole("dialog", { name: "크레딧 충전" });
const openCharge = async (page: Page) => {
  await profileButton(page).click();
  await menu(page).getByRole("button", { name: "충전", exact: true }).click();
};
/** A member on home with the top-up window open on its free tab. */
async function charging(page: Page) {
  await installStubs(page);
  await home(page);
  await login(page);
  await openCharge(page);
  await expect(
    chargeModal(page).getByRole("tab", { name: "무료 충전" }),
  ).toHaveAttribute("aria-selected", "true");
}
const M = { ...H, is_member: true };

test("charge_modal_viewed", async ({ page, analytics }) => {
  await home(page);
  await login(page);
  await fires(
    page,
    analytics,
    "charge_modal_viewed",
    { ...M, trigger: "profile_menu" },
    () => openCharge(page),
  );
  await expect(chargeModal(page)).toBeVisible();
});

test("charge_tab_clicked", async ({ page, analytics }) => {
  await charging(page);
  const tab = (name: string) => chargeModal(page).getByRole("tab", { name });
  // The free tab shown first and the tab already on screen are not a change.
  await silent(page, analytics, "charge_tab_clicked", () =>
    tab("무료 충전").click(),
  );
  await fires(
    page,
    analytics,
    "charge_tab_clicked",
    { ...M, tab: "paid" },
    () => tab("유료 충전").click(),
  );
  await expect(chargeModal(page)).toContainText("결제 기능은 준비중입니다.");
  await silent(page, analytics, "charge_tab_clicked", () =>
    tab("유료 충전").click(),
  );
  await fires(
    page,
    analytics,
    "charge_tab_clicked",
    { ...M, tab: "free" },
    () => tab("무료 충전").click(),
  );
});

test("charge_modal_closed", async ({ page, analytics }) => {
  test.setTimeout(90_000);
  await charging(page);
  const closes = {
    close: () =>
      chargeModal(page)
        .getByRole("button", { name: "닫기", exact: true })
        .click(),
    outside: () => clickOutside(page),
    escape: () => page.keyboard.press("Escape"),
  };
  for (const [method, close] of Object.entries(closes)) {
    await fires(
      page,
      analytics,
      "charge_modal_closed",
      { ...M, tab: "free", method },
      close,
    );
    await expect(chargeModal(page)).toHaveCount(0);
    await openCharge(page);
  }
  // The tab on screen when it closes.
  await chargeModal(page).getByRole("tab", { name: "유료 충전" }).click();
  await fires(
    page,
    analytics,
    "charge_modal_closed",
    { ...M, tab: "paid", method: "escape" },
    () => page.keyboard.press("Escape"),
  );
});

const attend = (page: Page) =>
  chargeModal(page).getByRole("button", { name: "출석 체크 +100" });

test("attendance_clicked", async ({ page, analytics }) => {
  await charging(page);
  // Sent before the request, whatever its outcome: once failing, once going through.
  for (const stubs of [
    [{ path: "/api/v1/credits/attendance", method: "POST", status: 503 }],
    [],
  ]) {
    await setStubs(page, stubs);
    await fires(page, analytics, "attendance_clicked", M, () =>
      attend(page).click(),
    );
  }
});

test("attendance_succeeded", async ({ page, analytics }) => {
  await charging(page);
  await fires(
    page,
    analytics,
    "attendance_succeeded",
    { ...M, credits: 100 },
    () => attend(page).click(),
  );
  // Once a day: the button is done.
  await expect(
    chargeModal(page).getByRole("button", { name: "출석 완료" }),
  ).toBeDisabled();
});

test("attendance_failed", async ({ page, analytics }) => {
  await charging(page);
  await setStubs(page, [
    { path: "/api/v1/credits/attendance", method: "POST", status: 503 },
  ]);
  await silent(page, analytics, "attendance_succeeded", () =>
    fires(
      page,
      analytics,
      "attendance_failed",
      { ...M, code: "e2e_down" },
      () => attend(page).click(),
    ),
  );
  // Not attended: the button can be pressed again.
  await expect(attend(page)).toBeEnabled();
});

test("the chat room's sidebar opens on the image collection", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "the sidebar column is the wide layout");
  await installStubs(page);
  const room = await startChat(page);
  // No pictures: the chat list alone, with no tabs.
  const sidebar = page.getByRole("complementary");
  await expect(sidebar.getByRole("tab")).toHaveCount(0);
  await expect(more(page)).toBeVisible();

  const shown = "/images/mock_gray.svg";
  await installStubs(page, [
    {
      path: `/api/v1/chats/${room}`,
      merge: {
        character: {
          id: "00000000-0000-4000-8000-000000000001",
          name: "겨울",
          image_url: shown,
          images: [
            { name: "a", image_url: shown },
            { name: "b", image_url: "/images/b.webp" },
          ],
        },
      },
    },
    {
      path: `/api/v1/chats/${room}/collection`,
      merge: {
        images: [{ image_url: shown }, { image_url: null }],
      },
    },
  ]);
  await page.reload();
  const tabs = sidebar.getByRole("tab");
  await expect(tabs).toHaveText(["이미지 도감", "채팅방 목록"]);
  await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
  await expect(sidebar.getByText("1/2", { exact: true })).toBeVisible();
  await expect(sidebar.locator(".collection_grid li")).toHaveCount(2);
  await expect(
    sidebar.getByRole("img", { name: "수집하지 않은 이미지" }),
  ).toHaveCount(1);

  await sidebar
    .getByRole("button", { name: "이미지 크게 보기" })
    .first()
    .click();
  await expect(dialog(page).locator("img")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);

  await tabs.last().click();
  await expect(more(page)).toBeVisible();
  await expect(sidebar.locator(".collection_grid")).toHaveCount(0);
});
