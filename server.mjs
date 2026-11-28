import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { classify } from "./mock-ai.mjs";

const html = await readFile(new URL("./index.html", import.meta.url));
const MODEL_DEADLINE_MS = 300;
const TOPICS = new Set(["delivery", "pricing", "other"]);
const MANUAL_REVIEW = Object.freeze({ status: "manual_review", topic: null, draft: null });

function json(response, statusCode, body) {
  if (response.headersSent || response.writableEnded) return;
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(body));
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function pathnameOf(request) {
  try {
    return new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  } catch {
    return "";
  }
}

function ticketText(raw) {
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return null;
  }
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return null;
  const { text } = payload;
  if (typeof text !== "string" || text.trim() === "") return null;
  return text;
}

function readyBody(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const { topic, draft } = value;
  if (!TOPICS.has(topic) || typeof draft !== "string" || draft.trim() === "") return null;
  return { status: "ready", topic, draft };
}

function classifyWithDeadline(text) {
  const controller = new AbortController();
  const pending = classify(text, { signal: controller.signal });
  // The model can reject after the deadline already won. A handler keeps that from
  // becoming an unhandled rejection; the wrapper below still observes the same promise.
  pending.catch(() => {});

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      controller.abort();
      reject(new Error("model_timeout"));
    }, MODEL_DEADLINE_MS);
    pending.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export async function handleTriage(request, response) {
  const text = ticketText(await readBody(request));
  if (text === null) {
    json(response, 400, { status: "invalid_input" });
    return;
  }

  let raw;
  try {
    raw = await classifyWithDeadline(text);
  } catch {
    json(response, 200, MANUAL_REVIEW);
    return;
  }

  if (typeof raw !== "string") {
    json(response, 200, MANUAL_REVIEW);
    return;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    json(response, 200, MANUAL_REVIEW);
    return;
  }

  json(response, 200, readyBody(parsed) ?? MANUAL_REVIEW);
}

export function createApp() {
  return createServer(async (request, response) => {
    const pathname = pathnameOf(request);
    try {
      if (request.method === "GET" && pathname === "/") {
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        response.end(html);
        return;
      }
      if (request.method !== "POST" || pathname !== "/api/triage") {
        json(response, 404, { status: "not_found" });
        return;
      }
      await handleTriage(request, response);
    } catch {
      json(response, 500, { status: "server_error" });
    }
  });
}

export function portFromEnv(env = process.env) {
  if (env.PORT === undefined || env.PORT === "") return 3000;
  const port = Number(env.PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`PORT must be an integer from 0 to 65535, got ${env.PORT}`);
  }
  return port;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const server = createApp();
  server.on("error", (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  server.listen(portFromEnv(), "127.0.0.1");
}
