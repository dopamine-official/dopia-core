import { describe, expect, it } from "vitest";
import { shrunkSize } from "@/lib/shrink-image";

describe("shrunkSize", () => {
  it("leaves a picture that already fits", () => {
    expect(shrunkSize(2048, 1024)).toBeNull();
    expect(shrunkSize(800, 600)).toBeNull();
  });
  it("brings the longer side to the limit and keeps the shape", () => {
    expect(shrunkSize(4000, 3000)).toEqual({ width: 2048, height: 1536 });
    expect(shrunkSize(3000, 6000)).toEqual({ width: 1024, height: 2048 });
    expect(shrunkSize(10000, 1)).toEqual({ width: 2048, height: 1 });
  });
});
