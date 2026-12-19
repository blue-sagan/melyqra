import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./Console.jsx", () => ({
  default: () => "Client portal sign-in and dashboard"
}));
vi.mock("./MotionExperience.jsx", () => ({
  MotionExperience: ({ children }) => children
}));

import App from "./App.jsx";

describe("public website client portal navigation", () => {
  let container;
  let root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    window.history.replaceState({}, "", "/");
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    delete globalThis.IntersectionObserver;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });

  it("shows prominent client portal links from the public landing page", () => {
    act(() => root.render(createElement(App)));

    const portalLinks = [...container.querySelectorAll('a[href="/app"]')];
    expect(portalLinks.length).toBeGreaterThanOrEqual(3);
    expect(portalLinks.some((link) => link.textContent.includes("Client portal"))).toBe(true);
    expect(portalLinks.some((link) => link.textContent.includes("Client portal sign in"))).toBe(true);
    expect(portalLinks.some((link) => link.textContent.includes("Sign in with Google"))).toBe(true);
  });

  it("routes the client portal URL to the shared authenticated console", () => {
    window.history.replaceState({}, "", "/app");
    act(() => root.render(createElement(App)));
    expect(container.textContent).toContain("Client portal sign-in and dashboard");
  });
});
