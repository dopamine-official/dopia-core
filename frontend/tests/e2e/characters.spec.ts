import { type Locator, type Page } from "@playwright/test";
import { test, expect, sent, signIn } from "./fixtures";
import { installStubs, setStubs } from "./stubs";

// The smallest valid PNG; the mock checks only the type and size of a picture.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const picture = (name: string) => ({
  name,
  mimeType: "image/png",
  buffer: png,
});

async function member(page: Page) {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "오리지널", exact: true }),
  ).toBeVisible();
  await signIn(page);
}
const step = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "제작 단계" }).getByRole("button", {
    name: new RegExp(name),
  });
const line = (page: Page) => page.locator(".ce_status");
/**
 * Drags a picture onto a bundle. A touch screen has no mouse to drag with, so there the drag
 * events are sent as the browser would send them.
 */
async function drag(from: Locator, to: Locator, touch: boolean) {
  if (!touch) return from.dragTo(to);
  const dataTransfer = await from
    .page()
    .evaluateHandle(() => new DataTransfer());
  await from.dispatchEvent("dragstart", { dataTransfer });
  await to.dispatchEvent("dragover", { dataTransfer });
  await to.dispatchEvent("drop", { dataTransfer });
  await from.dispatchEvent("dragend", { dataTransfer });
}

/** Fills everything a submit needs except the thumbnail. */
async function fill(page: Page) {
  await step(page, "캐릭터 정보").click();
  await page.locator("#ce_name").fill("눈 내리는 도시");
  await page.locator("#ce_tagline").fill("늦었네.");
  await page.locator("#ce_character_name").fill("겨울");
  await page.getByRole("radio", { name: "여성" }).check();
  await page.locator("#ce_age").fill("24살");
  await expect(page.locator("#ce_age")).toHaveValue("24");
  await step(page, "프롬프트").click();
  await page.locator("#ce_personality").fill("차갑다");
  await page.locator("#ce_speech_style").fill("반말");
  await page.locator("#ce_world_setting").fill("눈의 도시");
  await step(page, "시작 상황").click();
  await page.locator("#ce_first_message").fill("*돌아선다.* 늦었네.");
}

