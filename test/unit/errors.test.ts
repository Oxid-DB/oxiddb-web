import { describe, expect, it } from "vitest";
import {
  OxidError,
  OxidHttpError,
  OxidNetworkError,
  OxidDecodeError,
  OxidUsageError,
  OxidCorsError,
} from "../../src/index.js";

describe("error classes", () => {
  it("OxidHttpError carries status, code, parsed body, and raw body", () => {
    const e = new OxidHttpError(404, '{"error":"nope","code":"NOT_FOUND"}', {
      error: "nope",
      code: "NOT_FOUND",
    });
    expect(e.status).toBe(404);
    expect(e.code).toBe("NOT_FOUND");
    expect(e.body?.error).toBe("nope");
    expect(e.rawBody).toContain("nope");
    expect(e.message).toMatch(/404/);
  });

  it("OxidHttpError tolerates a non-JSON body (e.g. a 413 from the body-limit layer)", () => {
    const e = new OxidHttpError(413, "Payload Too Large");
    expect(e.status).toBe(413);
    expect(e.code).toBeUndefined();
    expect(e.body).toBeUndefined();
    expect(e.rawBody).toBe("Payload Too Large");
  });

  it("all error classes extend OxidError and carry their own name", () => {
    for (const e of [
      new OxidNetworkError("net"),
      new OxidHttpError(500, "x"),
      new OxidDecodeError("decode", "raw"),
      new OxidUsageError("misuse"),
      new OxidCorsError("http://x", "http://app"),
    ]) {
      expect(e).toBeInstanceOf(OxidError);
      expect(e).toBeInstanceOf(Error);
      expect(e.name).toBe(e.constructor.name);
    }
  });

  it("OxidDecodeError keeps the raw body for debugging", () => {
    const e = new OxidDecodeError("bad shape", "<html>not json</html>");
    expect(e.rawBody).toBe("<html>not json</html>");
  });

  it("OxidCorsError is-a OxidNetworkError, names the config knob, and invents no --cors flag", () => {
    const e = new OxidCorsError("http://oxd.test/schema", "http://app.example");
    expect(e).toBeInstanceOf(OxidNetworkError);
    expect(e.url).toBe("http://oxd.test/schema");
    expect(e.requestOrigin).toBe("http://app.example");
    expect(e.message).toContain("[server.cors] allowed_origins");
    expect(e.message).not.toMatch(/--cors/);
  });
});
