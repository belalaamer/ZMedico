import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
const exists = (relative: string) =>
  existsSync(fileURLToPath(new URL(relative, import.meta.url)));

describe("mobile app shell contract", () => {
  it("ships install metadata and a network-first service worker", () => {
    const html = read("../../index.html");
    const manifest = JSON.parse(read("../../public/manifest.webmanifest"));
    const worker = read("../../public/sw.js");
    const main = read("../main.tsx");

    expect(html).toContain('rel="manifest" href="/manifest.webmanifest"');
    expect(html).toContain('name="theme-color" content="#3a1a5e"');
    expect(html).toContain('rel="apple-touch-icon" href="/icon.svg"');
    expect(manifest).toMatchObject({
      name: "ZMedico",
      short_name: "ZMedico",
      start_url: "/workspace",
      scope: "/",
      display: "standalone",
      theme_color: "#3a1a5e",
    });
    expect(manifest.icons.length).toBeGreaterThan(0);
    expect(exists("../../public/icon.svg")).toBe(true);
    expect(worker).toContain('url.pathname.startsWith("/assets/")');
    expect(worker).toContain("event.respondWith(fetch(request))");
    expect(main).toContain('navigator.serviceWorker.register("/sw.js"');
  });

  it("keeps phone controls readable, tappable and scrollable", () => {
    const css = read("../index.css");
    const tabs = read("../components/ui/tabs.tsx");
    const popover = read("../components/ui/popover.tsx");

    expect(css).not.toContain("@import url(\"https://fonts.googleapis.com");
    expect(css).not.toContain("scroll-behavior: smooth");
    expect(css).toContain("min-height: 44px");
    expect(css).toContain(".text-\\[11px\\]");
    expect(css).toContain("font-size: 12px");
    expect(tabs).toContain("overflow-x-auto");
    expect(tabs).toContain("min-h-11");
    expect(popover).toContain("max-w-[calc(100vw-1rem)]");
    expect(popover).toContain("collisionPadding = 8");
  });
});