test("a member makes a character, adds images, submits, chats with it and deletes it", async ({
  page,
  isMobile,
}) => {
  await member(page);
  await page.goto("/characters/new");
  await expect(step(page, "캐릭터 정보")).toHaveAttribute(
    "aria-current",
    "step",
  );

  // A draft saves with gaps, and the address follows the new character.
  await page.locator("#ce_name").fill("눈 내리는 도시");
  await page.getByRole("button", { name: "임시 저장", exact: true }).click();
  await expect(page).toHaveURL(/\/characters\/[\da-f-]{36}\/edit$/);
  await expect(line(page)).toContainText("저장됨");
  await expect(page.locator(".toast")).toHaveText("✅ 저장했어요.");

  // A submit with gaps goes to the first one and sends nothing.
  await step(page, "등록").click();
  await page.getByRole("button", { name: "제출", exact: true }).click();
  await expect(step(page, "캐릭터 정보")).toHaveAttribute(
    "aria-current",
    "step",
  );
  await expect(line(page)).toContainText("비어 있는 칸이 있어요");
  await expect(page.locator("#ce_thumbnail")).toBeFocused();

  await page
    .locator(".ce_slot input[type=file]")
    .setInputFiles(picture("thumb.png"));
  await expect(page.locator("#ce_thumbnail img")).toBeVisible();
  await fill(page);

  // The status window: values only, shown under the first message in the preview.
  await step(page, "프롬프트").click();
  await page.getByRole("tab", { name: "상태창" }).click();
  await page.getByRole("checkbox", { name: "상태창 사용" }).check();
  await page.locator("#ce_status_window_format").fill("호감도: <0~100>");
  await page.locator("#ce_status_window_initial").fill("호감도: 5");

  // Situation images: uploaded pictures go to the gallery. A bundle gives pictures a name and
  // a situation, and a picture is dragged into it.
  await step(page, "미디어 관리").click();
  const gallery = page.locator(".ce_gallery .ce_photo");
  const bundles = page.locator(".ce_bundle");
  await page
    .locator(".ce_gallery input[type=file]")
    .setInputFiles([
      picture("snow.png"),
      picture("snow.png"),
      picture("눈길.png"),
      { ...picture("메모.txt"), mimeType: "text/plain" },
    ]);
  await expect(gallery).toHaveCount(3);
  await expect(line(page)).toContainText("3장 추가");
  await expect(line(page)).toContainText("메모.txt (형식)");
  // Pictures in no bundle are not shown in a chat: the step is not done yet.
  await expect(step(page, "미디어 관리").locator(".ce_done")).toHaveCount(0);
  await gallery
    .last()
    .getByRole("button", { name: "삭제", exact: true })
    .click();
  await expect(gallery).toHaveCount(2);
  // A new bundle has a name ready, and two bundles cannot have one name.
  const names = page.getByRole("textbox", { name: "묶음 이름" });
  const descriptions = page.getByRole("textbox", { name: "상황 설명" });
  await page.locator("#ce_bundle_add").click();
  await page.locator("#ce_bundle_add").click();
  await expect(names.nth(0)).toHaveValue("image");
  await expect(names.nth(1)).toHaveValue("image-2");
  await names.nth(0).fill("snow");
  await names.nth(1).fill("snow");
  await expect(page.getByText("같은 이름의 묶음이 있어요.")).toHaveCount(2);
  await page.getByRole("button", { name: "임시 저장", exact: true }).click();
  await expect(line(page)).toContainText("같은 이름의 묶음이 있어요.");
  // A space becomes _, and anything else that is not allowed is not typed at all.
  await names.nth(1).fill("창가 by window!");
  await expect(names.nth(1)).toHaveValue("_by_window");
  await names.nth(1).fill("window");
  await descriptions.nth(0).fill("눈 오는 거리를 걸을 때");
  await expect(page.locator(".ce_bundle .ce_error")).toHaveCount(0);
  // Picked pictures are dragged in together: the two are one bundle.
  await gallery.nth(0).getByRole("checkbox").check();
  // Once one is picked, a click on a picture picks it instead of enlarging it.
  await expect(page.locator(".ce_pick_hint")).toContainText(
    "이제 사진을 눌러도 선택됩니다.",
  );
  // The selection is cleared at once, and a click enlarges again.
  await page.getByRole("button", { name: "선택 해제", exact: true }).click();
  await expect(gallery.nth(0).getByRole("checkbox")).not.toBeChecked();
  await gallery.nth(0).getByRole("checkbox").check();
  await gallery.nth(1).locator(".ce_thumb").click();
  await expect(gallery.nth(1).getByRole("checkbox")).toBeChecked();
  await drag(gallery.nth(0).locator(".ce_thumb"), bundles.nth(0), isMobile);
  await expect(bundles.nth(0).locator(".ce_photo")).toHaveCount(2);
  await expect(page.locator(".ce_gallery .ce_photo.used")).toHaveCount(2);
  await expect(step(page, "미디어 관리").locator(".ce_done")).toHaveCount(1);
  // One is moved to the other bundle.
  await drag(
    bundles.nth(0).locator(".ce_thumb").last(),
    bundles.nth(1),
    isMobile,
  );
  await expect(bundles.nth(1).locator(".ce_photo")).toHaveCount(1);
  // A new name is saved with the character, for the whole bundle.
  await names.nth(0).fill("snow_street");
  await names.nth(0).blur();
  await expect(line(page)).not.toContainText("저장됨");
  await page.getByRole("button", { name: "임시 저장", exact: true }).click();
  await expect(line(page)).toContainText("저장됨");
  await page.reload();
  await step(page, "미디어 관리").click();
  await expect(names.nth(0)).toHaveValue("snow_street");
  await expect(descriptions.nth(0)).toHaveValue("눈 오는 거리를 걸을 때");
  await expect(names.nth(1)).toHaveValue("window");
  // Taken out, the picture stays in the gallery; a bundle with no picture left is gone.
  await bundles.nth(0).getByRole("button", { name: "묶음에서 빼기" }).click();
  await expect(bundles).toHaveCount(1);
  await expect(gallery).toHaveCount(2);

  await step(page, "등록").click();
  await page.getByRole("button", { name: "제출", exact: true }).click();
  await expect(page).toHaveURL(/\/characters\/mine$/);
  const item = page.locator(".mine_item");
  await expect(item).toHaveCount(1);
  await expect(item).toContainText("눈 내리는 도시");
  await expect(item).toContainText("심사 중");

  // Under review it can still be edited: the draft save and the pictures stay open.
  await item.getByRole("link", { name: "수정", exact: true }).click();
  await expect(page.locator("#ce_name")).toHaveValue("눈 내리는 도시");
  await expect(
    page.getByRole("button", { name: "임시 저장", exact: true }),
  ).toHaveCount(1);
  // A save keeps it under review, and it stays complete: an emptied name is refused.
  await page.locator("#ce_name").fill("");
  await page.getByRole("button", { name: "임시 저장", exact: true }).click();
  await expect(line(page)).toContainText("저장하지 못했어요");
  await expect(page.locator(".toast")).toHaveText("저장에 실패했어요.");
  await page.locator("#ce_name").fill("눈 내리는 도시");
  await step(page, "미디어 관리").click();
  const reviewNames = page.getByRole("textbox", { name: "묶음 이름" });
  await expect(reviewNames).toHaveCount(1);
  await reviewNames.first().fill("window_night");
  await page.getByRole("button", { name: "임시 저장", exact: true }).click();
  await expect(line(page)).toContainText("저장됨");
  await page.reload();
  await step(page, "미디어 관리").click();
  await expect(reviewNames.first()).toHaveValue("window_night");
  await page.goto("/characters/mine");
  await expect(page.locator(".mine_item")).toContainText("심사 중");

  // The creator chats with it before any review; the first status values are in the room.
  await page.goto("/characters/mine");
  const opened = page.waitForRequest(
    (request) =>
      request.url().endsWith("/chats/open") && request.method() === "POST",
  );
  await page
    .locator(".mine_item")
    .getByRole("button", { name: "대화하기", exact: true })
    .click();
  expect((await opened).postDataJSON()).toMatchObject({ new_room: true });
  await expect(page).toHaveURL(/\/chats\/[\da-f-]{36}$/);
  await expect(page.locator(".message.assistant").first()).toContainText(
    "늦었네.",
  );
  // A reply that names a picture shows it above its text, outside the bubble.
  await page.getByRole("textbox", { name: "메시지", exact: true }).fill("안녕");
  await page.keyboard.press("Enter");
  const reply = page.locator(".message_wrap.assistant").last().locator("> *");
  await expect(reply.nth(0)).toHaveAttribute("alt", "window_night");
  await expect(reply.nth(1)).toHaveText("고개를 끄덕인다. 계속 말해 봐.");
  await expect(page.locator(".message_list")).not.toContainText("{{");

  // Each chat starts a new room; the room there is not reopened.
  const first = page.url();
  await page.goto("/characters/mine");
  const reopened = page.waitForRequest(
    (request) =>
      request.url().endsWith("/chats/open") && request.method() === "POST",
  );
  await page
    .locator(".mine_item")
    .getByRole("button", { name: "대화하기", exact: true })
    .click();
  expect((await reopened).postDataJSON()).toMatchObject({ new_room: true });
  await expect(page).toHaveURL(/\/chats\/[\da-f-]{36}$/);
  expect(page.url()).not.toBe(first);

  await page.goto("/characters/mine");
  await page
    .locator(".mine_item")
    .getByRole("button", { name: "삭제", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "캐릭터 삭제" })
    .getByRole("button", { name: "삭제", exact: true })
    .click();
  await expect(page.locator(".mine_item")).toHaveCount(0);
  await expect(page.getByText("아직 만든 캐릭터가 없어요.")).toBeVisible();
});

