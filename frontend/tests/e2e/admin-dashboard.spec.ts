import { type Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { installStubs } from "./stubs";

// Phones are out of scope for the admin screen.
test.skip(({ isMobile }) => isMobile);

/** Every dashboard read the page makes, as path plus query. */
function reads(page: Page) {
  const seen: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/v1/admin/dashboard/")) seen.push(url);
  });
  return seen;
}
async function signInAdmin(page: Page) {
  await page.goto("/admin");
  await page.getByRole("button", { name: "구글로 로그인" }).click();
  await expect(page.getByRole("heading", { name: "성과 지표" })).toBeVisible();
}
const menu = (page: Page, name: string) =>
  page.getByRole("navigation").getByRole("button", { name }).click();

// CHAT-WEB-59
test("the admin reads each dashboard menu", async ({ page }) => {
  const seen = reads(page);
  // The dashboard is the first screen.
  await signInAdmin(page);
  await expect(
    page.locator(".admin_card", { hasText: "일간 활성 사용자" }),
  ).toContainText("12명");
  await expect(
    page.getByRole("img", { name: /일별 활성 사용자/ }),
  ).toBeVisible();
  // Only what the menu shows is read.
  expect(new Set(seen.map((url) => url.pathname.split("/").pop()))).toEqual(
    new Set([
      "summary",
      "activation",
      "daily",
      "retention_daily",
      "retention_weekly",
    ]),
  );

  await menu(page, "비용 지표");
  // 18.4231 USD at 1,350 won.
  await expect(
    page.locator(".admin_card", { hasText: "AI 비용" }),
  ).toContainText("24,871원");
  await page.getByRole("tab", { name: "백엔드" }).click();
  await expect(
    page.locator(".admin_card", { hasText: "GCP 비용 (2026-12)" }),
  ).toContainText("21.4");
  await menu(page, "장애 지표");
  await expect(page.getByRole("tab", { name: "공통" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await menu(page, "화면별 이탈률");
  await expect(page.getByRole("row", { name: /메인 100 40 40/ })).toBeVisible();
  await page.getByRole("button", { name: "더보기" }).first().click();
  await expect(
    page.locator(".admin_detail_title", { hasText: "약관 동의 창" }),
  ).toBeVisible();

  // Light mode, kept like the menu.
  await page.getByRole("button", { name: "라이트 모드" }).click();
  await expect(page.locator(".admin_shell")).toHaveClass(/light/);

  // The menu and the tab picked stay after a reload.
  await menu(page, "비용 지표");
  await page.reload();
  await expect(page.getByRole("heading", { name: "비용 지표" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "백엔드" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.locator(".admin_shell")).toHaveClass(/light/);
  await page.getByRole("button", { name: "다크 모드" }).click();
  await expect(page.locator(".admin_shell")).not.toHaveClass(/light/);
});

// CHAT-WEB-60
test("a failed metric fails alone, a lapsed session asks for the login", async ({
  page,
}) => {
  await installStubs(page, [
    { path: "/api/v1/admin/dashboard/ai_summary", status: 502 },
    { path: "/api/v1/admin/dashboard/summary", status: 404 },
  ]);
  await signInAdmin(page);
  // A 404 with the session still there fails only that metric.
  await expect(
    page.locator(".admin_card", { hasText: "일간 활성 사용자" }),
  ).toContainText("불러오지 못했습니다.");
  await expect(
    page.locator(".admin_card", { hasText: "활성화율" }),
  ).toContainText("55%");
  await menu(page, "비용 지표");
  await page.getByRole("tab", { name: "AI" }).click();
  await expect(
    page.locator(".admin_card", { hasText: "AI 비용" }),
  ).toContainText("불러오지 못했습니다.");
  await expect(page.getByRole("img", { name: /AI 토큰/ })).toBeVisible();
  // With the session gone as well, the login shows.
  await page.evaluate(() =>
    (window as unknown as { e2eStubs: object[] }).e2eStubs.push({
      path: "/api/v1/admin/chat-models",
      status: 404,
    }),
  );
  await menu(page, "성과 지표");
  await expect(
    page.getByRole("heading", { name: "관리자 로그인" }),
  ).toBeVisible();
});

// CHAT-WEB-61
test("metrics are kept 5 minutes; refresh and the environment read again", async ({
  page,
}) => {
  const seen = reads(page);
  await signInAdmin(page);
  await menu(page, "성과 지표");
  await expect(
    page.locator(".admin_card", { hasText: "일간 활성 사용자" }),
  ).toContainText("12명");
  await menu(page, "화면별 이탈률");
  await expect(page.getByRole("row", { name: /메인/ })).toBeVisible();
  const before = seen.length;
  await menu(page, "성과 지표");
  await expect(
    page.locator(".admin_card", { hasText: "일간 활성 사용자" }),
  ).toContainText("12명");
  expect(seen).toHaveLength(before);

  await page.getByRole("button", { name: "새로고침" }).click();
  await expect(page.getByRole("button", { name: "새로고침" })).toBeEnabled();
  const refreshed = seen.slice(before);
  expect(refreshed).toHaveLength(5);
  for (const url of refreshed)
    expect(url.searchParams.get("refresh")).toBe("true");
});

// CHAT-WEB-62
test("the admin traces one user", async ({ page }) => {
  const seen = reads(page);
  await signInAdmin(page);
  await menu(page, "유저 트레이싱");
  await page.getByLabel("사용자 account_id").fill("ab_c");
  await page.getByRole("button", { name: "조회" }).click();
  await expect(
    page.getByText("account_id는 영문, 숫자, 하이픈만 입력할 수 있습니다."),
  ).toBeVisible();
  expect(seen.some((url) => url.searchParams.has("uid"))).toBe(false);

  await page.getByRole("row", { name: /0193f2a4…/ }).click();
  await expect(
    page.getByRole("heading", { name: "선택한 사용자" }),
  ).toBeVisible();
  const pid = "0193f2a4-7c1e-7b55-9a3d-2f4e8c1b6a90";
  await expect
    .poll(() => seen.find((url) => url.pathname.endsWith("/user_profile")))
    .toBeTruthy();
  expect(
    seen
      .find((url) => url.pathname.endsWith("/user_profile"))!
      .searchParams.get("uid"),
  ).toBe(pid);

  await page
    .getByRole("navigation", { name: "이벤트 기록 페이지" })
    .getByRole("button", { name: "3페이지" })
    .click();
  await expect
    .poll(() =>
      seen.some(
        (url) =>
          url.pathname.endsWith("/user_timeline") &&
          url.searchParams.get("page") === "3",
      ),
    )
    .toBe(true);

  await page.getByText("채팅 내역").click();
  await page.getByRole("button", { name: /서윤/ }).click();
  await expect(page.locator(".admin_turn").first()).toContainText(
    "오늘 뭐 했어? 0",
  );
  const chats = seen.find((url) => url.pathname.endsWith("/user_chats"))!;
  expect(chats.searchParams.get("character")).toBe("hEC849CEC9CA4");
  expect(chats.searchParams.get("page")).toBe("1");
  await expect(page.locator(".admin_turn").nth(3)).toContainText("응답 실패");
});

// CHAT-WEB-64
test("the admin changes the exit feedback settings with the save button", async ({
  page,
}) => {
  const puts: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() === "PUT" && request.url().endsWith("/exit-feedback"))
      puts.push(request.postDataJSON());
  });
  await signInAdmin(page);
  await menu(page, "유저 피드백");
  const turns = page.getByRole("spinbutton", { name: "최소 턴 수" });
  const save = page.getByRole("button", { name: "저장" });
  await expect(turns).toHaveValue("10");
  await expect(save).toBeDisabled();
  await turns.fill("0");
  await expect(save).toBeDisabled();
  await turns.fill("5");
  await page.getByRole("spinbutton", { name: "표시 비율" }).fill("20");
  expect(puts).toEqual([]);
  await save.click();
  await expect
    .poll(() => puts)
    .toEqual([{ enabled: true, min_turns: 5, rollout_pct: 20 }]);
  // Read again after the save: the saved values, nothing left to save.
  await expect(save).toBeDisabled();
  await expect(turns).toHaveValue("5");
});
