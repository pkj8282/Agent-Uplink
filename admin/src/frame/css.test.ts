// 새 UI 모양 규칙 중 깨지면 눈에 띄는 것을 시험으로 붙든다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const css = fs.readFileSync(new URL("./frame.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

test("칸의 화면(.screen)은 폭을 제한하지 않는다 — 세로 스크롤 레일이 칸 오른쪽 끝에 붙게", () => {
  const capped = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, , body]) => /(^|;)\s*(max-width|width)\s*:/.test(body!))
    .flatMap(([, selectors]) => selectors!.split(",").map((s) => s.trim()))
    .filter((s) => /^\.screen(\.[\w-]+)*$/.test(s));
  assert.deepEqual(capped, []);
});

test("관리·휴지통 화면은 안의 내용에만 읽기 좋은 폭을 둔다", () => {
  for (const [screen, width] of [["manage", 788], ["trash", 728]] as const) {
    assert.match(css, new RegExp(`\\.screen\\.${screen} > \\* \\{[^}]*max-width: ${width}px`), screen);
  }
});

test("좁은 칸에서 관리 탭은 글자를 쪼개지 않고 줄바꿈한다", () => {
  const rule = (selector: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, sel]) => sel!.split(",").some((x) => x.trim() === selector)).map(([, , body]) => body).join(";");
  assert.match(rule(".mg-tabs"), /flex-wrap: wrap/);
  assert.match(rule(".mg-tab"), /white-space: nowrap/);
});

test("새 UI는 Windows 기본 확인 창(window.confirm) 대신 앱 안 확인 창을 쓴다", () => {
  const dir = new URL("./", import.meta.url);
  const used = fs.readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .filter((f) => /window\.(confirm|alert|prompt)\(/.test(fs.readFileSync(new URL(f, dir), "utf8").replace(/\/\/.*$/gm, "")));
  assert.deepEqual(used, []);
});

test("주 버튼(.btn.primary)은 보통 버튼과 다르게 칠한다", () => {
  const body = css.match(/(?:^|\})\s*\.btn\.primary\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(body, /background: var\(--accent\)/);
  assert.match(body, /color: var\(--panel\)/);
});
