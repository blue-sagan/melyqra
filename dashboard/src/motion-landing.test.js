import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const app = readFileSync("src/App.jsx", "utf8");
const motion = readFileSync("src/MotionExperience.jsx", "utf8");
const source = app + motion;

describe("Melyqra Guard motion landing experience", () => {
  it("uses Framer Motion with user reduced-motion preferences", () => {
    expect(source).toMatch(/MotionConfig/);
    expect(source).toMatch(/reducedMotion="user"/);
    expect(app).toMatch(/AnimatePresence/);
  });
  it("includes scroll progress, parallax, and spring cursor spotlight", () => {
    expect(source).toMatch(/useScroll/);
    expect(source).toMatch(/useSpring/);
    expect(source).toMatch(/useTransform/);
    expect(source).toMatch(/useMotionValue/);
    expect(source).toMatch(/useMotionTemplate/);
  });
  it("uses shared layout transitions for interactive selections", () => {
    expect(app).toMatch(/layoutId/);
    expect(app).toMatch(/Main Gate/);
    expect(app).toMatch(/North Wall/);
    expect(app).toMatch(/Courtyard/);
  });
});

describe("Melyqra Guard brand identity", () => {
  it("uses the production Melyqra Guard logo asset in the site brand", () => {
    expect(app).toMatch(/src=\"\/icons\/melyqra-guard\.svg\"/);
    expect(app).toMatch(/alt=\"Melyqra Guard\"/);
    expect(app).not.toMatch(/className=\"aperture\"/);
  });
});

describe("Melyqra Guard legal notice publication", () => {
  const consoleSource = readFileSync("src/Console.jsx", "utf8");
  it("publishes the dedicated Kenya legal notice route and footer navigation", () => {
    expect(app).toMatch(/"legal-notice":\["Legal Notice, CCTV Surveillance & AI Analytics"/);
    expect(app).toMatch(/\["legal-notice","Legal & Regulatory Notice"\]/);
    expect(app).toMatch(/policies\[p\.slice\(1\)\]/);
    expect(app).toMatch(/19 December 2026/);
  });
  it("links the legal notice from the administrator login and workspace", () => {
    expect(consoleSource).toMatch(/className="login-legal-link" href="\/legal-notice"/);
    expect(consoleSource).toMatch(/className="nav-item legal-nav-link" href="\/legal-notice"/);
  });
});
