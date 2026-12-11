#!/usr/bin/env node
// manifest 의 key(base64 DER 공개키)로 크롬 익스텐션 ID 를 계산한다.
// ID = 공개키 SHA-256 앞 16바이트의 16진수 각 자리(0-f)를 a-p 로 바꾼 32글자.
// 사용: node scripts/extension-id.mjs <manifest.json 경로>
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function extensionIdFromKey(base64Key) {
  const hex = createHash("sha256").update(Buffer.from(base64Key, "base64")).digest("hex").slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const path = process.argv[2];
  const manifest = path ? JSON.parse(readFileSync(path, "utf8")) : null;
  if (!manifest || typeof manifest.key !== "string" || manifest.key === "") {
    console.error("manifest 에 key 가 없습니다");
    process.exit(1);
  }
  console.log(extensionIdFromKey(manifest.key));
}
