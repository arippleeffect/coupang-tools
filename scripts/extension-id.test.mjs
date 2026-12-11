import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { extensionIdFromKey } from "./extension-id.mjs";

// wxt.config.ts 의 manifest key(공개키) — 고정 ID kgalbgcobilclcopmlonhjokfholbmho 를 낸다.
const KNOWN_KEY = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAnvKygpMKI/Zhq5hk/G1iaMGuGhkXQtGNK0NNVxVO2wy+awCDCb8aa7tmr1VtogFvQ+P5hYY9j7TK6DNS1+Ru3h8jhGCuRgoZtZf/TXN+jQ2J9GnzirQ7QTOhwqb7MrTwNAOaNxLaU1N+VPbksQUf9cdHQJk/OBz6x+vwA/iqadkVk0jL+GhrAnDmUmLyJPXL2OCpC4jwLeqAPPtOqMSpk899h4y3y8Cu9wXS6VW0ecD6Q9u/H5Lsch+N4E+h11Q1okaMfRAxlYxox5Jvs6RNm+1zlYXdorbmqbF8MaC6F2duWQRVMLw82iJQ4MYh4KMPkum/9E66ZexNYrXpzQBoYQIDAQAB";

test("알려진 공개키에서 고정 ID 를 계산한다", () => {
  assert.equal(extensionIdFromKey(KNOWN_KEY), "kgalbgcobilclcopmlonhjokfholbmho");
});

test("CLI 는 manifest.json 의 key 로 ID 를 출력한다", () => {
  const dir = mkdtempSync(join(tmpdir(), "ext-id-"));
  const path = join(dir, "manifest.json");
  writeFileSync(path, JSON.stringify({ key: KNOWN_KEY }));
  const out = execFileSync("node", [new URL("./extension-id.mjs", import.meta.url).pathname, path]).toString().trim();
  assert.equal(out, "kgalbgcobilclcopmlonhjokfholbmho");
});

test("key 가 없으면 0 이 아닌 코드로 끝난다", () => {
  const dir = mkdtempSync(join(tmpdir(), "ext-id-"));
  const path = join(dir, "manifest.json");
  writeFileSync(path, JSON.stringify({ name: "x" }));
  assert.throws(() => execFileSync("node", [new URL("./extension-id.mjs", import.meta.url).pathname, path], { stdio: "pipe" }));
});
