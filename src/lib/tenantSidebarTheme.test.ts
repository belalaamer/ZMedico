import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(process.cwd(), "src/index.css"), "utf8");

const block = (selector: string) => {
  const start = css.indexOf(`${selector} {`);
  expect(start, `missing ${selector}`).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("\n}", start));
};

describe("tenant sidebar theme", () => {
  it("keeps the branded sidebar light like the other workspace surfaces", () => {
    const tenant = block('html[data-tenant-branded="true"]');
    // Light tinted surface, deep brand colour as readable text, accent
    // only for the active/hover tint — never the deep primary as the
    // whole sidebar background.
    expect(tenant).toContain(
      "--sidebar-background: var(--tenant-brand-secondary-h) 40% 98%;",
    );
    expect(tenant).toContain(
      "--sidebar-foreground: var(--tenant-brand-primary-hsl);",
    );
    expect(tenant).toContain(
      "--sidebar-accent: var(--tenant-brand-accent-h) 72% 92%;",
    );
    expect(tenant).toContain(
      "--sidebar-accent-foreground: var(--tenant-brand-primary-hsl);",
    );
    expect(tenant).toContain(
      "--sidebar-border: var(--tenant-brand-secondary-h) 34% 88%;",
    );
    expect(tenant).not.toContain(
      "--sidebar-background: var(--tenant-brand-primary-hsl);",
    );
  });

  it("redefines every sidebar token for dark mode so text stays readable", () => {
    const dark = block('html.dark[data-tenant-branded="true"]');
    for (const token of [
      "--sidebar-background",
      "--sidebar-foreground",
      "--sidebar-primary",
      "--sidebar-accent",
      "--sidebar-accent-foreground",
      "--sidebar-border",
      "--sidebar-ring",
    ]) {
      expect(dark, token).toContain(`${token}:`);
    }
    expect(dark).toContain(
      "--sidebar-foreground: var(--tenant-brand-secondary-h) 38% 94%;",
    );
  });

  it("leaves the unbranded platform sidebar untouched", () => {
    expect(css).toContain("--sidebar-background: 268 56% 24%;");
    expect(css).toContain("--sidebar-background: 268 35% 10%;");
  });
});
