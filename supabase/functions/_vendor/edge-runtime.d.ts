// Local stand-in for the ambient runtime types that the JSR package
// `@supabase/functions-js` ships as `edge-runtime.d.ts`.
//
// Why vendored: this repository's type-check runs `deno check` in an
// environment without network access to jsr.io, so the JSR specifier is
// remapped to this file via the "imports" entry in ../deno.check.json (type-check only; deploys resolve the real JSR package). On the
// Supabase hosted runtime the real package is available and this file is
// not used.
//
// The Supabase Edge Runtime provides the same Deno 2 globals (`Deno.serve`,
// `Deno.env`, Web APIs) that the local Deno binary already types, so the
// only missing ambient declaration is the runtime identifier itself.
declare const EdgeRuntime: string;

export {};
