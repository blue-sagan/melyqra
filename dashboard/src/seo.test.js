import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(resolve(here, "../index.html"), "utf8");
const publicFile = (name) => resolve(here, "../public", name);

describe("Melyqra Guard public discovery", () => {
  it("publishes canonical, social and product publisher metadata", () => {
    expect(html).toContain('rel="canonical" href="https://melyqraguard.melyqratech.site/"');
    expect(html).toContain('property="og:url" content="https://melyqraguard.melyqratech.site/"');
    expect(html).toContain('name="twitter:card"');
    expect(html).toContain('application/ld+json');
    expect(html).toContain('https://melyqraguard.melyqratech.site/#software');
    expect(html).toContain('https://melyqratech.site/#organization');
  });

  it("publishes crawler rules, sitemap and AI-readable product facts", () => {
    for (const name of ["robots.txt", "sitemap.xml", "llms.txt", "b050eaf5099644ee98df14fa194bca04.txt"]) {
      expect(existsSync(publicFile(name))).toBe(true);
    }
    const robots = readFileSync(publicFile("robots.txt"), "utf8");
    const sitemap = readFileSync(publicFile("sitemap.xml"), "utf8");
    const llms = readFileSync(publicFile("llms.txt"), "utf8");
    expect(robots).toContain("Disallow: /app");
    expect(robots).toContain("Sitemap: https://melyqraguard.melyqratech.site/sitemap.xml");
    expect(sitemap).toContain("https://melyqraguard.melyqratech.site/");
    expect(sitemap).not.toMatch(/\/app|\/login/);
    expect(llms).toContain("Melyqra Guard");
    expect(llms).toContain("Melyqra Tech");
    expect(llms).toContain("project in development");
    expect(llms).toContain("Deployment readiness depends");
    expect(readFileSync(publicFile("b050eaf5099644ee98df14fa194bca04.txt"), "utf8").trim()).toBe("b050eaf5099644ee98df14fa194bca04");
  });
});
