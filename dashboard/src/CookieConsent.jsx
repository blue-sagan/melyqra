import React, { useState } from "react";
import { Check, Cookie, Settings2, ShieldCheck, X } from "lucide-react";
import { createConsent, readConsent, writeConsent } from "./cookie-consent.js";

const optionalCategories = [
  {
    key: "rememberDevice",
    title: "Remember this device",
    description: "Keeps a trusted-device choice so you do not have to repeat sign-in checks as often. You can revoke it later.",
  },
  {
    key: "preferences",
    title: "Preferences",
    description: "Remembers choices such as display and interface settings.",
  },
  {
    key: "analytics",
    title: "Analytics",
    description: "Allows anonymous usage measurement to help improve Melyqra Guard. Currently disabled unless you opt in.",
  },
];

export default function CookieConsent() {
  const [consent, setConsent] = useState(() => readConsent());
  const [open, setOpen] = useState(() => !readConsent());
  const [customize, setCustomize] = useState(false);
  const [choices, setChoices] = useState(() => ({
    rememberDevice: false,
    preferences: false,
    analytics: false,
  }));

  function save(next) {
    const saved = writeConsent(next);
    setConsent(saved);
    setOpen(false);
    setCustomize(false);
  }

  function acceptAll() {
    save({ rememberDevice: true, preferences: true, analytics: true });
  }

  function rejectOptional() {
    save({ rememberDevice: false, preferences: false, analytics: false });
  }

  function openSettings() {
    setChoices({
      rememberDevice: consent?.rememberDevice === true,
      preferences: consent?.preferences === true,
      analytics: consent?.analytics === true,
    });
    setCustomize(true);
    setOpen(true);
  }

  if (!open) {
    return (
      <button className="cookie-settings-trigger" type="button" onClick={openSettings}>
        <Cookie size={15} /> Cookie settings
      </button>
    );
  }

  return (
    <section className="cookie-consent" role="dialog" aria-modal="false" aria-labelledby="cookie-title" aria-describedby="cookie-description">
      <div className="cookie-consent-head">
        <span className="cookie-consent-icon"><ShieldCheck size={19} /></span>
        <div>
          <p className="cookie-eyebrow">YOUR PRIVACY, YOUR CHOICE</p>
          <h2 id="cookie-title">Cookies & browser storage</h2>
        </div>
        {consent && <button className="cookie-close" type="button" onClick={() => setOpen(false)} aria-label="Close cookie settings"><X size={17}/></button>}
      </div>
      <p id="cookie-description" className="cookie-description">
        Melyqra Guard uses essential storage to keep the service secure. Optional storage is only enabled if you approve it. You can change your choices at any time.
      </p>
      <div className="cookie-category-list">
        <div className="cookie-category essential">
          <div><strong>Authentication session</strong><small>Required to sign in, protect your account and keep your session active. Secure, HttpOnly and SameSite protections are applied by the authentication service where supported.</small></div>
          <span className="cookie-required">Always on</span>
        </div>
        {customize && optionalCategories.map((item) => (
          <label className="cookie-category cookie-toggle" key={item.key}>
            <span><strong>{item.title}</strong><small>{item.description}</small></span>
            <input
              type="checkbox"
              checked={choices[item.key]}
              onChange={(event) => setChoices((current) => ({ ...current, [item.key]: event.target.checked }))}
              aria-label={item.title}
            />
          </label>
        ))}
      </div>
      <div className="cookie-consent-links">
        <a href="/cookies">Cookie policy</a>
        <a href="/privacy">Privacy policy</a>
      </div>
      <div className="cookie-consent-actions">
        {customize ? (
          <>
            <button className="cookie-btn subtle" type="button" onClick={rejectOptional}>Reject optional</button>
            <button className="cookie-btn subtle" type="button" onClick={() => setCustomize(false)}>Back</button>
            <button className="cookie-btn primary" type="button" onClick={() => save(choices)}><Check size={15}/> Save choices</button>
          </>
        ) : (
          <>
            <button className="cookie-btn subtle" type="button" onClick={rejectOptional}>Reject optional</button>
            <button className="cookie-btn subtle" type="button" onClick={() => setCustomize(true)}><Settings2 size={15}/> Customise</button>
            <button className="cookie-btn primary" type="button" onClick={acceptAll}>Accept all</button>
          </>
        )}
      </div>
      <p className="cookie-footnote">Essential authentication storage cannot be switched off because the platform cannot securely operate without it. Optional choices are stored on this device.</p>
    </section>
  );
}