test("the creation screens are for members with creation on", async ({
  page,
}) => {
  // A guest is sent to the login modal over home.
  await page.goto("/characters/new");
  await expect(
    page.getByRole("dialog", { name: "로그인", exact: true }),
  ).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/");
  await page.keyboard.press("Escape");
  await signIn(page);
  await page.getByRole("button", { name: "내 프로필", exact: true }).click();
  await expect(
    page.getByRole("link", { name: "내 캐릭터 목록", exact: true }),
  ).toBeVisible();
});

test("a member without creation on sees no entry and is sent home", async ({
  page,
}) => {
  await installStubs(page, [
    {
      path: "/api/v1/account/me",
      merge: { character_creation_enabled: false },
    },
    // The preview's login answers with the account itself.
    {
      path: "/api/v1/mock/login",
      merge: { character_creation_enabled: false },
    },
  ]);
  await member(page);
  await page.getByRole("button", { name: "내 프로필", exact: true }).click();
  await expect(
    page.getByRole("link", { name: "내 캐릭터 목록", exact: true }),
  ).toHaveCount(0);
  await page.goto("/characters/mine");
  await expect(
    page.getByRole("heading", { name: "오리지널", exact: true }),
  ).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/");
});

test("a public character is edited through a revision", async ({ page }) => {
  await installStubs(page);
  await member(page);
  await page.goto("/characters/new");
  await page
    .locator(".ce_slot input[type=file]")
    .setInputFiles(picture("thumb.png"));
  await fill(page);
  await step(page, "등록").click();
  await page.getByRole("button", { name: "제출", exact: true }).click();
  await expect(page).toHaveURL(/\/characters\/mine$/);
  const href = await page
    .locator(".mine_item")
    .getByRole("link", { name: "수정", exact: true })
    .getAttribute("href");
  const id = href!.split("/")[2];

  // The preview never approves, so the answers say the character is public.
  await setStubs(page, [
    {
      path: `/api/v1/characters/${id}`,
      method: "GET",
      merge: {
        status: "approved",
        revision_status: "rejected",
        rejection_reason: "제목을 확인해 주세요.",
      },
    },
  ]);
  await page
    .locator(".mine_item")
    .getByRole("link", { name: "수정", exact: true })
    .click();
  await expect(
    page.getByText("승인 전까지는 지금 공개된 내용이 그대로 보입니다"),
  ).toBeVisible();
  await expect(page.getByText("제목을 확인해 주세요.")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "임시 저장", exact: true }),
  ).toHaveCount(0);

  // The submit button turns on only after a change, and off again when it is undone.
  await step(page, "등록").click();
  const submit = page.getByRole("button", { name: "제출", exact: true });
  await expect(submit).toBeDisabled();
  await step(page, "캐릭터 정보").click();
  await page.locator("#ce_name").fill("새 제목");
  await step(page, "등록").click();
  await expect(submit).toBeEnabled();
  await step(page, "캐릭터 정보").click();
  await page.locator("#ce_name").fill("눈 내리는 도시");
  await step(page, "등록").click();
  await expect(submit).toBeDisabled();

  // The list shows both badges and the reason of a rejected edit.
  await setStubs(page, [
    {
      path: "/api/v1/characters/mine",
      merge: {
        characters: [
          {
            id,
            name: "새 제목",
            image_url: null,
            status: "approved",
            revision_status: "rejected",
            rejection_reason: "제목을 확인해 주세요.",
            updated_at: "2026-11-15T00:00:00Z",
          },
        ],
      },
    },
  ]);
  // Inside the app: a page load would put the first stubs back.
  await page.getByRole("link", { name: "dopia", exact: true }).click();
  await page.getByRole("button", { name: "내 프로필", exact: true }).click();
  await page.getByRole("link", { name: "내 캐릭터 목록", exact: true }).click();
  const item = page.locator(".mine_item");
  await expect(item).toContainText("공개");
  await expect(item).toContainText("수정 반려");
  await expect(item).toContainText("제목을 확인해 주세요.");
});

