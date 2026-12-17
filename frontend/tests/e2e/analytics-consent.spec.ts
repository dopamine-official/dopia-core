import { type Page } from "@playwright/test";
import { expect, fires, signIn, silent, test } from "./fixtures";
import { installStubs, setStubs } from "./stubs";

// TRACKING-PLAN 10: the terms modal and the adult verification modal, on the screen under
// them. One test per event: a test that passes proves its event (TRACKING 2-TEST-CASE).

const H = { page: "home" };

test.describe("terms modal", () => {
  test.use({ autoConsent: false });
  const G = { ...H, is_member: false };
  const modal = (page: Page) =>
    page.getByRole("dialog", { name: "서비스 이용 동의" });
  const box = (page: Page, name: string) =>
    modal(page).getByRole("checkbox", { name });
  async function open(page: Page) {
    await page.goto("/");
    await expect(modal(page)).toBeVisible();
  }

  test("consent_modal_viewed", async ({ page, analytics }) => {
    await fires(
      page,
      analytics,
      "consent_modal_viewed",
      { ...G, items: ["terms", "privacy"] },
      () => open(page),
    );
    // Agreed: the next visit shows no modal.
    await box(page, "전체 동의").check();
    await modal(page)
      .getByRole("button", { name: "동의하고 시작하기" })
      .click();
    await expect(modal(page)).toBeHidden();
    await silent(page, analytics, "consent_modal_viewed", async () => {
      await page.reload();
      await expect(
        page.getByRole("heading", { name: "오리지널", exact: true }),
      ).toBeVisible();
    });
  });

  test("consent_checked", async ({ page, analytics }) => {
    await open(page);
    const checked = (
      item: string,
      to: boolean,
      action: () => Promise<unknown>,
    ) =>
      fires(
        page,
        analytics,
        "consent_checked",
        { ...G, item, checked: to },
        action,
      );
    // The whole row is one event, never one per item as well.
    await checked("all", true, () => box(page, "전체 동의").check());
    await checked("terms", false, () => box(page, "이용약관").uncheck());
    await checked("terms", true, () => box(page, "이용약관").check());
    await checked("all", false, () => box(page, "전체 동의").uncheck());
  });

  test("consent_detail_toggled", async ({ page, analytics }) => {
    await open(page);
    // Its label changes with its state; the body it controls does not.
    const detail = modal(page).locator('[aria-controls="consent_body_terms"]');
    for (const to of [true, false])
      await fires(
        page,
        analytics,
        "consent_detail_toggled",
        { ...G, item: "terms", open: to },
        () => detail.click(),
      );
  });

  test("consent_agree_clicked", async ({ page, analytics }) => {
    await installStubs(page);
    await open(page);
    await box(page, "전체 동의").check();
    // Sent before the request, whatever its outcome: once failing, once going through.
    for (const stubs of [
      [{ path: "/api/v1/account/me/consents", method: "POST", status: 503 }],
      [],
    ]) {
      await setStubs(page, stubs);
      await fires(
        page,
        analytics,
        "consent_agree_clicked",
        { ...G, items: ["terms", "privacy"] },
        () =>
          modal(page)
            .getByRole("button", { name: "동의하고 시작하기" })
            .click(),
      );
    }
    await expect(modal(page)).toBeHidden();
  });

  test("consent_failed", async ({ page, analytics }) => {
    await installStubs(page, [
      { path: "/api/v1/account/me/consents", method: "POST", status: 503 },
    ]);
    await open(page);
    await box(page, "전체 동의").check();
    await fires(
      page,
      analytics,
      "consent_failed",
      { ...G, code: "e2e_down" },
      () =>
        modal(page).getByRole("button", { name: "동의하고 시작하기" }).click(),
    );
    await expect(modal(page)).toBeVisible();
  });
});

const M = { ...H, is_member: true, source: "safe_toggle" };
const ADULT_CLOSE = "성인 인증 닫기";
const adult = (page: Page) => page.getByRole("dialog", { name: "성인 인증" });
const toggle = (page: Page) =>
  page.getByRole("switch", { name: "세이프 모드" });
const confirm = (page: Page) =>
  adult(page).getByRole("button", { name: "확인" });
/** A member on home with the adult verification modal open. */
async function verifying(page: Page) {
  await installStubs(page);
  await page.goto("/");
  await signIn(page);
  await toggle(page).click();
  await expect(adult(page)).toBeVisible();
}
/** Fills the form for someone born this many years ago today. */
async function born(page: Page, yearsAgo: number) {
  await adult(page).getByRole("radio", { name: "여성" }).check();
  const day = new Date();
  day.setUTCFullYear(day.getUTCFullYear() - yearsAgo);
  const parts = {
    연: day.getUTCFullYear(),
    월: day.getUTCMonth() + 1,
    일: day.getUTCDate(),
  };
  for (const [label, value] of Object.entries(parts))
    await adult(page).getByLabel(label, { exact: true }).fill(String(value));
}

test("adult_verification_viewed", async ({ page, analytics }) => {
  await page.goto("/");
  await signIn(page);
  await fires(page, analytics, "adult_verification_viewed", M, () =>
    toggle(page).click(),
  );
  await expect(adult(page)).toBeVisible();
});

