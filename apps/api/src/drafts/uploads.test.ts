import { describe, expect, it } from "vitest";
import { cleanFilename } from "./uploads.controller.js";

describe("cleanFilename", () => {
  it("drops paths and control characters, keeps UTF-8, never empty or a dot name", () => {
    expect(cleanFilename("../../etc/poročilo\u0007.pdf")).toBe("poročilo.pdf");
    expect(cleanFilename("C:\\Users\\x\\a\r\nb.txt")).toBe("ab.txt");
    expect(cleanFilename("")).toBe("attachment");
    expect(cleanFilename("..")).toBe("attachment");
    expect(cleanFilename("dir/")).toBe("attachment");
    expect(cleanFilename("x\uD800y")).toBe("x\uFFFDy");
    expect(Array.from(cleanFilename(`${"a".repeat(254)}😀😀`))).toHaveLength(255);
  });
});
