import { describe, expect, it } from "vitest";
import {
  buildEmbeddedWorkerScript,
  isEmbeddedJsLanguage,
  prepareEmbeddedJsSnippet,
} from "./embeddedRuntime";

describe("Embedded mobile/offline JavaScript Worker runtime", () => {
  it("recognizes JS aliases accurately", () => {
    expect(isEmbeddedJsLanguage("javascript")).toBe(true);
    expect(isEmbeddedJsLanguage("JS")).toBe(true);
    expect(isEmbeddedJsLanguage("node")).toBe(true);
    expect(isEmbeddedJsLanguage("python")).toBe(false);
    expect(isEmbeddedJsLanguage("rust")).toBe(false);
  });

  it("auto-wraps bare JS expressions for immediate output", () => {
    const expr = prepareEmbeddedJsSnippet("[1, 2, 3].map(x => x * 2)");
    expect(expr.wrapped).toBe(true);
    expect(expr.code).toBe("console.log([1, 2, 3].map(x => x * 2));\n");

    const stmt = prepareEmbeddedJsSnippet("const x = 1; console.log(x);");
    expect(stmt.wrapped).toBe(false);
  });

  it("blocks network APIs by default in generated worker script", () => {
    const offlineScript = buildEmbeddedWorkerScript({
      code: "console.log(1 + 2)",
      stdin: "alice\n42",
      allowNetwork: false,
    });
    expect(offlineScript).toContain("Network access blocked by DocRun offline sandbox");
    expect(offlineScript).toContain("self.fetch =");
    expect(offlineScript).toContain('["alice","42"]');

    const onlineScript = buildEmbeddedWorkerScript({
      code: "console.log('ok')",
      allowNetwork: true,
    });
    expect(onlineScript).not.toContain("self.fetch =");
  });
});
