import { afterEach, describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  MIN_SECRET_LENGTH,
  issueToken,
  productionSecretGuidance,
  productionSecretProblem,
  secret,
  validateProductionEnvironment,
} from "@/lib/session-core";
import ErrorBoundary from "@/app/error";
import GlobalError from "@/app/global-error";

const previousMode = process.env.RMS_ENV;
const previousSecret = process.env.RMS_SECRET_KEY;
const previousNodeEnvironment = process.env.NODE_ENV;

function restore(key: string, value: string | undefined, reflect = false): void {
  if (value === undefined) {
    if (reflect) Reflect.deleteProperty(process.env, key);
    else delete process.env[key];
  } else if (reflect) Reflect.set(process.env, key, value);
  else process.env[key] = value;
}

afterEach(() => {
  restore("RMS_ENV", previousMode);
  restore("RMS_SECRET_KEY", previousSecret);
  restore("NODE_ENV", previousNodeEnvironment, true);
});

function enterProduction(secretValue?: string): void {
  process.env.RMS_ENV = "production";
  if (secretValue === undefined) delete process.env.RMS_SECRET_KEY;
  else process.env.RMS_SECRET_KEY = secretValue;
}

describe("production signing-key startup diagnostics", () => {
  it("names the exact problem instead of one generic failure", () => {
    enterProduction();
    expect(productionSecretProblem()).toBe("missing");

    enterProduction("   ");
    expect(productionSecretProblem()).toBe("missing");

    enterProduction("rms-development-secret-change-me-0123456789abcdef");
    expect(productionSecretProblem()).toBe("development");

    enterProduction("a".repeat(MIN_SECRET_LENGTH - 1));
    expect(productionSecretProblem()).toBe("short");

    enterProduction("a".repeat(MIN_SECRET_LENGTH));
    expect(productionSecretProblem()).toBeNull();
  });

  it("keeps the stable first line and appends the matching fix", () => {
    enterProduction();
    expect(() => validateProductionEnvironment()).toThrow(
      /^RMS_SECRET_KEY must be a stable random value of at least 32 characters in production\./,
    );
    expect(() => secret()).toThrow(/openssl rand -base64 48/);

    enterProduction("too-short");
    expect(() => secret()).toThrow(/shorter than 32 characters/);

    enterProduction("rms-development-secret-change-me-0123456789abcdef");
    expect(() => secret()).toThrow(/public development fallback/);

    enterProduction("a".repeat(MIN_SECRET_LENGTH));
    expect(() => secret()).not.toThrow();
  });

  it("never repeats the configured value back to the operator", () => {
    // Rejected because it is too short, so the error path is taken.
    const leaked = "leaky-secret-value";
    enterProduction(leaked);
    for (const problem of ["missing", "development", "short"] as const) {
      expect(productionSecretGuidance(problem)).not.toContain(leaked);
    }
    let message = "";
    try {
      secret();
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("RMS_SECRET_KEY");
    expect(message).not.toContain(leaked);
  });

  it("stays permissive outside production so development and tests keep working", () => {
    process.env.RMS_ENV = "demo";
    delete process.env.RMS_SECRET_KEY;
    expect(productionSecretProblem()).toBe("missing");
    expect(() => validateProductionEnvironment()).not.toThrow();
    // A demo/development build still signs a session with the documented fallback.
    expect(secret().length).toBeGreaterThanOrEqual(MIN_SECRET_LENGTH);
    expect(issueToken("emp-manager")).toContain(".");
  });
});

describe("configuration error page", () => {
  const renderError = (message: string) =>
    renderToStaticMarkup(
      React.createElement(ErrorBoundary, {
        error: Object.assign(new Error(message), { digest: "123456" }),
        reset: () => {},
      }),
    );

  it("shows the key problem with the exact command to fix it", () => {
    const html = renderError(
      "RMS_SECRET_KEY must be a stable random value of at least 32 characters in production. RMS_SECRET_KEY is empty.",
    );
    expect(html).toContain("RMS is not ready to serve this page");
    expect(html).toContain("openssl rand -base64 48");
    expect(html).toContain("RMS_SECRET_KEY");
    expect(html).toContain("123456");
  });

  it("does not echo unexpected server messages, but still renders a retry", () => {
    const html = renderError("SQLITE_CANTOPEN: unable to open /data/control.db");
    expect(html).toContain("Check health endpoint");
    expect(html).not.toContain("/data/control.db");
    expect(html).not.toContain("openssl rand -base64 48");
  });

  it("renders a complete document when the root layout never mounted", () => {
    const html = renderToStaticMarkup(
      React.createElement(GlobalError, {
        error: new Error("RMS_SECRET_KEY must be set"),
        reset: () => {},
      }),
    );
    expect(html.startsWith("<html")).toBe(true);
    expect(html).toContain("RMS could not start");
    expect(html).toContain("RMS_SECRET_KEY");
  });
});
