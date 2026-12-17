import { type Page } from "@playwright/test";
import { test, expect, scenario as prepare, signIn } from "./fixtures";
async function home(page: Page) {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "오리지널", exact: true }),
  ).toBeVisible();
}
async function openChat(page: Page) {
  await home(page);
  await signIn(page);
  await page
    .getByRole("button", { name: "겨울 대화 시작", exact: true })
    .click();
  await expect(
    page.getByRole("textbox", { name: "메시지", exact: true }),
  ).toBeEnabled();
}
async function send(page: Page, value: string) {
  await page.getByRole("textbox", { name: "메시지", exact: true }).fill(value);
  await page
    .getByRole("button", { name: "메시지 보내기", exact: true })
    .click();
}
async function scenario(page: Page, kind: string) {
  await prepare(page, { response: kind });
}

test("three locales, preserved messages, no external requests", async ({
  page,
}) => {
  const external: string[] = [];
  const errors: string[] = [];
  page.on("request", (req) => {
    if (
      /^https?:/.test(req.url()) &&
      !req.url().startsWith("http://127.0.0.1:3000/")
    )
      external.push(req.url());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await openChat(page);
  const roomUrl = page.url();
  const first = await page.locator(".message.assistant").first().innerText();
  // The chat room has no language selector; change it on home and come back.
  await home(page);
  await page
    .getByRole("combobox", { name: "언어", exact: true })
    .selectOption("en-US");
  await page.goto(roomUrl);
  await expect(
    page.getByRole("heading", { name: "Winter", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".message.assistant").first()).toHaveText(first);
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("Hello from the browser");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.locator(".message.assistant")).toHaveCount(2);
  await expect(page.locator(".message.assistant").last()).toContainText(
    "Let us walk together",
  );
  await page.goto("/");
  await page
    .getByRole("combobox", { name: "Language", exact: true })
    .selectOption("zh-TW");
  await page.goto(roomUrl);
  await expect(
    page.getByRole("heading", { name: "冬", exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("textbox", { name: "訊息", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".message.assistant")).toHaveCount(2);
  expect(external).toEqual([]);
  expect(errors).toEqual([]);
  expect(await page.locator("html").getAttribute("lang")).toBe("zh-TW");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("a guest is asked to log in for chat; a member chats, edits the profile and logout isolates data", async ({
  page,
  isMobile,
}) => {
  await home(page);
  await page
    .getByRole("button", { name: "겨울 대화 시작", exact: true })
    .click();
  const login = page.getByRole("dialog", { name: "로그인", exact: true });
  await expect(login).toBeVisible();
  await expect(page).toHaveURL("/");
  await login
    .getByRole("button", { name: "Google로 로그인", exact: true })
    .click();
  // The chat the guest chose opens right after logging in, without a second click.
  await expect(page).toHaveURL(/\/chats\//);
  await expect(
    page.getByRole("heading", { name: "겨울", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "메시지", exact: true }),
  ).toBeEnabled();
  const roomUrl = page.url();
  await send(page, "나의 첫 대화");
  await expect(page.locator(".message.assistant")).toHaveCount(2);
  // Back home inside the app: the chat chosen before logging in does not open again. The
  // logo is in the header on a wide screen and in the drawer on a narrow one.
  if (isMobile)
    await page
      .getByRole("button", { name: "대화 목록 열기 또는 닫기", exact: true })
      .click();
  await page.getByRole("link", { name: "dopia", exact: true }).click();
  await expect(page).toHaveURL("/");
  await page.waitForTimeout(1_000);
  await expect(page).toHaveURL("/");
  await page.goto(roomUrl);
  await page.getByRole("button", { name: "내 프로필", exact: true }).click();
  await page
    .getByRole("navigation", { name: "내 메뉴", exact: true })
    .getByRole("link")
    .first()
    .click();
  await page.getByRole("button", { name: "프로필 수정", exact: true }).click();
  await page.getByLabel("닉네임", { exact: true }).fill("테스트 여행자");
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expect(page.locator(".profile_box")).toContainText("테스트 여행자");
  await page.reload();
  await expect(page.locator(".profile_box")).toContainText("테스트 여행자");
  await page.getByRole("button", { name: "로그아웃", exact: true }).click();
  await expect(page).toHaveURL("/");
  // A guest on a room address gets the login modal over home, and the room after logging in.
  await page.goto(roomUrl);
  await expect(page).toHaveURL("/");
  await page
    .getByRole("dialog", { name: "로그인", exact: true })
    .getByRole("button", { name: "Google로 로그인", exact: true })
    .click();
  await expect(page).toHaveURL(roomUrl);
  await expect(page.locator(".message.user")).toContainText("나의 첫 대화");
});

test("401 recovery continues the same message ID and preserves the next draft", async ({
  page,
}) => {
  await openChat(page);
  const roomUrl = page.url();
  await page.evaluate(() => {
    const originalFetch = window.fetch.bind(window);
    const attempts: string[] = [];
    window.fetch = async (input, init) => {
      if (String(input).endsWith("/messages") && init?.method === "POST") {
        attempts.push(String(init.body));
        sessionStorage.setItem(
          "dopia:recovery-attempts",
          JSON.stringify(attempts),
        );
        if (attempts.length === 1)
          return Response.json({ code: "unauthorized" }, { status: 401 });
      }
      return originalFetch(input, init);
    };
  });
  await send(page, "세션 복구 뒤에도 이어갈 메시지");
  const input = page.getByRole("textbox", { name: "메시지", exact: true });
  await input.fill("다음 메시지 초안");
  await expect(page.locator(".message.assistant")).toHaveCount(2);
  await expect(page.locator(".message.user")).toHaveCount(1);
  await expect(input).toHaveValue("다음 메시지 초안");
  await expect(page).toHaveURL(roomUrl);
  const attempts = await page.evaluate(
    () =>
      JSON.parse(
        sessionStorage.getItem("dopia:recovery-attempts") ?? "[]",
      ) as string[],
  );
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toBe(attempts[0]);
  expect(JSON.parse(attempts[0]).client_message_id).toBeTruthy();
});

test("failed reply restores the sent text and the next draft without keeping failed bubbles", async ({
  page,
}) => {
  await home(page);
  await scenario(page, "fail");
  await openChat(page);
  await send(page, "실패할 메시지");
  await page
    .getByRole("textbox", { name: "메시지", exact: true })
    .fill("다음에 보낼 메시지");
  await expect(page.locator(".inline_error")).toContainText("입력 내용을 복구");
  await expect(
    page.getByRole("textbox", { name: "메시지", exact: true }),
  ).toHaveValue("실패할 메시지\n다음에 보낼 메시지");
  await expect(page.locator(".message.user")).toHaveCount(0);
  await page
    .getByRole("button", { name: "메시지 보내기", exact: true })
    .click();
  await expect(page.locator(".message.assistant")).toHaveCount(2);
});

test("a refused reply says it is being written again, then restores the text when refused to the end", async ({
  page,
}) => {
  await openChat(page);
  await page.evaluate(() => {
    const originalFetch = window.fetch.bind(window);
    const waitFor = (name: string) =>
      new Promise<void>((resolve) =>
        window.addEventListener(name, () => resolve(), { once: true }),
      );
    window.fetch = async (input, init) => {
      if (!String(input).endsWith("/messages") || init?.method !== "POST")
        return originalFetch(input, init);
      const encoder = new TextEncoder();
      const frame = (event: string, data: object) =>
        encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      return new Response(
        new ReadableStream({
          async start(controller) {
            await waitFor("dopia:refuse");
            controller.enqueue(
              frame("retrying", {
                reason: "refused",
                attempt: 2,
                max_attempts: 3,
              }),
            );
            await waitFor("dopia:reject");
            controller.enqueue(
              frame("failed", { code: "provider_rejected", message: "x" }),
            );
            controller.close();
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      );
    };
  });
  await send(page, "거절될 메시지");
  const waiting = page.locator(".typing");
  await expect(waiting).toHaveText("응답을 생성 중입니다");
  await page.evaluate(() => window.dispatchEvent(new Event("dopia:refuse")));
  await expect(waiting).toHaveText(
    "모델이 응답을 거절하여 재생성 중입니다 (2/3)",
  );
  await page.evaluate(() => window.dispatchEvent(new Event("dopia:reject")));
  await expect(page.locator(".inline_error")).toHaveText(
    "답변이 거절됐어요. 입력 내용을 복구했어요.",
  );
  await expect(
    page.getByRole("textbox", { name: "메시지", exact: true }),
  ).toHaveValue("거절될 메시지");
  await expect(waiting).toHaveCount(0);
});

test("stream interruption recovers one reply by polling; reload during generation also completes", async ({
  page,
}) => {
  await home(page);
  await scenario(page, "disconnect");
  await openChat(page);
  await send(page, "연결 끊김");
  await expect(page.locator(".message.assistant")).toHaveCount(2);
  await expect(page.locator(".message.user")).toHaveCount(1);
  const url = page.url();
  await scenario(page, "slow");
  await page.goto(url);
  // The mock API runs inside the page, so the turn is only saved once the
  // POST has been answered. Reloading earlier aborts the request itself.
  const accepted = page.waitForResponse(
    (response) =>
      response.url().includes("/messages") &&
      response.request().method() === "POST",
  );
  await send(page, "새로고침 전송");
  await accepted;
  await expect(page.locator(".message.user")).toHaveCount(2);
  await page.reload();
  await expect(page.locator(".message.assistant")).toHaveCount(3);
  await page
    .getByRole("textbox", { name: "메시지", exact: true })
    .fill("새로운 초안");
  await expect(
    page.getByRole("button", { name: "메시지 보내기", exact: true }),
  ).toBeEnabled();
});

test("empty list, one-shot load failure and retry", async ({ page }) => {
  await home(page);
  await prepare(page, { home: "empty" });
  await page.goto("/");
  await expect(page.getByText("지금은 공개된 캐릭터가 없어요.")).toBeVisible();
  await prepare(page, { home: "error" });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "오리지널", exact: true }),
  ).toBeVisible();
  await expect(page.locator("main").getByRole("alert")).toHaveCount(0);
});

test("SAFE requires login and adult verification without sending a PATCH", async ({
  page,
}) => {
  await home(page);
  const adult = page.getByRole("button", {
    name: "밤의 라운지, 레이 대화 시작",
    exact: true,
  });
  const changes: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "PATCH" &&
      request.url().endsWith("/account/me/adult_mode")
    )
      changes.push(request.url());
  });
  const safe = page.getByRole("switch", { name: "세이프 모드", exact: true });
  await expect(safe).toBeChecked();
  await expect(adult).toHaveCount(0);
  await safe.click();
  const login = page.getByRole("dialog", { name: "로그인", exact: true });
  await expect(login).toBeVisible();
  await expect(page).toHaveURL("/");
  expect(changes).toEqual([]);
  await login
    .getByRole("button", { name: "Google로 로그인", exact: true })
    .click();
  await expect(page).toHaveURL("/");
  await expect(safe).toBeChecked();
  await safe.click();
  // An unverified member gets the adult verification modal; closing it changes nothing.
  const verification = page.getByRole("dialog", { name: "성인 인증" });
  await expect(verification).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(verification).toBeHidden();
  await expect(safe).toBeFocused();
  await expect(safe).toBeChecked();
  await expect(adult).toHaveCount(0);
  expect(changes).toEqual([]);
});

test("a modal closed with Escape returns focus to its opener", async ({
  page,
}) => {
  await home(page);
  const opener = page
    .locator("header")
    .getByRole("button", { name: "로그인", exact: true });
  await opener.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test("the drawer restores focus and stays open on a click outside", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, "the recent chats drawer exists on narrow screens only");
  await openChat(page);
  const menu = page.getByRole("button", {
    name: "대화 목록 열기 또는 닫기",
    exact: true,
  });
  await menu.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(
    page.getByRole("dialog").getByRole("button", { name: "닫기", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(menu).toBeFocused();
  await menu.click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "닫기", exact: true })
    .click();
  await expect(menu).toBeFocused();
  await menu.click();
  const dialog = page.getByRole("dialog");
  const box = await dialog.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box!.x + box!.width).toBeLessThan(viewport.width);
  // A click outside the sidebar does not close it.
  await page.mouse.click(viewport.width - 1, viewport.height / 2);
  await expect(dialog).toBeVisible();
});

test("composition Enter does not send, Shift+Enter inserts newline, action button wraps selection", async ({
  page,
}) => {
  await openChat(page);
  const input = page.getByRole("textbox", { name: "메시지", exact: true });
  await input.fill("가");
  await input.dispatchEvent("compositionstart");
  await input.press("Enter");
  await expect(page.locator(".message.user")).toHaveCount(0);
  await input.dispatchEvent("compositionend");
  // A synthetic composition cannot swallow Enter like a real IME does, so
  // reset the draft before checking Shift+Enter.
  await input.fill("가");
  await input.press("Shift+Enter");
  await input.press("b");
  await expect(input).toHaveValue("가\nb");
  await input.selectText();
  await page
    .getByRole("button", { name: "행동 묘사 입력", exact: true })
    .click();
  await expect(input).toHaveValue("*가\nb*");
  await input.press("Enter");
  await expect(page.locator(".message.assistant")).toHaveCount(2);
});

test("an animated thumbnail stands still in the chat header and the recent list", async ({
  page,
  context,
}) => {
  // The mock characters' thumbnail becomes a two-frame animation: red, then blue, 200ms each.
  await context.route("**/images/mock_gray.svg", (route) =>
    route.fulfill({
      path: "tests/e2e/animated-thumbnail.webp",
      contentType: "image/webp",
    }),
  );
  await openChat(page);
  await send(page, "안녕");
  const colour = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((canvas: HTMLCanvasElement) =>
        canvas.getContext("2d")!.getImageData(80, 80, 1, 1).data.join(),
      );
  for (const selector of [".chat_identity canvas", ".recent_item canvas"]) {
    await expect.poll(() => colour(selector)).toBe("255,0,0,255");
    // Long enough for an `<img>` to have reached the blue frame.
    await page.waitForTimeout(500);
    expect(await colour(selector)).toBe("255,0,0,255");
  }
});
