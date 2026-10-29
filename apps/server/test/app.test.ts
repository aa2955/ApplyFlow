import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";

const app = createApp();

afterEach(async () => {
  await app.close();
});

describe("health endpoint", () => {
  it("returns an API status", async () => {
    const response = await app.inject({ method: "GET", url: "/api/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
  });
});
