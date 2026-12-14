import { type Page } from "@playwright/test";
import { expect, fires, signIn, silent, test } from "./fixtures";
import { installStubs, setStubs } from "./stubs";

// Character creation and the creator's own list. One test per event: a test that passes
// proves its event (TRACKING 2-TEST-CASE).

const E = { page: "character_create", is_member: true };
const L = { page: "my_characters", is_member: true };
const id = expect.any(String);
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const picture = (name: string, mimeType = "image/png") => ({
  name,
  mimeType,
  buffer: png,
});
const step = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "제작 단계" }).getByRole("button", {
    name: new RegExp(name),
  });
const saveDraft = (page: Page) =>
  page.getByRole("button", { name: "임시 저장", exact: true });
const submit = (page: Page) =>
  page.getByRole("button", { name: "제출", exact: true });
const item = (page: Page) => page.locator(".mine_item");

async function member(page: Page) {
  await installStubs(page);
  await page.goto("/");
  await signIn(page);
}
/** A member on the editor of a new character. */
async function editor(page: Page) {
  await member(page);
  await page.goto("/characters/new");
  await expect(page.locator("#ce_name")).toBeVisible();
}
/** Saves a draft with only a name, and returns the new character's ID. */
async function draft(page: Page) {
  await editor(page);
  await page.locator("#ce_name").fill("눈 내리는 도시");
  await saveDraft(page).click();
  await expect(page).toHaveURL(/\/characters\/[\da-f-]{36}\/edit$/);
  return page.url().split("/")[4];
}
/** Fills everything a submit needs. */
async function complete(page: Page) {
  await page
    .locator(".ce_slot input[type=file]")
    .setInputFiles(picture("thumb.png"));
  await expect(page.locator("#ce_thumbnail img")).toBeVisible();
  await page.locator("#ce_name").fill("눈 내리는 도시");
  await page.locator("#ce_tagline").fill("늦었네.");
  await page.locator("#ce_character_name").fill("겨울");
  await page.getByRole("radio", { name: "여성" }).check();
  await page.locator("#ce_age").fill("24");
  await step(page, "프롬프트").click();
  await page.locator("#ce_personality").fill("차갑다");
  await page.locator("#ce_speech_style").fill("반말");
  await page.locator("#ce_world_setting").fill("눈의 도시");
  await step(page, "시작 상황").click();
  await page.locator("#ce_first_message").fill("*돌아선다.* 늦었네.");
  await step(page, "등록").click();
}
/** Submits a complete character and lands on the creator's list; returns its ID. */
async function submitted(page: Page) {
  const character_id = await draft(page);
  await complete(page);
  await submit(page).click();
  await expect(page).toHaveURL(/\/characters\/mine$/);
  await expect(item(page)).toHaveCount(1);
  return character_id;
}

test("character_create_viewed", async ({ page, analytics }) => {
  await member(page);
  await fires(
    page,
    analytics,
    "character_create_viewed",
    { ...E, mode: "new", status: "draft", has_revision: false },
    () => page.goto("/characters/new"),
  );
  // Opening a saved character is an edit.
  await page.locator("#ce_name").fill("눈 내리는 도시");
  await saveDraft(page).click();
  await expect(page).toHaveURL(/\/edit$/);
  await fires(
    page,
    analytics,
    "character_create_viewed",
    { ...E, mode: "edit", status: "draft", has_revision: false },
    () => page.reload(),
  );
});

test("character_create_viewed: a public character with a revision", async ({
  page,
  analytics,
}) => {
  test.setTimeout(90_000);
  const character_id = await submitted(page);
  // The preview never approves, so the answers say the character is public.
  await setStubs(page, [
    {
      path: `/api/v1/characters/${character_id}`,
      method: "GET",
      merge: { status: "approved", revision_status: "rejected" },
    },
  ]);
  await fires(
    page,
    analytics,
    "character_create_viewed",
    { ...E, mode: "edit", status: "approved", has_revision: true },
    () => item(page).getByRole("link", { name: "수정", exact: true }).click(),
  );
});

test("character_create_step_viewed", async ({ page, analytics }) => {
  test.setTimeout(90_000);
  await editor(page);
  const steps = {
    prompt: "프롬프트",
    start: "시작 상황",
    media: "미디어 관리",
    register: "등록",
    info: "캐릭터 정보",
  };
  for (const [name, label] of Object.entries(steps)) {
    await fires(
      page,
      analytics,
      "character_create_step_viewed",
      { ...E, step: name },
      () => step(page, label).click(),
    );
    await expect(step(page, label)).toHaveAttribute("aria-current", "step");
  }
});

