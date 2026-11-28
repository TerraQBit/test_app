import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createApp, portFromEnv } from "./server.mjs";

const MANUAL_REVIEW = { status: "manual_review", topic: null, draft: null };
const DRAFT = "Спасибо за обращение. Уточним детали заявки.";

describe("POST /api/triage", () => {
  let server;
  let base;

  before(async () => {
    server = createApp();
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  async function post(body) {
    const started = Date.now();
    const reply = await fetch(`${base}/api/triage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    return { status: reply.status, body: await reply.json(), elapsed: Date.now() - started };
  }

  function assertManual(result, label) {
    assert.equal(result.status, 200, label);
    assert.deepEqual(result.body, MANUAL_REVIEW, label);
    assert.deepEqual(Object.keys(result.body).sort(), ["draft", "status", "topic"], label);
  }

  it("stops a slow model at the deadline and asks for manual review", async () => {
    const result = await post({ text: "проверка [timeout]" });
    assertManual(result, "[timeout]");
    assert.ok(result.elapsed >= 250, `returned too early: ${result.elapsed}ms`);
    assert.ok(result.elapsed < 900, `waited ${result.elapsed}ms`);
  });

  it("asks for manual review when the model fails or replies badly", async () => {
    for (const text of ["сбой [error]", "ответ [bad-json]", "тема [bad-topic]", "черновик [empty-draft]"]) {
      const result = await post({ text });
      assertManual(result, text);
      assert.ok(result.elapsed < 250, `${text} waited ${result.elapsed}ms`);
    }
  });

  it("returns the model topic and the draft unchanged", async () => {
    const delivery = await post({ text: "  Когда будет доставка заказа?  " });
    assert.equal(delivery.status, 200);
    assert.deepEqual(delivery.body, { status: "ready", topic: "delivery", draft: DRAFT });
    assert.ok(delivery.elapsed < 250, `delivery waited ${delivery.elapsed}ms`);

    const pricing = await post({ text: "Подскажите цену", note: "ignored" });
    assert.deepEqual(pricing.body, { status: "ready", topic: "pricing", draft: DRAFT });

    const other = await post({ text: "Хочу узнать график работы" });
    assert.deepEqual(other.body, { status: "ready", topic: "other", draft: DRAFT });
  });

  it("rejects empty, missing, non-string, and broken JSON", async () => {
    for (const body of [
      { text: "" },
      { text: "   " },
      { text: null },
      { text: 12 },
      {},
      [],
      null,
      "",
      "не json",
    ]) {
      const result = await post(body);
      assert.equal(result.status, 400, JSON.stringify(body));
      assert.deepEqual(result.body, { status: "invalid_input" });
    }
  });

  it("serves the page and hides unknown routes", async () => {
    const page = await fetch(base);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type") ?? "", /text\/html/);
    const html = await page.text();
    assert.match(html, /id="topic"/);
    assert.match(html, /id="draft"/);
    assert.match(html, /id="notice"/);

    const missing = await fetch(`${base}/api/triage`);
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { status: "not_found" });
  });
});

describe("portFromEnv", () => {
  it("uses 3000 when PORT is absent and refuses a bad value", () => {
    assert.equal(portFromEnv({}), 3000);
    assert.equal(portFromEnv({ PORT: "" }), 3000);
    assert.equal(portFromEnv({ PORT: "4321" }), 4321);
    assert.throws(() => portFromEnv({ PORT: "nope" }), /PORT/);
    assert.throws(() => portFromEnv({ PORT: "1.5" }), /PORT/);
    assert.throws(() => portFromEnv({ PORT: "-1" }), /PORT/);
    assert.throws(() => portFromEnv({ PORT: "65536" }), /PORT/);
  });
});
