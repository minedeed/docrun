import { describe, expect, it } from "vitest";
import { getToolchainGuide, parseDiagnostics } from "./diagnostics";

describe("Beginner diagnostics & toolchain guides", () => {
  it("parses Python traceback line number and friendly hint", () => {
    const stderr = `Traceback (most recent call last):
  File "/workspace/main.py", line 3, in <module>
    print(foo)
NameError: name 'foo' is not defined`;
    const items = parseDiagnostics("python", stderr);
    expect(items).toHaveLength(1);
    expect(items[0].line).toBe(3);
    expect(items[0].friendlyHint).toContain("变量未定义");
  });

  it("parses Rust rustc error line, column, and hint", () => {
    const stderr = `error[E0425]: cannot find value \`x\` in this scope
 --> main.rs:4:20
  |
4 |     println!("{}", x);
  |                    ^ not found in this scope`;
    const items = parseDiagnostics("rust", stderr);
    expect(items).toHaveLength(1);
    expect(items[0].line).toBe(4);
    expect(items[0].column).toBe(20);
    expect(items[0].friendlyHint).toContain("标识符未声明");
  });

  it("parses GCC C missing semicolon error", () => {
    const stderr = `main.c:5:5: error: expected ';' before 'return'`;
    const items = parseDiagnostics("c", stderr);
    expect(items).toHaveLength(1);
    expect(items[0].line).toBe(5);
    expect(items[0].friendlyHint).toContain("缺少分号");
  });

  it("parses Go and Node.js error lines", () => {
    const goItems = parseDiagnostics(
      "go",
      "./main.go:7:2: undefined: fmt.Printl"
    );
    expect(goItems[0]?.line).toBe(7);

    const jsItems = parseDiagnostics(
      "javascript",
      `file:///workspace/main.mjs:2
console.log(unknownVar);
            ^
ReferenceError: unknownVar is not defined`
    );
    expect(jsItems[0]?.line).toBe(2);
    expect(jsItems[0]?.friendlyHint).toContain("引用错误");
  });

  it("returns structured Linux install commands for runners", () => {
    const goGuide = getToolchainGuide("go");
    expect(goGuide.ubuntu).toContain("golang-go");
    expect(goGuide.arch).toContain("pacman -S go");
  });
});