test("character_draft_saved", async ({ page, analytics }) => {
  await editor(page);
  await page.locator("#ce_name").fill("눈 내리는 도시");
  const saved = (is_new: boolean) =>
    fires(
      page,
      analytics,
      "character_draft_saved",
      {
        ...E,
        result: "succeeded",
        character_id: id,
        is_new,
        is_adult: false,
      },
      () => saveDraft(page).click(),
    );
  const first = await saved(true);
  await expect(page).toHaveURL(
    `/characters/${first.properties.character_id}/edit`,
  );
  await page.locator("#ce_name").fill("눈 내리는 도시 둘");
  const second = await saved(false);
  expect(second.properties.character_id).toBe(first.properties.character_id);

  await setStubs(page, [
    {
      path: `/api/v1/characters/${first.properties.character_id}`,
      method: "PATCH",
      status: 503,
    },
  ]);
  await page.locator("#ce_name").fill("눈 내리는 도시 셋");
  await fires(
    page,
    analytics,
    "character_draft_saved",
    { ...E, result: "failed", code: "e2e_down" },
    () => saveDraft(page).click(),
  );
});

test("character_submitted", async ({ page, analytics }) => {
  test.setTimeout(90_000);
  const character_id = await draft(page);
  // A submit with gaps goes to the first one and sends nothing.
  await step(page, "등록").click();
  await silent(page, analytics, "character_submitted", () =>
    submit(page).click(),
  );
  await complete(page);
  await setStubs(page, [
    {
      path: `/api/v1/characters/${character_id}`,
      method: "PATCH",
      status: 503,
    },
  ]);
  await fires(
    page,
    analytics,
    "character_submitted",
    { ...E, result: "failed", code: "e2e_down" },
    () => submit(page).click(),
  );
  await setStubs(page, []);
  await fires(
    page,
    analytics,
    "character_submitted",
    {
      ...E,
      result: "succeeded",
      character_id,
      is_new: false,
      is_adult: false,
      is_revision: false,
    },
    () => submit(page).click(),
  );
  await expect(page).toHaveURL(/\/characters\/mine$/);
});

test("character_submitted: a revision of a public character", async ({
  page,
  analytics,
}) => {
  test.setTimeout(90_000);
  const character_id = await submitted(page);
  await setStubs(page, [
    {
      path: `/api/v1/characters/${character_id}`,
      method: "GET",
      merge: { status: "approved", revision_status: null },
    },
    // The server's answer to a change of a public character: a revision under review.
    {
      path: `/api/v1/characters/${character_id}`,
      method: "PATCH",
      merge: { status: "approved", revision_status: "pending" },
    },
  ]);
  await item(page).getByRole("link", { name: "수정", exact: true }).click();
  await page.locator("#ce_name").fill("새 제목");
  await step(page, "등록").click();
  await fires(
    page,
    analytics,
    "character_submitted",
    {
      ...E,
      result: "succeeded",
      character_id,
      is_new: false,
      is_adult: false,
      is_revision: true,
    },
    () => submit(page).click(),
  );
});

test("character_draft_saved: an adult character", async ({
  page,
  analytics,
}) => {
  await member(page);
  await page.goto("/characters/new");
  await page.locator("#ce_name").fill("밤의 도시");
  await page.locator("#ce_age").fill("27");
  await step(page, "등록").click();
  // The switch turns on once the member passes the adult verification.
  await page
    .locator("label.ce_switch", { has: page.locator("#ce_is_adult") })
    .click();
  const modal = page.getByRole("dialog", { name: "성인 인증" });
  await modal.getByRole("radio", { name: "여성" }).check();
  const day = new Date();
  const parts = {
    연: day.getUTCFullYear() - 30,
    월: day.getUTCMonth() + 1,
    일: day.getUTCDate(),
  };
  for (const [label, value] of Object.entries(parts))
    await modal.getByLabel(label, { exact: true }).fill(String(value));
  await modal.getByRole("button", { name: "확인" }).click();
  await expect(page.locator("#ce_is_adult")).toBeChecked();
  await fires(
    page,
    analytics,
    "character_draft_saved",
    {
      ...E,
      result: "succeeded",
      character_id: id,
      is_new: true,
      is_adult: true,
    },
    () => saveDraft(page).click(),
  );
});

test("character_images_added", async ({ page, analytics }) => {
  await draft(page);
  await step(page, "미디어 관리").click();
  const files = page.locator(".ce_gallery input[type=file]");
  // Three pictures go in; the text file is skipped.
  await fires(
    page,
    analytics,
    "character_images_added",
    { ...E, added: 3, skipped: 1 },
    () =>
      files.setInputFiles([
        picture("snow.png"),
        picture("snow.png"),
        picture("눈길.png"),
        picture("메모.txt", "text/plain"),
      ]),
  );
  await expect(page.locator(".ce_gallery .ce_photo")).toHaveCount(3);
  await fires(
    page,
    analytics,
    "character_images_added",
    { ...E, added: 0, skipped: 1 },
    () => files.setInputFiles([picture("메모.txt", "text/plain")]),
  );
});

