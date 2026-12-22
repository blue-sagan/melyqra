import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (relativePath) => readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");

describe("Melyqra Guard public discovery assets", () => {
  it("allows AI search crawlers while keeping authenticated routes private", () => {
    const robots = read("../public/robots.txt");
    for (const bot of ["OAI-SearchBot", "PerplexityBot", "Claude-SearchBot"]) expect(robots).toContain(bot);
    for (const bot of ["GPTBot", "Google-Extended", "ClaudeBot", "CCBot"]) expect(robots).toContain(bot);
    expect(robots).toContain("Disallow: /api/");
    expect(robots).toContain("Sitemap: https://melyqraguard.melyqratech.site/sitemap.xml");
  });

  it("publishes accurate product documentation and social metadata", () => {
    const llms = read("../public/llms.txt");
    const sitemap = read("../public/sitemap.xml");
    const html = read("../index.html");
    expect(llms).toContain("https://melyqratech.site/#organization");
    expect(llms).toContain("Melyqra Guard");
    expect(llms).toContain("project in development");
    expect(llms).toContain("Deployment readiness depends");
    expect(sitemap).toContain("https://melyqraguard.melyqratech.site/");
    const ogTitle = html.match(/property="og:title" content="([^"]+)"/)?.[1] ?? "";
    const ogDescription = html.match(/property="og:description" content="([^"]+)"/)?.[1] ?? "";
    expect(ogTitle).toBeTruthy();
    expect(ogTitle).not.toMatch(/Melyqra Guard|Melyqra Tech/i);
    expect(ogDescription.length).toBeGreaterThan(0);
    expect(ogDescription.length).toBeLessThanOrEqual(80);
    expect(html).toContain('property="og:image:width" content="512"');
    expect(html).toContain('property="og:image"');
    expect(html).toContain('application/ld+json');
    const description = html.match(/name="description" content="([^"]+)"/)?.[1] ?? "";
    expect(description.length).toBeGreaterThan(0);
    expect(description.length).toBeLessThanOrEqual(160);
    const h1s = html.match(/<h1\b/gi) ?? [];
    expect(h1s).toHaveLength(1);
    expect(html).toContain("Melyqra Guard is an AI security analytics project in development");
    expect(html).toContain("Production use depends on compatible camera feeds");
    expect(html).toContain("<main class=\"seo-fallback\"");
    expect(html).toContain("AI-assisted security analytics for camera-connected sites");
    const schema = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1] ?? "{}");
    expect(schema.description).toContain("project in development");
    expect(schema.publisher["@id"]).toBe("https://melyqratech.site/#organization");

  });
});
