# Melyqra Guard — open-source UI references

The existing Melyqra Guard application remains the source of truth for routes, authentication, API contracts, camera workflows, incidents, staff, attendance, sites and mobile alerts.

The following upstream projects were reviewed as free, MIT-licensed UI references:

- SaaS Design DevTools landing-page template: https://github.com/hannah-wright/saas-landing-page-template
  - MIT license: https://github.com/hannah-wright/saas-landing-page-template/blob/main/LICENSE
  - React reference source: react/DevTools.tsx; its utility-class implementation expects Tailwind CSS.
- Shadcn Dashboard: https://github.com/shadcndashboard/shadcndashboard
  - MIT license: https://github.com/shadcndashboard/shadcndashboard/blob/main/LICENSE
  - React/Vite/TypeScript/Tailwind CSS v4 reference implementation.

Integration decision:
- Preserve Melyqra Guard React/Vite app rather than transplanting either starter wholesale. Their styling/build assumptions differ and generic demo content must not replace real security workflows.
- Apply a compatible, locally maintained dashboard visual refresh inspired by Shadcn Dashboard surfaces, spacing, borders, focus states and dark theme.
- Keep the existing public marketing site and legal pages intact; they contain Melyqra-specific content and customer/legal caveats.
- No upstream template source files are copied into the runtime application by this integration. This file records the reviewed references, not a claim that either template was imported wholesale.
