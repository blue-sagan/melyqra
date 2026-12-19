import React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./Console.jsx", () => ({
  default: () => <div data-testid="client-console">Client portal sign-in and dashboard</div>
}));
vi.mock("./MotionExperience.jsx", () => ({
  MotionExperience: ({ children }) => <>{children}</>
}));

import App from "./App.jsx";

describe("public website client portal navigation", () => {
  let container;
  let root;

  beforeEach(() => {
    window.history.replaceState({}, "", "/");
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows prominent client portal links from the public landing page", () => {
    act(() => root.render(<App />));

    const portalLinks = [...container.querySelectorAll('a[href="/app"]')];
    expect(portalLinks.length).toBeGreaterThanOrEqual(3);
    expect(portalLinks.some((link) => link.textContent.includes("Client portal"))).toBe(true);
    expect(portalLinks.some((link) => link.textContent.includes("Client portal sign in"))).toBe(true);
    expect(portalLinks.some((link) => link.textContent.includes("Sign in with Google"))).toBe(true);
  });

  it("routes the client portal URL to the shared authenticated console", () => {
    window.history.replaceState({}, "", "/app");
    act(() => root.render(<App />));
    expect(container.querySelector('[data-testid="client-console"]')?.textContent)
      .toContain("Client portal sign-in and dashboard");
  });
});