test("the situation images of a public character are changed through a revision", async ({
  page,
}) => {
  await installStubs(page);
  await member(page);
  await page.goto("/characters/new");
  await page
    .locator(".ce_slot input[type=file]")
    .setInputFiles(picture("thumb.png"));
  await fill(page);
  await step(page, "등록").click();
  await page.getByRole("button", { name: "제출", exact: true }).click();
  await expect(page).toHaveURL(/\/characters\/mine$/);
  const edit = page
    .locator(".mine_item")
    .getByRole("link", { name: "수정", exact: true });
  const id = (await edit.getAttribute("href"))!.split("/")[2];

  // The preview never approves, so the answers say the character is public.
  await setStubs(page, [
    {
      path: `/api/v1/characters/${id}`,
      method: "GET",
      merge: { status: "approved" },
    },
  ]);
  await edit.click();
  const submit = page.getByRole("button", { name: "제출", exact: true });
  await step(page, "등록").click();
  await expect(submit).toBeDisabled();

  // The images are open, with a line saying when others see the change.
  await step(page, "미디어 관리").click();
  await expect(
    page.getByText("바꾼 이미지는 제출해서 승인된 뒤에 다른 사람에게 보여요."),
  ).toBeVisible();
  await page
    .locator(".ce_gallery input[type=file]")
    .setInputFiles(picture("snow.png"));
  await expect(page.locator(".ce_gallery .ce_photo")).toHaveCount(1);

  // An added image alone is something to submit.
  await step(page, "등록").click();
  await expect(submit).toBeEnabled();

  // Removing it again leaves nothing to submit.
  await step(page, "미디어 관리").click();
  await page.getByRole("button", { name: "삭제", exact: true }).last().click();
  await expect(page.locator(".ce_gallery .ce_photo")).toHaveCount(0);
  await step(page, "등록").click();
  await expect(submit).toBeDisabled();

  // With a rejected edit too, an image added and removed again is nothing to submit.
  await setStubs(page, [
    {
      path: `/api/v1/characters/${id}`,
      method: "GET",
      merge: { status: "approved", revision_status: "rejected" },
    },
  ]);
  await page.goBack();
  await edit.click();
  await expect(submit).toBeDisabled();
  await step(page, "미디어 관리").click();
  await page
    .locator(".ce_gallery input[type=file]")
    .setInputFiles(picture("snow.png"));
  await expect(page.locator(".ce_gallery .ce_photo")).toHaveCount(1);
  await expect(submit).toBeEnabled();
  await page.getByRole("button", { name: "삭제", exact: true }).last().click();
  await expect(page.locator(".ce_gallery .ce_photo")).toHaveCount(0);
  await expect(submit).toBeDisabled();

  // The list says when a change is not submitted yet.
  await setStubs(page, [
    {
      path: "/api/v1/characters/mine",
      merge: {
        characters: [
          {
            id,
            name: "눈 내리는 도시",
            image_url: null,
            status: "approved",
            revision_status: "draft",
            rejection_reason: null,
            updated_at: "2026-11-15T00:00:00Z",
          },
        ],
      },
    },
  ]);
  await page.getByRole("link", { name: "dopia", exact: true }).click();
  await page.getByRole("button", { name: "내 프로필", exact: true }).click();
  await page.getByRole("link", { name: "내 캐릭터 목록", exact: true }).click();
  const item = page.locator(".mine_item");
  await expect(item).toContainText("공개");
  await expect(item).toContainText("수정 제출 전");
});

