import { describe, expect, it } from "vitest";
import config from "../../next.config";

describe("short links", () => {
  it("send each channel code to home with its UTM values", async () => {
    const redirects = await config.redirects!();
    expect(redirects).toHaveLength(15);
    expect(redirects).toContainEqual({
      source: "/th",
      destination: "/?utm_source=threads&utm_medium=social",
      permanent: false,
    });
    expect(redirects).toContainEqual({
      source: "/th/:content/:term",
      destination:
        "/?utm_source=threads&utm_medium=social&utm_content=:content&utm_term=:term",
      permanent: false,
    });
    expect(redirects).toContainEqual({
      source: "/dc/:content",
      destination:
        "/?utm_source=dcard&utm_medium=community&utm_content=:content",
      permanent: false,
    });
  });
});