test("adult_verification_viewed: banner", async ({ page, analytics }) => {
  // The banner names an adult character: verification first, then its chat (CH-WEB-81).
  await installStubs(page, [
    {
      path: "/api/v1/home",
      method: "GET",
      merge: {
        banner: {
          id: "9c1e4b7a-2d3f-4a5b-8c6d-0e1f2a3b4c5d",
          image_url: "/images/mock_gray.svg",
          link_url: "/?chat=82c115c4-41f6-4773-bdb9-048dd404af9c",
        },
      },
    },
  ]);
  await page.goto("/");
  await signIn(page);
  await fires(
    page,
    analytics,
    "adult_verification_viewed",
    { ...M, source: "banner" },
    () => page.locator("button.hero").click(),
  );
  await expect(page).toHaveURL("/");
  await born(page, 30);
  await confirm(page).click();
  await expect(page).toHaveURL(/\/chats\//);
});

test("adult_verification_submit_clicked", async ({ page, analytics }) => {
  await verifying(page);
  // Nothing filled in: nothing to submit.
  await expect(confirm(page)).toBeDisabled();
  await born(page, 30);
  // Sent before the request, whatever its outcome: once failing, once going through.
  for (const stubs of [
    [{ path: "/api/v1/account/me/adult_verification", status: 503 }],
    [],
  ]) {
    await setStubs(page, stubs);
    await fires(page, analytics, "adult_verification_submit_clicked", M, () =>
      confirm(page).click(),
    );
  }
  await expect(adult(page)).toBeHidden();
  await expect(toggle(page)).toHaveAttribute("aria-checked", "false");
});

test("adult_verification_failed", async ({ page, analytics }) => {
  await verifying(page);
  await setStubs(page, [
    { path: "/api/v1/account/me/adult_verification", status: 503 },
  ]);
  await born(page, 30);
  await fires(
    page,
    analytics,
    "adult_verification_failed",
    { ...M, code: "e2e_down" },
    () => confirm(page).click(),
  );
  await expect(adult(page)).toBeVisible();
  // An underage answer is a refusal shown in the modal, not a failure.
  await setStubs(page, []);
  await born(page, 10);
  await silent(page, analytics, "adult_verification_failed", async () => {
    await confirm(page).click();
    await expect(
      adult(page).getByText("만 20세 미만은 성인 콘텐츠를 이용할 수 없어요."),
    ).toBeVisible();
  });
});

test("adult_verification_closed", async ({ page, analytics }) => {
  test.setTimeout(90_000);
  await verifying(page);
  const closed = (
    method: string,
    rejected: boolean,
    close: () => Promise<unknown>,
  ) =>
    fires(
      page,
      analytics,
      "adult_verification_closed",
      { ...M, method, rejected },
      close,
    );
  const closes = {
    escape: () => page.keyboard.press("Escape"),
    button: () =>
      adult(page)
        .getByRole("button", { name: ADULT_CLOSE, exact: true })
        .click(),
    outside: () => page.mouse.click(4, 4),
    cancel: () => adult(page).getByRole("button", { name: "취소" }).click(),
  };
  for (const [method, close] of Object.entries(closes)) {
    await closed(method, false, close);
    await expect(adult(page)).toBeHidden();
    await toggle(page).click();
  }
  // Closed after the refusal notice.
  await born(page, 10);
  await confirm(page).click();
  await expect(
    adult(page).getByText("만 20세 미만은 성인 콘텐츠를 이용할 수 없어요."),
  ).toBeVisible();
  await closed("cancel", true, () =>
    adult(page).getByRole("button", { name: "취소" }).click(),
  );
});

test("adult_verification_closed: not by passing", async ({
  page,
  analytics,
}) => {
  await verifying(page);
  await born(page, 30);
  await silent(page, analytics, "adult_verification_closed", async () => {
    await confirm(page).click();
    await expect(adult(page)).toBeHidden();
  });
});

// The same modal opened by the adult switch of the character editor.
test.describe("from the character editor", () => {
  const E = {
    page: "character_create",
    is_member: true,
    source: "character_create",
  };
  const adultSwitch = (page: Page) => page.locator("#ce_is_adult");
  // The switch itself is drawn by its label.
  const flip = (page: Page) =>
    page.locator("label.ce_switch", { has: adultSwitch(page) }).click();
  async function editing(page: Page) {
    await installStubs(page);
    await page.goto("/");
    await signIn(page);
    await page.goto("/characters/new");
    await page.locator("#ce_age").fill("24");
    await page
      .getByRole("navigation", { name: "제작 단계" })
      .getByRole("button", { name: /등록/ })
      .click();
    await expect(adultSwitch(page)).toBeEnabled();
  }
  async function opened(page: Page) {
    await editing(page);
    await flip(page);
    await expect(adult(page)).toBeVisible();
  }

  test("adult_verification_viewed: character_create", async ({
    page,
    analytics,
  }) => {
    await editing(page);
    await fires(page, analytics, "adult_verification_viewed", E, () =>
      flip(page),
    );
    await expect(adult(page)).toBeVisible();
  });

  test("adult_verification_submit_clicked: character_create", async ({
    page,
    analytics,
  }) => {
    await opened(page);
    await born(page, 30);
    await fires(page, analytics, "adult_verification_submit_clicked", E, () =>
      confirm(page).click(),
    );
    // Passing turns the switch on.
    await expect(adult(page)).toBeHidden();
    await expect(adultSwitch(page)).toBeChecked();
  });

  test("adult_verification_failed: character_create", async ({
    page,
    analytics,
  }) => {
    await opened(page);
    await setStubs(page, [
      { path: "/api/v1/account/me/adult_verification", status: 503 },
    ]);
    await born(page, 30);
    await fires(
      page,
      analytics,
      "adult_verification_failed",
      { ...E, code: "e2e_down" },
      () => confirm(page).click(),
    );
    await expect(adult(page)).toBeVisible();
  });

  test("adult_verification_closed: character_create", async ({
    page,
    analytics,
  }) => {
    await opened(page);
    await fires(
      page,
      analytics,
      "adult_verification_closed",
      { ...E, method: "escape", rejected: false },
      () => page.keyboard.press("Escape"),
    );
    // Closed without passing: the switch stays off.
    await expect(adultSwitch(page)).not.toBeChecked();
  });
});