test("a situation image larger than the server keeps is made smaller before it is sent", async ({
  page,
}) => {
  await member(page);
  await page.goto("/characters/new");
  await page.locator("#ce_name").fill("큰 그림");
  const large = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 3000;
    canvas.height = 2000;
    canvas.getContext("2d")!.fillRect(0, 0, 3000, 2000);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  // What each upload carries, read where the page sends it.
  await page.evaluate(() => {
    const sent: string[] = [];
    Object.assign(window, { sent });
    const real = window.fetch;
    window.fetch = (input, init) => {
      const body = init?.body;
      if (body instanceof FormData && body.get("file") instanceof File) {
        const file = body.get("file") as File;
        sent.push(`${file.name} ${file.type} ${body.get("position")}`);
      }
      return real(input, init);
    };
  });
  await step(page, "미디어 관리").click();
  await page.locator(".ce_gallery input[type=file]").setInputFiles([
    {
      name: "large.png",
      mimeType: "image/png",
      buffer: Buffer.from(large, "base64"),
    },
    picture("small.png"),
  ]);
  await expect(page.locator(".ce_gallery .ce_photo")).toHaveCount(2);
  const sent = await page.evaluate(
    () => (window as unknown as { sent: string[] }).sent,
  );
  expect([...sent].sort()).toEqual([
    "large.png image/webp 0",
    "small.png image/png 1",
  ]);
});