test("my_characters_viewed", async ({ page, context, analytics }) => {
  test.setTimeout(90_000);
  await member(page);
  const viewed = (
    target: Page,
    load_result: string,
    count: number,
    action: () => Promise<unknown>,
  ) =>
    fires(
      target,
      analytics,
      "my_characters_viewed",
      { ...L, load_result, count },
      action,
    );
  await viewed(page, "empty", 0, () => page.goto("/characters/mine"));
  await expect(page.getByText("아직 만든 캐릭터가 없어요.")).toBeVisible();
  await page.goto("/characters/new");
  await page.locator("#ce_name").fill("눈 내리는 도시");
  await saveDraft(page).click();
  await expect(page).toHaveURL(/\/edit$/);
  await viewed(page, "loaded", 1, () => page.goto("/characters/mine"));
  await expect(item(page)).toHaveCount(1);
  await page.close();

  const failing = await context.newPage();
  await installStubs(failing, [
    { path: "/api/v1/characters/mine", status: 503 },
  ]);
  await viewed(failing, "failed", 0, () => failing.goto("/characters/mine"));
});

test("character_create_clicked", async ({ page, analytics }) => {
  await member(page);
  await page.goto("/characters/mine");
  const create = page
    .getByRole("main")
    .getByRole("link", { name: "만들기", exact: true });
  // The button in the heading and the one of the empty list.
  await expect(create).toHaveCount(2);
  for (const index of [0, 1]) {
    await fires(page, analytics, "character_create_clicked", L, () =>
      create.nth(index).click(),
    );
    await expect(page).toHaveURL(/\/characters\/new$/);
    await page.goBack();
  }
});

test("my_character_chat_clicked", async ({ page, analytics }) => {
  test.setTimeout(90_000);
  const character_id = await submitted(page);
  // Sent before the request, whatever its outcome: once failing, once going through.
  for (const stubs of [
    [{ path: "/api/v1/chats/open", method: "POST", status: 503 }],
    [],
  ]) {
    await setStubs(page, stubs);
    await fires(
      page,
      analytics,
      "my_character_chat_clicked",
      { ...L, character_id, status: "pending" },
      () =>
        item(page)
          .getByRole("button", { name: "대화하기", exact: true })
          .click(),
    );
  }
  await expect(page).toHaveURL(/\/chats\/[\da-f-]{36}$/);
});

test("chat_open_failed: my_characters", async ({ page, analytics }) => {
  test.setTimeout(90_000);
  const character_id = await submitted(page);
  await setStubs(page, [
    { path: "/api/v1/chats/open", method: "POST", status: 503 },
  ]);
  await fires(
    page,
    analytics,
    "chat_open_failed",
    { ...L, source: "my_characters", character_id, code: "e2e_down" },
    () =>
      item(page).getByRole("button", { name: "대화하기", exact: true }).click(),
  );
  await expect(page).toHaveURL(/\/characters\/mine$/);
});

test("character_deleted", async ({ page, analytics }) => {
  const character_id = await draft(page);
  await page.goto("/characters/mine");
  const remove = async () => {
    await item(page).getByRole("button", { name: "삭제", exact: true }).click();
    return page
      .getByRole("dialog", { name: "캐릭터 삭제" })
      .getByRole("button", { name: "삭제", exact: true });
  };
  await setStubs(page, [
    {
      path: `/api/v1/characters/${character_id}`,
      method: "DELETE",
      status: 503,
    },
  ]);
  let confirm = await remove();
  await fires(
    page,
    analytics,
    "character_deleted",
    { ...L, result: "failed", code: "e2e_down" },
    () => confirm.click(),
  );
  await expect(item(page)).toHaveCount(1);
  await setStubs(page, []);
  confirm = await remove();
  await fires(
    page,
    analytics,
    "character_deleted",
    { ...L, result: "succeeded", character_id, status: "draft" },
    () => confirm.click(),
  );
  await expect(item(page)).toHaveCount(0);
});

test("character_deleted: a character under review", async ({
  page,
  analytics,
}) => {
  test.setTimeout(90_000);
  const character_id = await submitted(page);
  await item(page).getByRole("button", { name: "삭제", exact: true }).click();
  await fires(
    page,
    analytics,
    "character_deleted",
    { ...L, result: "succeeded", character_id, status: "pending" },
    () =>
      page
        .getByRole("dialog", { name: "캐릭터 삭제" })
        .getByRole("button", { name: "삭제", exact: true })
        .click(),
  );
});