test("an unverified member turns the adult switch on through adult verification", async ({
  page,
  analytics,
}) => {
  await member(page);
  await page.goto("/characters/new");
  await fill(page);
  await step(page, "등록").click();
  // The switch is there before verification; turning it on asks for it (CH-WEB-79).
  const adult = page.locator("#ce_is_adult");
  const toggle = page.locator("label.ce_switch", { has: adult });
  await expect(adult).not.toBeChecked();
  await toggle.click();
  const dialog = page.getByRole("dialog", { name: "성인 인증" });
  await expect(dialog).toBeVisible();
  await sent(analytics, "adult_verification_viewed", {
    source: "character_create",
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(adult).toBeFocused();
  await expect(adult).not.toBeChecked();

  await toggle.click();
  await dialog.getByRole("radio", { name: "남성" }).check();
  await dialog.getByLabel("연", { exact: true }).pressSequentially("1999");
  await page.keyboard.type("03");
  const day = dialog.locator(".birth_part").nth(2);
  await day.locator(".birth_toggle").click();
  await day.getByRole("button", { name: "14", exact: true }).click();
  await dialog.getByRole("button", { name: "확인" }).click();
  await expect(dialog).toBeHidden();
  // Passing turns the switch on and keeps what was typed.
  await expect(adult).toBeChecked();
  await step(page, "캐릭터 정보").click();
  await expect(page.locator("#ce_name")).toHaveValue("눈 내리는 도시");
});

/** Submits the adult verification modal with a birth date `years` ago. */
async function verify(page: Page, years: number) {
  const dialog = page.getByRole("dialog", { name: "성인 인증" });
  const birth = new Date();
  birth.setUTCFullYear(birth.getUTCFullYear() - years);
  await dialog.getByRole("radio", { name: "여성" }).check();
  await dialog
    .getByLabel("연", { exact: true })
    .fill(String(birth.getUTCFullYear()));
  await dialog
    .getByLabel("월", { exact: true })
    .fill(String(birth.getUTCMonth() + 1));
  await dialog
    .getByLabel("일", { exact: true })
    .fill(String(birth.getUTCDate()));
  await dialog.getByRole("button", { name: "확인" }).click();
  return dialog;
}

test("a member whose adult verification was refused cannot turn the adult switch on", async ({
  page,
}) => {
  await member(page);
  await page.goto("/characters/new");
  await fill(page);
  await step(page, "등록").click();
  const adult = page.locator("#ce_is_adult");
  const toggle = page.locator("label.ce_switch", { has: adult });
  await toggle.click();
  const dialog = await verify(page, 10);
  await expect(
    dialog.getByText("만 18세 미만은 성인 콘텐츠를 이용할 수 없어요."),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "취소" }).click();
  await expect(dialog).toBeHidden();
  await expect(adult).not.toBeChecked();
  // Refused: the switch asks no more and says why (CH-WEB-80).
  await toggle.click();
  await expect(dialog).toBeHidden();
  await expect(adult).not.toBeChecked();
  await expect(line(page)).toContainText(
    "성인 인증 조건을 충족하지 않아 성인 캐릭터로 등록할 수 없어요.",
  );
});

test("adult verification passed on another device turns the switch on and keeps what was typed", async ({
  page,
}) => {
  await installStubs(page);
  await member(page);
  await page.goto("/characters/new");
  await fill(page);
  await page.getByRole("button", { name: "임시 저장", exact: true }).click();
  await expect(page).toHaveURL(/\/characters\/[\da-f-]{36}\/edit$/);
  await step(page, "캐릭터 정보").click();
  await page.locator("#ce_tagline").fill("아직 저장하지 않은 소개");
  // This page keeps reading the account as it was before the verification.
  await setStubs(page, [
    {
      path: "/api/v1/account/me",
      merge: { adult_verified: false, adult_mode: false },
    },
  ]);
  const other = await page.context().newPage();
  await other.goto("/");
  await other.getByRole("switch", { name: "세이프 모드" }).click();
  await expect(await verify(other, 30)).toBeHidden();
  await other.close();

  await step(page, "등록").click();
  const adult = page.locator("#ce_is_adult");
  await page.locator("label.ce_switch", { has: adult }).click();
  await setStubs(page, []);
  // The server answers that it was submitted already; the stored result is a pass.
  await expect(await verify(page, 30)).toBeHidden();
  await expect(adult).toBeChecked();
  await step(page, "캐릭터 정보").click();
  await expect(page.locator("#ce_tagline")).toHaveValue(
    "아직 저장하지 않은 소개",
  );
});

test("prologue images are picked up to five, reordered, shown above the first message and saved with the character", async ({
  page,
  isMobile,
}) => {
  // CH-WEB-79
  test.skip(isMobile, "phones are out of scope");
  await member(page);
  await page.goto("/characters/new");
  await step(page, "시작 상황").click();
  await page
    .locator(".ce_pane input[type=file]")
    .setInputFiles(Array.from({ length: 7 }, (_, n) => picture(`p${n}.png`)));
  const list = page.locator(".ce_prologue li[draggable] img");
  await expect(list).toHaveCount(5);
  await expect(page.locator(".ce_pane .ce_note")).toContainText("p5.png");
  await expect(page.locator(".ce_pane .ce_note")).toContainText("p6.png");

  const sources = () =>
    list.evaluateAll((images) =>
      images.map((image) => image.getAttribute("src")),
    );
  const before = await sources();
  await page
    .locator(".ce_prologue li[draggable]")
    .nth(2)
    .dragTo(page.locator(".ce_prologue li[draggable]").nth(0));
  expect(await sources()).toEqual([
    before[2],
    before[0],
    before[1],
    before[3],
    before[4],
  ]);
  await page
    .locator(".ce_prologue li[draggable]")
    .nth(1)
    .getByRole("button", { name: "삭제" })
    .click();
  const after = await sources();
  expect(after).toEqual([before[2], before[1], before[3], before[4]]);
  // The preview shows them above the first message, in the same order.
  expect(
    await page
      .locator(".ce_prologue_preview")
      .evaluateAll((images) =>
        images.map((image) => image.getAttribute("src")),
      ),
  ).toEqual(after);

  // What each save sends, read where the page sends it: a multipart body is not readable later.
  await page.evaluate(() => {
    const sent: (string | null)[] = [];
    Object.assign(window, { sent });
    const real = window.fetch;
    window.fetch = (input, init) => {
      const body = init?.body;
      if (body instanceof FormData && body.has("action"))
        sent.push(
          `${body.get("prologue_images")} ${body.getAll("prologue_image_files").length}`,
        );
      return real(input, init);
    };
  });
  const sent = () =>
    page.evaluate(() => (window as unknown as { sent: string[] }).sent);
  await page.getByRole("button", { name: "임시 저장", exact: true }).click();
  await expect(line(page)).toContainText("저장됨");
  // Saved files are addresses now: a save with nothing changed sends none of them.
  await expect(list).toHaveCount(4);
  await page.getByRole("button", { name: "임시 저장", exact: true }).click();
  await expect
    .poll(sent)
    .toEqual(['["file:0","file:1","file:2","file:3"] 4', "null 0"]);
});
